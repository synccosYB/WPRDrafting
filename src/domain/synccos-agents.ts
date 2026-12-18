// Public functional identities, deliberately independent of any provider or model.
export const agentNames = {
  automatic:'Automatic',
  'plan-analyst':'SyncCOS Plan Analyst',
  'drafting':'SyncCOS Drafting Specialist',
  'coordination':'SyncCOS Coordination Specialist',
  'clash-detection':'SyncCOS Clash Detection Specialist',
  'accuracy':'SyncCOS Accuracy Inspector',
  'quality':'SyncCOS Quality Reviewer',
} as const;
export type SyncCosAgent = keyof typeof agentNames;
export const draftingAgentChoices = ['automatic','drafting','plan-analyst'] as const;
export type DraftingAgentChoice = typeof draftingAgentChoices[number];
export type DraftingAgent = Exclude<DraftingAgentChoice,'automatic'>;
export const effectiveDraftingAgent=(choice:DraftingAgentChoice|undefined):DraftingAgent=>choice==='plan-analyst'?'plan-analyst':'drafting';
