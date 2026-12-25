import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { eq } from 'drizzle-orm';
import { PDFDocument, PrintScaling } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { openDatabase } from '../apps/api/src/db.ts';
import { digest, hashPassword } from '../apps/api/src/password.ts';
import { floorRevisions, floors, projectMembers, projects, sessions, userPermissions, users } from '../apps/api/src/schema.ts';

import { readPlanLines } from '../apps/api/src/plan-pdf.ts';
import { MM_PER_PDF_POINT } from '../src/domain/calibration.ts';

async function pdfText(bytes: Buffer, number = 1) {
  const loading = getDocument({ data: new Uint8Array(bytes), disableFontFace: true });
  try {
    const page = await (await loading.promise).getPage(number);
    return (await page.getTextContent()).items.flatMap((item) => 'str' in item ? [item.str] : []).join(' ').replace(/\s+/g, ' ');
  } finally {
    await loading.destroy();
  }
}

test('uploads, calibrates, drafts, saves and preserves the drawing after recalibration', async ({ page }) => {
  test.setTimeout(180000); page.setDefaultTimeout(15000);
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('Run browser tests against the migrated test database');
  const { db, pool } = openDatabase(url);
  const id = randomUUID();
  const actor = randomUUID();
  const email = `plan-drafter-${actor}@example.invalid`;
  const password = 'Fixture plan reviewer passphrase';
  const archiveAdmin=randomUUID();
  const archiveAdminEmail='archive-admin-'+archiveAdmin+'@example.invalid';
  const archiveSession=randomUUID()+randomUUID();
  const reviewer = randomUUID();
  const reviewerEmail = `plan-reviewer-${reviewer}@example.invalid`;
  try {
    await db.insert(users).values({ id: actor, email, name: 'Plan Drafter', role: 'drafter', passwordHash: await hashPassword(password) });
    await db.insert(projects).values({ id, code: id, name: 'Plan review fixture' });
    await db.insert(users).values({id:archiveAdmin,email:archiveAdminEmail,name:'Archive QA Administrator',role:'admin',passwordHash:await hashPassword(password)});
    await db.insert(sessions).values({userId:archiveAdmin,tokenHash:digest(archiveSession),expiresAt:new Date(Date.now()+15*60*1000)});
    await db.insert(users).values({ id: reviewer, email: reviewerEmail, name: 'Independent Reviewer', role: 'drafter', passwordHash: await hashPassword(password) });
    await db.insert(projectMembers).values([{ projectId: id, userId: actor }, { projectId: id, userId: reviewer }]);
    await db.insert(userPermissions).values({ userId: reviewer, canReviewDrawings: true });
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
    } else if (i >= 1 && i <= 3) {
      const levels = ['ROOF', 'CELLAR', 'SECOND FLOOR'];
      sheet.drawText(`TITLE: ${levels[i - 1]} FLOOR PLAN`, { x: 420, y: 48, size: 9 });
      sheet.drawText(`LEVELS: ${levels[i - 1]}`, { x: 420, y: 30, size: 9 });
    } else if (i === 4) {
      sheet.drawText('TITLE: DOOR SCHEDULE', { x: 420, y: 48, size: 9 });
    }
  }

  await page.goto('/sign-in');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByRole('link', { name: /Plan review fixture/ }).click();
  // An empty project asks for the DWG. This one is drawn by hand from PDF plans.
  await expect(page.getByRole('heading',{level:1,name:/Drop in the architect’s DWG/})).toBeVisible();
  await page.getByText('More tools').click();
  await page.getByRole('link',{name:'Plan sheets'}).click();
  const openSheets=async()=>{
    if(page.viewportSize()!.width<=940){
      const sheetsButton=page.getByRole('button',{name:'Sheets',exact:true});
      await sheetsButton.waitFor();
      if(await sheetsButton.getAttribute('aria-expanded')!=='true')await sheetsButton.click();
    }
  };
  const editSheet=()=>page.getByRole('button',{name:/^(Check sheet|Edit)$/}).click();
  const openTab=(name:string)=>page.getByRole('navigation',{name:'Project steps'}).getByRole('link',{name:new RegExp('^'+name)}).click();
  const details=(name:string)=>page.getByRole('group',{name:'Details'}).getByRole('button',{name,exact:true}).click();
  const showsRevision=(number:number,target=page)=>expect(target.locator('.editor-title')).toContainText('Revision '+number);
  const showsFloor=async(name:string)=>{
    await expect(page.getByRole('heading',{level:1})).toContainText(name);
    if(page.viewportSize()!.width<=900)await expect(page.getByLabel('Current floor').locator('option:checked')).toHaveText(name);
    else await expect(page.getByRole('navigation',{name:'Floors'}).locator('[aria-current=page]')).toHaveText(name);
  };
  await page.getByRole('button',{name:'Upload plans'}).click();
  await expect(page.getByLabel('Choose PDFs')).toHaveAccessibleDescription(`Uploading to Plan review fixture (${id})`);
  await page.getByLabel('Choose PDFs').setInputFiles({
    name: 'Fixture architectural.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()),
  });
  await expect(page.getByRole('dialog',{name:'Upload plans'})).toBeHidden({timeout:18000});
  await openSheets();
  const sheetList = page.getByRole('navigation', { name: 'Sheet index' });
  await expect.poll(async () => {
    const retry = page.getByRole('button', { name: 'Try again', exact: true });
    if (await retry.isVisible()) await retry.click();
    return sheetList.getByRole('listitem').count();
  }, { timeout: 18_000 }).toBe(50);
  await expect(sheetList.getByRole('button', { name: /A-150/ })).toHaveCount(1);
  const floorGroup = sheetList.getByRole('region', { name: 'Floor plans', exact: true });
  await expect(floorGroup.getByRole('button')).toHaveText([/A-103/, /A-101/, /A-104/, /A-102/]);
  await expect(sheetList.getByRole('region', { name: 'Schedules', exact: true }).getByRole('button', { name: /^A-105 / })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Plan set', exact: true }).locator('optgroup')).toHaveAttribute('label', 'Multi-purpose plan sets');
  await floorGroup.getByRole('button', { name: /^A-103 / }).click();
  await expect(page.getByRole('heading', { name: 'Page 3', exact: true })).toBeVisible();
  await openSheets();
  const selectAll = sheetList.getByRole('checkbox', { name: 'Select all editable sheets', exact: true });
  const firstSheet = sheetList.getByRole('checkbox', { name: 'Use page 1 (A-101) for drafting', exact: true });
  const secondSheet = sheetList.getByRole('checkbox', { name: 'Use page 2 (A-102) for drafting', exact: true });
  const saveSelection = sheetList.getByRole('button', { name: 'Save drafting selection', exact: true });
  await selectAll.uncheck();
  await firstSheet.check();
  await sheetList.getByRole('checkbox', { name: 'Use page 3 (A-103) for drafting', exact: true }).check();
  await expect(sheetList.getByText('2 of 50 for drafting', { exact: true })).toBeVisible();
  await saveSelection.click();
  await expect(page.getByRole('status').filter({ hasText: 'Drafting sheets saved.' })).toBeVisible();
  await expect(saveSelection).toBeDisabled();
  await page.reload();
  await openSheets();
  await expect(sheetList.getByRole('listitem')).toHaveCount(50);
  await expect(secondSheet).not.toBeChecked();
  await expect(firstSheet).toBeChecked();
  await secondSheet.check();
  await saveSelection.click();
  await page.getByRole('status').filter({ hasText: 'Drafting sheets saved.' }).waitFor();
  await expect(sheetList.getByText('3 of 50 for drafting', { exact: true })).toBeVisible();
  await sheetList.getByRole('button', { name: /^A-101 / }).click();
  await editSheet();
  await expect(page.getByLabel('Title', { exact: true })).toHaveValue('FIRST FLOOR PLAN');
  await page.getByRole('button', { name: 'Read from plan', exact: true }).first().click();
  await expect(page.getByText('Page 1 · SHEET NO: A-101', { exact: true })).toBeVisible();
  await expect(page.getByRole('img', { name: 'Drawing on page 1' })).toBeVisible();
  await expect.poll(() => page.getByRole('img', { name: 'Drawing on page 1' }).evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  const openLinkedDrawing = page.getByRole('link', { name: 'Open drawing', exact: true });
  const linkedFloorSetup = page.getByRole('link', { name: 'Floor setup', exact: true });
  await expect(openLinkedDrawing).toHaveCount(0);
  await expect(linkedFloorSetup).toHaveCount(0);
  const attempts: string[] = [];
  await page.route('**/sheets/1', async route => {
    attempts.push(route.request().postData()!);
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    if (attempts.length === 1) return route.fulfill({status:502,body:'gateway'});
    return route.fulfill({response});
  });
  await page.getByRole('combobox',{name:'Drafting floors',exact:true}).selectOption('manual');
  await page.getByLabel('Floor name').fill('First floor');
  await page.getByRole('button', { name: 'Save sheet', exact: true }).click();
  await expect(page.getByText('Sheet review saved and linked to a drafting floor.')).toBeVisible();
  await page.unroute('**/sheets/1');
  expect(attempts).toHaveLength(2);
  expect(attempts[0]).toEqual(attempts[1]);
  const viewFloors=async()=>{
    const drawer=page.getByRole('button',{name:'Close sheets',exact:true});
    if(await drawer.isVisible())await drawer.click();
    await openTab('Check floors');
  };
  await viewFloors();
  await page.getByRole('link',{name:'Draw First floor by hand'}).click();
  await showsFloor('First floor');
  await expect(page.getByRole('img', { name: 'Drawing canvas' })).toBeVisible();
  await expect(page).toHaveURL(/\/floors\/[^/]+\/draft$/);
  const linkedDrawingUrl = page.url();
  await page.goBack();
  await page.goBack();
  await openSheets();
  expect(await page.locator('body').evaluate((body) => body.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  await expect(firstSheet).toBeDisabled();
  await viewFloors();
  await page.getByRole('link',{name:/^Set up First floor/}).click();
  await expect(page).toHaveURL(linkedDrawingUrl.replace(/\/draft$/, '/setup?step=2'));
  await page.getByRole('button', { name: '1. Sheet' }).click();
  await expect(page.getByRole('button', { name: 'Unlink sheet', exact: true })).toBeVisible();
  await expect(page.locator('.steps [aria-current=step]')).toContainText('Sheet');
  await expect(page.locator('.viewer .plot img')).toBeVisible();
  await expect(page.getByText('2 steps left before you can draw.')).toBeVisible();
  await page.getByRole('button', { name: 'Continue to floor details' }).click();
  const inspectField=async (name:string)=>{
    await page.locator('.decision').filter({hasText:name}).click();
  };
  const applyField=async()=>{
    await page.getByRole('button',{name:'Apply decision'}).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  };
  await inspectField('Floor name');
  await page.getByLabel('Floor name decision').selectOption('corrected');
  await page.getByLabel('Corrected floor name').fill('Level 1');
  await applyField();
  await inspectField('Printed scale');
  await page.getByRole('button', { name: 'Show evidence' }).click();
  await expect(page.getByText('Page 1 · SCALE: 1:100', { exact: true })).toBeVisible();
  await page.getByLabel('Printed scale decision').selectOption('confirmed');
  await applyField();
  for(const label of ['Sheet number','Discipline','Elevation and datum']){
    await inspectField(label);
    await page.getByLabel(label+' decision').selectOption(label==='Sheet number'?'confirmed':'unknown');
    await applyField();
  }
  await page.getByRole('button', { name: 'Confirm floor details' }).click();
  const confirmed = page.getByText(/^Scale confirmed\. The check point is \d\.\d{3} mm off\.$/);
  await expect(page.locator('.steps [aria-current=step]')).toContainText('Calibration');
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
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(confirmed).toBeVisible();
  await expect(page.getByText('This floor is ready to draw.')).toBeVisible();
  expect(await page.locator('body').evaluate((body) => body.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  await page.getByRole('link', { name: 'Open drawing' }).click();
  await showsFloor('Level 1');
  await expect(page.getByText('New scale, not saved yet', { exact: true })).toBeVisible();
  const draftUrl = new URL(page.url());
  const revisionUrl = '/api' + draftUrl.pathname.replace(/\/draft$/, '/revisions/');
  const save = page.getByRole('button', { name: /^Save revision/ });
  const canvas = page.getByRole('img', { name: 'Drawing canvas' });
  await expect(canvas).toBeVisible();
  await expect(page.locator('.canvas-dock .drawing-zoom')).toBeVisible();
  await expect(page.getByRole('group',{name:'Details'}).getByRole('button',{name:'Layers'})).toBeVisible();
  expect(await page.locator('.editor-bar').evaluate(el=>el.scrollWidth-el.clientWidth)).toBe(0);
  expect(await page.evaluate(()=>document.documentElement.scrollHeight-innerHeight)).toBeLessThanOrEqual(0);
  const tools = page.getByRole('group', { name: 'Drawing tools' });
  expect(await tools.evaluate((bar) => bar.scrollWidth - bar.clientWidth)).toBe(0);
  async function chooseTool(label: string) {
    await tools.getByRole('button', { name: label, exact: true }).click();
  }
  if (page.viewportSize()!.width < 760) {
    expect(await tools.evaluate((bar) => bar.clientHeight)).toBeLessThanOrEqual(66);
    expect((await canvas.boundingBox())!.height).toBeGreaterThanOrEqual(260);
  }
  await expect.poll(() => canvas.evaluate((element: HTMLCanvasElement) =>
    element.getContext('2d')?.getImageData(Math.floor(element.width / 2), Math.floor(element.height / 2), 1, 1).data[3] ?? 0
  )).toBeGreaterThan(0);
  await canvas.scrollIntoViewIfNeeded();
  const bounds = (await canvas.boundingBox())!;
  const pivot = { x: Math.round(bounds.x + 100), y: Math.round(bounds.y + 100) };
  await page.mouse.move(pivot.x, pivot.y);
  const cursorReadout = page.locator('.drawing-status span').first();
  await expect(cursorReadout).toContainText('X ');
  const beforeZoom = await cursorReadout.textContent();
  await canvas.dispatchEvent('wheel', { clientX: pivot.x, clientY: pivot.y, deltaY: -120, cancelable: true });
  await page.mouse.move(pivot.x + 10, pivot.y + 10);
  await page.mouse.move(pivot.x, pivot.y);
  await expect(cursorReadout).toHaveText(beforeZoom!);
  await page.getByRole('button', { name: 'Fit drawing' }).click();
  await page.getByRole('button',{name:'Checklist',exact:true}).click();
  const drawingReview=page.getByRole('dialog',{name:'Before you send it for review'});
  await expect(drawingReview).toContainText('Any deviation over 2 mm blocks sign-off');
  await drawingReview.getByRole('button',{name:'Close'}).click();
  await chooseTool('Measure');
  await canvas.click({position:{x:45,y:55}});
  await canvas.click({position:{x:85,y:55}});
  await expect(page.locator('.drawing-status')).toContainText('reference only');
  await chooseTool('Pipe');
  await page.getByText('Enter coordinates').click();
  async function place(x: number, y: number) {
    await page.getByLabel('Place X (mm)').fill(String(x));
    await page.getByLabel('Place Y (mm)').fill(String(y));
    await page.getByRole('button', { name: 'Place point' }).click();
  }
  await place(1200.12, -3200.25);
  await expect(page.locator('.drawing-placement')).toContainText('Tap the second endpoint');
  await expect(page.getByLabel('Drawing object')).toHaveCount(0);
  await expect(save).toBeDisabled();
  await place(2200.22, -3200.25);
  await page.getByRole('button',{name:'Finish run',exact:true}).click();
  expect(await page.locator('.drawing-inspector-body').evaluate((panel) => ({
    overflow: getComputedStyle(panel).overflowY, clipped: panel.scrollHeight > panel.clientHeight,
  }))).toEqual({ overflow: 'visible', clipped: false });
  await page.getByLabel('Move X (mm)').fill('20.01');
  await page.getByRole('button', { name: 'Move by distance' }).click();
  await page.getByText('World coordinates', { exact: true }).click();
  await expect(page.getByText('X 1220.13 · Y -3200.25 mm')).toBeVisible();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await page.getByText('World coordinates', { exact: true }).click();
  await expect(page.getByText('X 1200.12 · Y -3200.25 mm')).toBeVisible();
  await page.getByRole('button', { name: 'Redo', exact: true }).click();

  await chooseTool('Duct');
  await page.getByText('Enter coordinates').click();
  await place(4000, -5000);
  await place(4200, -5000);
  const selectedObject = page.getByLabel('Drawing object').locator('option:checked');
  await expect(selectedObject).toHaveText('Duct 2');
  for (const tool of ['Fixture', 'Sprinkler head', 'Note']) {
    await chooseTool(tool);
    await expect(page.locator('.drawing-placement')).toContainText('Tap the plan');
    await canvas.click({ position: { x: 100, y: 100 } });
    await expect(selectedObject).toContainText(tool);
  }
  await page.getByLabel('Label', { exact: true }).fill('QA note');
  await page.getByRole('button', { name: 'Apply properties' }).click();
  await page.getByRole('button', { name: 'Delete object' }).click();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();

  await details('Layers');
  await page.getByRole('slider', { name: 'Underlay opacity' }).fill('50');
  await page.getByRole('slider', { name: 'Underlay opacity' }).dispatchEvent('pointerup');
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await page.getByRole('button', { name: 'Fit drawing' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Draft kept' })).toBeVisible();
  expect((await page.request.get(revisionUrl + '1')).status()).toBe(404);
  await page.getByRole('link', { name: 'Back to Plan review fixture' }).click();
  await page.getByRole('link', { name: /^Draw .* by hand$/ }).and(page.locator(`a[href="${draftUrl.pathname}"]`)).click();
  await expect(page.getByRole('status').filter({ hasText: 'Draft reopened' })).toBeVisible();
  await expect(page.getByLabel('Drawing object').locator('option')).toHaveCount(6);
  await expect(page.getByLabel('Drawing object').locator('option').filter({ hasText: 'QA note' })).toHaveCount(1);
  await details('Layers');
  await expect(page.getByRole('slider', { name: 'Underlay opacity' })).toHaveValue('50');
  await save.click();
  await expect(page.getByRole('status').filter({ hasText: 'Revision 1 saved.' })).toHaveCount(1);
  const first = await (await page.request.get(revisionUrl + '1')).json();
  expect(first.objects.map((object: { kind: string }) => object.kind)).toEqual(['pipe', 'duct', 'fixture', 'head', 'note']);
  expect(first.objects[0].points).toEqual([{ x: 1220.13, y: -3200.25 }, { x: 2220.23, y: -3200.25 }]);
  expect(first.underlay).toEqual({ visible: true, opacity: 0.5 });
  expect(first.objects[4].label).toBe('QA note');
  expect(first.transform.status).toBe('confirmed');
  await page.reload();
  await showsRevision(1);
  await expect(page.getByText('Draft reopened')).toHaveCount(0);
  await expect(page.getByLabel('Drawing object').locator('option')).toHaveCount(6);
  if (page.viewportSize()!.width > 1100) {
    expect(await page.evaluate(() => document.scrollingElement!.scrollHeight - innerHeight)).toBeLessThanOrEqual(1);
  }
  expect(await page.locator('body').evaluate((body) => body.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);

  await page.getByRole('link', { name: 'Floor setup', exact: true }).click();
  await page.getByRole('button', { name: '3. Calibration' }).click();
  await page.getByLabel('A drawing origin X').fill('100');
  await page.getByLabel('C expected world position X').fill('2640.50');
  const recalibration = page.waitForResponse((response) => response.url().endsWith('/calibration') && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Apply verified calibration' }).click();
  expect((await recalibration).status()).toBe(200);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(confirmed).toBeVisible();
  await expect(page.getByText('This floor is ready to draw.')).toBeVisible();
  await page.getByRole('link', { name: 'Open drawing' }).click();
  await expect(page.getByText('New scale, not saved yet', { exact: true })).toBeVisible();
  await save.click();
  await showsRevision(2);
  const second = await (await page.request.get(revisionUrl + '2')).json();
  expect(second.objects).toEqual(first.objects);
  expect(second.transform.origin.x).toBe(100);

  const competitor = await page.context().newPage();
  await competitor.goto(draftUrl.pathname);
  await showsRevision(2, competitor);
  await details('Layers');
  await page.getByRole('slider', { name: 'Underlay opacity' }).fill('65');
  await page.getByRole('slider', { name: 'Underlay opacity' }).dispatchEvent('pointerup');
  await expect(page.getByRole('status').filter({ hasText: 'Draft kept' })).toBeVisible();
  await competitor.getByRole('group',{name:'Details'}).getByRole('button', { name: 'Layers', exact: true }).click();
  await competitor.getByRole('slider', { name: 'Underlay opacity' }).fill('80');
  await competitor.getByRole('slider', { name: 'Underlay opacity' }).dispatchEvent('pointerup');
  await expect(competitor.getByRole('alert').filter({ hasText: 'Your draft could not be kept' }))
    .toContainText('This drawing package changed in another window.');
  await save.click();
  await showsRevision(3);
  await competitor.getByRole('button', { name: /^Save revision/ }).click();
  await expect(competitor.getByRole('alert').filter({ hasText: 'This floor was saved as revision 3' })).toBeVisible();
  await expect(competitor.getByRole('slider', { name: 'Underlay opacity' })).toHaveValue('80');
  await expect(competitor.getByRole('button', { name: /^Save revision/ })).toBeEnabled();
  await expect(competitor.getByRole('status').filter({ hasText: '1 change' })).toBeVisible();
  await competitor.close();

  await details('AI');
  await page.getByRole('button', { name: 'Find fixtures', exact: true }).click();
  await page.getByText('Advanced · custom prompts and reference sheets').click();
  const referenceMode = page.getByRole('combobox', { name: 'Reference pages', exact: true });
  await expect(referenceMode).toHaveValue('recommended');
  await referenceMode.selectOption('all');
  const agentChoice=page.getByRole('combobox',{name:'Choose SyncCOS Agent'});
  await expect(agentChoice).toHaveValue('automatic');
  await agentChoice.selectOption('plan-analyst');
  await expect(page.getByRole('button',{name:'Analyze plan evidence'})).toBeVisible();
  await agentChoice.selectOption('automatic');
  const detection = page.getByRole('button', { name: 'Run custom analysis', exact: true });
  await expect(page.getByText(/Your charge appears in AI Usage/)).toBeVisible();
  await expect(page.getByText(/model usage cost plus|30% markup/i)).toHaveCount(0);
  await page.getByRole('button',{name:'Auto-Detect Fixtures',exact:true}).click();
  await expect(page.getByRole('region',{name:'Detection results'})).toContainText('1 AI',{timeout:20000});
  await expect(page.getByText('Location check required',{exact:false})).toBeVisible();
  await page.getByText('Enter measured coordinates manually').first().click();
  await expect(page.getByLabel('Check X (mm)',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Apply as pending edits'})).toBeDisabled();
  await expect(page.getByText('Analysis ready to review', { exact: true })).toBeVisible({ timeout: 12000 });
  await expect(page.getByText('Type unclear', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Show plan evidence', exact: true }).click();
  await expect(page.getByRole('img', { name: 'Plan crop for Sink', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Discard analysis', exact: true }).click();
  await expect(page.getByText('Discarded', { exact: true })).toBeVisible();
  expect((await page.request.get(revisionUrl + '4')).status()).toBe(404);

  await detection.click();
  await expect(page.getByText('Analysis ready to review', { exact: true })).toBeVisible({ timeout: 12000 });
  const apply = page.getByRole('button', { name: 'Apply as pending edits', exact: true });
  await page.getByLabel('Fixture 1 decision').selectOption({ label: 'Change to Floor drain' });
  await page.getByLabel('Review note').fill('Drafter checked the original plan.');
  await expect(apply).toBeDisabled();
  await page.getByRole('button', { name: 'Save review draft' }).click();
  await expect(page.getByText(/Review draft saved/)).toBeVisible();
  await page.reload();
  await details('AI');
  await page.getByRole('button', { name: 'Find fixtures', exact: true }).click();
  await expect(page.getByLabel('Fixture 1 decision')).toHaveValue('Floor drain');
  await expect(page.getByLabel('Review note')).toHaveValue('Drafter checked the original plan.');
  await expect(apply).toBeDisabled();
  expect((await page.request.get(revisionUrl + '4')).status()).toBe(404);
  await page.getByLabel('Resolve question 1').fill('Room confirmed as Bath.');
  await page.getByLabel('Resolve question 2').fill('Plan tag confirms drain.');
  await expect(page.getByText('Answers saved',{exact:true})).toBeVisible();
  await apply.click();
  await expect(page.getByText('Fixtures are staged as pending edits. Save the revision when you’re ready.')).toBeVisible();
  expect((await page.request.get(revisionUrl + '4')).status()).toBe(404);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(save).toBeDisabled();
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await save.click();
  await showsRevision(4);
  const withFixtures = await (await page.request.get(revisionUrl + '4')).json();
  expect(withFixtures.objects.at(-1)).toMatchObject({ kind: 'fixture', label: 'Floor drain' });
  await expect(page.getByText('Saved with drawing', { exact: true })).toBeVisible();

  await details('AI');
  await page.getByRole('button', { name: 'Sanitary routing', exact: true }).click();
  const routing = page.getByRole('region', { name: 'Sanitary routing', exact: true });
  await routing.getByText('Enter riser coordinates', { exact: true }).click();
  const riser = { x: 2800, y: -2100 };
  await routing.getByLabel('Riser X (mm)').fill(String(riser.x));
  await routing.getByLabel('Riser Y (mm)').fill(String(riser.y));
  await routing.getByRole('button', { name: 'Set riser' }).click();
  const propose = routing.getByRole('button', { name: 'Propose routes' });
  await expect(propose).toBeDisabled();
  await routing.getByRole('checkbox', { name: 'Floor drain' }).check();
  await propose.click();
  await expect(routing.getByText(/Verify the riser connection/)).toBeVisible();
  await expect(save).toBeDisabled();
  await routing.getByRole('button', { name: 'Discard route', exact: true }).click();
  await expect(save).toBeDisabled();
  await propose.click();
  const applyRoutes = routing.getByRole('button', { name: 'Apply reviewed routes' });
  await expect(applyRoutes).toBeDisabled();
  await routing.getByRole('button', { name: 'Y first' }).click();
  const bendX = routing.getByLabel('Bend 1 X (mm)');
  await bendX.fill('1000000');
  await expect(routing.getByRole('alert')).toContainText('within the calibrated sheet');
  await expect(applyRoutes).toBeDisabled();
  await bendX.fill('2400');
  await routing.getByRole('checkbox', { name: 'Reviewed as preliminary' }).check();
  await applyRoutes.click();
  await expect(routing.getByRole('status')).toContainText('pending edits');
  await expect(save).toHaveText('Save revision 5');
  await expect(page.getByRole('status').filter({ hasText: /\b1 change$/ })).toBeVisible();
  await save.click();
  await showsRevision(5);
  const routed = await (await page.request.get(revisionUrl + '5')).json();
  expect(routed.objects.at(-1)).toMatchObject({
    kind: 'pipe', discipline: 'Plumbing', label: 'PRELIMINARY sanitary',
    points: [withFixtures.objects.at(-1).points[0], { x: 2400, y: riser.y }, riser],
  });
  expect(routed.objects.slice(0, -1)).toEqual(withFixtures.objects);
  await page.reload();
  await showsRevision(5);

  await page.getByRole('link', { name: 'Floor setup', exact: true }).click();
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Unlink sheet' }).click();
  await expect(page.getByRole('button', { name: '3. Calibration' })).toBeDisabled();

  await page.getByRole('link', { name: 'Open drawing', exact: true }).click();
  await page.getByRole('link', { name: 'Revisions', exact: true }).click();
  await page.getByRole('button', { name: 'Revision 1', exact: true }).click();
  await expect(page.getByRole('heading', { name: /, revision 1$/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Save revision/ })).toHaveCount(0);
  await expect(page.getByRole('img', { name: 'Drawing canvas' })).toBeVisible();
  await page.getByRole('button', { name: 'Compare with latest' }).click();
  await expect(page.getByText('Revision 1 → 5', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Material takeoff' }).click();
  await expect(page.getByText('1,000.10', { exact: true })).toBeVisible();
  await expect(page.getByText('QA note', { exact: true })).toHaveCount(0);
  const csvPath = await page.getByRole('link', { name: 'Download CSV' }).getAttribute('href');
  const csv = await page.request.get(csvPath!);
  expect(csv.ok()).toBeTruthy();
  expect(await csv.text()).toContain('1000.10');
  const pdfPath = await page.getByRole('link', { name: 'Download PDF' }).getAttribute('href');
  const pdfDownload = await page.request.get(pdfPath!);
  expect(pdfDownload.ok()).toBeTruthy();
  expect(pdfDownload.headers()['content-disposition']).toMatch(/_R1_NOT-APPROVED_\d{4}-\d{2}-\d{2}\.pdf/);
  const lines = await readPlanLines(await pdfDownload.body(), 1);
  const expectedPaperMm = 1000.10 / 100;
  expect(lines.some(([ax, ay, bx, by]) => Math.abs(Math.hypot(bx - ax, by - ay) * MM_PER_PDF_POINT - expectedPaperMm) < 0.01)).toBe(true);
  const routePdfPath = pdfPath!.replace('/1/pdf', '/5/pdf');
  const routePdf = await page.request.get(routePdfPath);
  expect(routePdf.ok()).toBeTruthy();
  const routeBytes = await routePdf.body();
  const routeDoc = await PDFDocument.load(routeBytes);
  expect(routeDoc.catalog.getOrCreateViewerPreferences().getPrintScaling()).toBe(PrintScaling.None);
  const title = await pdfText(routeBytes);
  expect(title).toContain('WPR DRAFTING');
  expect(title).toContain('Drafter: Plan Drafter');
  const date = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', month: '2-digit', day: '2-digit', year: 'numeric',
  }).format(new Date(routed.createdAt));
  expect(title).toContain(`Revision 5 | Date: ${date}`);
  expect(title).toContain('NOT APPROVED');
  expect(title).toContain('Print at Actual size (100%)');
  const routeLines = await readPlanLines(routeBytes, 1);
  const points: { x: number; y: number }[] = routed.objects.at(-1).points;
  const scale = routed.transform.scale as number;
  let sum = 0;
  for (let i = 1; i < points.length; i++) {
    const start = points[i - 1]!;
    const end = points[i]!;
    const length = Math.hypot(end.x - start.x, end.y - start.y);
    sum += length;
    expect(routeLines.some(([ax, ay, bx, by]) => Math.abs(Math.hypot(bx - ax, by - ay) - length / scale) < 0.001)).toBe(true);
  }
  const routeCsv = await page.request.get(csvPath!.replace('/1/takeoff.csv', '/5/takeoff.csv'));
  expect(routeCsv.ok()).toBeTruthy();
  expect(await routeCsv.text()).toContain(`"Plumbing","pipe","","","PRELIMINARY sanitary",1,"${sum.toFixed(2)}"`);

  expect(await page.locator('body').evaluate((body) => body.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);

  await page.getByRole('button', { name: 'Submit for review' }).click();
  await expect(page.getByRole('region', { name: 'Review status' })).toHaveText('In review');
  await expect(page.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0);
  const reviewerContext = await page.context().browser()!.newContext({
    baseURL: new URL(page.url()).origin, viewport: page.viewportSize()!,
  });
  try {
    const reviewPage = await reviewerContext.newPage();
    await reviewPage.goto('/sign-in');
    await reviewPage.getByLabel('Email').fill(reviewerEmail);
    await reviewPage.getByLabel('Password', { exact: true }).fill(password);
    await reviewPage.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(reviewPage.getByRole('heading', { name: 'Projects', exact: true })).toBeVisible();
    await reviewPage.goto('/reviews');
    await reviewPage.getByRole('link', { name: /Plan review fixture.*Revision 1/ }).click();
    await expect(reviewPage.getByRole('heading', { name: /, revision 1$/ })).toBeVisible();
    const approve = reviewPage.getByRole('button', { name: 'Approve', exact: true });
    await expect(approve).toBeDisabled();
    const outputPath = pdfPath!.replace('/pdf', '/output');
    const acceptancePath = pdfPath!.replace('/pdf', '/acceptance');
    const initial = await (await reviewPage.request.get(outputPath)).json();
    const headers = { 'x-wpr-request': '1' };
    const tryApproval = () => reviewPage.request.post(`/api/reviews/${initial.review.submissionId}/decision`, {
      headers, data: { requestId: randomUUID(), decision: 'approved' },
    });
    expect((await tryApproval()).status()).toBe(409);
    const duplicate = await reviewPage.request.post(acceptancePath, {
      headers, data: { requestId: randomUUID(), baseVersion: null, checks: [36, 108].map((x) => ({
        kind: 'point', reference: 'Duplicate expected position', sheet: { x, y: 72 }, expected: { x: 1270, y: -2540 },
      })) },
    });
    expect(duplicate.status()).toBe(422);
    expect((await duplicate.json()).message).toContain('distinct plan location and expected position');

    const acceptance = reviewPage.getByRole('region', { name: 'Plan acceptance' });
    await acceptance.getByRole('button', { name: 'Record checks' }).click();
    const points = [[36, 72, 1270, -2540], [108, 36, 3810, -1270], [144, 72, 5080, -2540]];
    for (const [index, [x, y, expectedX, expectedY]] of points.entries()) {
      await acceptance.getByRole('button', { name: 'Add checkpoint' }).click();
      const fields = acceptance.getByRole('group', { name: `Coordinate checkpoint ${index + 1}` });
      await fields.getByLabel('Evidence reference').fill(`Fixture control ${index + 1}`);
      await fields.getByLabel('Plan X (pt)').fill(String(x));
      await fields.getByLabel('Plan Y (pt)').fill(String(y));
      await fields.getByLabel('Expected X (mm)').fill(String(expectedX! + (index === 2 ? 2.01 : 0)));
      await fields.getByLabel('Expected Y (mm)').fill(String(expectedY));
    }
    const saveChecks = () => reviewPage.waitForResponse((response) =>
      response.url().endsWith('/acceptance') && response.request().method() === 'POST');
    const savedResponse = saveChecks();
    await acceptance.getByRole('button', { name: 'Save checks' }).click();
    const savedChecks = await savedResponse;
    expect(savedChecks.status(), await savedChecks.text()).toBe(200);
    await expect(acceptance.getByText('2.010', { exact: true })).toBeVisible();
    await expect(approve).toBeDisabled();
    const blocked = await tryApproval();
    expect(blocked.status()).toBe(409);
    expect((await blocked.json()).message).toContain('exceeds the 2 mm tolerance');

    const saved = await (await reviewPage.request.get(outputPath)).json();
    const stale = await reviewPage.request.post(acceptancePath, {
      headers, data: { requestId: randomUUID(), baseVersion: null, checks: [] },
    });
    expect(stale.status()).toBe(409);
    await acceptance.getByRole('button', { name: 'Edit checks' }).click();
    const last = acceptance.getByRole('group', { name: 'Coordinate checkpoint 3' });
    await last.getByLabel('Expected X (mm)').fill('5082');
    await acceptance.getByRole('button', { name: 'Save checks' }).click();
    await expect(acceptance.getByText('2.000', { exact: true })).toBeVisible();
    await expect(approve).toBeEnabled();
    await approve.click();
    await expect(reviewPage.getByRole('region', { name: 'Review status' })).toHaveText('Approved');
    const locked = await reviewPage.request.post(acceptancePath, {
      headers, data: { requestId: randomUUID(), baseVersion: saved.review.acceptance.version, checks: [] },
    });
    expect(locked.status()).toBe(409);
    expect((await locked.json()).message).toContain('locked after a review decision');
    const approved = await reviewPage.request.get(pdfPath!);
    expect(approved.ok()).toBeTruthy();
    expect(approved.headers()['content-disposition']).not.toContain('NOT-APPROVED');
    const approvedTitle = await pdfText(await approved.body());
    expect(approvedTitle).toContain('APPROVED');
    expect(approvedTitle).not.toContain('NOT APPROVED');
    expect(approvedTitle).toContain('Drafter: Plan Drafter');
    const nextRevision = await reviewPage.request.get(pdfPath!.replace('/1/pdf', '/2/pdf'));
    expect(nextRevision.headers()['content-disposition']).toContain('NOT-APPROVED');
  } finally {
    await reviewerContext.close();
  }

  const extraFloor = randomUUID();
  const foreignFloor = randomUUID();
  const originalFloor = revisionUrl.split('/floors/')[1]!.split('/')[0]!;
  const exportDb = openDatabase(url);
  let originalFloorName: string;
  try {
    const foreignProject = randomUUID();
    await exportDb.db.insert(projects).values({ id: foreignProject, code: foreignProject, name: 'Separate export project' });
    const [floor] = await exportDb.db.select({ name: floors.name }).from(floors).where(eq(floors.id, originalFloor));
    originalFloorName = floor!.name;
    await exportDb.db.insert(floors).values([
      { id: extraFloor, projectId: id, name: 'QA export second floor' },
      { id: foreignFloor, projectId: foreignProject, name: 'Foreign floor' },
    ]);
    await exportDb.db.insert(floorRevisions).values({
      floorId: extraFloor, number: 1, savedBy: actor, mappingVersion: 1,
      underlay: routed.underlay, sourceChecksum: routed.sourceChecksum,
      transform: { ...routed.transform, scale: routed.transform.scale / 2 },
      objects: [{ id: randomUUID(), kind: 'duct', discipline: 'Mechanical', label: 'Technical room duct',
        points: [{ x: 2000, y: -4000 }, { x: 2300, y: -4000 }] }],
    });
  } finally { await exportDb.pool.end(); }
  await page.goto(`/projects/${id}`);
  await page.getByRole('navigation',{name:'Project steps'}).getByRole('link',{name:/^Export/}).click();
  const exportSet = page.getByRole('region', { name: 'Drawn by hand' });
  await exportSet.getByRole('button', { name: 'Select latest' }).click();
  await exportSet.getByRole('button', { name: `Choose revision for ${originalFloorName}`, exact: true }).click();
  await exportSet.getByRole('combobox', { name: `Saved revision for ${originalFloorName}`, exact: true }).selectOption('1');
  const proofDownload=page.waitForEvent('download',{timeout:20000});
  await exportSet.getByRole('button',{name:'Interactive HTML'}).click();
  const proofFile=await proofDownload;
  expect(proofFile.suggestedFilename()).toMatch(/\.html$/);
  const proofTab=await page.context().newPage();
  await proofTab.route('**/*',route=>route.abort());
  await proofTab.setContent(await readFile(await proofFile.path(),'utf8'));
  await expect(proofTab.locator('#sheet option')).toHaveCount(2);
  await proofTab.locator('#sheet').selectOption('1');
  await expect(proofTab.locator('#summary')).toContainText('Page 2');
  await proofTab.locator('#plus').click();
  await proofTab.locator('#results button').first().click();
  await expect(proofTab.locator('#detail')).toContainText('Printed text');
  expect((await proofTab.locator('#pdf').getAttribute('href'))?.startsWith('data:application/pdf')).toBe(true);
  await proofTab.close();
  const exportPath = `/api/projects/${id}/drawing-set`;
  const selection = new URLSearchParams([['sheet', originalFloor + ':1'], ['sheet', extraFloor + ':1']]);
  const full = await page.request.get(`${exportPath}/pdf?${selection}`);
  expect(full.ok()).toBeTruthy();
  expect(full.headers()['content-disposition']).toContain('NOT-APPROVED');
  const fullBytes = await full.body();
  const set = await PDFDocument.load(fullBytes);
  expect(set.getPageCount()).toBe(2);
  expect(set.getPage(0).getSize()).toEqual((await PDFDocument.load(await pdfDownload.body())).getPage(0).getSize());
  expect(set.catalog.getOrCreateViewerPreferences().getPrintScaling()).toBe(PrintScaling.None);
  const firstExportText = await pdfText(fullBytes, 1);
  const secondExportText = await pdfText(fullBytes, 2);
  expect(firstExportText).not.toContain('NOT APPROVED');
  expect(firstExportText).toContain('Scale 1:100');
  expect(secondExportText).toContain('NOT APPROVED');
  expect(secondExportText).toContain('Scale 1:50');
  expect(secondExportText).toContain('Technical room duct');

  await exportSet.getByRole('combobox', { name: 'Discipline' }).selectOption('Plumbing');
  const response = page.waitForResponse((out) => out.url().includes('/drawing-set/csv?'));
  await exportSet.getByRole('button', { name: 'Takeoff CSV' }).click();
  const filteredCsv = await response;
  expect(filteredCsv.ok()).toBeTruthy();
  const setCsv = await filteredCsv.text();
  expect(setCsv).toContain('Floor,Sheet,Revision,Discipline');
  expect(setCsv).toContain('1000.10');
  expect(setCsv).not.toContain('Mechanical');
  expect(setCsv).not.toContain('Technical room duct');
  selection.set('discipline', 'Plumbing');
  const filtered = await page.request.get(`${exportPath}/pdf?${selection}`);
  expect(filtered.status(), filtered.ok() ? 'Filtered PDF response' : await filtered.text()).toBe(200);
  expect(await pdfText(await filtered.body(), 2)).not.toContain('Technical room duct');
  expect(await pdfText(await filtered.body(), 2)).toContain('Plumbing drawing objects');
  const foreignSelection = new URLSearchParams({ sheet: foreignFloor + ':1' });
  expect((await page.request.get(`${exportPath}/pdf?${foreignSelection}`)).status()).toBe(404);

  // Reuse the original, now-unlinked source page for two independent typical floors.
  await page.goto(`/projects/${id}/plans`);
  await openSheets();
  await sheetList.getByRole('button', { name: /^A-101 / }).click();
  await editSheet();
  await page.getByRole('combobox',{name:'Drafting floors',exact:true}).selectOption('manual');
  await page.getByLabel('Floor name', { exact: true }).fill('QA typical third floor');
  await page.getByRole('button', { name: 'Save sheet', exact: true }).click();
  await expect(page.getByRole('dialog',{name:'Review sheet'})).toBeHidden();
  await editSheet();
  await expect(page.getByRole('combobox',{name:'Drafting floors',exact:true})).toBeVisible();
  await page.getByRole('combobox',{name:'Drafting floors',exact:true}).selectOption('manual');
  await page.getByLabel('Floor name', { exact: true }).fill('QA typical fourth floor');
  await page.getByRole('button', { name: 'Save sheet', exact: true }).click();
  await expect(page.getByRole('link',{name:'2 floors use this sheet'})).toBeVisible();
  await openSheets();
  await expect(sheetList.getByRole('listitem')).toHaveCount(50);
  await viewFloors();
  await expect(page.getByRole('region',{name:'Floors',exact:true})).toBeVisible();
  async function setupUrl(name:string){
    const link=page.getByRole('link',{name:'Draw '+name+' by hand',exact:true});
    await expect(link).toBeVisible();
    return (await page.getByRole('link',{name:'Set up '+name}).getAttribute('href'))?.split('?')[0];
  }
  const referenceSetup=await setupUrl('QA typical third floor');
  const targetSetup=await setupUrl('QA typical fourth floor');
  expect(referenceSetup).toBeTruthy();
  expect(targetSetup).toBeTruthy();
  const refCalibration = await page.request.post('/api'+referenceSetup!.replace(/\/setup$/, '/calibration'), {
    headers:{'x-wpr-request':'1'}, data:{requestId:randomUUID(), mappingVersion:1, calibration:{method:'distance',
      sheetAnchor:{x:50,y:20},sheetEnd:{x:150,y:20},distanceMm:1000,worldAnchor:{x:500,y:600},
      handedness:-1,rotationDegrees:90,check:{sheet:{x:80,y:40},expected:{x:700,y:900}}}},
  });
  expect(refCalibration.status()).toBe(200);
  await page.goto(referenceSetup!+'?step=3&grid=1');
  const confirmGrid=page.getByRole('button',{name:'Confirm reference floor'});
  await expect(confirmGrid).toBeDisabled();
  await page.getByRole('checkbox',{name:/as the reference/}).check();
  await confirmGrid.click();
  await expect(page.getByText(/Reference floor confirmed/)).toBeVisible();
  await page.goto(`/projects/${id}?tab=plans`);
  await page.getByRole('combobox',{name:'Plan view'}).selectOption({label:'QA typical third floor'});
  const focusedPlan=page.getByRole('img',{name:'QA typical third floor source preview'});
  await expect(focusedPlan).toBeVisible();
  const viewBox=await focusedPlan.getAttribute('viewBox');
  expect(viewBox?.split(' ')[2]).toBe(await focusedPlan.locator('image').getAttribute('width'));
  await page.getByRole('combobox',{name:'Plan view'}).selectOption({label:'Full sheet'});
  await expect(page.getByRole('img',{name:/Source plan page/})).toBeVisible();
  await page.getByRole('button',{name:'Zoom in'}).click();
  await expect(page.getByText('125%',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Rotate view'}).click();
  async function assertFit(){
    const frame=await page.locator('.viewer .canvas').boundingBox();
    const plan=await page.locator('.viewer .plot').boundingBox();
    expect(frame).toBeTruthy();
    expect(plan).toBeTruthy();
    expect(plan!.x).toBeGreaterThanOrEqual(frame!.x);
    expect(plan!.y).toBeGreaterThanOrEqual(frame!.y);
    expect(plan!.x+plan!.width).toBeLessThanOrEqual(frame!.x+frame!.width);
    expect(plan!.y+plan!.height).toBeLessThanOrEqual(frame!.y+frame!.height);
    expect(Math.abs(plan!.x+plan!.width/2-frame!.x-frame!.width/2)).toBeLessThan(1);
    expect(Math.abs(plan!.y+plan!.height/2-frame!.y-frame!.height/2)).toBeLessThan(1);
  }
  await assertFit();
  await page.getByRole('button',{name:'Expand viewer'}).click();
  await assertFit();
  await page.getByRole('button',{name:'Restore viewer'}).click();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(0);
  await page.goto(targetSetup!);
  const optionsResponse = page.waitForResponse(r=>r.url().endsWith('/grid-alignment')&&r.request().method()==='GET');
  await page.getByRole('button',{name:'3. Calibration'}).click();
  await page.getByRole('button',{name:'Building grid alignment'}).click();
  const options = await optionsResponse;
  expect(options.status(), await options.text()).toBe(200);
  expect((await options.json()).references.map((r:{name:string})=>r.name)).toContain('QA typical third floor');
  await page.getByRole('combobox',{name:'Reference floor',exact:true}).selectOption({label:'QA typical third floor'},{timeout:10000});
  for(const [name,x,y] of [['A','50','20'],['B','150','20'],['C','80','40']]) {
    for(const side of ['Reference','Target']) {
      await page.getByLabel(side+' '+name+' X',{exact:true}).fill(x!);
      await page.getByLabel(side+' '+name+' Y',{exact:true}).fill(y!);
    }
  }
  await expect(page.getByText(/Point distances passed/)).toBeVisible();
  await page.getByLabel('I checked the overlay and matching physical points.').check();
  await page.getByRole('button',{name:'Apply building grid alignment'}).click();
  await expect(page.getByText(/^Aligned to the building grid/)).toBeVisible();
  await page.reload();
  await page.getByRole('button',{name:'3. Calibration'}).click();
  await expect(page.getByText(/^Aligned to the building grid/)).toBeVisible();
  await page.getByRole('link', { name: 'Open drawing',exact:true }).click();
  await showsFloor('QA typical fourth floor');
  const editorPath=page.url();
  await details('Risers');
  await expect(page.getByText('Heating system: Not selected',{exact:true})).toBeVisible();
  await expect(page.getByRole('combobox',{name:'Heating system',exact:true})).toHaveCount(0);
  await page.getByText('Heating system: Not selected',{exact:true}).click();
  await page.locator('.facts summary[aria-label="Heating system"]').click();
  await page.getByRole('combobox',{name:'Heating system',exact:true}).selectOption('central');
  await page.getByRole('button',{name:'Save heating system',exact:true}).click();
  await expect(page.locator('.facts summary[aria-label="Heating system"]')).toHaveText('Central');
  await page.goto(editorPath);
  await details('Risers');
  await expect(page.getByText('Heating system: Central',{exact:true})).toBeVisible();
  await page.reload();
  await details('Risers');
  await expect(page.getByText('Heating system: Central',{exact:true})).toBeVisible();
  await expect(page.getByRole('combobox',{name:'Heating system',exact:true})).toHaveCount(0);
  await page.getByText('Heating system: Central',{exact:true}).click();
  await page.locator('.facts summary[aria-label="Heating system"]').click();
  await page.getByRole('combobox',{name:'Heating system',exact:true}).selectOption('individual');
  await page.getByRole('button',{name:'Save heating system',exact:true}).click();
  await expect(page.locator('.facts summary[aria-label="Heating system"]')).toHaveText('Individual');
  await page.goto(editorPath);
  await details('Risers');
  await expect(page.getByText('Heating system: Individual',{exact:true})).toBeVisible();
  // New riser working draft is independent of existing approved drawing revisions.
  await expect(page.getByRole('combobox',{name:'Heating system',exact:true})).not.toBeVisible();
  await details('Risers');
  const riserPanel=page.getByRole('region',{name:'Plumbing risers',exact:true});
  await expect(riserPanel.getByText('No saved riser points',{exact:true})).toBeVisible();
  await riserPanel.getByRole('button',{name:'Place riser',exact:true}).click({timeout:10000});
  await expect(page.getByText('Tap to place riser',{exact:true})).toBeVisible();
  await page.getByRole('img',{name:'Drawing canvas',exact:true}).click({position:{x:120,y:120},timeout:10000});
  await expect(riserPanel.getByText('C1',{exact:true})).toBeVisible();
  await expect(riserPanel.getByText(/Riser draft saved/)).toBeVisible();
  // Both desktop and mobile use the same persisted project history.
  await riserPanel.getByRole('button',{name:'Undo riser edit',exact:true}).click();
  await expect(riserPanel.getByText('C1',{exact:true})).toHaveCount(0);
  await expect(riserPanel.getByRole('button',{name:'Redo riser edit',exact:true})).toBeEnabled();
  await page.reload();
  await details('Risers');
  await riserPanel.getByRole('button',{name:'Redo riser edit',exact:true}).click();
  await expect(riserPanel.getByText('C1',{exact:true})).toBeVisible();
  await details('Object');
  const savedRiser=page.waitForResponse(r=>r.url().endsWith('/revisions')&&r.request().method()==='POST',{timeout:15000});
  await expect(page.getByRole('button',{name:/^Save revision/})).toBeEnabled();
  await page.getByRole('button',{name:/^Save revision/}).click({timeout:10000});
  const pinnedResponse=await savedRiser;expect(pinnedResponse.status(),await pinnedResponse.text()).toBe(201);
  const pinned=await pinnedResponse.json();expect(pinned.revision.riserDraftId).toBeTruthy();
  const riserPath='/api/projects/'+id+'/risers';
  let riserState=await (await page.request.get(riserPath)).json();
  const alignedFloor=targetSetup!.split('/floors/')[1]!.split('/')[0]!;
  const referenceFloor=referenceSetup!.split('/floors/')[1]!.split('/')[0]!;
  const op=async(operation:object)=>{
    const response=await page.request.post(riserPath,{headers:{'x-wpr-request':'1'},data:{requestId:randomUUID(),version:riserState.version,heatingVersion:riserState.heating.version,operation}});
    expect(response.status(),await response.text()).toBe(200);riserState=await response.json();
  };
  const placedId=riserState.draft.layouts.find((row:{floorId:string})=>row.floorId===alignedFloor).risers[0].id;
  await op({type:'range',floorId:alignedFloor,ids:[placedId],targets:[referenceFloor],carryFixtures:false});
  expect(riserState.draft.rangeLinks[0].riserId).toBe(placedId);
  await op({type:'range',floorId:alignedFloor,ids:[placedId],targets:[],carryFixtures:false});
  await op({type:'follow',floorId:alignedFloor,targets:[referenceFloor],carryFixtures:false});
  const pinnedOutput=await page.request.get('/api'+targetSetup!.replace(/\/setup$/,'/revisions/'+pinned.number+'/output'));
  expect(pinnedOutput.status()).toBe(200);
  expect((await pinnedOutput.json()).riserSnapshot.version).toBe(riserState.version-3);
  await op({type:'circle',floorId:alignedFloor,circle:{id:randomUUID(),riserId:placedId,center:{x:100,y:100},radius:200,fixtures:[{id:randomUUID(),tag:'WC QA-01',type:'WC',point:{x:100,y:100},sourceObjectId:null}]}});
  await op({type:'units',units:[{type:'WC',cold:2,hot:0}]});
  await op({type:'carry',floorId:alignedFloor,riserId:placedId,targets:[referenceFloor]});
  const carried=structuredClone(riserState.draft);
  await op({type:'undo'});
  expect(riserState.canRedo).toBe(true);
  await op({type:'undo'});
  expect(riserState.draft.units).toEqual([]);
  await op({type:'redo'});
  await op({type:'redo'});
  expect(riserState.draft).toEqual(carried);
  expect(riserState.draft.layouts.find((row:{floorId:string})=>row.floorId===referenceFloor).risers).toEqual([]);
  await page.reload();
  await details('Risers');
  await expect(riserPanel.getByText('C1',{exact:true})).toBeVisible();
  await page.goto(referenceSetup!.replace(/\/setup$/,'/draft'));
  await details('Risers');
  await expect(riserPanel.getByText(/Follows another floor here/)).toBeVisible();
  await expect(riserPanel.getByText('C1',{exact:true})).toBeVisible();
  await expect(riserPanel.getByText(/1 fixtures · 2 WSFU/)).toBeVisible();
  await riserPanel.getByRole('button',{name:'Make active on this floor',exact:true}).click({timeout:10000});
  await expect(riserPanel.getByText(/Follows another floor here/)).toHaveCount(0);
  await details('Object');
  const schedulePath='/api/projects/'+id+'/riser-schedule';
  const scheduleRes=await page.request.get(schedulePath);
  expect(scheduleRes.status()).toBe(200);
  const schedule=await scheduleRes.json();
  expect(schedule.totals.risers).toBe(1);
  expect(schedule.totals.fixtures).toBe(2);
  expect(schedule.totals.cold).toBe(4);
  expect(schedule.totals.hot).toBe(0);
  const historical=await page.request.get(schedulePath+'?version='+(pinnedOutput.ok()?(await pinnedOutput.json()).riserSnapshot.version:0));
  expect((await historical.json()).totals.fixtures).toBe(0);
  const schedulePdf=await page.request.get(schedulePath+'?version='+schedule.version+'&format=pdf');
  expect(schedulePdf.status()).toBe(200);
  expect(await pdfText(await schedulePdf.body(),1)).toContain('Riser schedule');
  const xlsx=await page.request.get(schedulePath+'?version='+schedule.version+'&format=xlsx');
  expect(xlsx.status()).toBe(200);
  const workbook=await xlsx.body();
  expect(workbook.subarray(0,4).toString('hex')).toBe('504b0304');
  expect(workbook.toString()).toContain('xl/worksheets/sheet1.xml');
  expect(workbook.toString()).toContain('QA typical third floor');
  const riserPdf=await page.request.get('/api'+targetSetup!.replace(/\/setup$/,'/revisions/'+pinned.number+'/pdf'));
  expect(riserPdf.status()).toBe(200);
  expect(await pdfText(await riserPdf.body(),1)).toContain('C1');
  const backup=await page.request.get('/api/projects/'+id+'/project-file');
  expect(backup.status(),backup.ok()?'Archive exported':await backup.text()).toBe(200);
  const archive=await backup.text();
  const openOriginal=await page.request.post('/api/project-files/open',{headers:{'x-wpr-request':'1'},data:{requestId:randomUUID(),file:archive}});
  expect(openOriginal.status(),await openOriginal.text()).toBe(200);
  expect((await openOriginal.json()).id).toBe(id);
  const modified=JSON.parse(archive);modified.payload+=' ';
  expect((await page.request.post('/api/project-files/open',{headers:{'x-wpr-request':'1'},data:{requestId:randomUUID(),file:JSON.stringify(modified)}})).status()).toBe(422);
  const restoreId=randomUUID();
  expect((await page.request.post('/api/project-files/open',{headers:{'x-wpr-request':'1'},data:{requestId:restoreId,file:archive,code:'M6-'+restoreId.slice(0,8)}})).status()).toBe(403);
  const archiveContext=await page.context().browser()!.newContext({baseURL:new URL(page.url()).origin});
  const adminRequest=archiveContext.request;
  // Seed only this isolated QA session to avoid exhausting the shared IP login throttle in parallel desktop/phone tests.
  await archiveContext.addCookies([{name:'wpr_session',value:archiveSession,url:new URL(page.url()).origin,httpOnly:true,sameSite:'Lax'}]);
  expect((await adminRequest.get('/api/auth/session')).status()).toBe(200);
  const restore=await adminRequest.post('/api/project-files/open',{headers:{'x-wpr-request':'1'},data:{requestId:restoreId,file:archive,code:'M6-'+restoreId.slice(0,8)}});
  expect(restore.status(),await restore.text()).toBe(201);
  const restored=await (await adminRequest.get('/api/projects/'+restoreId)).json();
  expect(restored.floors.map((f:{name:string})=>f.name)).toContain('QA typical fourth floor');
  const restoredSchedule=await (await adminRequest.get('/api/projects/'+restoreId+'/riser-schedule')).json();
  expect(restoredSchedule.totals).toEqual(schedule.totals);
  const reopenedFloor=restored.floors.find((f:{name:string})=>f.name==='QA typical fourth floor');
  const reopenedOutput=await adminRequest.get('/api/projects/'+restoreId+'/floors/'+reopenedFloor.id+'/revisions/'+pinned.number+'/output');
  expect(reopenedOutput.status()).toBe(200);
  expect((await reopenedOutput.json()).riserSnapshot.layout.risers[0].name).toBe('C1');
  expect((await reopenedOutput.json()).review.status).toBe('draft');
  const archivePage=await archiveContext.newPage();
  await archivePage.goto('/projects');
  await archivePage.getByRole('button',{name:'Open project file',exact:true}).click();
  await archivePage.getByLabel('WPR project file').setInputFiles({name:'fixture.wprproject',mimeType:'application/json',buffer:Buffer.from(archive)});
  await archivePage.getByRole('button',{name:'Open file',exact:true}).click();
  await expect(archivePage).toHaveURL(new URL('/projects/'+id,page.url()).href);
  await archiveContext.close();
  await page.goto('/projects/'+id);
  await page.getByText('More tools',{exact:true}).click();
  await page.getByRole('link',{name:'Riser schedule',exact:true}).click();
  await expect(page.getByRole('main')).toContainText('Riser draft version '+schedule.version);
  await expect(page.getByRole('link',{name:'Download Excel schedule'})).toBeVisible();
  const retainedOriginal = await (await page.request.get(revisionUrl + '5')).json();
  expect(retainedOriginal.objects).toEqual(routed.objects);

  if (page.viewportSize()!.width <= 760) await page.getByRole('button', { name: 'Open workspace menu' }).click();
  await page.getByRole('link', { name: 'AI usage', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'AI Usage' })).toBeVisible();
  await expect(page.getByText('SyncCOS Drafting Specialist',{exact:true}).first()).toBeVisible();
  await expect(page.getByText(/fixture-model|Provider cost:|input tokens/i)).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Usage totals' })).toContainText('$0.026');
  await expect(page.getByText(/model usage cost plus|30% markup/i)).toHaveCount(0);
  await expect(page.getByText('120 input · 25 output', { exact: true })).toHaveCount(0);
  expect(await page.locator('body').evaluate((body) => body.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
});

