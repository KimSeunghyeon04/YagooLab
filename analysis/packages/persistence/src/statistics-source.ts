import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import type { AnalysisScope } from "@bw/contracts";
import { DatabaseContractError } from "./revision-types.js";
import { withAnalysisSnapshot } from "./analysis-snapshot.js";
import {
  ANALYSIS_SOURCE_COLUMNS,
  analysisGameSelection,
  buildAnalysisManifest,
} from "./analysis-scope.js";

export type StatisticsSource = {
  pool: Pool;
  datasetId: string;
  acceptsSnapshot?: (id: string) => Promise<boolean>;
};

function common(dataset: string, snapshot: string, metadata: Snapshot) {
  const calendar = metadata.calendar
    ? `SELECT season,dataset_hash,regular_model_dataset_hash FROM analysis_v1.schedule_edition WHERE dataset_id=${dataset} AND snapshot_id=${snapshot} AND is_current`
    : "SELECT NULL::integer AS season,NULL::text AS dataset_hash,NULL::text AS regular_model_dataset_hash WHERE false";
  const identities = metadata.identities
    ? "analysis_v1.identity_source"
    : "(SELECT NULL::text AS dataset_id,NULL::text AS snapshot_id,NULL::text AS entity_kind,NULL::text AS entity_id,NULL::text AS identity_key,NULL::text AS catalog_id WHERE false)";
  const line = (kind: "batting" | "pitching") => `stat_${kind} AS NOT MATERIALIZED (
 SELECT f.unit_id AS game_id,f.*,i.identity_key AS player_identity_key
 ${kind === "pitching" ? ",f.earned_runs AS official_earned_runs" : ""}
 FROM analysis_v1.${kind}_line f JOIN stat_players i ON i.source_id=f.player_id
 WHERE f.dataset_id=${dataset})`;
  return `stat_games AS MATERIALIZED (
 SELECT m.dataset_id,m.snapshot_id,g.stadium_label AS stadium,g.status AS game_status,g.normal_end,g.scheduled_innings,x.venue_id,m.unit_id AS game_id,m.revision,CASE WHEN u.source_revision ~ '^[1-9][0-9]{0,8}$' THEN u.source_revision::integer ELSE m.revision END AS source_revision,
 coalesce(u.source_document_hash,u.facts_hash) AS document_hash,g.official_date AS game_date,g.season,
 x.competition,x.classification_hash AS competition_dataset_hash
 FROM analysis_v1.snapshot_member m JOIN analysis_v1.unit_revision u USING(dataset_id,unit_id,revision)
 JOIN analysis_v1.game g USING(dataset_id,unit_id,revision)
 JOIN analysis_v1.game_context x USING(dataset_id,snapshot_id,unit_id,revision)
 WHERE m.dataset_id=${dataset} AND m.snapshot_id=${snapshot}
), stat_calendar AS NOT MATERIALIZED (${calendar}),
 stat_players AS NOT MATERIALIZED (
 SELECT identity_key,catalog_id AS player_id,entity_id AS source_id
 FROM ${identities} ids
 WHERE dataset_id=${dataset} AND snapshot_id=${snapshot} AND entity_kind='player'
 UNION ALL SELECT 'source:'||player_id,player_id,player_id FROM analysis_v1.player
 WHERE dataset_id=${dataset} AND NOT EXISTS (
 SELECT 1 FROM ${identities} ids WHERE dataset_id=${dataset} AND snapshot_id=${snapshot} AND entity_kind='player')
), ${line("batting")},${line("pitching")},
stat_teams AS NOT MATERIALIZED (
 SELECT t.unit_id AS game_id,t.revision,t.side,t.team_id,t.display_name AS team_name,coalesce(i.identity_key,t.team_id) AS team_identity_key
 FROM analysis_v1.game_team t LEFT JOIN ${identities} i ON i.dataset_id=t.dataset_id
 AND i.snapshot_id=${snapshot} AND i.entity_kind='team' AND i.entity_id=t.team_id
 WHERE t.dataset_id=${dataset}
), stat_roster AS NOT MATERIALIZED (
 SELECT unit_id AS game_id,revision,side,player_id,player_id AS roster_index,starter,display_name AS player_name
 FROM analysis_v1.participant WHERE dataset_id=${dataset}
), stat_positions AS NOT MATERIALIZED (
 SELECT unit_id AS game_id,revision,side,player_id AS roster_index,field_position AS position
 FROM analysis_v1.roster_position
 WHERE dataset_id=${dataset}
), stat_pa AS NOT MATERIALIZED (
 SELECT a.*,a.unit_id AS game_id,a.pa_seq AS plate_appearance_index,
 a.counts_as_bf AS counts_as_batter_faced,a.counts_as_ab AS counts_as_at_bat,
 a.counts_as_pa AS counts_as_plate_appearance,
 b.identity_key AS batter_identity_key,p.identity_key AS pitcher_identity_key
 FROM analysis_v1.plate_appearance a
 LEFT JOIN stat_players b ON b.source_id=a.batter_id
 LEFT JOIN stat_players p ON p.source_id=a.pitcher_id
 WHERE a.dataset_id=${dataset}
)`;
}

