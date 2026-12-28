import type { Pool, PoolClient } from "pg";
import { check } from "./facts.ts";
import { keys, stageRaw, type Raw } from "./raw-stage.ts";
import { readTyped } from "./detail-stage.ts";
import { installTypedRelease, sealTypedRelease } from "./typed-release.ts";
import { publishSupplement } from "./supplement.ts";
import { snapshotHeader } from "./detail-publish.ts";
import { inherit } from "./snapshot-inherit.ts";

async function prepare(
  c: PoolClient,
  { m, ns, parts, input }: Raw,
  prior: string,
) {
  const d = m.dataset_id;
  await c.query("SET LOCAL work_mem='96MB'");
  for (const { role } of m.files) {
    await c.query("LOCK TABLE " + ns + "." + role + " IN SHARE MODE");
    await readTyped(c, m, role, parts.get(role) ?? [], ns, keys);
  }
  await c.query(
    `CREATE TEMP TABLE editions ON COMMIT DROP AS
 SELECT h.* FROM game_history h JOIN archive_store.binding b USING(dataset_id,snapshot_id)
 WHERE h.dataset_id=$1 AND h.snapshot_id=$2`,
    [d, prior],
  );
  await c.query(
    "CREATE UNIQUE INDEX ON editions(unit_id,source_revision);ANALYZE editions",
  );
  await c.query(
    `CREATE TEMP TABLE proposed ON COMMIT DROP AS SELECT dataset_id,unit_id,facts_revision local_rev FROM editions WHERE is_current`,
  );
  const count = await c.query(
    "SELECT (SELECT count(*)::int FROM proposed) found,count(*)::int required FROM snapshot_member WHERE dataset_id=$1 AND snapshot_id=$2",
    [d, prior],
  );
  check(
    count.rows[0].found === input.games.length &&
      count.rows[0].required === input.games.length,
    "Expected matching archive snapshot",
  );
  await c.query(
    "ANALYZE proposed;SET LOCAL enable_nestloop=off;SET LOCAL enable_mergejoin=off",
  );
  const reject = async (sql: string, message: string, args: string[] = []) =>
    check(!(await c.query(sql + " LIMIT 1", args)).rowCount, message);
  await reject(
    `SELECT 1 FROM editions e FULL JOIN ${ns}.origin o USING(unit_id,source_revision)
 WHERE (e.document_hash,e.projection_hash,e.source_bundle_hash,e.is_current)
 IS DISTINCT FROM (o.document_hash,o.projection_hash,o.source_bundle_hash,o.is_current)`,
    "Wrong edition or source hash",
  );
  // Administrative and review observations are already sealed in the original release.
  await reject(
    `WITH events AS (SELECT unit_id,source_revision,event_seq,event_id,kind FROM history_store.relay_source
 WHERE dataset_id=$1 AND batch=(SELECT release_id FROM history_store.binding WHERE dataset_id=$1 AND snapshot_id=$2)
 AND kind NOT IN ('administrative','review'))
 SELECT 1 FROM events e FULL JOIN ${ns}.relay_observation o USING(unit_id,source_revision,event_seq)
 WHERE (e.event_id,e.kind) IS DISTINCT FROM (o.event_id,o.kind)`,
    "Relay observation mismatch",
    [d, prior],
  );
  for (const kind of ["batter_start", "plate_result", "runner_advance"]) {
    await reject(
      `WITH expected AS (SELECT unit_id,source_revision,event_seq,event_id FROM ${ns}.relay_observation WHERE kind=$1)
 SELECT 1 FROM expected e FULL JOIN ${ns}.relay_${kind} r USING(unit_id,source_revision,event_seq)
 WHERE e.event_id IS DISTINCT FROM r.event_id`,
      "Raw event mismatch: " + kind,
      [kind],
    );
  }
  await reject(
    `SELECT 1 FROM ${ns}.catalog_identity i LEFT JOIN ${ns}.catalog_entity a USING(entity_kind,catalog_id) WHERE a.catalog_id IS NULL
 UNION ALL SELECT 1 FROM ${ns}.name_observation n LEFT JOIN ${ns}.catalog_identity i USING(entity_kind,identity_key) WHERE i.identity_key IS NULL
 UNION ALL SELECT 1 FROM ${ns}.catalog_season s LEFT JOIN ${ns}.catalog_competition l USING(competition_id) WHERE l.competition_id IS NULL
 UNION ALL SELECT 1 FROM ${ns}.catalog_team_season t LEFT JOIN ${ns}.catalog_season s USING(competition_id,season)
 LEFT JOIN ${ns}.catalog_entity a ON a.entity_kind='team' AND a.catalog_id=t.team_id WHERE s.season IS NULL OR a.catalog_id IS NULL`,
    "Catalog source mismatch",
  );
  await reject(
    `SELECT 1 FROM identity_source x LEFT JOIN ${ns}.catalog_identity i USING(entity_kind,identity_key)
 WHERE x.dataset_id=$1 AND x.snapshot_id=$2 AND x.catalog_id IS DISTINCT FROM i.catalog_id`,
    "Snapshot identity mismatch",
    [d, prior],
  );
  await reject(
    `SELECT 1 FROM ${ns}.schedule_page p LEFT JOIN ${ns}.schedule_edition e USING(dataset_hash) WHERE e.dataset_hash IS NULL
 UNION ALL SELECT 1 FROM ${ns}.schedule_entry g LEFT JOIN ${ns}.schedule_page p
 ON p.dataset_hash=g.dataset_hash AND p.content_hash=g.page_hash WHERE p.dataset_hash IS NULL
 UNION ALL SELECT 1 FROM ${ns}.schedule_link l LEFT JOIN ${ns}.schedule_entry g USING(dataset_hash,source_game_id) WHERE g.source_game_id IS NULL
 UNION ALL SELECT 1 FROM ${ns}.schedule_edition WHERE is_current GROUP BY season HAVING count(*)<>1`,
    "Schedule edition, page or link mismatch",
  );
  await reject(
    `WITH live AS (SELECT season,classification_hash,model_scope_hash FROM calendar_store.season WHERE dataset_id=$1 AND snapshot_id=$2 AND classification_hash IS NOT NULL),
 adopted AS (SELECT * FROM ${ns}.schedule_edition WHERE is_current)
 SELECT 1 FROM live l FULL JOIN adopted e USING(season)
 WHERE (l.classification_hash,l.model_scope_hash) IS DISTINCT FROM (e.dataset_hash,e.regular_model_dataset_hash)`,
    "Wrong adopted schedule",
    [d, prior],
  );
  await reject(
    `WITH live AS (SELECT g.schedule_id,g.season,g.competition,g.official_date,e.source_hash,e.source_event_id FROM schedule_game g
 JOIN calendar_store.season y USING(dataset_id,snapshot_id,season) JOIN evidence e ON e.dataset_id=g.dataset_id AND e.evidence_id=g.evidence_id
 WHERE g.dataset_id=$1 AND g.snapshot_id=$2 AND y.classification_hash IS NOT NULL),
 adopted AS (SELECT g.source_game_id schedule_id,d.season,g.competition,g.game_date,g.page_hash,coalesce(l.matched_source_game_id,g.source_game_id) source_id
 FROM ${ns}.schedule_entry g JOIN ${ns}.schedule_edition d USING(dataset_hash) LEFT JOIN ${ns}.schedule_link l USING(dataset_hash,source_game_id) WHERE d.is_current)
 SELECT 1 FROM live a FULL JOIN adopted b USING(schedule_id,season)
 WHERE (a.competition,a.official_date,a.source_hash,a.source_event_id) IS DISTINCT FROM (b.competition,b.game_date,b.page_hash,b.source_id)`,
    "Adopted schedule entry mismatch",
    [d, prior],
  );
  await reject(
    `SELECT 1 FROM ${ns}.height_selection_source h LEFT JOIN ${ns}.official_height_source f
 ON (h.official_season,h.official_player_id)=(f.season,f.player_id)
 WHERE h.source_kind='official_profile' AND (f.player_id,f.season,f.height_cm) IS DISTINCT FROM (h.player_id,h.season,h.height_cm)`,
    "Detached official height",
  );
  await reject(
    `SELECT 1 FROM editions e JOIN height_choice h ON (h.dataset_id,h.unit_id,h.revision)=(e.facts_dataset_id,e.unit_id,e.facts_revision)
 LEFT JOIN ${ns}.height_selection_source x ON (x.unit_id,x.source_bundle_hash,x.player_id)=(e.unit_id,e.source_bundle_hash,h.player_id)
 LEFT JOIN ${ns}.official_height_source f ON (x.official_season,x.official_player_id)=(f.season,f.player_id)
 WHERE (x.height_cm,x.source_kind,x.extraction_version,x.evidence_game_id,x.evidence_bundle_hash,x.evidence_extraction_version,x.evidence_sequence,x.official_season,
 f.evidence_hash,f.reported_value,f.reported_unit,f.checked_on)
 IS DISTINCT FROM (h.height_cm,h.source_kind,h.extraction_version,h.evidence_game_id,h.evidence_bundle_hash,h.evidence_extraction_version,h.evidence_sequence,h.official_season,
 h.evidence_hash,h.reported_value,h.reported_unit,h.checked_on)`,
    "Height selection mismatch",
  );
  await reject(
    `SELECT 1 FROM editions e JOIN hand_source h ON (h.dataset_id,h.unit_id,h.revision)=(e.facts_dataset_id,e.unit_id,e.facts_revision)
 LEFT JOIN ${ns}.official_hand_source f ON (f.unit_id,f.source_bundle_hash,f.pitcher_id)=(e.unit_id,e.source_bundle_hash,h.pitcher_id)
 WHERE (h.pitcher_hand,h.reported_hand,h.checked_on,h.evidence_hash) IS DISTINCT FROM (f.pitcher_hand,f.reported_hand,f.checked_on,f.evidence_hash)`,
    "Official hand mismatch",
  );
  await reject(
    `WITH grouped AS (SELECT e.unit_id,e.source_bundle_hash,e.source_revision,p.dataset_hash,count(*) n
 FROM editions e JOIN profile_observation p ON (p.dataset_id,p.unit_id,p.revision)=(e.facts_dataset_id,e.unit_id,e.facts_revision)
 GROUP BY 1,2,3,4)
 SELECT 1 FROM grouped x LEFT JOIN ${ns}.batting_profile_bundle b USING(unit_id,source_bundle_hash)
 WHERE (b.dataset_hash,b.observation_count) IS DISTINCT FROM (x.dataset_hash,x.n)`,
    "Profile bundle mismatch",
  );
  await c.query("SET LOCAL enable_nestloop=on;SET LOCAL enable_mergejoin=on");
}

