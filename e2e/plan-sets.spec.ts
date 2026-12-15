import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { openDatabase } from '../apps/api/src/db.ts';
import { hashPassword } from '../apps/api/src/password.ts';
import { projectMembers, projects, users } from '../apps/api/src/schema.ts';

test('uploads a 50-page plan, reviews evidence and creates a drafting floor', async ({ page }) => {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('Run browser tests against the migrated test database');
  const { db, pool } = openDatabase(url);
  const id = randomUUID();
  const actor = randomUUID();
  const email = `plan-drafter-${actor}@example.invalid`;
  const password = 'Fixture plan reviewer passphrase';
  try {
    await db.insert(users).values({ id: actor, email, name: 'Plan Drafter', role: 'drafter', passwordHash: await hashPassword(password) });
    await db.insert(projects).values({ id, code: id, name: 'Plan review fixture' });
    await db.insert(projectMembers).values({ projectId: id, userId: actor });
  } finally {
    await pool.end();
  }

  const pdf = await PDFDocument.create();
  for (let i = 0; i < 50; i++) {
    const sheet = pdf.addPage([612, 792]);
    sheet.drawText(`SHEET NO: A-${101 + i}`, { x: 420, y: 80, size: 9 });
    if (i === 0) {
      sheet.drawLine({ start: { x: 50, y: 700 }, end: { x: 150, y: 700 }, thickness: 1 });
      sheet.drawText('TITLE: FIRST FLOOR PLAN', { x: 420, y: 48, size: 9 });
      sheet.drawText('SCALE: 1:100', { x: 420, y: 110, size: 9 });
    }
  }

  await page.goto('/sign-in');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByRole('link', { name: /Plan review fixture/ }).click();
  await page.getByRole('link', { name: 'Plan Sets' }).click();
  await page.getByLabel('Choose PDFs').setInputFiles({
    name: 'Fixture architectural.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()),
  });
  const sheetList = page.getByRole('navigation', { name: 'Sheet index' });
  await expect.poll(async () => {
    const retry = page.getByRole('button', { name: 'Try again', exact: true });
    if (await retry.isVisible()) await retry.click();
    return sheetList.getByRole('listitem').count();
  }, { timeout: 18_000 }).toBe(50);
  await expect(sheetList.getByRole('button', { name: /A-150/ })).toHaveCount(1);
  await expect(page.getByLabel('Title', { exact: true })).toHaveValue('FIRST FLOOR PLAN');
  await page.getByRole('button', { name: 'Read from plan', exact: true }).first().click();
  await expect(page.getByText('Page 1 · SHEET NO: A-101', { exact: true })).toBeVisible();
  await expect(page.getByRole('img', { name: 'Drawing on page 1' })).toBeVisible();
  await expect.poll(() => page.getByRole('img', { name: 'Drawing on page 1' }).evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  await page.getByLabel('Create a drafting floor from this sheet').check();
  await page.getByLabel('Floor name').fill('First floor');
  await page.getByRole('button', { name: 'Save sheet', exact: true }).click();
  await expect(page.getByText('Sheet review saved and linked to a drafting floor.')).toBeVisible();
  expect(await page.locator('body').evaluate((body) => body.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  await page.getByRole('link', { name: 'Project overview' }).click();
  await expect(page.getByRole('cell', { name: 'First floor', exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Set up First floor' }).click();
  await page.getByRole('button', { name: 'Continue to floor details' }).click();
  await page.getByRole('button', { name: 'Show evidence' }).first().click();
  await expect(page.getByText('Page 1 · SCALE: 1:100', { exact: true })).toBeVisible();
  await page.getByLabel('Floor name decision').selectOption('corrected');
  await page.getByLabel('Corrected floor name').fill('Level 1');
  await page.getByLabel('Printed scale decision').selectOption('confirmed');
  await page.getByLabel('Sheet number decision').selectOption('confirmed');
  await page.getByLabel('Discipline decision').selectOption('unknown');
  await page.getByLabel('Elevation and datum decision').selectOption('unknown');
  await page.getByRole('button', { name: 'Confirm floor details' }).click();
  await expect(page.getByRole('heading', { name: 'Calibration' })).toBeVisible();
  await expect(page.getByLabel('Snap to PDF lines')).toBeEnabled();
  await expect(page.getByLabel('Printed scale', { exact: true })).toHaveValue('1:100');
  await page.getByLabel('Plan point A X').fill('0');
  await page.getByLabel('Plan point A Y').fill('0');
  await page.getByLabel('Plan point C X').fill('72');
  await page.getByLabel('Plan point C Y').fill('36');
  await page.getByLabel('C expected world position X').fill('2540.51');
  await page.getByLabel('C expected world position Y').fill('-1270');
  await expect(page.getByText(/Check failed/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Apply verified calibration' })).toBeDisabled();
  await page.getByLabel('C expected world position X').fill('2540.50');
  await expect(page.getByText(/Check passed/)).toBeVisible();
  await page.getByRole('button', { name: 'Apply verified calibration' }).click();
  await expect(page.getByText('Confirmed for this sheet', { exact: true })).toBeVisible();
  expect(await page.locator('body').evaluate((body) => body.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  await page.getByRole('button', { name: '1. Sheet' }).click();
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Unlink sheet' }).click();
  await expect(page.getByRole('button', { name: '3. Calibration' })).toBeDisabled();
});
