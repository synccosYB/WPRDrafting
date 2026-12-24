import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { openDatabase } from '../apps/api/src/db.ts';
import { hashPassword } from '../apps/api/src/password.ts';
import { projectMembers, projects, users } from '../apps/api/src/schema.ts';
import type { CadSheet } from '../apps/api/src/plan-dwg.ts';
import { MM_PER_PDF_POINT, sheetToWorld } from '../src/domain/calibration.ts';
import type { Calibration } from '../src/domain/calibration.ts';

test('imports a QA DWG and matches its native dimensions at the authored scale', async ({ page }) => {
  const sourceFile = process.env.WPR_QA_DWG;
  const checkFile = process.env.WPR_QA_DWG_CHECK;
  test.skip(!sourceFile || !checkFile, 'Supply a local QA DWG and its independently measured expectations.');
  test.setTimeout(120_000);
  const url = process.env.DATABASE_URL;
  if (!url || !sourceFile || !checkFile) throw new Error('Use a migrated QA database and local CAD fixtures.');
  const check = JSON.parse(await readFile(checkFile, 'utf8')) as {
    sheetNumber: string; scale: number; dimensions: [id: string, lengthMm: number][];
  };

  const { db, pool } = openDatabase(url);
  const actor = randomUUID();
  const id = randomUUID();
  const email = `${actor}@example.invalid`;
  const password = 'CAD QA project passphrase';
  try {
    await db.insert(users).values({ id: actor, email, name: 'CAD QA Drafter', role: 'drafter', passwordHash: await hashPassword(password) });
    await db.insert(projects).values({ id, code: `QA-CAD-${id}`, name: 'CAD DWG import QA' });
    await db.insert(projectMembers).values({ projectId: id, userId: actor });
  } finally {
    await pool.end();
  }

  await page.goto('/sign-in');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByRole('link', { name: /CAD DWG import QA/ }).click();
  await page.getByRole('link', { name: 'Plans', exact: true }).click();
  await page.getByRole('button',{name:'Upload plans'}).click();
  await page.getByLabel('Choose DWGs').setInputFiles({
    name: 'QA drawing.dwg', mimeType: 'application/octet-stream', buffer: await readFile(sourceFile),
  });
  await page.getByRole('button',{name:'Inspect alignment'}).click({timeout:90000});
  await expect(page.getByText(`Main viewport 1:${check.scale}`, { exact: false })).toBeVisible({ timeout: 90_000 });
  await page.getByRole('button',{name:'Close alignment'}).click();
  if(page.viewportSize()!.width<=940)await page.getByRole('button',{name:'Sheets',exact:true}).click();
  await expect(page.getByRole('navigation', { name: 'Sheet index' }).getByText(check.sheetNumber, { exact: true })).toBeVisible();
  await expect(page.getByAltText('Source plan page 1')).toBeVisible();
  await expect.poll(() => page.getByAltText('Source plan page 1').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);

  const setId = new URL(page.url()).searchParams.get('set');
  const sheetsUrl = `/api/projects/${id}/plan-sets/${setId}/sheets`;
  const result = await (await page.request.get(sheetsUrl)).json() as {
    cadSheets: CadSheet[];
    sheets: { sheetNumber: string; title: string; floorRange: string; reviewVersion: number }[];
  };
  const cad = result.cadSheets[0]!;
  expect(cad.scale).toBe(check.scale);
  const post = async (path: string, data: object) => {
    const response = await page.request.post(path, { headers: { 'X-WPR-Request': '1' }, data: { requestId: randomUUID(), ...data } });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  };
  const sheet = result.sheets[0]!;
  expect(sheet.sheetNumber).toBe(check.sheetNumber);
  const { floorId } = await post(sheetsUrl + '/1', { reviewVersion: sheet.reviewVersion, sheetNumber: sheet.sheetNumber,
    title: sheet.title, floorRange: sheet.floorRange, purpose: 'floor_plan', createFloor: true, floorName: 'CAD first floor' });
  const floor = `/api/projects/${id}/floors/${floorId}`;
  const setup = await (await page.request.get(floor + '/details')).json();
  expect(setup.suggestions.scale.value).toBe(`1:${check.scale}`);
  const confirmed = { choice: 'confirmed' };
  await post(floor + '/details', { mappingVersion: 1, decisions: {
    floorName: { choice: 'corrected', value: 'CAD first floor' }, scale: confirmed, sheetNumber: confirmed,
    elevation: { choice: 'unknown' }, discipline: { choice: 'unknown' },
  } });

  const expected = check.dimensions;
  expect(expected.length).toBeGreaterThanOrEqual(3);
  const [anchorId, anchorLength] = expected[0]!;
  const first = cad.dimensions.find(({ id }) => id === anchorId);
  expect(first).toBeDefined();
  const { start, end } = first!;
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const projectedLength = Math.hypot(dx, dy);
  await post(floor + '/calibration', { mappingVersion: 1, calibration: {
    method: 'printed', scaleText: `1:${check.scale}`, sheetAnchor: start, worldAnchor: { x: 0, y: 0 }, rotationDegrees: 0, handedness: -1,
    check: { sheet: end, expected: { x: anchorLength * dx / projectedLength, y: -anchorLength * dy / projectedLength } },
  } });
  const draft = await (await page.request.get(floor + '/drawing')).json() as { calibration: Calibration };
  expect(draft.calibration.scale).toBeCloseTo(MM_PER_PDF_POINT * check.scale, 8);
  const lines = await (await page.request.get(floor + '/calibration-lines?mappingVersion=1')).json() as number[][];
  for (const [handle, length] of expected) {
    const dim = cad.dimensions.find(({ id }) => id === handle);
    expect(dim?.lengthMm).toBeCloseTo(length, 5);
    expect(lines).toContainEqual([dim!.start.x, dim!.start.y, dim!.end.x, dim!.end.y]);
    const a = sheetToWorld(dim!.start, draft.calibration);
    const b = sheetToWorld(dim!.end, draft.calibration);
    expect(Math.hypot(b.x - a.x, b.y - a.y)).toBeCloseTo(length, 2);
  }
});
