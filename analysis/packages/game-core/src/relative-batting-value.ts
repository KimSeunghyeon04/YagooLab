import {
  leagueBattingValueReference as referenceFromTotals,
  type BattingValueInputs,
  type RunWeights,
} from "@bw/engine/relative-value.js";
export {
  battingValueOpportunities,
  careerRelativeValue,
  relativeBattingValue,
  relativePitchingValue,
  type BattingValueReference,
} from "@bw/engine/relative-value.js";

export type { RunWeights };

export function leagueBattingValueReference(
  league: BattingValueInputs,
  players: readonly BattingValueInputs[],
  weights: RunWeights,
  minimum: number,
) {
  return referenceFromTotals(league, players, weights, minimum);
}
