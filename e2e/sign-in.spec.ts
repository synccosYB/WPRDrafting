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
    const sidebar = page.getByRole('complementary');
    await expect(sidebar).toHaveCSS('width', '236px');
    await expect(sidebar).toHaveCSS('background-color', 'rgb(16, 43, 64)');
    await expect(page.getByRole('banner')).toHaveCSS('height', '56px');
  }
  await expect(page.getByRole('link', { name: 'GlobalQOR' })).toHaveAttribute('href', 'https://globalqor.com/');
  await page.getByRole('searchbox', { name: 'Search projects' }).fill('Unmatched query');
  await expect(page.getByText('No projects match that search.')).toBeVisible();
  await page.getByRole('searchbox', { name: 'Search projects' }).clear();
  await expect(page.getByRole('link', { name: /Private project/ })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Settings' })).toHaveCount(0);
  await page.getByRole('row', { name: /Assigned project/ }).press('Enter');
  await expect(page.getByRole('button',{name:'Next floors'})).toBeVisible();
  await page.getByRole('button',{name:'Next floors'}).click();
  await expect(page.getByRole('button',{name:'Previous floors'})).toBeEnabled();
  expect(await page.locator('body').evaluate(el=>el.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  await page.getByRole('link',{name:'Project overview'}).click();
  await expect(page.getByRole('heading', { name: 'Assigned project' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Floors' })).toBeVisible();
  expect(await page.locator('body').evaluate((body) => body.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  const view=page.locator('#view');
  await expect(view.locator('.expand[aria-expanded=false]')).toHaveCount(2);
  await view.getByRole('button',{name:'Next floors'}).click();
  await expect(view.getByRole('button',{name:'Previous floors'})).toBeEnabled();
  await view.getByRole('button',{name:/Project WSFU/}).click();
  await view.getByRole('button',{name:/Building model/}).click();
  await expect(view.locator('.expand[aria-expanded=true]')).toHaveCount(1);
  await view.getByRole('button',{name:'New floor'}).click();
  await page.getByRole('dialog').getByRole('button',{name:'Cancel'}).click();
  await view.getByRole('button',{name:'Open riser schedule'}).click();
  await expect(page.getByRole('heading',{name:'Riser schedule'})).toBeVisible();
  await page.goto('/projects');
  await page.getByRole('link', { name: /Assigned project/ }).click();
  await expect(page.getByRole('heading', { name: 'Assigned project' })).toBeVisible();
  const sections=page.getByRole('navigation',{name:'Project sections'});
  await expect(sections.getByRole('link',{name:'Auto drafting'})).toBeVisible();
  for(const name of ['Plan Sets','Floors','Export','Overview']){
    await sections.getByRole('link',{name,exact:true}).click();
    await expect(sections.locator('[aria-current=page]')).toHaveText(name);
    expect(await page.locator('body').evaluate(el=>el.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  }
  await page.goto(`/projects/${privateProject}`);
  await expect(page.getByRole('alert')).toContainText('Project was not found');
  if (phone) await page.getByRole('button', { name: 'Open workspace menu' }).click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
});

