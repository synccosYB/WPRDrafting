import { createRequire } from 'node:module';
import { dirname, join, sep } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { AnnotationMode, getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { PDFPageProxy, TextItem } from 'pdfjs-dist/types/src/display/api.js';
import type { FloorField, FloorSuggestions } from '../../../src/domain/floor-setup.ts';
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

function combineLines(items: TextItem[], viewport: ReturnType<PDFPageProxy['getViewport']>): Line[] {
  const lines = new Map<number, Line[]>();
  for (const item of items) {
    const text = item.str.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const [left = 0, baseline = 0] = viewport.convertToViewportPoint(item.transform[4] ?? 0, item.transform[5] ?? 0);
    // Prefer the common right or bottom title-block regions over drawing notes.
    if (left < viewport.width * 0.6 && baseline < viewport.height * 0.78) continue;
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
      if (previous && part.left - previous.right <= 24) {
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
  const { left, right, top, bottom, text } = match.line;
  const clamp = (value: number) => Math.min(1, Math.max(0, value));
  const x = clamp(left / view.width);
  const y = clamp(top / view.height);
  const box: SheetEvidence['box'] = [x, y, clamp(right / view.width) - x, clamp(bottom / view.height) - y];
  return { value: match.value, evidence: { page, text, box } };
}

function purposeFromTitle(text?: string): SheetPurpose {
  if (!text) return 'unknown';
  if (/\breflected ceiling\b|\bRCP\b/i.test(text)) return 'reflected_ceiling';
  if (/\bfloor plans?\b/i.test(text)) return 'floor_plan';
  if (/\bsections?\b/i.test(text)) return 'section';
  if (/\bdetails?\b/i.test(text)) return 'detail';
  if (/\bschedules?\b/i.test(text)) return 'schedule';
  if (/\bcover sheet\b/i.test(text)) return 'cover';
  return 'unknown';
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
  const setupEvidence: FloorSuggestions = {};
  for (const field of Object.keys(setupFields) as FloorField[]) {
    const match = readField(lines, setupFields[field], page.pageNumber, view);
    if (match) setupEvidence[field] = match;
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

export function readPlanLines(bytes: Buffer, number: number) {
  return readPage(bytes, number, readPageLines);
}

export async function renderPlanPage(bytes: Buffer, number: number, width: number) {
  const loading = load(bytes);
  try {
    const pdf = await loading.promise;
    const page = await pdf.getPage(number);
    const original = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: width / Math.max(original.width, original.height) });
    const canvas = createCanvas(Math.max(1, Math.ceil(viewport.width)), Math.max(1, Math.ceil(viewport.height)));
    await page.render({
      canvas: null, canvasContext: canvas.getContext('2d') as unknown as CanvasRenderingContext2D,
      viewport, annotationMode: AnnotationMode.DISABLE, background: '#ffffff',
    }).promise;
    return canvas.toBuffer('image/png');
  } finally {
    await loading.destroy();
  }
}
