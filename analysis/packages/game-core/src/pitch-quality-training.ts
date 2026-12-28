import type { PitchQualityModel, PitchQualityPreprocessing, PitchQualityRow } from "@bw/contracts";
import { prepareQualityRows, qualityPolicy } from "./pitch-quality-features.js";
import { trainPitchQuality as train } from "@bw/engine/pitch-quality-training.js";
export function trainPitchQuality(
  rows: readonly PitchQualityRow[],
  profiles: PitchQualityPreprocessing["profiles"],
  sourceHash: string,
  through: number,
): PitchQualityModel {
  return train(prepareQualityRows(rows), profiles, sourceHash, through, qualityPolicy);
}
