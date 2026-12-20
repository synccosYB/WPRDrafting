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
  id: string;
  version: number;
  instruction: string;
  source: TeachingSheet;
  createdAt: string;
  validation?: RuleValidationView;
  active?: boolean;
  validationHistory?: (Omit<RuleValidationView, 'eligible'> & { createdAt: string })[];
  activationHistory?: { id: string; validationId: string; actor: string; createdAt: string }[];
};

export type ValidationCaseView = {
  revision?: number;
  comparison?: { revision: number; distanceMm: number };
  id: string;
  name: string;
  baselineId: string;
  referenceId: string;
  prompt: string;
  available: boolean;
};

export type ValidationOutcome = { caseId: string; passed: boolean; message: string };
export type RuleValidationView = {
  id: string;
  agent: 'accuracy';
  status: 'queued' | 'running' | 'passed' | 'failed';
  caseIds: string[];
  outcomes: ValidationOutcome[];
  eligible: boolean;
};
export type WprRuleView = {
  id: string;
  title: string;
  discipline: RuleDiscipline;
  versions: RuleVersionView[];
};
