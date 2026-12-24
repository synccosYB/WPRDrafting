import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { openDatabase } from '../apps/api/src/db.ts';
import { hashPassword } from '../apps/api/src/password.ts';
import { floors, projectMembers, projects, users } from '../apps/api/src/schema.ts';

test('drafter signs in and opens only an assigned project', async ({ page }) => {
  const connection = process.env.DATABASE_URL;
  if (!connection) throw new Error('Run browser tests against a migrated test database');
  const { db, pool } = openDatabase(connection);
  const actor = randomUUID();
  const privateProject = randomUUID();
  const assignedProject = randomUUID();
  const email = `drafter-${actor}@example.invalid`;
  const password = 'Browser fixture passphrase';
  try {
    await db.insert(users).values({
      id: actor, email, name: 'Test Drafter', role: 'drafter', passwordHash: await hashPassword(password),
    });
    await db.insert(projects).values([
      { id: assignedProject, code: assignedProject, name: 'Assigned project' },
      { id: privateProject, code: privateProject, name: 'Private project' },
    ]);
    await db.insert(floors).values(Array.from({length:11},(_,i)=>({id:randomUUID(),projectId:assignedProject,name:'Floor '+(i+1)})));
    await db.insert(projectMembers).values({ projectId: assignedProject, userId: actor });
  } finally {
    await pool.end();
  }

  await page.goto('/sign-in');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Projects' })).toBeVisible();
  const phone = page.viewportSize()!.width <= 760;
  if (phone) {
    const menuButton = page.getByRole('button', { name: 'Open workspace menu' });
    await expect(menuButton).toBeVisible();
    await expect(page.getByRole('searchbox', { name: 'Search projects' })).toHaveCSS('font-size', '16px');
    await menuButton.click();
    const menu = page.getByRole('dialog', { name: 'Workspace menu' });
    await expect(menu).toBeVisible();
    await expect(menu.locator('.mobile-sidebar')).toHaveCSS('background-color', 'rgb(16, 43, 64)');
    await expect(menu.getByRole('img', { name: 'WPR Drafting' })).toBeVisible();
    await expect(menu.getByRole('navigation', { name: 'Workspace' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menu).not.toBeVisible();
    await expect(menuButton).toBeFocused();
  } else {
    await expect(page.getByRole('button', { name: 'Open workspace menu' })).not.toBeVisible();
    const banner = page.getByRole('banner');
    await expect(banner).toHaveCSS('height', '60px');
    await expect(banner).toHaveCSS('background-color', 'rgb(16, 43, 64)');
    await expect(banner.getByRole('img', { name: 'WPR Drafting' })).toBeVisible();
    await expect(banner.getByRole('navigation', { name: 'Workspace' })).toBeVisible();
  }
  await expect(page.getByRole('link', { name: 'GlobalQOR' })).toHaveAttribute('href', 'https://globalqor.com/');
  await page.getByRole('searchbox', { name: 'Search projects' }).fill('Unmatched query');
  await expect(page.getByText('No projects match that search.')).toBeVisible();
  await page.getByRole('searchbox', { name: 'Search projects' }).clear();
  await expect(page.getByRole('link', { name: /Private project/ })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Settings' })).toHaveCount(0);
  await page.getByRole('link', { name: /Assigned project/ }).press('Enter');
  const main=page.getByRole('main');
  await expect(page.getByRole('link',{name:/Assigned project/})).toBeVisible();
  await expect(main.getByRole('heading',{level:1,name:'Building · Floor progress',exact:true})).toBeVisible();
  const stack=main.getByRole('region',{name:'Floors'}).locator('tbody tr');
  await expect(stack).toHaveCount(11);
  await expect(stack.first()).toContainText('Floor 11');
  await expect(stack.last().getByRole('link',{name:'Link a sheet',exact:true})).toBeVisible();
  await expect(stack.last()).toContainText('Floor 1');
  expect(await page.locator('body').evaluate((body) => body.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  for(const [open,title] of [['Open table','Fixture units (WSFU)'],['Building model','Building model']] as const){
    await main.getByRole('button',{name:open}).click();
    await page.getByRole('dialog',{name:title}).getByRole('button',{name:'Close '+title}).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }
  await main.getByRole('button',{name:'New floor'}).click();
  await page.getByRole('dialog').getByRole('button',{name:'Cancel'}).click();
  await page.goto('/projects');
  await page.getByRole('link', { name: /Assigned project/ }).click();
  const sections=page.getByRole('navigation',{name:'Project sections'});
  for(const name of ['Plans','Auto drafting','Riser schedule','Review and export','Building']){
    await sections.getByRole('link',{name,exact:true}).click();
    await expect(sections.locator('[aria-current=page]')).toHaveText(name);
    expect(await page.locator('body').evaluate(el=>el.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
    expect(await page.evaluate(()=>document.documentElement.scrollHeight-innerHeight)).toBeLessThanOrEqual(0);
  }
  // Only the content scrolls: the last floor is reachable and the project row has not moved.
  // The web fonts change the width of the project name, so measure once they are in.
  await page.evaluate(()=>document.fonts.ready.then(()=>undefined));
  const bar=await sections.boundingBox();
  await stack.first().hover();
  await page.mouse.wheel(0,2000);
  await expect(stack.first()).not.toBeInViewport();
  await stack.last().scrollIntoViewIfNeeded();
  await expect(stack.last()).toBeInViewport();
  expect(await sections.boundingBox()).toEqual(bar);
  expect(await page.evaluate(()=>scrollY)).toBe(0);
  await page.goto(`/projects/${privateProject}`);
  await expect(page.getByRole('alert')).toContainText('Project was not found');
  if (phone) await page.getByRole('button', { name: 'Open workspace menu' }).click();
  else await page.getByLabel('Account, Test Drafter').click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
});