export function statisticsSql(body: string, projection: string) {
  return `WITH ${projection} ${body.trimStart().replace(/^WITH\s+/i, ", ")}`;
}

const number = Type.Number();
const weights = Type.Array(
  Type.Object(
    {
      season: Type.Integer(),
      batting: Type.Union([
        Type.Null(),
        Type.Tuple([number, number, number, number, number, number]),
      ]),
      minimum: Type.Union([Type.Null(), Type.Integer({ minimum: 1 })]),
      fip: Type.Union([Type.Null(), Type.Tuple([number, number, number])]),
    },
    { additionalProperties: false },
  ),
);
const snapshotSchema = Type.Tuple([
  Type.Object(
    {
      calendar: Type.Boolean(),
      identities: Type.Boolean(),
      profiles: Type.Boolean(),
      id: Type.String({ minLength: 1 }),
      hash: Type.String({ pattern: "^[a-f0-9]{64}$" }),
    },
    { additionalProperties: false },
  ),
]);
type Snapshot = { dataset: string } & (typeof snapshotSchema.static)[0];

export class CommonReader {
  constructor(
    readonly raw: PoolClient,
    readonly snapshot: Snapshot,
  ) {}
  query<R extends QueryResultRow>(body: string, parameters: unknown[] = []) {
    const current = this.snapshot;
    const sql = statisticsSql(
      body,
      common("$" + (parameters.length + 1), "$" + (parameters.length + 2), current),
    );
    return this.raw.query<R>(sql, [...parameters, current.dataset, current.id]);
  }
  async sourceHash(scope: AnalysisScope) {
    return (await this.readSource(scope)).manifest;
  }
  async readSource(scope: AnalysisScope) {
    const selection = analysisGameSelection(scope);
    const sources = await this.query(
      `SELECT ${ANALYSIS_SOURCE_COLUMNS}
   FROM (SELECT game_id,source_revision AS revision,document_hash,competition,competition_dataset_hash,game_date,season FROM stat_games) r
   WHERE ${selection.where} ORDER BY r.game_id COLLATE "C"`,
      selection.parameters,
    );
    const dataset = this.snapshot.calendar
      ? await this.raw.query(
          `SELECT dataset_hash AS hash FROM analysis_v1.schedule_edition
   WHERE dataset_id=$1 AND snapshot_id=$2 AND season=$3 AND is_current`,
          [this.snapshot.dataset, this.snapshot.id, selection.parameters[0]],
        )
      : { rows: [] };
    return buildAnalysisManifest(scope, sources.rows, dataset.rows);
  }
}

