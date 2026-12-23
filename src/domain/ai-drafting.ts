import type { DraftingAgent, SyncCosAgent } from './synccos-agents.ts';
import type { Calibration, Point } from './calibration.ts';

export const fixtureTypes = ['Toilet', 'Sink', 'Urinal', 'Shower', 'Bathtub', 'Floor drain', 'Drinking fountain', 'Dishwasher', 'Washing machine', 'Other fixture'] as const;
export type FixtureType = typeof fixtureTypes[number];
export type FixtureSuggestion = {
  origin?: 'AI' | 'DWG';
  verified?: boolean;
  plumbingSymbol?: number;
  type: FixtureType;
  room: string | null;
  confidence: 'high' | 'medium' | 'low';
  evidence: string;
  uncertainty: string | null;
  box: { x: number; y: number; width: number; height: number };
  point: Point;
  referenceEvidence?: { reference: string; evidence: string }[];
};
export type Registration = {
  input: import('./sheet-alignment.ts').PairInput & { fingerprint:string; sourceId:string };
  label: string;
  result: import('./sheet-alignment.ts').Alignment;
};
export type DraftingReference = {
  plumbingPlan?: boolean;
  widthPoints?:number; heightPoints?:number;
  id: string;
  setId: string;
  page: number;
  label: string;
  storageKey: string;
  checksum: string;
  relevance?: 'recommended' | 'review' | 'unrelated';
};
export type ReferenceMode = 'recommended' | 'all' | 'source';
export type ReferenceScope = { total: number; fingerprint: string; sheets: DraftingReference[] };
export type AiReferenceOptions = {
  fingerprint?:string; sourceId?:string;
  selected: number;
  perBatch: number;
  sheets: { id?:string; widthPoints?:number; heightPoints?:number; label: string; href: string; relevance: NonNullable<DraftingReference['relevance']> }[];
};
export type ReferenceReview = {
  reference: string;
  label: string;
  href: string;
  sent: boolean;
  reviewed?: boolean;
};
export type Detection = {
  auto?: { skipped:number; partial:boolean; dwg:boolean };
  fixtures: FixtureSuggestion[];
  questions: string[];
  references?: {
    selected: number;
    sheets: ReferenceReview[];
  };
};
export type FixtureArea = {left:number;right:number;top:number;bottom:number};
export function validFixtureArea(a:FixtureArea){
  const w=a.right-a.left,h=a.bottom-a.top;
  return a.left>=0 && a.top>=0 && a.right<=1 && a.bottom<=1 && w>=.02 && h>=.02 && w*h<.95;
}
export type FixtureBoundary = { mappingVersion:number; version:number; area:FixtureArea|null };
export function floorBoundary(floor:{mappingVersion:number;fixtureBoundary:FixtureBoundary|null}):FixtureBoundary {
  return floor.fixtureBoundary?.mappingVersion===floor.mappingVersion ? floor.fixtureBoundary :
    {mappingVersion:floor.mappingVersion,version:0,area:null};
}
export type DraftingPin = {
  boundaryVersion?:number;
  sharedSheet?:boolean;
  area?:FixtureArea;
  auto?:boolean;
  cad?: {sha:string;layout:string};
  registration?: Registration;
  baseRevision: number;
  mappingVersion: number;
  calibrationId: number | null;
  sourcePageId: string;
  sourceVersion: number;
  checksum: string;
  widthPoints: number;
  heightPoints: number;
  calibration: Calibration;
  model: string;
  agent?: DraftingAgent;
  release: string;
  referenceScope?: ReferenceScope;
  referenceMode?: ReferenceMode;
  ruleVersions?: { id: string; validationId: string; instruction: string }[];
};
export type FixtureReview = {
  fixtures: { index: number; measured?:Point; plumbingConfirmed?:boolean; type: FixtureType | null }[];
  questions: { index: number; resolution: string }[];
  note: string;
};
export type FixtureReviewDraft = {
  checks?:Record<number,{x:string;y:string}>;
  version: number;
  choices: Record<number,string>;
  resolutions: Record<number,string>;
  note: string;
};

export type AiJobView = {
  area?:FixtureArea;
  auto?:boolean;
  reviewDraft?: FixtureReviewDraft | null;
  registration?: Registration;
  id: string;
  prompt: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  attempts: number;
  error: string | null;
  result: Detection | null;
  decision: 'applied' | 'discarded' | null;
  stale: boolean;
  agent: DraftingAgent;
  chargeNanoUsd: number | null;
  evidenceUrl: string;
  sheetAspect: number;
  progress?: { batchesDone: number; batchesTotal: number; referencesReviewed: number; referencesTotal: number };
  referenceMode?: ReferenceMode;
};

export type AiUsageView = {
  totals: { reconciliation?:{syncedAt:string|null;adjustmentNanoUsd:number;localCostNanoUsd?:number;connectionCost?:number;connectionSync?:string|null;issue?:string|null;
    inputs?:number|null;outputs?:number|null;requests?:number|null}; markupPercent?: number; analyses: number; chargeNanoUsd: number; unpriced: number; inputTokens?: number; outputTokens?: number; providerCostNanoUsd?: number; unknownProviderCost?: number };
  requests: {
    id: string; date: string; project: string; user: string; agent: SyncCosAgent; model?: string; status: 'succeeded' | 'failed' | 'running'; kind?: 'drafting' | 'coordination';
    inputTokens?: number | null; outputTokens?: number | null; complete?: boolean | null; providerCostNanoUsd?: number | null; chargeNanoUsd: number | null;
  }[];
};

// Keep review indices and original evidence intact. A batch-local absence does
// not mean the completed analysis lacked the referenced images.
export function referenceReviewNote(question: string, references: Detection['references']) {
  if (!references || references.selected === 0 || references.sheets.length !== references.selected ||
      references.sheets.some(s => !(s.reviewed ?? s.sent))) return;
  if (!/\b(?:this|current) batch\b/i.test(question) ||
      !/\b(?:not supplied|not visible|not included|absent|not provided|missing)\b/i.test(question)) return;
  const ids = [...new Set(question.match(/\bR\d+\b/g))];
  if (!ids.length || ids.some(id => !references.sheets.some(s => s.reference === id))) return;
  return 'All ' + references.selected + ' selected sheets were reviewed across batches. Check the remaining evidence concerns in the original observation.';
}
