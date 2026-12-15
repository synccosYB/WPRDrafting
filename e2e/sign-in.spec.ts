import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { openDatabase } from '../apps/api/src/db.ts';
import { hashPassword } from '../apps/api/src/password.ts';
import { projectMembers, projects, users } from '../apps/api/src/schema.ts';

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
    await db.insert(projectMembers).values({ projectId: assignedProject, userId: actor });
  } finally {
    await pool.end();
  }

  await page.goto('/sign-in');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Projects' })).toBeVisible();
  await expect(page.getByRole('link', { name: /Private project/ })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Settings' })).toHaveCount(0);
  await page.getByRole('link', { name: /Assigned project/ }).click();
  await expect(page.getByRole('heading', { name: 'Assigned project' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Floors' })).toBeVisible();
  expect(await page.locator('body').evaluate((body) => body.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  await page.goto(`/projects/${privateProject}`);
  await expect(page.getByRole('alert')).toContainText('Project was not found');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
});
