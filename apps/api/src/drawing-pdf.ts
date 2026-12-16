import { PDFDocument, PrintScaling, StandardFonts, rgb } from 'pdf-lib';
import type { PDFFont } from 'pdf-lib';
import { MM_PER_PDF_POINT, worldToSheet } from '../../../src/domain/calibration.ts';
import { isLine } from '../../../src/domain/drawing.ts';
import { reviewLabels } from '../../../src/domain/review.ts';
import type { RevisionOutput } from '../../../src/domain/revision-output.ts';
import { renderPlanPage } from './plan-pdf.ts';

const colors = {
  Plumbing: rgb(0.12, 0.44, 0.70), Mechanical: rgb(0.18, 0.55, 0.34), Sprinkler: rgb(0.78, 0.16, 0.16),
  Electrical: rgb(0.66, 0.46, 0.03), BIM: rgb(0.42, 0.30, 0.58),
};
const ink = rgb(0.09, 0.15, 0.23);
const navy = rgb(0.063, 0.169, 0.251);
const revisionDate = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', month: '2-digit', day: '2-digit', year: 'numeric',
});

function printable(font: PDFFont, value: string) {
  return [...value.replace(/\s+/g, ' ').trim()].map((character) => {
    try { font.encodeText(character); return character; } catch { return '?'; }
  }).join('');
}

function fitText(font: PDFFont, value: string, size: number, width: number) {
  const text = printable(font, value);
  if (font.widthOfTextAtSize(text, size) <= width) return text;
  let length = text.length;
  while (font.widthOfTextAtSize(text.slice(0, length) + '…', size) > width) length--;
  return text.slice(0, length).trimEnd() + '…';
}

