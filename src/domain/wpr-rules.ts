export const ruleDisciplines = ['Plumbing', 'Mechanical', 'Sprinkler', 'Electrical', 'BIM'] as const;
export type RuleDiscipline = typeof ruleDisciplines[number];
export type TeachingSheet = {
  projectId: string;
  planSetId: string;
  sheetId: string;
  page: number;
  label: string;
  checksum: string;
  indexVersion: number;
};
export type RuleVersionView = {
  version: number;
  instruction: string;
  source: TeachingSheet;
  createdAt: string;
};
export type WprRuleView = {
  id: string;
  title: string;
  discipline: RuleDiscipline;
  versions: RuleVersionView[];
};
