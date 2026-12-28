import { commonPitchFacts, commonPitchRows, pitchQuery, type PitchClient } from "./pitch-source.js";
import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import {
  WorkloadAppearanceSchema,
  type AnalysisScope,
  type WorkloadAppearance,
} from "@bw/contracts";

const appearanceIdentities = Type.Array(
  Type.Object(
    { gameId: Type.String(), revision: Type.Integer(), inHistory: Type.Boolean() },
    { additionalProperties: false },
  ),
);
export interface WorkloadHistoryCache {
  load(key: string, read: () => Promise<WorkloadAppearance[]>): Promise<WorkloadAppearance[]>;
}

/** Both workload consumers use all collected appearance history and the scoped target games. */
export async function readWorkloadContext(
  client: PitchClient,
  scope: AnalysisScope,
  pitcherId: string,
  cache?: WorkloadHistoryCache,
) {
  const { sources, manifest } = await client.readSource(scope);
  const cutoff = scope.dateTo ?? `${scope.season}-12-31`;
  const identities = Value.Decode(
    appearanceIdentities,
    (
      await pitchQuery(
        client,
        `SELECT r.game_id AS "gameId",r.source_revision AS revision,r.game_date<=$2::date AS "inHistory"
      FROM stat_games r JOIN stat_pitching f USING(game_id,revision)
      WHERE f.player_id=$1 AND (r.game_date<=$2::date OR r.game_id=ANY($3::text[]))
      ORDER BY r.game_id COLLATE "C",r.source_revision`,
        [pitcherId, cutoff, sources.map(({ gameId }) => gameId)],
      )
    ).rows,
  );
  const revisions = new Map(identities.map(({ gameId, revision }) => [gameId, revision]));
  const selected = sources
    .filter(({ gameId, revision }) => revisions.get(gameId) === revision)
    .map(({ gameId }) => gameId);
  const historyRevisions = identities
    .filter((entry) => entry.inHistory)
    .map(({ gameId, revision }) => ({ game_id: gameId, revision }));
  const readHistory = () => readWorkloadHistory(client, pitcherId, historyRevisions);
  const history = await (cache?.load(
    JSON.stringify([client.snapshot.hash, pitcherId, historyRevisions]),
    readHistory,
  ) ?? readHistory());
  return { manifest, history, selected };
}

async function readWorkloadHistory(
  client: PitchClient,
  pitcherId: string,
  revisions: { game_id: string; revision: number }[],
) {
  if (revisions.length === 0) return [];
  // Match the public revision in the request, then join all facts by their internal revision.

  const raw = await pitchQuery(
    client,
    `WITH selected AS MATERIALIZED (
       SELECT DISTINCT game_id,revision FROM json_to_recordset($2::json) AS mapped(game_id text,revision integer)
     ), appearances AS MATERIALIZED (
       SELECT f.game_id,f.revision,${"r.source_revision"} AS source_revision,
         r.game_date,f.player_id,f.side,f.pitches,f.batters_faced,f.outs_recorded
       FROM selected
       ${`JOIN stat_games r ON r.game_id=selected.game_id AND r.source_revision=selected.revision
       JOIN stat_pitching f ON f.game_id=r.game_id AND f.revision=r.revision AND f.player_id=$1`}
     ), starters AS (
       SELECT s.game_id,s.revision,s.side,count(DISTINCT s.player_id) AS n,min(s.player_id COLLATE "C") AS id
       FROM appearances a
       JOIN ${"stat_roster"} s USING(game_id,revision,side)
       JOIN ${"stat_positions"} rp USING(game_id,revision,side,roster_index)
       -- Both databases preserve roster positions as recorded. A position alone
       -- never identifies a starter, and a player may have multiple position rows.
       WHERE s.starter AND upper(btrim(rp.position)) IN ('P','1','투수','선발투수')
       GROUP BY s.game_id,s.revision,s.side
     )
    SELECT f.game_id AS "gameId",f.source_revision AS revision,to_char(f.game_date,'YYYY-MM-DD') AS "gameDate",
      t.team_id AS "teamId",t.team_name AS "teamName",f.side,
      CASE WHEN starter.n=1 THEN CASE WHEN starter.id=f.player_id THEN 'starter' ELSE 'relief' END ELSE 'unknown' END AS role,
      f.pitches,f.batters_faced AS "battersFaced",f.outs_recorded AS outs
    FROM appearances f
    JOIN ${"stat_teams"} t USING(game_id,revision,side)
    LEFT JOIN starters starter USING(game_id,revision,side)
    ORDER BY f.game_date,f.game_id COLLATE "C"`,
    [pitcherId, JSON.stringify(revisions)],
  );
  return Value.Decode(Type.Array(WorkloadAppearanceSchema), raw.rows);
}

/** Number all actual pitches before filtering on tracking, count or matchup eligibility. */
export function workloadPitchSql(client: PitchClient) {
  const source = `selected_games AS MATERIALIZED (
    SELECT game_id,source_revision AS revision,revision AS fact_revision,dataset_id,snapshot_id,
      season,game_date,stadium,venue_id,game_status FROM stat_games WHERE game_id=ANY($1::text[])
  ), ${commonPitchFacts}, ${commonPitchRows("p.actual AND p.pitcher_id=$2")},`;
  return {
    allPitches: "pitch_facts",
    selected: `${source} selected_pitches AS MATERIALIZED (
      SELECT p.game_id,p.revision,p.pitch_id,p.pitch_sequence,p.plate_appearance_event_id,
        p.batter_id,p.pitch_type,p.speed_kph,p.swing,p.whiff,p.half,p.before_balls,p.before_strikes,
        ${"p.stance FROM pitch_rows p"}
    )`,
  };
}
