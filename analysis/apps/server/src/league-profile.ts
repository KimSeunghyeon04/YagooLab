import type { LeagueRules } from "@bw/game-core";
import { withCommonSnapshot } from "@bw/persistence";
import { openCommonDatabase } from "./analysis-database.js";
import type { AppConfig } from "./config.js";
import { inLeague, validateLeague, type LeagueContext } from "./league-context.js";
import { loadAnalysisConfig } from "./config.js";

export async function readLeague(config: AppConfig) {
  const source = openCommonDatabase(config, 1, false);
  try {
    return await withCommonSnapshot(source, async (reader) => {
      const { id, dataset } = reader.snapshot,
        args = [dataset, id];
      const query = async (sql: string) => (await reader.raw.query(sql, args)).rows;
      const games = await query(`SELECT DISTINCT d.league_id,g.season,x.competition
 FROM analysis_v1.snapshot_member m JOIN analysis_v1.dataset d USING(dataset_id)
 JOIN analysis_v1.game g USING(dataset_id,unit_id,revision)
 JOIN analysis_v1.game_context x USING(dataset_id,snapshot_id,unit_id,revision)
 WHERE m.dataset_id=$1 AND m.snapshot_id=$2 ORDER BY season`);
      if (!games.length) throw Error("No published games in " + config.key);
      const seasons = [
        ...new Set<number>(games.filter((g) => g.competition === "regular").map((g) => g.season)),
      ];
      const latest: number = games[games.length - 1]?.season,
        first = seasons[0] ?? latest;
      if (!Number.isInteger(latest) || latest > 2200 || games[0]?.season < 1000)
        throw Error("Unsupported season");
      const rules: LeagueRules = {
        first,
        latest,
        seasons,
        zones: {},
        limits: {},
        parks: {},
        baseline: null,
        partial: [],
      };
      const limits = await query(`SELECT season,min(usual) AS cap FROM (
 SELECT season,CASE WHEN scheduled_innings=9 AND allow_draw AND automatic_runner_from IS NULL AND inning_limit BETWEEN 9 AND 99 THEN inning_limit ELSE 0 END AS usual
 FROM analysis_v1.rule_set WHERE dataset_id=$1 AND snapshot_id=$2 AND competition='regular') a
 GROUP BY season HAVING min(usual)=max(usual) AND min(usual)>0`);
      for (const r of limits) rules.limits[r.season] = r.cap;
      const refs =
        await query(`SELECT r.season,r.method_version,z.method,z.half_width_ft,z.bottom_ratio,z.top_ratio,
 c.anchor_venue_id,t.reference_pitch_type_id,
 ARRAY(SELECT venue_id FROM analysis_v1.calibration_venue v WHERE v.dataset_id=r.dataset_id AND v.snapshot_id=r.snapshot_id AND v.ref_id=r.ref_id ORDER BY venue_id COLLATE "C") AS venues
 FROM analysis_v1.reference_set r
 LEFT JOIN analysis_v1.zone_rule z USING(dataset_id,snapshot_id,ref_id)
 LEFT JOIN analysis_v1.calibration_rule c USING(dataset_id,snapshot_id,ref_id)
 LEFT JOIN analysis_v1.trajectory_rule t USING(dataset_id,snapshot_id,ref_id)
 WHERE r.dataset_id=$1 AND r.snapshot_id=$2 AND r.kind IN ('zone_rule','calibration_rule','trajectory_rule')
 ORDER BY r.season,r.competition`);
      const types = new Set<string>();
      const conflicts = new Set<number>();
      const parkConflicts = new Set<number>();
      for (const r of refs) {
        const year = Number(/^season-height\/(\d{4})$/.exec(r.method_version)?.[1] ?? r.season);
        if (r.method === "season-height") {
          const zone = {
            ruleYear: year,
            top: r.top_ratio,
            bottom: r.bottom_ratio,
            width: r.half_width_ft,
          };
          const prev = rules.zones[r.season];
          if (prev && JSON.stringify(prev) !== JSON.stringify(zone)) conflicts.add(r.season);
          rules.zones[r.season] = zone;
        }
        if (r.anchor_venue_id) {
          const parks = { anchor: r.anchor_venue_id, venues: r.venues };
          if (
            rules.parks[r.season] &&
            JSON.stringify(rules.parks[r.season]) !== JSON.stringify(parks)
          )
            parkConflicts.add(r.season);
          rules.parks[r.season] = parks;
        }
        if (r.reference_pitch_type_id) types.add(r.reference_pitch_type_id);
      }
      for (const season of parkConflicts) delete rules.parks[season];
      for (const season of conflicts) delete rules.zones[season];
      if (types.size === 1) rules.baseline = [...types][0] ?? null;
      const partial = await query(`WITH games AS (
 SELECT m.dataset_id,m.unit_id,m.revision,g.season
 FROM analysis_v1.snapshot_member m JOIN analysis_v1.game g USING(dataset_id,unit_id,revision)
 WHERE m.dataset_id=$1 AND m.snapshot_id=$2)
 SELECT DISTINCT season FROM games JOIN analysis_v1.batting_line USING(dataset_id,unit_id,revision)
 WHERE num_nulls(plate_appearances,at_bats,runs,hits,doubles,triples,home_runs,walks,intentional_walks,hit_by_pitch,strikeouts,sacrifice_bunts,sacrifice_flies)>0
 UNION
 SELECT DISTINCT season FROM games JOIN analysis_v1.pitching_line USING(dataset_id,unit_id,revision)
 WHERE num_nulls(batters_faced,outs_recorded,hits,runs,walks,intentional_walks,hit_by_pitch,strikeouts)>0
 ORDER BY season DESC`);
      rules.partial = partial.map((r): number => r.season);
      const observations = (
        await query(`SELECT g.season,count(*)::int AS games FROM analysis_v1.snapshot_member m JOIN analysis_v1.game g USING(dataset_id,unit_id,revision) JOIN analysis_v1.coverage c USING(dataset_id,snapshot_id,unit_id,revision)
 JOIN analysis_v1.game_context x USING(dataset_id,snapshot_id,unit_id,revision)
 WHERE m.dataset_id=$1 AND m.snapshot_id=$2 AND x.competition='regular' AND c.domain='observed_play' AND c.observed_count>0 GROUP BY g.season ORDER BY g.season DESC`)
      ).map((r): { season: number; games: number } => ({ season: r.season, games: r.games }));
      // Every base snapshot has empty play views. Tables installed by another
      // dataset do not imply this publication has a play-by-play timeline.
      const plays = await query(`SELECT 1 FROM analysis_v1.coverage
 WHERE dataset_id=$1 AND snapshot_id=$2 AND domain='play' AND observed_count>0 LIMIT 1`);
      const context: LeagueContext = {
        key: config.key,
        snapshot: id,
        rules,
        recordsOnly: plays.length === 0,
      };
      const label: string = config.label || games[0]?.league_id;
      return { context: validateLeague(context), label, observations, partial: rules.partial };
    });
  } finally {
    await source.pool.end();
  }
}
export async function withTrainingLeague(run: () => Promise<void>) {
  const { context } = await readLeague(loadAnalysisConfig());
  return inLeague(context, run);
}
