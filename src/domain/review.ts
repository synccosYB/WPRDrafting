import type { PlanAcceptance } from './plan-acceptance.ts';

export type ReviewStatus = 'draft' | 'submitted' | 'approved' | 'rejected';

export type RevisionReview = {
  status: ReviewStatus;
  submissionId: string | null;
  reason: string | null;
  canDecide: boolean;
  acceptance: PlanAcceptance;
};

export const reviewLabels: Record<ReviewStatus, string> = {
  draft: 'Draft', submitted: 'In review', approved: 'Approved', rejected: 'Returned',
};