async function publish(c: PoolClient, data: Raw, prior: string, s: string) {
  const { m } = data,
    d = m.dataset_id;
  await sealTypedRelease(c, data);
  await snapshotHeader(c, m, "raw", prior, s);
  await inherit(c, d, prior, s, "raw", false);
  for (const table of [
    "history_store.binding",
    "original_store.binding",
    "archive_store.binding",
  ]) {
    await c.query(
      `INSERT INTO ${table} SELECT dataset_id,$1,release_id FROM ${table} WHERE dataset_id=$2 AND snapshot_id=$3`,
      [s, d, prior],
    );
  }
  await c.query("INSERT INTO raw_store.binding VALUES($1,$2,$3)", [
    d,
    s,
    m.release_id,
  ]);
  await c.query(
    `INSERT INTO history_store.link SELECT dataset_id,$1,unit_id,source_revision,facts_dataset_id,CASE WHEN is_current THEN $1 ELSE facts_snapshot_id END,facts_revision FROM editions`,
    [s],
  );
  await c.query(
    `INSERT INTO coverage SELECT dataset_id,$1,unit_id,revision,domain,availability,completeness,population_kind,target_count,observed_count,eligible_count,excluded_count,reason_code FROM coverage WHERE dataset_id=$2 AND snapshot_id=$3`,
    [s, d, prior],
  );
  await c.query(
    "ANALYZE history_store.link;ANALYZE history_store.binding;ANALYZE archive_store.binding;ANALYZE original_store.binding;ANALYZE raw_store.binding;ANALYZE analysis_v1.snapshot_member",
  );
  return 0;
}
async function verify(c: PoolClient, { m }: Raw, s: string, prior: string) {
  const d = m.dataset_id;
  await inherit(c, d, prior, s, "raw", true);
  await c.query("SET LOCAL enable_nestloop=off;SET LOCAL enable_mergejoin=off");
  const changed = await c.query(
    `WITH stored AS (SELECT * FROM edition_context WHERE dataset_id=$1 AND snapshot_id=$2)
 SELECT 1 FROM stored g FULL JOIN editions e USING(unit_id,source_revision)
 WHERE (g.is_current,g.facts_dataset_id,g.facts_snapshot_id,g.facts_revision,g.source_bundle_hash)
 IS DISTINCT FROM (e.is_current,e.facts_dataset_id,CASE WHEN e.is_current THEN $2 ELSE e.facts_snapshot_id END,e.facts_revision,e.source_bundle_hash) LIMIT 1`,
    [d, s],
  );
  check(!changed.rowCount, "Raw edition links changed");
  for (const f of m.files) {
    const role = f.role === "origin" ? "raw_edition" : f.role;
    const result = await c.query(
      `SELECT count(*)::int n FROM ${role} WHERE dataset_id=$1 AND snapshot_id=$2 AND release_id=$3`,
      [d, s, m.release_id],
    );
    check(result.rows[0].n === f.row_count, "Raw readback: " + role);
  }
}
export async function importRaw(
  pool: Pool | PoolClient,
  dir: string,
  prior: string,
  verifyOnly = false,
) {
  const data = await stageRaw(pool, dir);
  return publishSupplement(pool, data, prior, verifyOnly, "raw", {
    install: installTypedRelease,
    prepare,
    publish,
    verify,
  });
}
