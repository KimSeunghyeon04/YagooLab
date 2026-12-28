import { type PitchClient, pitchQuery } from "./pitch-source.js";
import { modelFacts, currentModelGames, historicalModelGames } from "./model-facts.js";
import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import {
  AnalysisPlaySchema,
  AnalysisStateSchema,
  AnalysisMovementSchema,
  type AnalysisPlay,
} from "@bw/contracts";
const key = (row: { gameId: string; revision: number; sequence: number }) =>
  JSON.stringify([row.gameId, row.revision, row.sequence]);
const playIdentitySchema = Type.Pick(AnalysisPlaySchema, ["gameId", "revision", "sequence"]);
const movementRowsSchema = Type.Array(
  Type.Object(
    {
      gameId: Type.String(),
      revision: Type.Integer(),
      playSequence: Type.Integer(),
      ...AnalysisMovementSchema.properties,
    },
    { additionalProperties: false },
  ),
);
const stateColumns = [
  "inning",
  "half",
  "half_active",
  "balls",
  "strikes",
  "outs",
  "away_score",
  "home_score",
  "batter_id",
  "pitcher_id",
  "active_away_pitcher_id",
  "active_home_pitcher_id",
  "pa_start_event_id",
  ...[1, 2, 3].flatMap((n) => [`base${n}_runner_id`, `base${n}_pitcher_id`]),
];
function state(row: Record<string, unknown>, prefix: "before" | "after") {
  const get = (name: string) => row[`${prefix}_${name}`];
  return Value.Decode(AnalysisStateSchema, {
    inning: get("inning"),
    half: get("half"),
    halfActive: get("half_active"),
    balls: get("balls"),
    strikes: get("strikes"),
    outs: get("outs"),
    awayScore: get("away_score"),
    homeScore: get("home_score"),
    batterId: get("batter_id"),
    pitcherId: get("pitcher_id"),
    awayPitcherId: get("active_away_pitcher_id"),
    homePitcherId: get("active_home_pitcher_id"),
    paId: get("pa_start_event_id"),
    bases: [1, 2, 3].map((n) =>
      get(`base${n}_runner_id`) === null
        ? null
        : { runnerId: get(`base${n}_runner_id`), pitcherId: get(`base${n}_pitcher_id`) },
    ),
  });
}
/** Selected current revisions are captured by the caller's repeatable-read transaction. */
export async function readAnalysisPlays(
  client: PitchClient,
  gameIds: readonly string[],
  revision?: number,
  includeMovements = true,
): Promise<AnalysisPlay[]> {
  if (gameIds.length === 0) return [];

  const games =
    revision === undefined
      ? `${currentModelGames} WHERE game_id=ANY($1::text[])`
      : `${historicalModelGames} WHERE r.game_id=ANY($1::text[]) AND h.source_revision=$2`;
  const args = revision === undefined ? [gameIds] : [gameIds, revision];
  const [plays, movements] = await Promise.all([
    pitchQuery(client, commonPlays(games), args),
    includeMovements
      ? pitchQuery(client, commonMovements(games), args)
      : Promise.resolve({ rows: [] }),
  ]);
  const decoded = Value.Decode(movementRowsSchema, movements.rows);
  const grouped = new Map<string, AnalysisPlay["movements"]>();
  for (const row of decoded) {
    const { gameId, revision, playSequence, ...movement } = row,
      id = key({ gameId, revision, sequence: playSequence }),
      group = grouped.get(id) ?? [];
    group.push(movement);
    grouped.set(id, group);
  }
  return plays.rows.map((row) => {
    const identity = Value.Decode(playIdentitySchema, {
      gameId: row.gameId,
      revision: row.revision,
      sequence: row.sequence,
    });
    return Value.Decode(AnalysisPlaySchema, {
      ...identity,
      gameDate: row.gameDate,
      playId: row.playId,
      kind: row.kind,
      applied: row.applied,
      inning: row.inning,
      half: row.half,
      result: row.result,
      isBunt: row.isBunt,
      pitch:
        row.pitch_id === null
          ? null
          : { id: row.pitch_id, call: row.pitch_call, actual: row.actual, inPlay: row.in_play },
      before: state(row, "before"),
      after: state(row, "after"),
      movements: grouped.get(key(identity)) ?? [],
    });
  });
}

