export const pitchGeometrySql = [
  "x0",
  "y0",
  "z0",
  "vx0",
  "vy0",
  "vz0",
  "ax",
  "ay",
  "az",
  "cross_plate_x",
  "cross_plate_y",
  "speed_kph",
]
  .map(
    (c) =>
      `CASE WHEN p.${c} > '-Infinity'::float8 AND p.${c} < 'Infinity'::float8 THEN p.${c} ELSE NULL END AS "${c.replace(/_([a-z])/gu, (_, s: string) => s.toUpperCase())}"`,
  )
  .join(",");

export const pitchEligibilitySql =
  "(p.pitch_call NOT IN ('hit_by_pitch','foul_bunt') AND NOT COALESCE(pa.is_bunt,FALSE) AND pa.result IS DISTINCT FROM 'intentional_walk')";

function lastPitches(source: "pitch_facts") {
  return `last_pitches AS (
  SELECT DISTINCT ON (q.game_id,q.revision,q.plate_appearance_event_id) q.*
  FROM ${source} q JOIN selected_pas s ON s.game_id=q.game_id AND s.revision=q.revision AND s.pa_id=q.plate_appearance_event_id
  WHERE q.pitch_call<>'no_pitch'
  ORDER BY q.game_id,q.revision,q.plate_appearance_event_id,q.pitch_sequence DESC
)`;
}
export const commonLastPitches = lastPitches("pitch_facts");
