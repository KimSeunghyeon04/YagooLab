const ratio = (n: number, d: number) => (d === 0 ? null : n / d);
export type BattingRateInputs = {
  hits: number;
  doubles: number;
  triples: number;
  homeRuns: number;
  atBats: number;
  walks: number;
  hitByPitch: number;
  sacrificeFlies: number;
  plateAppearances: number;
  strikeouts: number;
};
export function battingStatistics<T extends BattingRateInputs>(row: T) {
  const totalBases = row.hits + row.doubles + 2 * row.triples + 3 * row.homeRuns;
  const obpDenominator = row.atBats + row.walks + row.hitByPitch + row.sacrificeFlies;
  const obp = ratio(row.hits + row.walks + row.hitByPitch, obpDenominator),
    slg = ratio(totalBases, row.atBats);
  return {
    ...row,
    totalBases,
    obpDenominator,
    avg: ratio(row.hits, row.atBats),
    obp,
    slg,
    ops: obp === null || slg === null ? null : obp + slg,
    kRate: ratio(row.strikeouts, row.plateAppearances),
    bbRate: ratio(row.walks, row.plateAppearances),
  };
}

export type PitchingRateInputs = {
  games: number;
  knownErGames: number;
  knownErOuts: number;
  knownEarnedRuns: number;
  battersFaced: number;
  walks: number;
  strikeouts: number;
};
export function pitchingStatistics<T extends PitchingRateInputs>(row: T) {
  const knownGamesEra = ratio(row.knownEarnedRuns * 27, row.knownErOuts);
  const kRate = ratio(row.strikeouts, row.battersFaced),
    bbRate = ratio(row.walks, row.battersFaced);
  return {
    ...row,
    era: row.knownErGames === row.games ? knownGamesEra : null,
    knownGamesEra,
    kRate,
    bbRate,
    kMinusBbRate: kRate === null || bbRate === null ? null : kRate - bbRate,
  };
}

export function emptyBattingTotals(): BattingRateInputs {
  return {
    plateAppearances: 0,
    atBats: 0,
    hits: 0,
    doubles: 0,
    triples: 0,
    homeRuns: 0,
    walks: 0,
    hitByPitch: 0,
    sacrificeFlies: 0,
    strikeouts: 0,
  };
}
export function addBatting(totals: BattingRateInputs, row: BattingRateInputs) {
  totals.plateAppearances += row.plateAppearances;
  totals.atBats += row.atBats;
  totals.hits += row.hits;
  totals.doubles += row.doubles;
  totals.triples += row.triples;
  totals.homeRuns += row.homeRuns;
  totals.walks += row.walks;
  totals.hitByPitch += row.hitByPitch;
  totals.sacrificeFlies += row.sacrificeFlies;
  totals.strikeouts += row.strikeouts;
}
export function aggregateBatting(rows: readonly BattingRateInputs[]) {
  const totals = emptyBattingTotals();
  for (const row of rows) addBatting(totals, row);
  return battingStatistics(totals);
}
export type PitchingLine = PitchingRateInputs & { outsRecorded: number; pitches: number | null };
// Inputs must already be disjoint at the selected game and subject grain.
export function aggregatePitching(rows: readonly PitchingLine[]) {
  const totals: PitchingLine = {
    games: 0,
    battersFaced: 0,
    outsRecorded: 0,
    walks: 0,
    strikeouts: 0,
    pitches: 0,
    knownErGames: 0,
    knownErOuts: 0,
    knownEarnedRuns: 0,
  };
  for (const row of rows) {
    totals.games += row.games;
    totals.battersFaced += row.battersFaced;
    totals.outsRecorded += row.outsRecorded;
    totals.walks += row.walks;
    totals.strikeouts += row.strikeouts;
    totals.pitches =
      totals.pitches === null || row.pitches === null ? null : totals.pitches + row.pitches;
    totals.knownErGames += row.knownErGames;
    totals.knownErOuts += row.knownErOuts;
    totals.knownEarnedRuns += row.knownEarnedRuns;
  }
  return pitchingStatistics(totals);
}
export const observation = (
  value: number | null,
  numerator: number | null = null,
  denominator: number | null = null,
) => ({ value, numerator, denominator });
type Observation = ReturnType<typeof observation>;
export function compareObservations(first: Observation, second: Observation, comparable = true) {
  return {
    first,
    second,
    difference:
      !comparable || first.value === null || second.value === null
        ? null
        : second.value - first.value,
  };
}
export function compareBattingLines(
  a: readonly BattingRateInputs[],
  b: readonly BattingRateInputs[],
) {
  const first = aggregateBatting(a),
    second = aggregateBatting(b);
  const metric = (read: (line: typeof first) => Observation) =>
    compareObservations(read(first), read(second));
  return {
    plateAppearances: metric((r) => observation(r.plateAppearances)),
    avg: metric((r) => observation(r.avg, r.hits, r.atBats)),
    obp: metric((r) => observation(r.obp, r.hits + r.walks + r.hitByPitch, r.obpDenominator)),
    slg: metric((r) => observation(r.slg, r.totalBases, r.atBats)),
    ops: metric((r) => observation(r.ops)),
    kRate: metric((r) => observation(r.kRate, r.strikeouts, r.plateAppearances)),
    bbRate: metric((r) => observation(r.bbRate, r.walks, r.plateAppearances)),
  };
}
export function comparePitchingLines(a: readonly PitchingLine[], b: readonly PitchingLine[]) {
  const first = aggregatePitching(a),
    second = aggregatePitching(b);
  const metric = (read: (line: typeof first) => Observation) =>
    compareObservations(read(first), read(second));
  return {
    battersFaced: metric((r) => observation(r.battersFaced)),
    outsRecorded: metric((r) => observation(r.outsRecorded)),
    pitches: metric((r) => observation(r.pitches)),
    era: metric((r) => observation(r.era, r.knownEarnedRuns * 27, r.knownErOuts)),
    knownGamesEra: metric((r) =>
      observation(r.knownGamesEra, r.knownEarnedRuns * 27, r.knownErOuts),
    ),
    knownErGames: metric((r) => observation(r.knownErGames, r.knownErGames, r.games)),
    kRate: metric((r) => observation(r.kRate, r.strikeouts, r.battersFaced)),
    bbRate: metric((r) => observation(r.bbRate, r.walks, r.battersFaced)),
    kMinusBbRate: metric((r) =>
      observation(r.kMinusBbRate, r.strikeouts - r.walks, r.battersFaced),
    ),
  };
}
