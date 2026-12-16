import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { openDatabase } from '../apps/api/src/db.ts';
import { hashPassword } from '../apps/api/src/password.ts';
import { floors, projectMembers, projects, users } from '../apps/api/src/schema.ts';

test('autosaves and reopens a QA drawing with the numbered revision unchanged', async ({ browser, page }) => {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('Run browser tests against the migrated test database');
  const { db, pool } = openDatabase(url);
  const projectId = randomUUID();
  const floorId = randomUUID();
  const drafter = randomUUID();
  const teammate = randomUUID();
  const email = `qa-autosave-${drafter}@example.invalid`;
  const teammateEmail = `qa-autosave-${teammate}@example.invalid`;
  const password = 'QA working draft passphrase';
  try {
    const passwordHash = await hashPassword(password);
    await db.insert(users).values([
      { id: drafter, email, name: 'QA Drafter', role: 'drafter', passwordHash },
      { id: teammate, email: teammateEmail, name: 'QA Teammate', role: 'drafter', passwordHash },
    ]);
    await db.insert(projects).values({ id: projectId, code: projectId, name: 'QA drawing package' });
    await db.insert(floors).values({ id: floorId, projectId, name: 'QA Plumbing floor' });
    await db.insert(projectMembers).values([{ projectId, userId: drafter }, { projectId, userId: teammate }]);
  } finally {
    await pool.end();
  }

  const projectPath = `/projects/${projectId}`;
  const floorPath = `${projectPath}/floors/${floorId}`;
  const app = async (target: typeof page, actor: string) => {
    await target.goto('/sign-in');
    await target.getByLabel('Email').fill(actor);
    await target.getByLabel('Password', { exact: true }).fill(password);
    await target.getByRole('button', { name: 'Sign in', exact: true }).click();
    await target.getByRole('link', { name: /QA drawing package/ }).click();
    await target.getByRole('link', { name: 'Open drawing for QA Plumbing floor' }).click();
  };

  await app(page, email);
  const picker = page.getByRole('combobox', { name: 'Drawing tool', exact: true });
  const note = page.getByRole('button', { name: 'Note', exact: true });
  await expect(picker.or(note)).toBeVisible();
  if (await picker.isVisible()) await picker.selectOption({ label: 'Note' });
  else await note.click();
  await page.getByText('Enter coordinates').click();
  await page.getByLabel('Place X (mm)').fill('125');
  await page.getByLabel('Place Y (mm)').fill('250');
  await page.getByRole('button', { name: 'Place point' }).click();
  await page.getByLabel('Label', { exact: true }).fill('QA autosave recovery');
  await page.getByRole('button', { name: 'Apply properties' }).click();
  await expect(page.getByRole('status')).toHaveText('Draft autosaved');

  const reopened = await browser.newContext({ baseURL: new URL(page.url()).origin, viewport: page.viewportSize()!, storageState: { cookies: await page.context().cookies(), origins: [] } });
  const other = await browser.newContext({ baseURL: new URL(page.url()).origin, viewport: page.viewportSize()! });
  try {
    const recovery = await reopened.newPage();
    await recovery.goto(projectPath);
    await recovery.getByRole('link', { name: 'Open drawing for QA Plumbing floor' }).click();
    await expect(recovery.getByRole('status')).toHaveText('Autosaved drawing reopened');
    await expect(recovery.getByLabel('Drawing object')).toContainText('QA autosave recovery');

    const peer = await other.newPage();
    await app(peer, teammateEmail);
    await expect(peer.getByLabel('Drawing object')).not.toContainText('QA autosave recovery');
    const persisted = await (await recovery.request.get(`/api${floorPath}/drawing`)).json();
    expect(persisted.revision).toBeNull();
    const competing = await page.request.post(`/api${floorPath}/drawing/package`, {
      headers: { 'X-WPR-Request': '1' },
      data: {
        requestId: randomUUID(), expectedVersion: null,
        drawing: { baseRevision: 0, mappingVersion: 0, setupCalibrationId: null, edits: [], redo: [] },
      },
    });
    expect(competing.status()).toBe(409);

    await recovery.getByRole('button', { name: /^Save revision/ }).click();
    await expect(recovery.getByRole('status')).toHaveText('Revision 1 saved.');
    await recovery.reload();
    await expect(recovery.getByLabel('Drawing object')).toContainText('QA autosave recovery');
    await expect(recovery.getByRole('button', { name: 'Save revision', exact: true })).toBeDisabled();
    const published = await (await recovery.request.get(`/api${floorPath}/drawing`)).json();
    expect(published.revision.number).toBe(1);
    expect(published.workingPackage).toBeNull();
  } finally {
    await reopened.close();
    await other.close();
  }
});
