import type { Calibration, Point } from './calibration.ts';

export const fixtureTypes = ['Toilet', 'Sink', 'Urinal', 'Shower', 'Bathtub', 'Floor drain', 'Drinking fountain', 'Other fixture'] as const;
export type FixtureType = typeof fixtureTypes[number];
export type FixtureSuggestion = {
  type: FixtureType;
  room: string | null;
  confidence: 'high' | 'medium' | 'low';
  evidence: string;
  uncertainty: string | null;
  box: { x: number; y: number; width: number; height: number };
  point: Point;
};
export type Detection = { fixtures: FixtureSuggestion[]; questions: string[] };
export type DraftingPin = {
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
  release: string;
};
export type FixtureReview = {
  fixtures: { index: number; type: FixtureType | null }[];
  questions: { index: number; resolution: string }[];
  note: string;
};
export type AiJobView = {
  id: string;
  prompt: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  attempts: number;
  error: string | null;
  result: Detection | null;
  decision: 'applied' | 'discarded' | null;
  stale: boolean;
  model: string;
  chargeCents: number | null;
  evidenceUrl: string;
  sheetAspect: number;
  usage: { inputTokens: number; outputTokens: number } | null;
};

export type AiUsageView = {
  priceCents: number | null;
  totals: { analyses: number; inputTokens: number; outputTokens: number; chargeCents: number; unpriced: number };
  requests: {
    id: string; date: string; project: string; user: string; model: string; status: 'succeeded' | 'failed';
    inputTokens: number | null; outputTokens: number | null; complete: boolean | null; chargeCents: number | null;
  }[];
};