export function withCommonSnapshot<T>(
  source: StatisticsSource,
  read: (reader: CommonReader, release: () => Promise<void>) => Promise<T>,
) {
  return withAnalysisSnapshot(source.pool, async (raw, release) => {
    const dataset = source.datasetId;
    // A newly sealed snapshot can be estimated at only a handful of games. Avoid
    // rescanning the revision bindings once per game in full-season aggregates.
    await raw.query(
      "SET LOCAL jit=off; SET LOCAL enable_nestloop=off; SET LOCAL max_parallel_workers_per_gather=0",
    );
    const selected = await raw.query(
      `SELECT snapshot_id AS id,snapshot_hash AS hash,
 to_regclass('analysis_v1.schedule_edition') IS NOT NULL AS calendar,
 to_regclass('analysis_v1.identity_source') IS NOT NULL AS identities,
 to_regclass('analysis_v1.player_profile') IS NOT NULL AND to_regclass('analysis_v1.player_career_club') IS NOT NULL AS profiles
   FROM analysis_v1.current_snapshot JOIN analysis_v1.snapshot USING(dataset_id,snapshot_id)
   WHERE dataset_id=$1 AND contract_version='analysis_v1' AND sealed_at IS NOT NULL`,
      [dataset],
    );
    const [snapshot] = Value.Decode(snapshotSchema, selected.rows);
    if (source.acceptsSnapshot && !(await source.acceptsSnapshot(snapshot.id)))
      throw new DatabaseContractError("발행본 기준이 바뀌었습니다. 분석 서버를 다시 시작하세요.");
    return read(new CommonReader(raw, { dataset, ...snapshot }), release);
  });
}

export class StatisticsReader {
  constructor(
    readonly raw: PoolClient,
    private readonly shared: CommonReader,
    private readonly references: typeof weights.static = [],
  ) {}
  get snapshot() {
    return this.shared.snapshot;
  }
  query<R extends QueryResultRow>(body: string, parameters: unknown[] = []) {
    return this.shared.query<R>(body, parameters);
  }
  sourceHash(scope: AnalysisScope) {
    return this.shared.sourceHash(scope);
  }
  battingWeights(season: number) {
    return this.references.find((r) => r.season === season && r.batting)?.batting ?? undefined;
  }
  minimum(season: number) {
    return this.references.find((r) => r.season === season && r.batting)?.minimum ?? undefined;
  }
  fipWeights(season: number) {
    return this.references.find((r) => r.season === season && r.fip)?.fip ?? undefined;
  }
}
export function withStatisticsSnapshot<T>(
  source: StatisticsSource,
  read: (reader: StatisticsReader, release: () => Promise<void>) => Promise<T>,
) {
  return withCommonSnapshot(source, async (shared, release) => {
    const {
      raw,
      snapshot: { dataset, id },
    } = shared;
    const result = await raw.query(
      `SELECT season,
   CASE WHEN b.ref_id IS NOT NULL THEN ARRAY[b.walk,b.hit_by_pitch,b.single,b.double_hit,b.triple_hit,b.home_run]::float8[] END AS batting,
   b.min_opportunities AS minimum,
   CASE WHEN f.ref_id IS NOT NULL THEN ARRAY[f.home_run,f.walk_or_hbp,f.strikeout]::float8[] END AS fip
   FROM analysis_v1.reference_set r
   LEFT JOIN analysis_v1.batting_weight b USING(dataset_id,snapshot_id,ref_id)
   LEFT JOIN analysis_v1.fip_weight f USING(dataset_id,snapshot_id,ref_id)
   WHERE r.dataset_id=$1 AND r.snapshot_id=$2 AND competition='regular' AND kind IN ('batting_weight','fip_weight')`,
      [dataset, id],
    );
    const references = Value.Decode(weights, result.rows);
    const seen = new Set<string>();
    for (const ref of references) {
      const key = ref.season + ":" + (ref.batting ? "batting" : "fip");
      if (seen.has(key) || (!ref.batting && !ref.fip) || (ref.batting && ref.minimum === null))
        throw Error("Invalid statistics reference: " + key);
      seen.add(key);
    }
    return read(new StatisticsReader(raw, shared, references), release);
  });
}
