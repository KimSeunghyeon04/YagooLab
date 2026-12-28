import { Value } from "@sinclair/typebox/value";
import { ObservedExpectancySchema, ObservedGameSchema } from "@bw/contracts";
import { withCommonSnapshot, type StatisticsSource } from "./statistics-source.js";

export function observedExpectancy(source: StatisticsSource, season: number) {
  return withCommonSnapshot(source, async ({ raw, snapshot }) => {
    const result = await raw.query(
      `WITH events AS (
 SELECT o.*,8*outs_before+(first_before IS NOT NULL)::int+2*(second_before IS NOT NULL)::int+4*(third_before IS NOT NULL)::int AS state
 FROM analysis_v1.snapshot_member m JOIN analysis_v1.game g USING(dataset_id,unit_id,revision)
 JOIN analysis_v1.game_context x USING(dataset_id,snapshot_id,unit_id,revision)
 JOIN analysis_v1.observed_play o USING(dataset_id,unit_id,revision)
 WHERE m.dataset_id=$1 AND m.snapshot_id=$2 AND g.season=$3 AND x.competition='regular' AND o.inning<=8
 ), halves AS (
 SELECT state,first_value(state) OVER h AS initial,last_value(outs_after) OVER h AS final,
 lag(pa_complete,1,true) OVER h AS starts,
 sum(runs) OVER (PARTITION BY unit_id,inning,bottom ORDER BY play_number ROWS BETWEEN CURRENT ROW AND UNBOUNDED FOLLOWING) AS remaining
 FROM events WINDOW h AS (PARTITION BY unit_id,inning,bottom ORDER BY play_number ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING))
 SELECT state,count(*)::int AS count,sum(remaining)::int AS runs FROM halves
 WHERE initial=0 AND final=3 AND starts GROUP BY state ORDER BY state`,
      [snapshot.dataset, snapshot.id, season],
    );
    return Value.Decode(ObservedExpectancySchema, result.rows);
  });
}
export function observedGame(source: StatisticsSource, game: string, revision: number) {
  return withCommonSnapshot(source, async ({ raw, snapshot }) => {
    const result = await raw.query(
      `SELECT play_number AS number,inning,bottom,away_score AS away,home_score AS home,
 batter,pitcher,outs_before AS outs,outs_after AS after,first_before AS first,second_before AS second,third_before AS third,
 source_event AS event,runs,source_sequence AS sequence FROM analysis_v1.snapshot_member m
 JOIN analysis_v1.unit_revision u USING(dataset_id,unit_id,revision)
 JOIN analysis_v1.observed_play o USING(dataset_id,unit_id,revision)
 WHERE m.dataset_id=$1 AND m.snapshot_id=$2 AND m.unit_id=$3
 AND (CASE WHEN u.source_revision ~ '^[1-9][0-9]{0,8}$' THEN u.source_revision::int ELSE m.revision END)=$4 ORDER BY play_number`,
      [snapshot.dataset, snapshot.id, game, revision],
    );
    return Value.Decode(ObservedGameSchema, result.rows);
  });
}
