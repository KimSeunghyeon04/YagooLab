import { baselineType, leagueRules } from "@bw/game-core";
import {
  PITCH_ANALYSIS_MODEL_VERSION,
  PITCH_CALIBRATION_PARAMETERS as calibration,
  PITCH_SEQUENCE_PLANE_FEET,
  canonicalStringify,
} from "@bw/contracts";
import { PITCH_COMPARISON_START_FEET } from "@bw/game-core";
import { calibrationAnchor, standardAnalysisVenueIds } from "./analysis-venues.js";
import type { PitchClient } from "./pitch-source.js";

// These versions have fixed preprocessing and cache keys. A newly published
// reference must not silently change the meaning of a stored model.
export async function checkPitchReferences(
  client: PitchClient,
  first: number,
  last: number,
  competition: string,
  includeCalibration: boolean,
) {
  const { rows } = await client.query(
    `
 WITH seasons AS (SELECT DISTINCT season,dataset_id,snapshot_id,competition FROM stat_games
 WHERE season BETWEEN $1 AND $2 AND competition=$3)
 SELECT s.season,k.kind,r.method_version,t.reference_pitch_type_id,t.start_y_ft,t.middle_y_ft,t.comparison_y_ft,
 c.anchor_venue_id,c.window_days,c.half_life_days,c.min_cell_pitches,c.max_cell_weight,c.min_games,c.min_pitchers,
 (SELECT string_agg(v.venue_id,',' ORDER BY v.venue_id COLLATE "C") FROM analysis_v1.calibration_venue v
 WHERE v.dataset_id=r.dataset_id AND v.snapshot_id=r.snapshot_id AND v.ref_id=r.ref_id) AS venues
 FROM seasons s CROSS JOIN (VALUES ('trajectory_rule'),('calibration_rule')) k(kind)
 LEFT JOIN analysis_v1.reference_set r ON r.dataset_id=s.dataset_id AND r.snapshot_id=s.snapshot_id AND r.season=s.season AND r.competition=s.competition AND r.kind=k.kind
 LEFT JOIN analysis_v1.trajectory_rule t ON t.dataset_id=r.dataset_id AND t.snapshot_id=r.snapshot_id AND t.ref_id=r.ref_id
 LEFT JOIN analysis_v1.calibration_rule c ON c.dataset_id=r.dataset_id AND c.snapshot_id=r.snapshot_id AND c.ref_id=r.ref_id
 WHERE $4 OR k.kind='trajectory_rule'`,
    [first, last, competition, includeCalibration],
  );
  const seen = new Set<string>();
  for (const row of rows) {
    const key = row.season + "/" + row.kind;
    const trajectory = row.kind === "trajectory_rule";
    if (!row.method_version || (trajectory ? !baselineType() : !leagueRules().parks[row.season]))
      throw new UnsupportedReferenceError("선택한 시즌의 투구 분석 기준이 없습니다.");
    const actual = trajectory
      ? [
          row.method_version,
          row.reference_pitch_type_id,
          row.start_y_ft,
          row.middle_y_ft,
          row.comparison_y_ft,
        ]
      : [
          row.method_version,
          row.anchor_venue_id,
          row.window_days,
          row.half_life_days,
          row.min_cell_pitches,
          row.max_cell_weight,
          row.min_games,
          row.min_pitchers,
          row.venues,
        ];
    const expected = trajectory
      ? [
          "trajectory/" + PITCH_ANALYSIS_MODEL_VERSION,
          baselineType(),
          PITCH_COMPARISON_START_FEET,
          calibration.plateYFeet,
          PITCH_SEQUENCE_PLANE_FEET,
        ]
      : [
          "calibration/" + calibration.modelVersion,
          calibrationAnchor(row.season),
          calibration.windowDays,
          calibration.halfLifeDays,
          calibration.minCellPitches,
          calibration.maxCellWeight,
          calibration.minGames,
          calibration.minPitchers,
          standardAnalysisVenueIds(row.season).join(","),
        ];
    if (seen.has(key) || canonicalStringify(actual) !== canonicalStringify(expected))
      throw new UnsupportedReferenceError(
        "선택한 시즌의 투구 분석 기준을 지원하지 않습니다. " + key,
      );
    seen.add(key);
  }
}

export class UnsupportedReferenceError extends Error {}
