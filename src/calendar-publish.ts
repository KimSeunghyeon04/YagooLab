import type { Pool, PoolClient } from "pg";
import { publishSupplement, type ArchiveAnchor } from "./supplement.ts";
import { calendar, type Calendar } from "./calendar.ts";
import { check } from "./facts.ts";

import { fingerprint } from "./analysis-profile.ts";
import { sealUnits, snapshotHeader } from "./detail-publish.ts";

async function prepare(
  c: PoolClient,
  { m, input }: Calendar,
  prior: string,
  anchor?: ArchiveAnchor,
) {
  const rows = input.games.map((g) => ({
    ...g,
    end_evidence: fingerprint([
      m.dataset_id,
      m.release_id,
      "ending",
      g.unit_id,
    ]),
    header_hash: fingerprint([
      m.profile,
      m.adapter_version,
      g.scheduled_start,
      g.normal_end,
      g.end_reason,
      g.end_basis,
    ]),
  }));
  await c.query(
    `CREATE TEMP TABLE proposed ON COMMIT DROP AS
 SELECT u.dataset_id,x.*,u.revision base_revision,u.facts_hash,u.validation_hash,g.final_state_id,
 b.base_revision flow_revision,b.batch pitch_batch,last.revision parent,k.detail,
 coalesce(ex.revision,last.revision+1) local_rev,ex.revision IS NULL fresh
 FROM json_to_recordset($1) x(unit_id text,source_unit_id text,revision int,source_document_hash text,source_projection_hash text,
 season int,official_date date,status text,scheduled_innings int,scheduled_start timestamptz,stadium_label text,
 competition text,classification_hash text,normal_end boolean,venue_id text,rule_id text,end_reason text,end_basis text,header_hash text,end_evidence text)
 JOIN game_context a ON a.dataset_id=$2 AND a.snapshot_id=$3 AND a.unit_id=x.unit_id
 JOIN unit_revision u ON (u.dataset_id,u.unit_id,u.revision)=(a.dataset_id,a.unit_id,a.revision)
 JOIN game g ON (g.dataset_id,g.unit_id,g.revision)=(u.dataset_id,u.unit_id,u.revision)
 JOIN pitch_store.binding b ON (b.dataset_id,b.unit_id,b.revision)=(u.dataset_id,u.unit_id,u.revision)
 JOIN LATERAL (SELECT max(revision) revision FROM unit_revision v WHERE v.dataset_id=u.dataset_id AND v.unit_id=u.unit_id) last ON true
 CROSS JOIN LATERAL (SELECT encode(sha256(convert_to(b.batch || x.header_hash,'UTF8')),'hex') AS detail) k
 LEFT JOIN pitch_store.binding ex ON (ex.dataset_id,ex.unit_id,ex.base_revision,ex.batch,ex.detail_hash)=(b.dataset_id,b.unit_id,b.base_revision,b.batch,k.detail)
 WHERE u.source_revision=x.revision::text AND u.source_document_hash=x.source_document_hash
 AND u.source_projection_hash=x.source_projection_hash AND u.source_unit_id=x.source_unit_id
 AND (g.season,g.official_date,g.status,g.scheduled_innings,g.stadium_label)
 IS NOT DISTINCT FROM (x.season,x.official_date,x.status,x.scheduled_innings,x.stadium_label)
 AND ${
   anchor
     ? `a.competition='unknown' AND a.classification_hash IS NULL AND EXISTS (
 SELECT 1 FROM game_history h JOIN game_context live USING(dataset_id,snapshot_id,unit_id)
 JOIN game cur ON (cur.dataset_id,cur.unit_id,cur.revision)=(live.dataset_id,live.unit_id,live.revision)
 WHERE h.dataset_id=$4 AND h.snapshot_id=$5 AND NOT h.is_current AND h.source_game_id=x.source_unit_id
 AND (h.facts_dataset_id,h.facts_snapshot_id,h.unit_id,h.facts_revision,h.source_revision)=(a.dataset_id,a.snapshot_id,a.unit_id,a.revision,x.revision)
 AND (cur.season,cur.official_date,live.competition,live.classification_hash) IS NOT DISTINCT FROM (x.season,x.official_date,x.competition,x.classification_hash))`
     : `(a.competition,a.classification_hash) IS NOT DISTINCT FROM (x.competition,x.classification_hash)`
 }`,
    [
      JSON.stringify(rows),
      m.dataset_id,
      prior,
      ...(anchor ? [anchor.dataset_id, anchor.snapshot_id] : []),
    ],
  );
  await c.query("CREATE UNIQUE INDEX ON proposed(unit_id); ANALYZE proposed");
  const counts = (
    await c.query(
      "SELECT (SELECT count(*)::int FROM proposed) found,count(*)::int required FROM snapshot_member WHERE dataset_id=$1 AND snapshot_id=$2",
      [m.dataset_id, prior],
    )
  ).rows[0];
  check(
    counts.found === rows.length && counts.required === rows.length,
    "Expected matching pitch snapshot and source revisions",
  );
  const d = m.dataset_id;
  const schedules = input.schedule.map((r) => ({
    ...r,
    evidence_id: fingerprint([d, m.release_id, "schedule", r.schedule_id]),
  }));
  const rules = input.rules.map((r) => ({
    ...r,
    evidence_id: fingerprint([d, m.release_id, "rule", r.rule_id]),
    source_hash: fingerprint(r),
  }));
  await c.query(
    `CREATE TEMP TABLE dates ON COMMIT DROP AS
 SELECT x.*,coalesce(p.status,'unknown') status,h.team_id home_team_id,a.team_id away_team_id
 FROM json_to_recordset($1) x(schedule_id text,season int,competition text,official_date date,unit_id text,evidence_id text,page_hash text,source_unit_id text)
 LEFT JOIN proposed p USING(unit_id)
 LEFT JOIN game_team h ON (h.dataset_id,h.unit_id,h.revision,h.side)=(p.dataset_id,p.unit_id,p.base_revision,'home')
 LEFT JOIN game_team a ON (a.dataset_id,a.unit_id,a.revision,a.side)=(p.dataset_id,p.unit_id,p.base_revision,'away')`,
    [JSON.stringify(schedules)],
  );
  await c.query(
    `CREATE TEMP TABLE limits ON COMMIT DROP AS SELECT * FROM json_to_recordset($1)
 x(rule_id text,season int,competition text,rule_version text,evidence_id text,scheduled_innings int,inning_limit int,allow_draw boolean,source_hash text)`,
    [JSON.stringify(rules)],
  );
  await c.query(
    "CREATE TEMP TABLE parks ON COMMIT DROP AS SELECT * FROM json_to_recordset($1) x(venue_id text,display_name text,time_zone text)",
    [JSON.stringify(input.venues)],
  );
  await c.query(
    "CREATE TEMP TABLE years ON COMMIT DROP AS SELECT * FROM json_to_recordset($1) x(season int,classification_hash text,model_scope_hash text)",
    [JSON.stringify(input.seasons)],
  );
  if (anchor) {
    // Only the subset of the pinned schedule for this edition is admissible.
    const mismatch = await c.query(
      `WITH live AS (
 SELECT g.unit_id,g.schedule_id,g.season,g.competition,g.official_date,e.source_hash page_hash,e.source_event_id source_unit_id
 FROM schedule_game g JOIN proposed p USING(unit_id)
 JOIN evidence e ON e.dataset_id=g.dataset_id AND e.evidence_id=g.evidence_id
 WHERE g.dataset_id=$1 AND g.snapshot_id=$2)
 SELECT 1 FROM dates x FULL JOIN live y USING(unit_id)
 WHERE (x.schedule_id,x.season,x.competition,x.official_date,x.page_hash,x.source_unit_id)
 IS DISTINCT FROM (y.schedule_id,y.season,y.competition,y.official_date,y.page_hash,y.source_unit_id)
 UNION ALL SELECT 1 FROM years x LEFT JOIN calendar_store.season y ON y.dataset_id=$1 AND y.snapshot_id=$2 AND y.season=x.season
 WHERE y.season IS NULL OR (x.classification_hash,x.model_scope_hash) IS DISTINCT FROM (y.classification_hash,y.model_scope_hash)
 UNION ALL SELECT 1 FROM limits x LEFT JOIN rule_set y ON y.dataset_id=$1 AND y.snapshot_id=$2 AND y.rule_id=x.rule_id
 WHERE (x.season,x.competition,x.rule_version,x.scheduled_innings,x.inning_limit,x.allow_draw)
 IS DISTINCT FROM (y.season,y.competition,y.rule_version,y.scheduled_innings,y.inning_limit,y.allow_draw)
 UNION ALL SELECT 1 FROM proposed p JOIN game_context a ON a.dataset_id=$1 AND a.snapshot_id=$2 AND a.unit_id=p.unit_id
 JOIN game g ON (g.dataset_id,g.unit_id,g.revision)=(a.dataset_id,a.unit_id,a.revision)
 WHERE (p.stadium_label IS NOT DISTINCT FROM g.stadium_label AND p.venue_id IS DISTINCT FROM a.venue_id)
 OR (p.scheduled_innings IS NOT DISTINCT FROM g.scheduled_innings AND p.rule_id IS DISTINCT FROM a.rule_id)
 LIMIT 1`,
      [anchor.dataset_id, anchor.snapshot_id],
    );
    check(!mismatch.rowCount, "Archive schedule or rule mismatch");
  }
}
async function publish(
  c: PoolClient,
  { m, input, manifestHash }: Calendar,
  prior: string,
  s: string,
) {
  const d = m.dataset_id,
    batch = m.release_id;
  const added = await c.query(
    "INSERT INTO source_release VALUES ($1,$2,$3,$4,$5,$6,'local-only',$7) ON CONFLICT DO NOTHING",
    [
      d,
      batch,
      m.provider_version,
      m.acquired_at,
      m.adapter_version,
      manifestHash,
      m.profile,
    ],
  );
  if (added.rowCount) {
    await c.query(
      "INSERT INTO source_file(dataset_id,release_id,file_id,role,content_hash,row_count) VALUES ($1,$2,'calendar','calendar',$3,$4)",
      [
        d,
        batch,
        m.content_hash,
        Object.values(input).reduce((a, x) => a + x.length, 0),
      ],
    );
    await c.query(
      `INSERT INTO evidence(dataset_id,evidence_id,release_id,method,transform_version,file_id,source_hash,source_event_id)
 SELECT $1,evidence_id,$2,'schedule',$3,'calendar',page_hash,source_unit_id FROM dates
 UNION ALL SELECT $1,evidence_id,$2,'rule',$3,'calendar',source_hash,rule_id FROM limits
 UNION ALL SELECT $1,end_evidence,$2,'ending',$3,'calendar',header_hash,source_unit_id FROM proposed`,
      [d, batch, m.adapter_version],
    );
  }
  const fresh = await sealUnits(c, m, "calendar");
  await c.query(
    "INSERT INTO calendar_store.ending SELECT dataset_id,unit_id,local_rev,end_basis FROM proposed WHERE fresh",
  );
  await snapshotHeader(
    c,
    m,
    "calendar",
    prior,
    s,
    fingerprint(["calendar-rules/1", input.rules]),
  );
  const ids = [d, s];
  await c.query(
    "INSERT INTO pitch_store.scope SELECT dataset_id,$2,batch FROM pitch_store.scope WHERE dataset_id=$1 AND snapshot_id=$3",
    [d, s, prior],
  );
  await c.query(
    "INSERT INTO calendar_store.season SELECT $1,$2,* FROM years",
    ids,
  );
  await c.query(
    "INSERT INTO calendar_store.venue SELECT $1,$2,* FROM parks",
    ids,
  );
  await c.query(
    `INSERT INTO calendar_store.rule_set(dataset_id,snapshot_id,rule_id,season,competition,rule_version,evidence_id,scheduled_innings,inning_limit,allow_draw)
 SELECT $1,$2,rule_id,season,competition,rule_version,evidence_id,scheduled_innings,inning_limit,allow_draw FROM limits`,
    ids,
  );
  await c.query(
    `INSERT INTO calendar_store.schedule_game(dataset_id,snapshot_id,schedule_id,season,competition,official_date,status,evidence_id,unit_id,home_team_id,away_team_id)
 SELECT $1,$2,schedule_id,season,competition,official_date,status,evidence_id,unit_id,home_team_id,away_team_id FROM dates`,
    ids,
  );
  await c.query(
    "INSERT INTO game_context SELECT dataset_id,$1,unit_id,local_rev,competition,venue_id,rule_id,classification_hash FROM proposed",
    [s],
  );
  await c.query(
    `INSERT INTO coverage SELECT k.dataset_id,$1,k.unit_id,p.local_rev,k.domain,k.availability,k.completeness,k.population_kind,k.target_count,k.observed_count,k.eligible_count,k.excluded_count,k.reason_code
 FROM coverage k JOIN proposed p USING(dataset_id,unit_id) WHERE k.snapshot_id=$2 AND domain NOT IN ('schedule_game','rule_set','venue','normal_end','scheduled_start','end_reason')`,
    [s, prior],
  );
  await c.query(
    `INSERT INTO coverage(dataset_id,snapshot_id,unit_id,revision,domain,availability,completeness,population_kind,observed_count,reason_code)
 SELECT p.dataset_id,$1,p.unit_id,p.local_rev,k,CASE WHEN present THEN 'available' ELSE 'unavailable' END,
 CASE WHEN present AND k<>'schedule_game' THEN 'complete' ELSE 'unknown' END,
 CASE WHEN k='schedule_game' THEN 'unknown' ELSE 'census' END,
 CASE WHEN present THEN 1 END,CASE WHEN NOT present THEN 'not_observed' END
 FROM proposed p LEFT JOIN dates USING(unit_id)
 CROSS JOIN LATERAL (VALUES ('schedule_game',schedule_id IS NOT NULL),('rule_set',rule_id IS NOT NULL),('venue',venue_id IS NOT NULL),
 ('normal_end',normal_end IS NOT NULL),('scheduled_start',scheduled_start IS NOT NULL),('end_reason',end_reason IS NOT NULL)) x(k,present)`,
    [s],
  );
  return fresh;
}

