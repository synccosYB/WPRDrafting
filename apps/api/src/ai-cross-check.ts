import { AiProviderError, parseDetection } from './ai-provider.ts';
import type { AiProvider } from './ai-provider.ts';
import type { FixtureSuggestion } from '../../../src/domain/ai-drafting.ts';

type Observation = { model: string; fixture: FixtureSuggestion };
type Location = { observations: Observation[]; ambiguous: boolean };

export function fixtureModels(primary: string, reviewers = '') {
  return [...new Set([primary, ...reviewers.split(',')].map((model) => model.trim()).filter(Boolean))].slice(0, 3);
}

export function sameLocation(a: FixtureSuggestion, b: FixtureSuggestion) {
  const left = Math.max(a.box.x, b.box.x);
  const top = Math.max(a.box.y, b.box.y);
  const right = Math.min(a.box.x + a.box.width, b.box.x + b.box.width);
  const bottom = Math.min(a.box.y + a.box.height, b.box.y + b.box.height);
  return right - left >= Math.min(a.box.width, b.box.width) / 2 &&
    bottom - top >= Math.min(a.box.height, b.box.height) / 2 &&
    Math.abs(a.point.x - b.point.x) <= Math.min(a.box.width, b.box.width) / 2 &&
    Math.abs(a.point.y - b.point.y) <= Math.min(a.box.height, b.box.height) / 2;
}

function place(locations: Location[], observation: Observation) {
  const matches = locations.filter(({ observations }) =>
    observations.every(({ fixture }) => sameLocation(fixture, observation.fixture)));
  const [match] = matches;
  if (matches.length === 1 && match && !match.observations.some(({ model }) => model === observation.model)) {
    match.observations.push(observation);
    return;
  }
  for (const location of matches) location.ambiguous = true;
  locations.push({ observations: [observation], ambiguous: matches.length > 0 });
}

function reconcile({ observations, ambiguous }: Location, configured: number): FixtureSuggestion {
  const first = observations[0]!.fixture;
  const fixtures = observations.map(({ fixture }) => fixture);
  const referenceEvidence = [...new Map(fixtures.flatMap(({ referenceEvidence }) => referenceEvidence ?? [])
    .map((evidence) => [evidence.reference, evidence])).values()].slice(0, 3);
  const types = [...new Set(fixtures.map(({ type }) => type))];
  const rooms = new Set(fixtures.map(({ room }) => room?.toLowerCase()));
  const questions = [
    ambiguous ? 'Check overlapping detections for duplicate or adjacent fixtures.' : '',
    types.length > 1 ? `Check fixture type. Specialists reported ${types.join(', ')}.` : '',
    rooms.size > 1 ? 'Specialists disagreed on the room label.' : '',
    observations.length < configured ? `Confirmed by ${observations.length} of ${configured} configured analysis passes. Check the symbol and position.` : '',
    ...new Set(fixtures.flatMap(({ uncertainty }) => uncertainty ? [uncertainty] : [])),
  ].filter(Boolean).join(' ');
  return {
    ...first,
    ...(referenceEvidence.length > 0 ? { referenceEvidence } : {}),
    room: rooms.size > 1 ? null : first.room,
    confidence: fixtures.some(({ confidence }) => confidence === 'low') ? 'low' :
      questions || fixtures.some(({ confidence }) => confidence === 'medium') ? 'medium' : 'high',
    uncertainty: questions.length > 300 ? questions.slice(0, 296) + '…' : questions || null,
  };
}

export function crossCheckFixtures(primary: AiProvider, reviewers: AiProvider[]): AiProvider {
  if (!reviewers.length) return primary;
  const providers = [primary, ...reviewers];
  return {
    model: providers.map(({ model }) => model).join(' + '),
    async detect(input) {
      const results = await Promise.allSettled(providers.map(async (provider) => {
        const response = await provider.detect(input);
        return { ...response, output: parseDetection(response.output) };
      }));
      const locations: Location[] = [];
      const unavailable: string[] = [];
      const questions = new Set<string>();
      const receipts: string[] = [];
      let inputTokens = 0, outputTokens = 0, providerCostNanoUsd = 0, pricedPasses = 0;
      for (const [index, result] of results.entries()) {
        const { model } = providers[index]!;
        if (result.status === 'rejected') {
          unavailable.push(model);
          continue;
        }
        const { output, usage } = result.value;
        for (const question of output.questions) questions.add(question);
        for (const fixture of output.fixtures) place(locations, { model, fixture });
        if (usage) {
          receipts.push(usage.providerRequestId);
          inputTokens += usage.inputTokens;
          outputTokens += usage.outputTokens;
          if (usage.providerCostNanoUsd != null && usage.complete !== false) {
            providerCostNanoUsd += usage.providerCostNanoUsd;
            pricedPasses++;
          }
        }
      }
      if (unavailable.length === providers.length) {
        throw new AiProviderError('No configured analysis pass returned a usable analysis.', results.some((result) =>
          result.status === 'rejected' && result.reason instanceof AiProviderError && result.reason.retryable));
      }
      if (unavailable.length) questions.add(`Cross-check incomplete. ${unavailable.length} analysis pass(es) did not return usable evidence. Verify the full sheet manually.`.slice(0, 300));
      if (locations.length > 40 || questions.size > 12) {
        throw new AiProviderError('The analysis returned too many locations or questions for one review. Analyze a more focused portion of the plan.');
      }
      return {
        output: { fixtures: locations.map((location) => reconcile(location, providers.length)), questions: [...questions] },
        partial: unavailable.length > 0,
        usage: receipts.length ? { providerRequestId: receipts.join(', '), inputTokens, outputTokens,
          complete: receipts.length === providers.length,
          providerCostNanoUsd: pricedPasses === providers.length ? providerCostNanoUsd : null } : undefined,
      };
    },
  };
}
