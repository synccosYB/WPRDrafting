import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import type { PDFFont } from 'pdf-lib';
import { MM_PER_PDF_POINT, worldToSheet } from '../../../src/domain/calibration.ts';
import { isLine } from '../../../src/domain/drawing.ts';
import type { RevisionOutput } from '../../../src/domain/revision-output.ts';
import { renderPlanPage } from './plan-pdf.ts';

const colors = {
  Plumbing: rgb(0.12, 0.44, 0.70), Mechanical: rgb(0.18, 0.55, 0.34), Sprinkler: rgb(0.78, 0.16, 0.16),
  Electrical: rgb(0.66, 0.46, 0.03), BIM: rgb(0.42, 0.30, 0.58),
};
const ink = rgb(0.09, 0.15, 0.23);

function printable(font: PDFFont, value: string) {
  return [...value.replace(/\s+/g, ' ').trim()].map((character) => {
    try { font.encodeText(character); return character; } catch { return '?'; }
  }).join('');
}

export async function drawingPdf(output: RevisionOutput, original: Buffer, pageNumber: number) {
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
  const footer = 72;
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
  page.drawRectangle({ x: 12, y: 10, width: width - 24, height: 52, borderColor: ink, borderWidth: 0.8 });
  const ratio = Number((transform.scale / MM_PER_PDF_POINT).toPrecision(10)).toString();
  const title = printable(bold, [output.projectName, output.floorName, output.sheetNumber, 'Revision ' + revision.number].filter(Boolean).join(' · '));
  let shortTitle = title;
  while (bold.widthOfTextAtSize(shortTitle, 10) > width - 46) shortTitle = shortTitle.slice(0, -1);
  page.drawText(shortTitle === title ? title : shortTitle + '…', { x: 20, y: 48, size: 10, font: bold, color: ink });
  const review = output.review.status === 'approved' ? 'APPROVED' : 'NOT APPROVED';
  page.drawText(review + '  |  Print at Actual size (100%)', { x: 20, y: 34, size: 8, font: bold, color: ink });
  page.drawText(`Scale 1:${ratio}  |  Origin X ${transform.origin.x.toFixed(2)} / Y ${transform.origin.y.toFixed(2)} mm`, { x: 20, y: 23, size: 8, font: regular, color: ink });
  page.drawText(`Rotation ${(transform.rotation * 180 / Math.PI).toFixed(2)} deg  |  Y ${transform.handedness === -1 ? 'up' : 'down'}  |  0.01 mm precision`, { x: 20, y: 13, size: 8, font: regular, color: ink });
  pdf.setTitle(title);
  return Buffer.from(await pdf.save());
}