async function verify(
  c: PoolClient,
  { m, input }: Calendar,
  s: string,
  prior: string,
) {
  const d = m.dataset_id;
  const metadata = await c.query(
    `SELECT 1 FROM snapshot a JOIN pitch_store.scope ps USING(dataset_id,snapshot_id)
 JOIN pitch_store.scope prev ON prev.dataset_id=a.dataset_id AND prev.snapshot_id=$3 AND prev.batch=ps.batch
 JOIN source_file f ON f.dataset_id=a.dataset_id AND f.release_id=$4 AND f.file_id='calendar' AND f.content_hash=$5
 WHERE a.dataset_id=$1 AND a.snapshot_id=$2 AND a.rules_hash=$6`,
    [
      d,
      s,
      prior,
      m.release_id,
      m.content_hash,
      fingerprint(["calendar-rules/1", input.rules]),
    ],
  );
  check(metadata.rowCount === 1, "Invalid calendar scope");
  const comparisons = [
    [
      "games",
      `SELECT unit_id,local_rev,scheduled_start,normal_end,end_reason,competition,classification_hash,venue_id,rule_id,end_basis,flow_revision,pitch_batch FROM proposed`,
      `SELECT unit_id,revision,scheduled_start,normal_end,end_reason,competition,classification_hash,venue_id,rule_id,basis,base_revision,batch FROM game_context
 JOIN game USING(dataset_id,unit_id,revision) JOIN calendar_store.ending USING(dataset_id,unit_id,revision)
 JOIN pitch_store.binding USING(dataset_id,unit_id,revision) WHERE dataset_id=$1 AND snapshot_id=$2`,
    ],
    [
      "schedule",
      "SELECT schedule_id,season,competition,official_date,status,unit_id,home_team_id,away_team_id,evidence_id,page_hash,source_unit_id FROM dates",
      "SELECT schedule_id,season,competition,official_date,status,unit_id,home_team_id,away_team_id,evidence_id,source_hash,source_event_id FROM schedule_game JOIN evidence USING(dataset_id,evidence_id) WHERE dataset_id=$1 AND snapshot_id=$2",
    ],
    [
      "rules",
      "SELECT * FROM limits",
      "SELECT rule_id,season,competition,rule_version,evidence_id,scheduled_innings,inning_limit,allow_draw,source_hash FROM rule_set JOIN evidence USING(dataset_id,evidence_id) WHERE dataset_id=$1 AND snapshot_id=$2",
    ],
    [
      "venues",
      "TABLE parks",
      "SELECT venue_id,display_name,time_zone FROM venue WHERE dataset_id=$1 AND snapshot_id=$2",
    ],
    [
      "seasons",
      "TABLE years",
      "SELECT season,classification_hash,model_scope_hash FROM calendar_store.season WHERE dataset_id=$1 AND snapshot_id=$2",
    ],
  ] as const;
  for (const [name, expected, actual] of comparisons) {
    const diff = await c.query(
      `WITH wanted AS (${expected}), got AS (${actual})
 SELECT 1 FROM ((TABLE wanted EXCEPT ALL TABLE got) UNION ALL (TABLE got EXCEPT ALL TABLE wanted)) delta LIMIT 1`,
      [d, s],
    );
    check(!diff.rowCount, "Calendar readback " + name);
  }
}

export async function publishArchiveCalendar(
  c: PoolClient,
  data: Calendar,
  prior: string,
  verifyOnly: boolean,
  anchor: ArchiveAnchor,
) {
  const report = await publishSupplement(
    c,
    data,
    prior,
    verifyOnly,
    "calendar",
    {
      archiveAnchor: anchor,
      prepare: (client, rows, base) => prepare(client, rows, base, anchor),
      publish,
      verify,
    },
  );
  await c.query(
    "DROP TABLE pg_temp.proposed,pg_temp.dates,pg_temp.limits,pg_temp.parks,pg_temp.years",
  );
  return report;
}

export async function importCalendar(
  pool: Pool | PoolClient,
  dir: string,
  prior: string,
  verifyOnly = false,
) {
  const data = calendar(dir);
  const report = await publishSupplement(
    pool,
    data,
    prior,
    verifyOnly,
    "calendar",
    {
      prepare: (client, rows, base) => prepare(client, rows, base),
      publish,
      verify,
    },
  );
  return {
    ...report,
    schedule: data.input.schedule.length,
    rules: data.input.rules.length,
    venues: data.input.venues.length,
  };
}
