import { pitchGeometrySql, pitchEligibilitySql } from "./analysis-pitch-input.js";
import { canonicalStringify, type AnalysisScope } from "@bw/contracts";
import { type AnalysisReadSnapshot } from "./analysis-snapshot.js";
import { analysisGameSelection } from "./analysis-scope.js";
import { CommonReader, withCommonSnapshot, type StatisticsSource } from "./statistics-source.js";

export type PitchPool = StatisticsSource;
export type PitchClient = CommonReader;
export type PitchSnapshot = Omit<AnalysisReadSnapshot, "client"> & { client: PitchClient };
export function withPitchReadSnapshot<T>(pool: PitchPool, read: (s: PitchSnapshot) => Promise<T>) {
  return withCommonSnapshot(pool, (client, release) =>
    read({ client, release, sourceHash: (scope) => client.sourceHash(scope) }),
  );
}
export function withPitchSnapshot<T>(
  pool: PitchPool,
  read: (client: PitchClient, release: () => Promise<void>) => Promise<T>,
) {
  return withPitchReadSnapshot(pool, ({ client, release }) => read(client, release));
}
export function pitchManifest(client: PitchClient, scope: AnalysisScope) {
  return client.sourceHash(scope);
}
export function pitchPoolManifest(pool: PitchPool, scope: AnalysisScope) {
  return withPitchReadSnapshot(pool, (s) => s.sourceHash(scope));
}
export async function readPitchPeriods<T>(
  pool: PitchPool,
  first: AnalysisScope,
  second: AnalysisScope,
  read: (s: PitchSnapshot, a: AnalysisScope, b?: AnalysisScope) => Promise<{ first: T; second: T }>,
  reference: (scope: AnalysisScope) => AnalysisScope,
) {
  const same = canonicalStringify(first) === canonicalStringify(second);
  if (same || canonicalStringify(reference(first)) === canonicalStringify(reference(second)))
    return withPitchReadSnapshot(pool, (s) => read(s, first, same ? undefined : second));
  {
    // Each period prepares its own season reference. Keep the outer transaction
    // until both have read the same published snapshot.
    return withPitchReadSnapshot(pool, async (snapshot) => {
      const shared = { ...snapshot, release: async () => {} };
      const a = await read(shared, first);
      const b = await read(shared, second);
      return { first: a.first, second: b.first };
    });
  }
}

// The member's internal revision joins all facts. Only the original revision is exposed to
// the source API, model manifests and replay links.
export function selectedPitchGames(scope: AnalysisScope, extra?: string) {
  const { where } = analysisGameSelection(scope);
  return `SELECT r.game_id,r.revision AS fact_revision,r.source_revision AS revision,r.season,r.game_date,r.stadium,r.venue_id,r.game_status,r.dataset_id,r.snapshot_id
 FROM stat_games r WHERE ${where}${extra ? " AND (" + extra + ")" : ""}`;
}

export const commonPitchFacts = `selected_types AS MATERIALIZED (
 SELECT r.game_id,v.* FROM selected_games r CROSS JOIN LATERAL (
 SELECT pitch_id,pitch_type_id FROM analysis_v1.pitch_context
 WHERE dataset_id=r.dataset_id AND snapshot_id=r.snapshot_id AND unit_id=r.game_id AND revision=r.fact_revision OFFSET 0) v
),pitch_facts AS NOT MATERIALIZED (
 SELECT r.game_id,r.revision,r.fact_revision,r.snapshot_id,r.season,r.game_date,r.stadium,r.venue_id,r.game_status,
 p.dataset_id,p.pitch_id,p.pitch_seq AS pitch_sequence,p.source_pa_id AS plate_appearance_event_id,p.pa_id,coalesce(pc.pitch_type_id,p.pitch_type_raw) AS pitch_type,
 p.pitcher_id,p.batter_id,p.inning,p.half,p.pitch_call,p.actual,p.speed_kph,p.swing,p.whiff,p.called_strike,p.csw,p.in_play,
 p.before_state_id,p.after_state_id
 FROM selected_games r CROSS JOIN LATERAL (SELECT * FROM analysis_v1.pitch WHERE dataset_id=r.dataset_id AND unit_id=r.game_id AND revision=r.fact_revision OFFSET 0) p
 LEFT JOIN selected_types pc ON pc.game_id=r.game_id AND pc.pitch_id=p.pitch_id
)`;
export const commonAppearances = `pa_facts AS NOT MATERIALIZED (
 SELECT r.game_id,r.revision,a.start_event_id,a.end_event_id,a.pa_seq AS plate_appearance_index,
 a.inning,a.half,a.batter_id,a.pitcher_id,a.completed,a.counts_as_pa AS counts_as_plate_appearance,
 a.counts_as_ab AS counts_as_at_bat,a.counts_as_bf AS counts_as_batter_faced,a.result,a.is_bunt
 FROM selected_games r JOIN analysis_v1.plate_appearance a ON a.dataset_id=r.dataset_id AND a.unit_id=r.game_id AND a.revision=r.fact_revision
)`;

