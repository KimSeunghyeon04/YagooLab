export type FipWeights = readonly [homeRun: number, walkOrHitByPitch: number, strikeout: number];

export interface FipInputs {
  outsRecorded: number;
  walks: number;
  hitByPitch: number;
  strikeouts: number;
}

export interface FipReference {
  weights: FipWeights;
  constant: number;
}

function rawFip(
  { outsRecorded, walks, hitByPitch, strikeouts }: FipInputs,
  homeRuns: number,
  [hrWeight, freePassWeight, strikeoutWeight]: FipWeights,
): number | null {
  if (outsRecorded === 0) return null;
  return (
    (3 *
      (hrWeight * homeRuns +
        freePassWeight * (walks + hitByPitch) +
        strikeoutWeight * strikeouts)) /
    outsRecorded
  );
}

export function fipReference(
  weights: FipWeights,
  league: FipInputs & { homeRuns: number; earnedRuns: number | null },
): FipReference | undefined {
  if (league.earnedRuns === null) return undefined;
  const raw = rawFip(league, league.homeRuns, weights);
  if (raw === null) return undefined;
  return { weights, constant: (27 * league.earnedRuns) / league.outsRecorded - raw };
}

export function pitchingFip(
  row: FipInputs & { battersFaced: number },
  homeRuns: number | undefined,
  reference: FipReference | undefined,
): number | null {
  if (reference === undefined || (homeRuns === undefined && row.battersFaced > 0)) return null;
  const raw = rawFip(row, homeRuns ?? 0, reference.weights);
  return raw === null ? null : raw + reference.constant;
}
