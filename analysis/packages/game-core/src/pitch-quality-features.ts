import { baselineType } from "./league.js";
import { leagueRules } from "./league.js";
import { createHash } from "node:crypto";
import {
  canonicalStringify,
  PITCH_CALIBRATION_PARAMETERS,
  type PitchQualityRow,
} from "@bw/contracts";
import { alignPitchTrajectory } from "@bw/engine/pitch-trajectory.js";
import { observedPitchLocation } from "./pitch-location.js";
import type { QualityPrepared } from "@bw/engine/pitch-quality-features.js";
export { qualityCohort } from "@bw/engine/pitch-quality-features.js";
const qualityHash = (value: unknown) =>
  createHash("sha256").update(canonicalStringify(value)).digest("hex");
export const qualityPolicy = {
  get firstSeason() {
    return leagueRules().first;
  },
  get referenceType() {
    return baselineType() ?? "";
  },
  hash: qualityHash,
};
export function prepareQualityRows(
  rows: readonly PitchQualityRow[],
  geometry = true,
): QualityPrepared[] {
  return rows.map((r) => {
    const location = geometry ? observedPitchLocation(r) : null;
    return {
      gameId: r.gameId,
      revision: r.revision,
      pitchId: r.pitchId,
      gameDate: r.gameDate,
      season: r.season,
      pitcherId: r.pitcherId,
      batterId: r.batterId,
      parkId: r.parkId,
      pitchType: r.pitchType,
      stance: r.stance,
      balls: r.balls,
      strikes: r.strikes,
      swing: r.swing,
      whiff: r.whiff,
      calledStrike: r.calledStrike,
      eligible: r.eligible,
      speedKph: r.speedKph,
      trajectory:
        geometry && r.supported && r.trackingId !== null
          ? alignPitchTrajectory({ ...r, crossPlateY: PITCH_CALIBRATION_PARAMETERS.plateYFeet })
          : null,
      location: location === null ? null : { x: location.normalizedX, z: location.normalizedZ },
    };
  });
}