// Select actors and dates before reading observations. Do not multiply pitches by all
// tracking candidates or use the registration fallback for trajectory baselines.
export function commonPitchRows(
  predicate: string,
  options: { zone?: boolean; after?: boolean; profile?: boolean } = {},
  source: "pitch_facts" | "last_pitches" = "pitch_facts",
) {
  const join = (table: string, alias: string, key: string) => `LEFT JOIN selected_${table} ${alias}
 ON ${alias}.game_id=p.game_id AND ${key}`;
  const slice = (
    table: string,
    columns: string,
    context = false,
  ) => `selected_${table} AS MATERIALIZED (
 SELECT k.game_id,v.* FROM pitch_games k CROSS JOIN LATERAL (
 SELECT ${columns} FROM analysis_v1.${table}
 WHERE dataset_id=k.dataset_id AND unit_id=k.game_id AND revision=k.fact_revision ${context ? "AND snapshot_id=k.snapshot_id" : ""} OFFSET 0) v)`;
  return `filtered AS MATERIALIZED (SELECT p.* FROM ${source} p WHERE ${predicate}),
 pitch_games AS MATERIALIZED (SELECT DISTINCT dataset_id,game_id,fact_revision,snapshot_id FROM filtered),
 ${slice("game_state", "state_id,balls,strikes")},
 ${slice("pitch_tracking", "pitch_id,tracking_id")},
 ${slice("tracking", "tracking_id,observed_stance,x0,y0,z0,vx0,vy0,vz0,ax,ay,az,cross_plate_x,cross_plate_y,cross_plate_z,profile_id")},
 ${options.profile ? slice("player_decision", "player_id,registered_stance") + "," : ""}
 ${options.zone ? slice("pitch_context", "pitch_id,zone_id", true) + "," + slice("strike_zone", "zone_id,height_cm,half_width_ft,bottom_ft,top_ft", true) + "," : ""}
 pitch_rows AS (
 SELECT p.*,b.balls AS before_balls,b.strikes AS before_strikes,t.tracking_id,t.observed_stance AS stance,
 t.x0,t.y0,t.z0,t.vx0,t.vy0,t.vz0,t.ax,t.ay,t.az,t.cross_plate_x,t.cross_plate_y,
 (mp.profile_id IS NOT NULL) AS supported
 ${options.after ? ",a.balls AS after_balls,a.strikes AS after_strikes" : ""}
 ${options.profile ? ",coalesce(t.observed_stance,d.registered_stance) AS effective_stance" : ""}
 ${
   options.zone
     ? `,z.height_cm AS batter_height_cm,CASE WHEN t.cross_plate_z IS NOT NULL AND t.cross_plate_x IS NOT NULL AND z.zone_id IS NOT NULL
 THEN abs(t.cross_plate_x)<=z.half_width_ft AND t.cross_plate_z BETWEEN z.bottom_ft AND z.top_ft END AS in_zone`
     : ""
 }
 FROM filtered p
 ${join("game_state", "b", "b.state_id=p.before_state_id")}
 ${options.after ? join("game_state", "a", "a.state_id=p.after_state_id") : ""}
 ${join("pitch_tracking", "l", "l.pitch_id=p.pitch_id")}
 ${join("tracking", "t", "t.tracking_id=l.tracking_id")}
 LEFT JOIN analysis_v1.measurement_profile mp ON mp.dataset_id=p.dataset_id AND mp.profile_id=t.profile_id
 AND mp.x_axis='provider_x' AND mp.y_axis='toward_pitcher' AND mp.z_axis='up'
 AND mp.origin='provider_origin' AND mp.length_unit='ft' AND mp.velocity_unit='ft/s'
 AND mp.acceleration_unit='ft/s2' AND mp.transform_version='native-xy-trajectory-z/1'
 AND mp.plate_reference='provider_cross_plate'
 AND (mp.valid_from IS NULL OR mp.valid_from<=p.game_date)
 AND (mp.valid_to IS NULL OR mp.valid_to>=p.game_date)
 ${options.profile ? join("player_decision", "d", "d.player_id=p.batter_id") : ""}
 ${options.zone ? join("pitch_context", "c", "c.pitch_id=p.pitch_id") + " " + join("strike_zone", "z", "z.zone_id=c.zone_id") : ""}
 )`;
}