// Preserve the same strict row decoder for training and single-game evaluation.
function commonPlays(games: string) {
  const bases = [1, 2, 3].flatMap((n) =>
    ["runner_id", "responsible_pitcher_id"].map(
      (column) =>
        `max(${column}) FILTER(WHERE base_no=${n}) AS base${n}_${column.replace("responsible_", "")}`,
    ),
  );
  return `WITH games AS MATERIALIZED (${games}),
 plays AS MATERIALIZED (${modelFacts("play", "play_seq,play_id,kind,applied,inning,half,before_state_id,after_state_id")}),
 pas AS MATERIALIZED (${modelFacts("plate_appearance", "pa_id,start_event_id,completed,result,is_bunt")}),
 pitches AS MATERIALIZED (${modelFacts("pitch", "play_id,pitch_id,pitch_call,actual,in_play")}),
 runners AS MATERIALIZED (${modelFacts("occupied_base", "state_id,base_no,runner_id,responsible_pitcher_id")}),
 bases AS (SELECT game_id,revision,state_id,${bases.join(",")} FROM runners GROUP BY game_id,revision,state_id),
 raw_states AS MATERIALIZED (${modelFacts("game_state", "state_id,active_pa_id," + stateColumns.filter((c) => !c.startsWith("base") && c !== "pa_start_event_id").join(","))}),
 states AS MATERIALIZED (
 SELECT s.*,pa.start_event_id AS pa_start_event_id,${stateColumns
   .filter((c) => c.startsWith("base"))
   .map((c) => "b." + c)
   .join(",")}
 FROM raw_states s LEFT JOIN bases b USING(game_id,revision,state_id)
 LEFT JOIN pas pa ON pa.game_id=s.game_id AND pa.revision=s.revision AND pa.pa_id=s.active_pa_id)
 SELECT p.game_id AS "gameId",p.revision,to_char(g.game_date,'YYYY-MM-DD') AS "gameDate",p.play_id AS "playId",p.play_seq AS sequence,p.kind,p.applied,p.inning,p.half,
 ${["before", "after"].flatMap((prefix) => stateColumns.map((c) => `${prefix[0]}.${c} AS ${prefix}_${c}`)).join(",")},
 pa.result,pa.is_bunt AS "isBunt",pf.pitch_id,pf.pitch_call,pf.actual,pf.in_play
 FROM plays p JOIN games g USING(game_id,revision)
 LEFT JOIN states b ON b.game_id=p.game_id AND b.revision=p.revision AND b.state_id=p.before_state_id
 LEFT JOIN states a ON a.game_id=p.game_id AND a.revision=p.revision AND a.state_id=p.after_state_id
 LEFT JOIN pas pa ON p.kind='plate_result' AND pa.game_id=p.game_id AND pa.revision=p.revision AND pa.pa_id=b.active_pa_id AND pa.completed
 LEFT JOIN pitches pf ON p.kind='pitch' AND pf.game_id=p.game_id AND pf.revision=p.revision AND pf.play_id=p.play_id
 ORDER BY p.game_id COLLATE "C",p.play_seq`;
}

function commonMovements(games: string) {
  return `WITH games AS MATERIALIZED (${games}),
 plays AS MATERIALIZED (${modelFacts("play", "play_seq,play_id")}),
 moves AS MATERIALIZED (${modelFacts("movement", "play_id,move_seq,runner_id,responsible_pitcher_id,from_base,to_base,outcome,reason,derived")})
 SELECT m.game_id AS "gameId",m.revision,p.play_seq AS "playSequence",m.move_seq AS sequence,m.runner_id AS "runnerId",m.responsible_pitcher_id AS "pitcherId",m.from_base AS "fromBase",m.to_base AS "toBase",m.outcome,m.reason,m.derived
 FROM moves m JOIN plays p USING(game_id,revision,play_id) ORDER BY m.game_id COLLATE "C",p.play_seq,m.move_seq`;
}
