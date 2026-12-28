export function modelFacts(
  table:
    | "play"
    | "game_state"
    | "occupied_base"
    | "movement"
    | "plate_appearance"
    | "pitch"
    | "game_team"
    | "play_event"
    | "substitution",
  columns: string,
) {
  // The PA view also joins terminal pitch facts. Join the selected games as a set
  // so a whole season of finishes is never scanned once per game.
  if (table === "plate_appearance")
    return `SELECT g.game_id,g.revision,${columns} FROM games g JOIN analysis_v1.plate_appearance a ON a.dataset_id=g.dataset_id AND a.unit_id=g.game_id AND a.revision=g.fact_revision`;
  return `SELECT g.game_id,g.revision,v.* FROM games g CROSS JOIN LATERAL (
 SELECT ${columns} FROM analysis_v1.${table}
 WHERE dataset_id=g.dataset_id AND unit_id=g.game_id AND revision=g.fact_revision OFFSET 0
 ) v`;
}

export const currentModelGames = `SELECT dataset_id,game_id,revision AS fact_revision,source_revision AS revision,game_date,season,game_status,scheduled_innings,stadium,document_hash,normal_end,competition,venue_id FROM stat_games`;

// A replay link names a source revision. A corrected game can bind an earlier
// revision to a different dataset, so resolve its full history key first.
export const historicalModelGames = `SELECT h.facts_dataset_id AS dataset_id,r.game_id,h.facts_revision AS fact_revision,
 h.source_revision AS revision,g.official_date AS game_date,g.season,g.status AS game_status,
 g.scheduled_innings,h.document_hash,h.projection_hash,g.normal_end,r.competition
 FROM stat_games r JOIN analysis_v1.game_history h ON h.dataset_id=r.dataset_id
 AND h.snapshot_id=r.snapshot_id AND h.unit_id=r.game_id
 JOIN analysis_v1.game g ON g.dataset_id=h.facts_dataset_id AND g.unit_id=h.unit_id AND g.revision=h.facts_revision`;
