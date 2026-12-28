import type { Pool, PoolClient } from "pg";
import { hash, fingerprint } from "./analysis-profile.ts";
import { check } from "./facts.ts";
import { stageAudit, keys, type Audit } from "./audit-stage.ts";
import { readTyped } from "./detail-stage.ts";
import { sealUnits, snapshotHeader } from "./detail-publish.ts";
import { inherit } from "./snapshot-inherit.ts";
import { publishSupplement, type ArchiveAnchor } from "./supplement.ts";

async function install(c: PoolClient, { m, ns }: Audit) {
  await c.query(`CREATE SCHEMA audit_store; REVOKE ALL ON SCHEMA audit_store FROM PUBLIC;
 CREATE VIEW audit_store.binding AS SELECT u.dataset_id,u.unit_id,u.revision,u.release_id batch
 FROM unit_revision u JOIN source_release r USING(dataset_id,release_id) WHERE r.scope_text='game-audit/1';
 CREATE TABLE audit_store.slice(dataset_id text COLLATE "C",release_id text COLLATE "C",unit_id text COLLATE "C",role text,evidence_id text COLLATE "C" NOT NULL,
 PRIMARY KEY(dataset_id,release_id,unit_id,role),FOREIGN KEY(dataset_id,evidence_id) REFERENCES evidence,
 FOREIGN KEY(dataset_id,release_id) REFERENCES source_release);
CREATE TRIGGER sealed BEFORE INSERT ON audit_store.slice FOR EACH ROW EXECUTE FUNCTION protect_history('release');
 CREATE TRIGGER immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON audit_store.slice FOR EACH STATEMENT EXECUTE FUNCTION protect_history();`);
  for (const { role } of m.files) {
    const name = role === "origin" ? "source_run" : role;
    const cols = (
      await c.query<{ attname: string }>(
        "SELECT attname FROM pg_attribute WHERE attrelid=$1::regclass AND attnum>3 AND NOT attisdropped AND attname<>'batch' ORDER BY attnum",
        [ns + "." + role],
      )
    ).rows.map((r) => r.attname);
    check(
      cols.length && cols.every((n) => /^[a-z_0-9]+$/.test(n)),
      "Audit columns",
    );
    await c.query(`CREATE TABLE audit_store.${role}(LIKE ${ns}.${role},batch text COLLATE "C" NOT NULL) PARTITION BY LIST(batch);
CREATE TRIGGER frozen BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON audit_store.${role} FOR EACH STATEMENT EXECUTE FUNCTION protect_history();
CREATE VIEW analysis_v1.${name} AS SELECT r.dataset_id,r.unit_id,b.revision,r.revision AS source_revision,${cols.map((n) => "r." + n).join(",")},s.evidence_id
 FROM audit_store.${role} r JOIN audit_store.binding b USING(dataset_id,unit_id,batch)
 JOIN audit_store.slice s ON (s.dataset_id,s.unit_id,s.release_id)=(r.dataset_id,r.unit_id,r.batch) WHERE s.role='${role}'`);
  }
}

