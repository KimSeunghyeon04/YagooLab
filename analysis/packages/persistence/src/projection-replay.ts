import type { TrackingCandidate } from "@bw/contracts";
import { half, number, stance, text, trackingNumbersFromRow } from "./projection-values.js";
import type { ProjectionRow } from "./projection.js";

export function linkedReplayTracking(
  row: ProjectionRow,
  pitch: ProjectionRow,
  pitchId: string,
): TrackingCandidate {
  return {
    trackingId: text(row.tracking_id),
    source: {
      endpoint: text(row.source_endpoint),
      blockIndex: number(row.source_block_index),
      rowIndex: number(row.source_row_index),
    },
    ...(row.source_pitch_id === null ? {} : { sourcePitchId: text(row.source_pitch_id) }),
    sourcePitchOrdinal: row.source_pitch_ordinal === null ? null : number(row.source_pitch_ordinal),
    sequence: number(row.tracking_sequence),
    inning: number(pitch.inning),
    half: half(pitch.half),
    ...(pitch.plate_appearance_event_id === null
      ? {}
      : { plateAppearanceEventId: text(pitch.plate_appearance_event_id) }),
    ...(row.pitcher_id === null ? {} : { pitcherId: text(row.pitcher_id) }),
    ...(row.batter_id === null ? {} : { batterId: text(row.batter_id) }),
    ...(row.observed_at === null ? {} : { observedAt: text(row.observed_at) }),
    ...(row.stance === null ? {} : { stance: stance(row.stance) }),
    ...trackingNumbersFromRow(row),
    resolution: { kind: "linked", pitchEventId: pitchId },
  };
}
