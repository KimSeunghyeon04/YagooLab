export type BattingValueInputs = {
  atBats: number;
  hits: number;
  doubles: number;
  triples: number;
  homeRuns: number;
  walks: number;
  intentionalWalks: number;
  hitByPitch: number;
  sacrificeFlies: number;
};
export type RunWeights = readonly [
  walk: number,
  hitByPitch: number,
  single: number,
  double: number,
  triple: number,
  homeRun: number,
];
export interface BattingValueReference {
  readonly weights: RunWeights;
  readonly leagueRate: number;
  readonly standardDeviation: number;
}

export function battingValueOpportunities(row: BattingValueInputs): number {
  return row.atBats + (row.walks - row.intentionalWalks) + row.hitByPitch + row.sacrificeFlies;
}

export function battingValuePerOpportunity(row: BattingValueInputs, weights: RunWeights) {
  const unintentionalWalks = row.walks - row.intentionalWalks;
  const opportunities = battingValueOpportunities(row);
  if (opportunities === 0) return null;
  const singles = row.hits - row.doubles - row.triples - row.homeRuns;
  const [walk, hitByPitch, single, double, triple, homeRun] = weights;
  return (
    (walk * unintentionalWalks +
      hitByPitch * row.hitByPitch +
      single * singles +
      double * row.doubles +
      triple * row.triples +
      homeRun * row.homeRuns) /
    opportunities
  );
}

export function leagueBattingValueReference(
  league: BattingValueInputs,
  players: readonly BattingValueInputs[],
  weights: RunWeights,
  minimumOpportunities: number,
): BattingValueReference | undefined {
  if (!Number.isSafeInteger(minimumOpportunities) || minimumOpportunities < 1)
    throw new RangeError("Invalid opportunity threshold");
  const leagueRate = battingValuePerOpportunity(league, weights);
  if (leagueRate === null) return undefined;
  let count = 0;
  let mean = 0;
  let sumSquaredDeviations = 0;
  for (const player of players) {
    if (battingValueOpportunities(player) < minimumOpportunities) continue;
    const rate = battingValuePerOpportunity(player, weights);
    if (rate === null) continue;
    const delta = rate - mean;
    count += 1;
    mean += delta / count;
    sumSquaredDeviations += delta * (rate - mean);
  }
  if (count < 2 || sumSquaredDeviations <= 0) return undefined;
  return { weights, leagueRate, standardDeviation: Math.sqrt(sumSquaredDeviations / count) };
}

export function relativeBattingValue(
  row: BattingValueInputs,
  reference: BattingValueReference | undefined,
): number | null {
  if (reference === undefined) return null;
  const rate = battingValuePerOpportunity(row, reference.weights);
  return rate === null ? null : (rate - reference.leagueRate) / reference.standardDeviation;
}

export function relativePitchingValue(
  allowed: BattingValueInputs | undefined,
  reference: BattingValueReference | undefined,
): number | null {
  const value = allowed === undefined ? null : relativeBattingValue(allowed, reference);
  return value === null ? null : 0 - value;
}

export function careerRelativeValue(
  seasons: readonly (readonly [score: number | null, opportunities: number])[],
): number | null {
  let weightedScore = 0;
  let total = 0;
  for (const [score, opportunities] of seasons) {
    if (opportunities === 0) continue;
    if (score === null) return null;
    weightedScore += score * opportunities;
    total += opportunities;
  }
  return total === 0 ? null : weightedScore / total;
}
