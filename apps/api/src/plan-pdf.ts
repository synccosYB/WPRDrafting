import { isCoverTitle } from '../../../src/domain/plan-sheets.ts';
import { createRequire } from 'node:module';
import { dirname, join, sep } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { AnnotationMode, getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { PDFPageProxy, TextItem } from 'pdfjs-dist/types/src/display/api.js';
import type { FloorField, FloorSuggestion, FloorSuggestions } from '../../../src/domain/floor-setup.ts';
import { maxPlanPages } from '../../../src/domain/plan-sheets.ts';
import type { ReadFromPlan, SheetEvidence, SheetPurpose } from '../../../src/domain/plan-sheets.ts';

import { readPageLines } from './plan-lines.ts';

const assets = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));

export class PlanPdfError extends Error {}

function load(bytes: Buffer) {
  if (!bytes.subarray(0, 1024).includes('%PDF-')) throw new PlanPdfError('Choose a valid PDF plan set.');
  return getDocument({
    data: new Uint8Array(bytes),
    disableFontFace: true,
    stopAtErrors: true,
    cMapUrl: join(assets, 'cmaps') + sep,
    standardFontDataUrl: join(assets, 'standard_fonts') + sep,
    wasmUrl: join(assets, 'wasm') + sep,
    maxImageSize: 20_000_000,
    canvasMaxAreaInBytes: 32_000_000,
  });
}

type Line = { text: string; left: number; right: number; top: number; bottom: number };

function combineLines(items: TextItem[], viewport: ReturnType<PDFPageProxy['getViewport']>,titleOnly=true): Line[] {
  const lines = new Map<number, Line[]>();
  for (const item of items) {
    const text = item.str.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const [left = 0, baseline = 0] = viewport.convertToViewportPoint(item.transform[4] ?? 0, item.transform[5] ?? 0);
    // Prefer the common right or bottom title-block regions over drawing notes.
    if (titleOnly && left < viewport.width * 0.6 && baseline < viewport.height * 0.78) continue;
    const height = Math.max(item.height, 1);
    const key = Math.round(baseline / 3);
    const part = { text, left, right: left + item.width, top: baseline - height, bottom: baseline };
    const row = lines.get(key) ?? [];
    row.push(part);
    lines.set(key, row);
  }
  return Array.from(lines.values()).flatMap((row) => {
    const groups: Line[] = [];
    for (const part of row.sort((a, b) => a.left - b.left)) {
      const previous = groups.at(-1);
      if (previous && part.left - previous.right <= (titleOnly?24:4)) {
        previous.text += ` ${part.text}`;
        previous.right = Math.max(previous.right, part.right);
        previous.top = Math.min(previous.top, part.top);
        previous.bottom = Math.max(previous.bottom, part.bottom);
      } else groups.push(part);
    }
    return groups;
  });
}

