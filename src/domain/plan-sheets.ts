export const maxPlanBytes = 100 * 1024 * 1024;
export const planChunkBytes = 4 * 1024 * 1024;
export const maxPlanPages = 200;

export const sheetPurposes = [
  ['floor_plan', 'Floor plan'], ['reflected_ceiling', 'Reflected ceiling'], ['section', 'Section'],
  ['detail', 'Detail'], ['schedule', 'Schedule'], ['cover', 'Cover'], ['other', 'Other'], ['unknown', 'Unknown'],
] as const;

export type SheetPurpose = (typeof sheetPurposes)[number][0];
export type SheetEvidence = {
  page: number;
  text: string;
  // Relative image coordinates from the top left of the same rendered page.
  box: [left: number, top: number, width: number, height: number];
};
export type ReadFromPlan = Partial<Record<'sheetNumber' | 'title' | 'purpose' | 'floorRange', SheetEvidence>>;

export function isCoverTitle(title?: string | null) {
  return /\b(?:cover\s+(?:sheet|page)|title\s+sheet)\b|^\s*cover\s*$/i.test(title ?? '');
}