export async function drawingPdf(output: RevisionOutput, original: Buffer, pageNumber: number, discipline?: string) {
  const { revision, source } = output;
  const transform = revision.transform;
  if (!source || !transform || transform.status !== 'confirmed') throw new RangeError('Confirm the scale before exporting.');
  const { widthPoints, heightPoints } = source;
  const paper = revision.objects.map((object) => ({
    object, points: object.points.map((point) => {
      const sheet = worldToSheet(point, transform);
      return { x: sheet.x, y: heightPoints - sheet.y };
    }),
  }));
  const footer = 100;
  const leftPanel = 12;
  let minX = 0, minY = 0, maxX = Math.max(widthPoints, 410), maxY = heightPoints;
  for (const { points, object } of paper) {
    for (const [index, point] of points.entries()) {
      minX = Math.min(minX, point.x - 8);
      minY = Math.min(minY, point.y - 8);
      // Reserve space for labels and symbol strokes without rescaling plan geometry.
      maxX = Math.max(maxX, point.x + (index === 0 && object.label ? 8 + object.label.length * 6 : 8));
      maxY = Math.max(maxY, point.y + 18);
    }
  }
  const width = maxX - minX + leftPanel * 2;
  const height = maxY - minY + footer + 12;
  if (!Number.isFinite(width + height) || width > 14400 || height > 14400) {
    throw new RangeError('The drawing exceeds the PDF page size at its calibrated scale.');
  }
  const pdf = await PDFDocument.create();
  pdf.catalog.getOrCreateViewerPreferences().setPrintScaling(PrintScaling.None);
  const page = pdf.addPage([width, height]);
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const dx = leftPanel - minX;
  const dy = footer - minY;
  const previewExtent = 3600;
  const image = await pdf.embedPng(await renderPlanPage(original, pageNumber, previewExtent));
  const rasterScale = previewExtent / Math.max(widthPoints, heightPoints);
  page.drawImage(image, {
    x: dx, y: dy + heightPoints - image.height / rasterScale,
    width: image.width / rasterScale, height: image.height / rasterScale, opacity: revision.underlay.opacity,
  });
  for (const { object, points } of paper) {
    const [first] = points;
    if (!first) continue;
    const color = object.kind === 'note' ? ink : colors[object.discipline];
    const start = { x: first.x + dx, y: first.y + dy };
    if (isLine(object.kind)) {
      for (let index = 1; index < points.length; index++) {
        const a = points[index - 1]!;
        const b = points[index]!;
        if (a.x === b.x && a.y === b.y) continue;
        page.drawLine({ start: { x: a.x + dx, y: a.y + dy }, end: { x: b.x + dx, y: b.y + dy },
          thickness: object.kind === 'duct' ? 2 : 1, color });
      }
    } else if (object.kind === 'head') {
      page.drawCircle({ ...start, size: 3.5, borderColor: color, borderWidth: 1 });
      page.drawLine({ start: { x: start.x - 5, y: start.y }, end: { x: start.x + 5, y: start.y }, thickness: 0.8, color });
      page.drawLine({ start: { x: start.x, y: start.y - 5 }, end: { x: start.x, y: start.y + 5 }, thickness: 0.8, color });
    } else if (object.kind === 'fixture') {
      page.drawRectangle({ x: start.x - 4, y: start.y - 4, width: 8, height: 8, borderColor: color, borderWidth: 1 });
    } else {
      page.drawCircle({ ...start, size: 1.5, color });
    }
    const label = object.label || (object.kind === 'note' ? 'Note' : '');
    if (label) page.drawText(printable(regular, label), { x: start.x + 6, y: start.y + 5, size: 8, font: regular, color });
  }
  const frameWidth = width - leftPanel * 2;
  const rightX = leftPanel + frameWidth * 0.55;
  const rightWidth = width - leftPanel - rightX;
  const projectWidth = rightX - 28;
  const ratio = Number((transform.scale / MM_PER_PDF_POINT).toPrecision(10)).toString();
  const title = [output.projectName, output.floorName, output.sheetNumber, 'Revision ' + revision.number].filter(Boolean).join(' · ');
  const status = output.review.status;
  const approval = status === 'approved' ? 'APPROVED' : `NOT APPROVED · ${reviewLabels[status]}`;

  page.drawRectangle({ x: leftPanel, y: 10, width: frameWidth, height: 80, borderColor: navy, borderWidth: 0.8 });
  page.drawRectangle({ x: leftPanel, y: 70, width: frameWidth, height: 20, color: navy });
  page.drawLine({ start: { x: rightX, y: 35 }, end: { x: rightX, y: 70 }, color: navy, thickness: 0.6 });
  page.drawLine({ start: { x: leftPanel, y: 35 }, end: { x: width - leftPanel, y: 35 }, color: navy, thickness: 0.6 });
  page.drawText('WPR DRAFTING', { x: 20, y: 77, size: 10, font: bold, color: rgb(1, 1, 1) });
  page.drawText(approval, { x: rightX + 8, y: 77, size: 9, font: bold, color: rgb(1, 1, 1) });
  page.drawText(fitText(bold, output.projectName, 10, projectWidth), { x: 20, y: 57, size: 10, font: bold, color: ink });
  page.drawText(fitText(regular, [output.floorName, `Sheet ${output.sheetNumber || '—'}`].join(' · '), 8, projectWidth),
    { x: 20, y: 44, size: 8, font: regular, color: ink });
  page.drawText(`Revision ${revision.number}  |  Date: ${revisionDate.format(new Date(output.createdAt))}`,
    { x: rightX + 8, y: 57, size: 8, font: bold, color: ink });
  page.drawText(fitText(regular, `Drafter: ${output.savedBy}`, 8, rightWidth - 16),
    { x: rightX + 8, y: 44, size: 8, font: regular, color: ink });
  page.drawText(`Scale 1:${ratio}  |  Print at Actual size (100%)${discipline ? '  |  ' + discipline + ' drawing objects' : ''}`, { x: 20, y: 25, size: 8, font: bold, color: ink });
  page.drawText(`Origin X ${transform.origin.x.toFixed(2)} / Y ${transform.origin.y.toFixed(2)} mm  |  Rotation ${(transform.rotation * 180 / Math.PI).toFixed(2)} deg  |  Y ${transform.handedness === -1 ? 'up' : 'down'}  |  0.01 mm precision`,
    { x: 20, y: 15, size: 8, font: regular, color: ink });
  pdf.setTitle(title);
  pdf.setAuthor(output.savedBy);
  return Buffer.from(await pdf.save());
}
