import type { Play } from "./facts.ts";
import {
  addBatting,
  battingStatistics,
  emptyBattingTotals,
} from "./engine/rates.ts";
export { battingStatistics, type BattingRateInputs } from "./engine/rates.ts";

export function batting(rows: readonly Play[]) {
  const result = emptyBattingTotals();
  for (const p of rows)
    addBatting(result, {
      plateAppearances: p.pa,
      atBats: p.ab,
      hits: Number(p.bases > 0),
      doubles: Number(p.bases === 2),
      triples: Number(p.bases === 3),
      homeRuns: Number(p.bases === 4),
      walks: p.walk,
      strikeouts: p.k,
      hitByPitch: p.hbp,
      sacrificeFlies: p.sf,
    });
  return battingStatistics(result);
}