const fields = {
  sheetNumber: /^(?:drawing|sheet)\s*(?:no\.?|number|#)\s*[:#-]?\s*([A-Z]{1,5}[-. ]?\d{1,6}(?:\.\d{1,3})?)\s*$/i,
  title: /^(?:(?:drawing|sheet)\s+)?title\s*:\s*(.{1,160})$/i,
  floorRange: /^(?:floors?|levels?)\s*:\s*(.{1,80})$/i,
};

const setupFields: Record<FloorField, RegExp> = {
  floorName: /^(?:floor name|level name|floor|level)\s*:\s*(.{1,120})$/i,
  scale: /^(?:printed\s+)?(?:drawing\s+)?scale\s*:\s*(.{1,60})$/i,
  sheetNumber: fields.sheetNumber,
  discipline: /^(?:discipline|trade)\s*:\s*(.{1,80})$/i,
  elevation: /^(?:floor elevation|finished floor elevation|elev\.?|elevation|ffl)\s*:\s*(.{1,100})$/i,
};

function readField(lines: Line[], pattern: RegExp, page: number, view: ReturnType<PDFPageProxy['getViewport']>) {
  const matches = lines.flatMap((line) => {
    const value = pattern.exec(line.text)?.[1]?.trim();
    return value ? [{ line, value }] : [];
  });
  if (new Set(matches.map(({ value }) => value.toUpperCase())).size !== 1) return undefined;
  const match = matches[0];
  if (!match) return undefined;
  return evidenceFor(match.line, match.value, page, view);
}

function evidenceFor(line: Line, value: string, page: number, view: ReturnType<PDFPageProxy['getViewport']>): FloorSuggestion {
  const { left, right, top, bottom, text } = line;
  const clamp = (value: number) => Math.min(1, Math.max(0, value));
  const x = clamp(left / view.width);
  const y = clamp(top / view.height);
  const box: SheetEvidence['box'] = [x, y, clamp(right / view.width) - x, clamp(bottom / view.height) - y];
  return { value, evidence: { page, text, box } };
}

const sheetCode = /^[A-Z]{1,5}-\d{2,6}(?:\.\d{1,3})?$/i;
const floorLevel = "(?:\\d{1,2}(?:ST|ND|RD|TH)|FIRST|SECOND|THIRD|FOURTH|FIFTH|SIXTH|SEVENTH|EIGHTH|NINTH|TENTH|GROUND|TYPICAL|CELLAR|BASEMENT|ROOF|BH|PENTHOUSE|BULKHEAD)";
const floorRangeInTitle = new RegExp(`\\b(${floorLevel}(?:\\s*(?:&|AND|TO|THRU|THROUGH|-)\\s*${floorLevel})*\\s+(?:FLOORS?|LEVELS?)|LEVEL\\s+\\d{1,2}|CELLAR|BASEMENT)\\b`, 'i');

function purposeFromTitle(text?: string): SheetPurpose {
  if (!text) return 'unknown';
  if (isCoverTitle(text)) return 'cover';
  if (/\b(?:reflected ceiling|RCP)\b/i.test(text)) return 'reflected_ceiling';
  if (/\b(?:sections?|elevations?)\b/i.test(text)) return 'section';
  if (/\bdetails?\b/i.test(text)) return 'detail';
  if (/\bschedules?\b/i.test(text)) return 'schedule';

  if (/\b(?:foundation|framing|zoning|site|demolition|life safety|egress|riser)\b/i.test(text)) return 'other';
  if (/\bfloor plans?\b/i.test(text) ||
      (floorRangeInTitle.test(text) && /\b(?:domestic water|sanitary|storm|plumbing|HVAC|mechanical|sprinkler|electrical)\b.*\bplans?\b/i.test(text))) return 'floor_plan';
  if (/\b(?:general notes|legend|symbols|drawing index|sheet index|diagrams?)\b/i.test(text)) return 'other';
  return 'unknown';
}

function readTitleBlock(lines: Line[], page: number, view: ReturnType<PDFPageProxy['getViewport']>) {
  const right = lines.filter((line) => line.left >= view.width * 0.89 && line.right <= view.width + 1)
    .sort((a, b) => a.bottom - b.bottom);
  const numbers = right.flatMap((line) => {
    if (line.bottom < view.height * 0.83) return [];
    const words = [...new Set(line.text.toUpperCase().split(/\s+/))];
    const [value] = words;
    return words.length === 1 && value && sheetCode.test(value) ? [evidenceFor(line, value, page, view)] : [];
  });
  const number = new Set(numbers.map(({ value }) => value)).size === 1 ? numbers[0] : undefined;
  const labels = right.filter((line) => /^(?:drawing\s+|sheet\s+)?title\s*:?$/i.test(line.text));
  const labelled = labels.flatMap((label) => right.filter((line) => line.top >= label.bottom - 2 &&
    line.bottom > label.bottom && line.bottom - label.bottom <= view.height * 0.033 &&
    /^[A-Z0-9][^:]{2,158}$/i.test(line.text) && !sheetCode.test(line.text)).slice(0, 1));
  const titleLines = labelled;
  if (!labels.length && number) {
    const candidates = right.filter((line) => line.top > view.height * 0.45 && line.bottom < view.height * 0.83);
    for (const [i, line] of candidates.entries()) {
      const levelPrefix = /^(?:\d{1,2}(?:ST|ND|RD|TH)|FIRST|SECOND|THIRD|CELLAR|GROUND|BASEMENT|ROOF|TYPICAL|LEVEL)\b/i.test(line.text) &&
        !/\b(?:plans?|sections?|details?|schedules?|elevations?)\b/i.test(line.text);
      const group = [line];
      if (levelPrefix) {
        for (const next of candidates.slice(i + 1, i + 4)) {
          const previous = group.at(-1)!;
          if (next.top - previous.bottom > view.height * 0.012 || Math.abs(next.left - previous.left) > view.width * 0.045 ||
              /[:#]/.test(next.text)) break;
          group.push(next);
          if (purposeFromTitle(group.map(({ text }) => text).join(' ')) !== 'unknown') break;
        }
      } else if (/^(?:fire sprinkler|sanitary(?: & storm)?|domestic water|HVAC)$/i.test(line.text)) {
        const next = candidates[i + 1];
        if (next && next.top - line.bottom <= view.height * 0.012 && /^plans?$/i.test(next.text)) group.push(next);
      }
      const text = group.map((part) => part.text).join(' ');
      if (text.length > 160 || purposeFromTitle(text) === 'unknown') continue;
      if (levelPrefix && group.length === 1) continue;
      if (titleLines.some((candidate) => candidate.text.endsWith(` ${text}`) || candidate.text === text)) continue;
      titleLines.push({ text, left: Math.min(...group.map((part) => part.left)), right: Math.max(...group.map((part) => part.right)),
        top: line.top, bottom: group.at(-1)!.bottom });
    }
  }
  const titleLine = new Set(titleLines.map(({ text }) => text.toUpperCase())).size === 1 ? titleLines[0] : undefined;
  return { number, title: titleLine && evidenceFor(titleLine, titleLine.text, page, view) };
}

async function indexSheet(page: PDFPageProxy) {
  const view = page.getViewport({ scale: 1 });
  if (!Number.isFinite(view.width) || !Number.isFinite(view.height) || view.width <= 0 || view.height <= 0) {
    throw new PlanPdfError('The PDF has a page with an invalid drawing size.');
  }
  const content = await page.getTextContent();
  const lines = combineLines(content.items.filter((item): item is TextItem => 'str' in item), view);
  const readFromPlan: ReadFromPlan = {};
  const values: Partial<Record<keyof typeof fields, string>> = {};
  for (const field of Object.keys(fields) as (keyof typeof fields)[]) {
    const match = readField(lines, fields[field], page.pageNumber, view);
    if (!match) continue;
    values[field] = match.value;
    readFromPlan[field] = match.evidence;
  }
  const block = readTitleBlock(lines, page.pageNumber, view);
  for (const [field, match] of [['sheetNumber', block.number], ['title', block.title]] as const) {
    if (!values[field] && match && !lines.some((line) => fields[field].test(line.text))) {
      values[field] = match.value;
      readFromPlan[field] = match.evidence;
    }
  }
  if (isCoverTitle(values.title)) {
    delete values.floorRange;
    delete readFromPlan.floorRange;
    // A drawing index can contain many other sheets' IDs.
    if (!readField(lines, fields.sheetNumber, page.pageNumber, view) &&
        new Set(lines.flatMap(line => line.text.toUpperCase().split(/\s+/)).filter(word => sheetCode.test(word))).size > 1) {
      delete values.sheetNumber;
      delete readFromPlan.sheetNumber;
    }
  }
  const floorRange = values.title?.match(floorRangeInTitle)?.[1];
  if (!values.floorRange && floorRange && readFromPlan.title && purposeFromTitle(values.title) === 'floor_plan') {
    values.floorRange = floorRange;
    readFromPlan.floorRange = readFromPlan.title;
  }
  const setupEvidence: FloorSuggestions = {};
  for (const field of Object.keys(setupFields) as FloorField[]) {
    const match = readField(lines, setupFields[field], page.pageNumber, view);
    if (match) setupEvidence[field] = match;
  }
  if (!setupEvidence.sheetNumber && values.sheetNumber && readFromPlan.sheetNumber) {
    setupEvidence.sheetNumber = { value: values.sheetNumber, evidence: readFromPlan.sheetNumber };
  }
  const purpose = purposeFromTitle(values.title);
  if (purpose !== 'unknown' && readFromPlan.title) readFromPlan.purpose = readFromPlan.title;
  return {
    page: page.pageNumber, widthPoints: view.width, heightPoints: view.height,
    sheetNumber: values.sheetNumber ?? null, title: values.title ?? null,
    floorRange: values.floorRange ?? null, purpose, readFromPlan, setupEvidence,
  };
}

export async function indexPlanPdf(bytes: Buffer) {
  const loading = load(bytes);
  try {
    const pdf = await loading.promise;
    if (pdf.numPages < 1 || pdf.numPages > maxPlanPages) {
      throw new PlanPdfError(`Plan sets must contain 1 to ${maxPlanPages} pages.`);
    }
    const sheets = [];
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number);
      try { sheets.push(await indexSheet(page)); } finally { page.cleanup(); }
    }
    return sheets;
  } catch (error) {
    if (error instanceof PlanPdfError) throw error;
    throw new PlanPdfError('This PDF could not be read. Check that it opens without a password and upload a new copy.');
  } finally {
    await loading.destroy();
  }
}

async function readPage<T>(bytes: Buffer, number: number, read: (page: PDFPageProxy) => Promise<T>) {
  const loading = load(bytes);
  try {
    const pdf = await loading.promise;
    return await read(await pdf.getPage(number));
  } finally {
    await loading.destroy();
  }
}

export function readFloorEvidence(bytes: Buffer, number: number) {
  return readPage(bytes, number, async (page) => (await indexSheet(page)).setupEvidence);
}

export function readPlanLines(bytes: Buffer, number: number, detailed = false) {
  return readPage(bytes, number, page => readPageLines(page, detailed ? 250000 : undefined));
}

async function renderPageImage(page: PDFPageProxy, width: number, cleanup = true) {
  const original = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: width / Math.max(original.width, original.height) });
  const canvas = createCanvas(Math.max(1, Math.ceil(viewport.width)), Math.max(1, Math.ceil(viewport.height)));
  try {
    await page.render({
      canvas: null, canvasContext: canvas.getContext('2d') as unknown as CanvasRenderingContext2D,
      viewport, annotationMode: AnnotationMode.DISABLE, background: '#ffffff',
    }).promise;
    return canvas.toBuffer('image/png');
  } finally {
    canvas.width = 1;
    canvas.height = 1;
    if (cleanup) page.cleanup();
  }
}

