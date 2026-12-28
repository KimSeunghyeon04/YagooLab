import type { MatchupModel, PitchQualityModel, PitchQualityRow } from "@bw/contracts";
import { prepareQualityRows, qualityPolicy } from "./pitch-quality-features.js";
import { trainMatchupModel as train } from "@bw/engine/matchup-training.js";
export function trainMatchupModel(
  rows: readonly PitchQualityRow[],
  base: PitchQualityModel,
  baseModelHash: string,
  sourceHash: string,
): MatchupModel {
  return train(prepareQualityRows(rows), base, baseModelHash, sourceHash, qualityPolicy);
}