export const commonHeightRows = `SELECT r.game_id,r.season,r.source_revision AS revision,p.batter_id AS player_id,d.height_cm
 FROM stat_games r CROSS JOIN LATERAL (
 SELECT DISTINCT batter_id FROM analysis_v1.pitch WHERE dataset_id=r.dataset_id AND unit_id=r.game_id AND revision=r.revision AND actual AND batter_id IS NOT NULL) p
 LEFT JOIN analysis_v1.player_decision d ON d.dataset_id=r.dataset_id AND d.unit_id=r.game_id AND d.revision=r.revision AND d.player_id=p.batter_id`;
export const commonPaJoin =
  "LEFT JOIN pa_facts pa ON pa.game_id=p.game_id AND pa.revision=p.revision AND pa.start_event_id=p.plate_appearance_event_id";
export function commonTrackedSql(
  scope: AnalysisScope,
  opts: {
    select: string;
    pitchPredicate: string;
    gamePredicate?: string;
    orderByPitchId?: true;
    profile?: boolean;
  },
) {
  return `WITH selected_games AS MATERIALIZED (${selectedPitchGames(scope, opts.gamePredicate)}),
 ${commonPitchFacts},${commonAppearances},${commonPitchRows("p.actual AND (" + opts.pitchPredicate + ")", { zone: true, profile: opts.profile === true })}
 SELECT p.game_id AS "gameId",p.revision,p.pitch_id AS "pitchId",
 to_char(p.game_date,'YYYY-MM-DD') AS "gameDate",p.batter_id AS "batterId",p.pitch_type AS "pitchType",
 p.before_balls AS balls,p.before_strikes AS strikes,p.swing,p.whiff,
 p.season,p.batter_height_cm AS "batterHeightCm",p.tracking_id AS "trackingId",p.in_zone AS "inZone",
 ${opts.select},${pitchEligibilitySql} AS eligible,p.supported,${pitchGeometrySql}
 FROM pitch_rows p JOIN selected_games r USING(game_id,revision)
 ${commonPaJoin}
 ORDER BY p.game_id COLLATE "C",${opts.orderByPitchId ? 'p.pitch_id COLLATE "C"' : "p.pitch_sequence"}`;
}

export function commonCatalogSql(scope: AnalysisScope, role: "pitcher" | "batter") {
  const batter = role === "batter";
  return `WITH selected_games AS MATERIALIZED (${selectedPitchGames(scope)}),${commonPitchFacts},
 counts AS (
 SELECT game_id,fact_revision,p.${role}_id AS player_id,
 CASE WHEN p.half='${batter ? "top" : "bottom"}' THEN 'away' ELSE 'home' END AS side,count(*) AS pitches
 FROM pitch_facts p WHERE p.actual ${batter ? "AND p.batter_id IS NOT NULL" : ""}
 GROUP BY 1,2,3,4)
 ${
   batter
     ? `,switch_hitters AS (SELECT DISTINCT d.player_id FROM stat_games g
 JOIN analysis_v1.player_decision d ON d.dataset_id=g.dataset_id AND d.unit_id=g.game_id AND d.revision=g.revision
 WHERE d.registered_stance='S' AND ${scope.sample !== undefined ? "g.season IN (SELECT season FROM selected_games)" : "g.season=$1"})`
     : ""
 }
 SELECT b.player_id AS "${role}Id",${batter ? "coalesce(min(s.player_name),b.player_id)" : "min(s.player_name)"} AS name,sum(b.pitches)::integer AS pitches
 ${batter ? ',bool_or(h.player_id IS NOT NULL) AS "switchHitter"' : ""}
 FROM counts b LEFT JOIN stat_roster s ON b.game_id=s.game_id AND b.fact_revision=s.revision AND b.player_id=s.player_id AND b.side=s.side
 ${batter ? "LEFT JOIN switch_hitters h ON h.player_id=b.player_id" : ""}
 GROUP BY b.player_id ORDER BY sum(b.pitches) DESC,b.player_id COLLATE "C"`;
}
export { commonLastPitches } from "./analysis-pitch-input.js";

export function pitchQuery(client: PitchClient, sql: string, params: unknown[] = []) {
  const executor: Pick<CommonReader, "query"> = client;
  return executor.query<Record<string, unknown>>(sql, params);
}