async function prepare(
  c: PoolClient,
  data: Audit,
  prior: string,
  anchor?: ArchiveAnchor,
  retained?: string,
) {
  const { m, ns, input, parts } = data,
    d = m.dataset_id;
  await c.query(
    "SET LOCAL work_mem='96MB';SET LOCAL DateStyle='ISO, YMD';SET LOCAL join_collapse_limit=1",
  );
  const slices = [];
  for (const { role } of m.files) {
    await c.query("LOCK TABLE " + ns + "." + role + " IN SHARE MODE");
    const rows = parts.get(role) ?? [];
    await readTyped(c, m, role, rows, ns, keys);
    for (const { unit_id, h } of rows)
      slices.push({
        unit_id,
        role,
        h,
        evidence_id: fingerprint([d, m.release_id, unit_id, role]),
      });
  }
  await c.query(
    `CREATE TEMP TABLE slices ON COMMIT DROP AS SELECT * FROM json_to_recordset($1) x(unit_id text,role text,h text,evidence_id text)`,
    [JSON.stringify(slices)],
  );
  await c.query("CREATE UNIQUE INDEX ON slices(unit_id,role);ANALYZE slices");
  check(
    (
      await c.query(
        anchor
          ? `SELECT 1 FROM snapshot s JOIN game_history h ON h.facts_dataset_id=s.dataset_id AND h.facts_snapshot_id=s.previous_snapshot_id
 WHERE s.dataset_id=$1 AND s.snapshot_id=$2 AND h.dataset_id=$3 AND h.snapshot_id=$4 AND NOT h.is_current LIMIT 1`
          : "SELECT 1 FROM reference_set WHERE dataset_id=$1 AND snapshot_id=$2 LIMIT 1",
        [d, prior, ...(anchor ? [anchor.dataset_id, anchor.snapshot_id] : [])],
      )
    ).rowCount === 1,
    "Expected reference snapshot",
  );
  await c.query(
    `CREATE TEMP TABLE proposed ON COMMIT DROP AS
 SELECT o.dataset_id,o.unit_id,o.revision,g.season,g.final_state_id,u.revision base_revision,u.facts_hash,u.validation_hash,b.base_revision flow_revision,b.batch pitch_batch,
 last.revision parent,k.detail,coalesce(ex.revision,last.revision+1) local_rev,ex.revision IS NULL fresh
 FROM ${ns}.origin o JOIN json_to_recordset($1) x(unit_id text,detail text) USING(unit_id)
 JOIN snapshot_member sm ON sm.dataset_id=o.dataset_id AND sm.snapshot_id=$2 AND sm.unit_id=o.unit_id
 JOIN unit_revision u ON (u.dataset_id,u.unit_id,u.revision)=(sm.dataset_id,sm.unit_id,sm.revision)
 JOIN game g ON (g.dataset_id,g.unit_id,g.revision)=(sm.dataset_id,sm.unit_id,sm.revision)
 JOIN validation v ON (v.dataset_id,v.unit_id,v.revision)=(sm.dataset_id,sm.unit_id,sm.revision) AND v.check_id='game-base'
 JOIN evidence e ON e.dataset_id=v.dataset_id AND e.evidence_id=v.evidence_id AND e.source_hash=o.source_bundle_hash
 JOIN pitch_store.binding b ON (b.dataset_id,b.unit_id,b.revision)=(sm.dataset_id,sm.unit_id,sm.revision)
 JOIN LATERAL(SELECT max(revision) revision FROM unit_revision t WHERE t.dataset_id=o.dataset_id AND t.unit_id=o.unit_id) last ON true
 CROSS JOIN LATERAL(SELECT encode(sha256(convert_to(b.detail_hash||x.detail,'UTF8')),'hex') detail) k
 LEFT JOIN pitch_store.binding ex ON (ex.dataset_id,ex.unit_id,ex.base_revision,ex.batch,ex.detail_hash)=(b.dataset_id,b.unit_id,b.base_revision,b.batch,k.detail)
 WHERE o.dataset_id=$3 AND u.source_revision=o.revision::text AND u.source_document_hash=o.source_document_hash
 AND u.source_projection_hash=o.source_projection_hash AND b.source_revision=o.revision
 AND NOT EXISTS(SELECT 1 FROM validation a WHERE (a.dataset_id,a.unit_id,a.revision)=(u.dataset_id,u.unit_id,u.revision) AND a.check_id='game-audit')`,
    [JSON.stringify(input.games), prior, d],
  );
  await c.query("CREATE UNIQUE INDEX ON proposed(unit_id);ANALYZE proposed");
  const counts = (
    await c.query(
      "SELECT count(*)::int required,(SELECT count(*)::int FROM proposed) found FROM snapshot_member WHERE dataset_id=$1 AND snapshot_id=$2",
      [d, prior],
    )
  ).rows[0];
  check(
    counts.found === input.games.length && counts.required === counts.found,
    "Source revision or bundle mismatch",
  );
  // Success requires scanning the full population. A first-row plan can repeatedly scan a whole release.
  await c.query("SET LOCAL enable_nestloop=off;SET LOCAL enable_mergejoin=off");
  const reject = async (
    sql: string,
    msg: string,
    args: (string | null)[] = [],
  ) => check(!(await c.query(sql + " LIMIT 1", args)).rowCount, msg);
  for (const { role } of m.files)
    if (role !== "origin")
      await reject(
        `SELECT 1 FROM ${ns}.${role} r LEFT JOIN proposed p USING(dataset_id,unit_id,revision) WHERE p.unit_id IS NULL`,
        "Unmatched audit row " + role,
      );
  await reject(
    `WITH roster AS (SELECT DISTINCT r.unit_id,r.player_id FROM participant r JOIN proposed p ON
 (r.dataset_id,r.unit_id,r.revision)=(p.dataset_id,p.unit_id,p.base_revision))
 SELECT 1 FROM roster r FULL JOIN ${ns}.player_decision d USING(unit_id,player_id) WHERE d.player_id IS NULL OR r.player_id IS NULL`,
    "Roster coverage mismatch",
  );
  await reject(
    `WITH decl AS (SELECT unit_id,player_id,count(DISTINCT batting_side) n,min(batting_side) stance,count(DISTINCT declared_hand) hands,min(declared_hand) hand FROM ${ns}.profile_observation GROUP BY 1,2)
 SELECT 1 FROM ${ns}.player_decision d FULL JOIN decl x USING(unit_id,player_id)
 FULL JOIN ${ns}.height_choice h USING(unit_id,player_id)
 FULL JOIN (SELECT unit_id,pitcher_id AS player_id,pitcher_hand FROM ${ns}.hand_source) f USING(unit_id,player_id)
 WHERE d.player_id IS NULL OR (d.registered_stance,d.stance_basis,d.throwing_hand,d.hand_basis,d.height_cm) IS DISTINCT FROM
 (CASE WHEN x.n=1 THEN x.stance END,CASE WHEN x.n=1 THEN 'declared' WHEN x.n>1 THEN 'ambiguous' ELSE 'not_observed' END,
 CASE WHEN x.hands=1 THEN x.hand WHEN coalesce(x.hands,0)=0 THEN f.pitcher_hand END,
 CASE WHEN x.hands=1 THEN 'declared' WHEN x.hands>1 THEN 'ambiguous' WHEN f.pitcher_hand IS NOT NULL THEN 'official' ELSE 'not_observed' END,h.height_cm)`,
    "Profile selection mismatch",
  );
  await reject(
    `SELECT 1 FROM ${ns}.height_choice h JOIN proposed p USING(unit_id)
 JOIN ${ns}.origin o USING(unit_id)
 WHERE h.official_season<>p.season OR (h.source_kind<>'official_profile' AND ((h.source_kind='same_game') IS DISTINCT FROM (h.evidence_game_id=h.unit_id AND h.evidence_bundle_hash=o.source_bundle_hash)))`,
    "Height source mismatch",
  );
  check(
    !(
      await c.query(
        `SELECT 1 FROM player_context r JOIN proposed p ON (p.dataset_id,p.unit_id,p.base_revision)=(r.dataset_id,r.unit_id,r.revision) LEFT JOIN ${ns}.player_decision d ON (d.dataset_id,d.unit_id,d.revision,d.player_id)=(r.dataset_id,r.unit_id,p.revision,r.player_id)
 WHERE r.dataset_id=$1 AND r.snapshot_id=$2 AND (d.unit_id IS NULL OR (d.registered_stance,d.throwing_hand,d.height_cm) IS DISTINCT FROM (r.registered_stance,r.throwing_hand,r.height_cm)) LIMIT 1`,
        [d, prior],
      )
    ).rowCount,
    "Existing player values changed",
  );
  await reject(
    `SELECT 1 FROM ${ns}.origin o LEFT JOIN (SELECT unit_id,count(*) n,max(issue_index) last FROM ${ns}.source_issue GROUP BY 1) i USING(unit_id)
 WHERE o.warning_count<>coalesce(i.n,0) OR i.last<>o.issue_count-1`,
    "Issue count mismatch",
  );
  await reject(
    `SELECT 1 FROM ${ns}.issue_detail x LEFT JOIN ${ns}.source_issue i USING(unit_id,issue_index) WHERE i.unit_id IS NULL`,
    "Orphan validation detail",
  );
  for (const side of ["expected", "actual"]) {
    await reject(
      `SELECT 1 FROM ${ns}.issue_detail WHERE
    (${side}_type NOT IN ('number','boolean','string','null')
     OR (${side}_type='number')<>(${side}_number IS NOT NULL)
     OR (${side}_type='boolean')<>(${side}_boolean IS NOT NULL)
     OR (${side}_type='string')<>(${side}_text IS NOT NULL))`,
      "Invalid validation detail value",
    );
  }
  if (anchor) {
    const mismatch = await c.query(
      `SELECT 1 FROM ${ns}.height_choice h JOIN proposed p USING(unit_id)
 LEFT JOIN height_bundle b ON b.dataset_id=$1 AND b.snapshot_id=CASE WHEN $3::text IS NOT NULL AND NOT EXISTS(SELECT FROM snapshot_member m WHERE m.dataset_id=$1 AND m.snapshot_id=$2 AND m.unit_id=h.evidence_game_id) THEN $3 ELSE $2 END AND (b.unit_id,b.source_bundle_hash,b.extraction_version)=(h.evidence_game_id,h.evidence_bundle_hash,h.evidence_extraction_version)
 LEFT JOIN height_observation o ON (o.dataset_id,o.snapshot_id,o.unit_id,o.source_bundle_hash,o.extraction_version,o.observation_sequence)=(b.dataset_id,b.snapshot_id,b.unit_id,b.source_bundle_hash,b.extraction_version,h.evidence_sequence)
 WHERE h.source_kind<>'official_profile' AND (b.season,b.dataset_hash,o.player_id,o.endpoint,o.source_path,o.raw_height,o.height_cm)
 IS DISTINCT FROM (p.season,h.dataset_hash,h.player_id,h.endpoint,h.source_path,h.raw_height,h.observed_cm) LIMIT 1`,
      [anchor.dataset_id, anchor.snapshot_id, anchor.retained ?? null],
    );
    check(!mismatch.rowCount, "Archive height evidence mismatch");
  } else
    await reject(
      `SELECT 1 FROM ${ns}.height_choice h
    JOIN proposed p ON p.unit_id=h.unit_id
    LEFT JOIN ${ns}.origin g ON g.unit_id=h.evidence_game_id AND g.source_bundle_hash=h.evidence_bundle_hash
    LEFT JOIN proposed b ON b.unit_id=g.unit_id
    WHERE h.source_kind='same_season' AND b.season IS DISTINCT FROM p.season
    ${
      retained
        ? `AND NOT ($2::text IS NOT NULL AND NOT EXISTS (SELECT FROM proposed WHERE unit_id=h.evidence_game_id)
      AND EXISTS (SELECT FROM game_history v JOIN game j ON (j.dataset_id,j.unit_id,j.revision)=(v.dataset_id,v.unit_id,v.facts_revision)
      WHERE v.dataset_id=$1 AND v.snapshot_id=$2 AND v.is_current AND v.unit_id=h.evidence_game_id AND v.source_bundle_hash=h.evidence_bundle_hash AND j.season=p.season))`
        : ""
    }`,
      "Unverified season height source",
      retained ? [d, retained] : [],
    );
  await reject(
    `SELECT 1 FROM ${ns}.source_issue i JOIN proposed p USING(unit_id)
 LEFT JOIN play_event a ON (a.dataset_id,a.unit_id,a.revision,a.event_id)=(p.dataset_id,p.unit_id,p.base_revision,i.event_id)
 WHERE (i.event_id IS NOT NULL AND (a.event_id IS NULL OR a.event_seq IS DISTINCT FROM i.event_sequence OR a.source_event_id IS DISTINCT FROM i.source_event_id)) OR (i.event_id IS NULL AND (i.event_sequence IS NOT NULL OR i.source_endpoint IS NOT NULL))`,
    "Warning event mismatch",
  );
  await reject(
    `WITH t AS (SELECT a.unit_id,a.tracking_id,a.tracking_seq,a.resolution,a.canonical_tracking_id,a.exclusion_reason
 FROM pitch_store.tracking a JOIN proposed p ON (a.dataset_id,a.unit_id,a.revision,a.batch)=(p.dataset_id,p.unit_id,p.revision,p.pitch_batch)),
 l AS (SELECT a.unit_id,a.tracking_id,a.pitch_id FROM pitch_store.pitch_tracking a JOIN proposed p ON (a.dataset_id,a.unit_id,a.revision,a.batch)=(p.dataset_id,p.unit_id,p.revision,p.pitch_batch))
 SELECT 1 FROM t FULL JOIN ${ns}.tracking_origin x ON t.unit_id=x.unit_id AND t.tracking_seq=x.tracking_sequence
 LEFT JOIN l ON l.unit_id=t.unit_id AND l.tracking_id=t.tracking_id
 WHERE t.unit_id IS NULL OR x.unit_id IS NULL OR (t.tracking_id,t.resolution,t.canonical_tracking_id,t.exclusion_reason,l.pitch_id)
 IS DISTINCT FROM (x.tracking_id,x.resolution_kind,x.canonical_tracking_id,x.exclusion_reason,x.pitch_event_id)`,
    "Tracking evidence mismatch",
  );
  await c.query(
    "SET LOCAL enable_nestloop=on;SET LOCAL enable_mergejoin=on;SET LOCAL join_collapse_limit=8",
  );
  console.log("Source checks and player, height, tracking evidence reconciled");
}
async function publish(c: PoolClient, data: Audit, prior: string, s: string) {
  const { m, ns } = data,
    d = m.dataset_id,
    batch = m.release_id;
  const added = await c.query(
    "INSERT INTO source_release VALUES($1,$2,$3,$4,$5,$6,'local-only',$7) ON CONFLICT DO NOTHING",
    [
      d,
      batch,
      m.provider_version,
      m.acquired_at,
      m.adapter_version,
      hash(JSON.stringify(m) + "\n"),
      m.profile,
    ],
  );
  if (added.rowCount) {
    await c.query(
      `INSERT INTO source_file(dataset_id,release_id,file_id,role,content_hash,row_count)
SELECT $1,$2,role,role,content_hash,row_count FROM json_to_recordset($3) f(role text,content_hash text,row_count bigint)`,
      [d, batch, JSON.stringify(m.files)],
    );
    for (const { role } of m.files) {
      const table = ns + "." + role;
      await c.query(`ALTER TABLE ${table} ADD COLUMN batch text COLLATE "C" NOT NULL DEFAULT '${batch}', ADD CHECK(batch='${batch}');
 ALTER TABLE audit_store.${role} ATTACH PARTITION ${table} FOR VALUES IN ('${batch}');
 CREATE TRIGGER frozen BEFORE INSERT OR DELETE OR UPDATE OR TRUNCATE ON ${table} FOR EACH STATEMENT EXECUTE FUNCTION protect_history()`);
    }
    await c.query(
      `INSERT INTO evidence(dataset_id,evidence_id,release_id,method,transform_version,file_id,source_hash)
 SELECT $1,evidence_id,$2,'audit/'||role,$3,role,h FROM slices`,
      [d, batch, m.adapter_version],
    );
    await c.query(
      "INSERT INTO audit_store.slice SELECT $1,$2,unit_id,role,evidence_id FROM slices",
      [d, batch],
    );
  }
  const fresh = await sealUnits(c, m, "audit");
  await c.query(
    `INSERT INTO calendar_store.ending SELECT p.dataset_id,p.unit_id,p.local_rev,e.basis FROM proposed p JOIN calendar_store.ending e ON (p.dataset_id,p.unit_id,p.base_revision)=(e.dataset_id,e.unit_id,e.revision) WHERE p.fresh`,
  );
  await c.query(`INSERT INTO validation(dataset_id,unit_id,revision,check_id,check_version,status,severity,scope_kind,subject_hash,reason_code,evidence_id)
 SELECT p.dataset_id,p.unit_id,p.local_rev,'source-run',r.projection_version::text,'pass','blocking','game',p.detail,NULL,s.evidence_id
 FROM proposed p JOIN ${ns}.origin r USING(unit_id) JOIN slices s USING(unit_id) WHERE p.fresh AND s.role='origin'
 UNION ALL SELECT p.dataset_id,p.unit_id,p.local_rev,'source-issue/'||i.issue_index,r.projection_version::text,'fail',i.severity,
 CASE WHEN i.event_id IS NOT NULL THEN 'event' WHEN i.record_identity IS NOT NULL THEN 'record' ELSE 'game' END,s.h,i.code,s.evidence_id
 FROM proposed p JOIN ${ns}.source_issue i USING(unit_id) JOIN ${ns}.origin r USING(unit_id) JOIN slices s USING(unit_id) WHERE p.fresh AND s.role='source_issue'`);
  await snapshotHeader(c, m, "audit", prior, s);
  await inherit(c, d, prior, s, "audit", false);
  await c.query(
    `INSERT INTO game_context SELECT p.dataset_id,$1,p.unit_id,p.local_rev,g.competition,g.venue_id,g.rule_id,g.classification_hash
 FROM proposed p JOIN game_context g USING(dataset_id,unit_id) WHERE g.snapshot_id=$2`,
    [s, prior],
  );
  await c.query(
    `INSERT INTO coverage SELECT p.dataset_id,$1,p.unit_id,p.local_rev,g.domain,g.availability,g.completeness,g.population_kind,g.target_count,g.observed_count,g.eligible_count,g.excluded_count,g.reason_code
 FROM proposed p JOIN coverage g USING(dataset_id,unit_id) WHERE g.snapshot_id=$2 AND g.domain<>'player_context'`,
    [s, prior],
  );
  await c.query(
    `INSERT INTO coverage(dataset_id,snapshot_id,unit_id,revision,domain,availability,completeness,population_kind,target_count,observed_count)
 SELECT p.dataset_id,$1,p.unit_id,p.local_rev,'player_context','available','complete','census',count(*),count(*) FROM proposed p JOIN ${ns}.player_decision x USING(unit_id) GROUP BY p.dataset_id,p.unit_id,p.local_rev
 UNION ALL SELECT p.dataset_id,$1,p.unit_id,p.local_rev,'source_issue','available','complete','census',r.warning_count,r.warning_count FROM proposed p JOIN ${ns}.origin r USING(unit_id)`,
    [s],
  );
  for (const { role } of m.files) await c.query("ANALYZE audit_store." + role);
  await c.query(
    "ANALYZE audit_store.slice; ANALYZE analysis_v1.unit_revision; ANALYZE analysis_v1.snapshot_member",
  );
  return fresh;
}
async function verify(
  c: PoolClient,
  { m, ns, input }: Audit,
  s: string,
  prior: string,
) {
  const d = m.dataset_id;
  await c.query(
    "SET LOCAL enable_nestloop=off;SET LOCAL enable_mergejoin=off;SET LOCAL join_collapse_limit=1",
  );
  await inherit(c, d, prior, s, "audit", true);
  const meta = await c.query(
    `SELECT 1 FROM snapshot a JOIN snapshot b ON b.dataset_id=a.dataset_id AND a.previous_snapshot_id=b.snapshot_id
 WHERE a.dataset_id=$1 AND a.snapshot_id=$2 AND b.snapshot_id=$3 AND a.rules_hash=b.rules_hash AND a.identities_hash=b.identities_hash`,
    [d, s, prior],
  );
  check(meta.rowCount === 1, "Audit snapshot mismatch");
  const match = await c.query(
    `SELECT 1 FROM proposed p JOIN snapshot_member m ON (p.dataset_id,p.unit_id,p.local_rev)=(m.dataset_id,m.unit_id,m.revision)
 JOIN source_run r ON (r.dataset_id,r.unit_id,r.revision)=(m.dataset_id,m.unit_id,m.revision)
 JOIN validation v ON (v.dataset_id,v.unit_id,v.revision)=(m.dataset_id,m.unit_id,m.revision)
 WHERE m.snapshot_id=$1 AND v.check_id='source-run' AND v.status='pass' AND v.subject_hash=p.detail`,
    [s],
  );
  check(match.rowCount === input.games.length, "Source runs readback");
  const mismatch = await c.query(
    `SELECT 1 FROM slices x LEFT JOIN audit_store.slice a ON a.dataset_id=$1 AND a.release_id=$2 AND a.role=x.role AND a.unit_id=x.unit_id
 LEFT JOIN evidence e ON e.dataset_id=a.dataset_id AND e.evidence_id=a.evidence_id
 WHERE (e.evidence_id,e.source_hash,e.file_id) IS DISTINCT FROM (x.evidence_id,x.h,x.role) LIMIT 1`,
    [d, m.release_id],
  );
  check(!mismatch.rowCount, "Audit evidence readback");
  const old = await c.query(
    `SELECT 1 FROM game_context g JOIN proposed p USING(dataset_id,unit_id)
 LEFT JOIN game_context a ON a.dataset_id=p.dataset_id AND a.snapshot_id=$1 AND a.unit_id=p.unit_id AND a.revision=p.local_rev
 WHERE g.snapshot_id=$2 AND (a.competition,a.venue_id,a.rule_id,a.classification_hash) IS DISTINCT FROM (g.competition,g.venue_id,g.rule_id,g.classification_hash) LIMIT 1`,
    [s, prior],
  );
  check(!old.rowCount, "Game classification changed");
  const players = await c.query(
    `WITH stored AS (SELECT unit_id,player_id,registered_stance,throwing_hand,height_cm FROM player_context WHERE dataset_id=$1 AND snapshot_id=$2)
 SELECT 1 FROM stored r FULL JOIN ${ns}.player_decision d USING(unit_id,player_id)
 WHERE r.unit_id IS NULL OR d.unit_id IS NULL OR (r.registered_stance,r.throwing_hand,r.height_cm) IS DISTINCT FROM (d.registered_stance,d.throwing_hand,d.height_cm) LIMIT 1`,
    [d, s],
  );
  check(!players.rowCount, "Player context readback");
  const warning = await c.query(
    `WITH stored AS (SELECT v.unit_id,v.check_id,v.reason_code FROM validation v JOIN snapshot_member m USING(dataset_id,unit_id,revision)
 WHERE m.dataset_id=$1 AND m.snapshot_id=$2 AND v.severity='warning' AND v.status='fail' AND v.check_id LIKE 'source-issue/%')
 SELECT 1 FROM stored v FULL JOIN ${ns}.source_issue i ON v.unit_id=i.unit_id AND v.check_id='source-issue/'||i.issue_index WHERE v.reason_code IS DISTINCT FROM i.code LIMIT 1`,
    [d, s],
  );
  check(!warning.rowCount, "Source warnings readback");
}
export async function publishArchiveAudit(
  c: PoolClient,
  data: Audit,
  prior: string,
  verifyOnly: boolean,
  anchor: ArchiveAnchor,
) {
  const report = await publishSupplement(c, data, prior, verifyOnly, "audit", {
    archiveAnchor: anchor,
    prepare: (client, rows, base) => prepare(client, rows, base, anchor),
    publish,
    verify,
  });
  await c.query(
    "DROP TABLE pg_temp.proposed,pg_temp.slices;SET LOCAL enable_nestloop=on;SET LOCAL enable_mergejoin=on;SET LOCAL join_collapse_limit=8",
  );
  return report;
}

export async function importAudit(
  pool: Pool | PoolClient,
  dir: string,
  prior: string,
  verifyOnly = false,
  retained?: string,
) {
  const data = await stageAudit(pool, dir);
  return publishSupplement(pool, data, prior, verifyOnly, "audit", {
    install,
    prepare: (client, rows, base) =>
      prepare(client, rows, base, undefined, retained),
    publish,
    verify,
  });
}