export function renderPlanPage(bytes: Buffer, number: number, width: number) {
  return readPage(bytes, number, (page) => renderPageImage(page, width));
}

export async function* renderPlanPages(bytes: Buffer, numbers: number[], width: number, vectors = false) {
  const loading = load(bytes);
  try {
    const pdf = await loading.promise;
    for (const number of numbers) {
      let image: Buffer | null;
      try {
        image = await renderPageImage(await pdf.getPage(number), width, !vectors);
      } catch {
        image = null;
      }
      const lines = vectors && image ? await readPageLines(await pdf.getPage(number), 250000).catch(() => []) : [];
      if (vectors && image) (await pdf.getPage(number)).cleanup();
      yield { number, image, lines };
    }
  } finally {
    await loading.destroy();
  }
}

export function renderPlanDetail(bytes: Buffer, number: number, crop: {
  left: number; top: number; spanX: number; spanY: number; density: number;
}) {
  return readPage(bytes, number, async page => {
    const {left,top,spanX,spanY,density} = crop;
    const scale = Math.min(density, 2400 / Math.max(spanX,spanY));
    const viewport = page.getViewport({scale});
    const canvas = createCanvas(Math.ceil(spanX*scale), Math.ceil(spanY*scale));
    try {
      await page.render({
        canvas: null, canvasContext: canvas.getContext('2d') as unknown as CanvasRenderingContext2D,
        viewport, transform: [1,0,0,1,-left*scale,-top*scale], annotationMode: AnnotationMode.DISABLE, background:'#fff',
      }).promise;
      return canvas.toBuffer('image/png');
    } finally { canvas.width=1; canvas.height=1; page.cleanup(); }
  });
}

export function measurementPage(bytes:Buffer,number:number){
  return readPage(bytes,number,async page=>{
    const view=page.getViewport({scale:1});
    const content=await page.getTextContent();
    const notes=combineLines(content.items.filter((v):v is TextItem=>'str' in v),view,false);
    return {notes,lines:await readPageLines(page),width:view.width,height:view.height};
  });
}
