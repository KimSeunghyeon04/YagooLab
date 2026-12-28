import type { Pool, PoolClient } from "pg";
import { check } from "./facts.ts";
import { keys, stageOriginal, type Original } from "./original-stage.ts";
import { readTyped } from "./detail-stage.ts";
import { installTypedRelease, sealTypedRelease } from "./typed-release.ts";
import { publishSupplement } from "./supplement.ts";
import { snapshotHeader } from "./detail-publish.ts";
import { inherit } from "./snapshot-inherit.ts";

async function prepare(
  c: PoolClient,
  { m, ns, parts, input }: Original,
  prior: string,
  retained?: string,
) {
  const d = m.dataset_id;
  await c.query("SET LOCAL work_mem='96MB';SET LOCAL join_collapse_limit=1");
  for (const { role } of m.files) {
    await c.query("LOCK TABLE " + ns + "." + role + " IN SHARE MODE");
    await readTyped(c, m, role, parts.get(role) ?? [], ns, keys);
  }
  await c.query(
    `CREATE TEMP TABLE editions ON COMMIT DROP AS
 SELECT h.*,g.season FROM game_history h
 JOIN game g ON (g.dataset_id,g.unit_id,g.revision)=(h.facts_dataset_id,h.unit_id,h.facts_revision)
 WHERE h.dataset_id=$1 AND h.snapshot_id=$2`,
    [d, prior],
  );
  await c.query(
    "CREATE UNIQUE INDEX ON editions(unit_id,source_revision);ANALYZE editions",
  );
  await c.query(
    `CREATE TEMP TABLE proposed ON COMMIT DROP AS
 SELECT o.dataset_id,o.unit_id,o.revision,e.facts_revision local_rev FROM ${ns}.origin o
 JOIN editions e USING(dataset_id,unit_id) WHERE e.is_current AND e.facts_dataset_id=o.dataset_id AND e.facts_snapshot_id=$1
 AND (o.revision,o.source_document_hash,o.source_projection_hash)=(e.source_revision,e.document_hash,e.projection_hash)`,
    [prior],
  );
  await c.query("CREATE UNIQUE INDEX ON proposed(unit_id);ANALYZE proposed");
  const t = (
    await c.query(
      "SELECT (SELECT count(*)::int FROM proposed) got,count(*)::int expected FROM snapshot_member WHERE dataset_id=$1 AND snapshot_id=$2",
      [d, prior],
    )
  ).rows[0];
  check(
    t.got === input.games.length && t.got === t.expected,
    "Expected matching history snapshot",
  );
  await c.query("SET LOCAL enable_nestloop=off;SET LOCAL enable_mergejoin=off");
  const reject = async (
    sql: string,
    message: string,
    args: (string | null)[] = [],
  ) => check(!(await c.query(sql + " LIMIT 1", args)).rowCount, message);
  for (const { role } of m.files)
    if (role !== "origin")
      await reject(
        `SELECT 1 FROM ${ns}.${role} r LEFT JOIN proposed p USING(dataset_id,unit_id,revision) WHERE p.unit_id IS NULL`,
        "Unexpected unit: " + role,
      );
  await reject(
    `SELECT 1 FROM editions e FULL JOIN ${ns}.original_scope x USING(unit_id,source_revision)
 WHERE (e.document_hash,e.projection_hash,e.source_bundle_hash) IS DISTINCT FROM (x.document_hash,x.projection_hash,x.source_bundle_hash)`,
    "Incomplete or mismatched source editions",
  );

  for (const [role, count] of [
    ["official_batter_line", "batter_count"],
    ["official_pitcher_line", "pitcher_count"],
    ["relay_detail", "detail_count"],
  ] as const) {
    await reject(
      `SELECT 1 FROM ${ns}.original_scope x FULL JOIN
 (SELECT unit_id,source_revision,count(*) n${role === "relay_detail" ? "" : ",max(record_index)+1 last_no"} FROM ${ns}.${role} GROUP BY 1,2) r USING(unit_id,source_revision)
 WHERE x.${count} IS DISTINCT FROM coalesce(r.n,0)${role === "relay_detail" ? "" : " OR r.n<>r.last_no"}`,
      "Original count or sequence: " + role,
    );
    if (role !== "relay_detail")
      await reject(
        `SELECT 1 FROM ${ns}.${role} l JOIN editions e USING(unit_id,source_revision)
 LEFT JOIN participant a ON (a.dataset_id,a.unit_id,a.revision,a.side,a.player_id)=(e.facts_dataset_id,e.unit_id,e.facts_revision,l.side,l.player_id)
 WHERE a.unit_id IS NULL`,
        "Official player outside roster",
      );
  }
  await reject(
    `WITH expected AS (SELECT unit_id,source_revision,event_seq,event_id,kind FROM replay_event
 WHERE dataset_id=$1 AND snapshot_id=$2 AND kind IN ('administrative','review'))
 SELECT 1 FROM expected e FULL JOIN ${ns}.relay_detail r USING(unit_id,source_revision,event_seq)
 WHERE (r.event_id,r.kind) IS DISTINCT FROM (e.event_id,e.kind)`,
    "Relay detail mismatch",
    [d, prior],
  );
  await reject(
    `SELECT 1 FROM ${ns}.relay_detail r LEFT JOIN replay_event e ON
 (e.dataset_id,e.snapshot_id,e.unit_id,e.source_revision,e.event_id)=(r.dataset_id,$1,r.unit_id,r.source_revision,r.reviewed_event_id)
 WHERE r.reviewed_event_id IS NOT NULL AND e.unit_id IS NULL`,
    "Unknown reviewed event",
    [prior],
  );
  await reject(
    `SELECT 1 FROM ${ns}.origin o LEFT JOIN
 (SELECT unit_id,count(*) n FROM ${ns}.height_bundle GROUP BY 1) b USING(unit_id)
 WHERE o.bundle_count<>coalesce(b.n,0)`,
    "Height bundle count",
  );
  await reject(
    `SELECT 1 FROM ${ns}.height_bundle b LEFT JOIN editions e USING(unit_id,source_bundle_hash,season) WHERE e.unit_id IS NULL`,
    "Unexpected height bundle",
  );
  await reject(
    `SELECT 1 FROM ${ns}.height_bundle b FULL JOIN
 (SELECT unit_id,source_bundle_hash,extraction_version,count(*) n,max(observation_sequence)+1 last_no FROM ${ns}.height_observation GROUP BY 1,2,3) o
 USING(unit_id,source_bundle_hash,extraction_version) WHERE b.observation_count IS DISTINCT FROM coalesce(o.n,0) OR o.last_no<>o.n`,
    "Height observation count or sequence",
  );

  // Height choices may point to a different game in the same season.
  await reject(
    `SELECT 1 FROM proposed p JOIN height_choice h ON (h.dataset_id,h.unit_id,h.revision)=(p.dataset_id,p.unit_id,p.local_rev)
 LEFT JOIN ${ns}.height_bundle b ON (b.unit_id,b.source_bundle_hash,b.extraction_version)=(h.evidence_game_id,h.evidence_bundle_hash,h.evidence_extraction_version)
 LEFT JOIN ${ns}.height_observation o ON (o.unit_id,o.source_bundle_hash,o.extraction_version,o.observation_sequence)=(b.unit_id,b.source_bundle_hash,b.extraction_version,h.evidence_sequence)
 WHERE h.source_kind<>'official_profile' AND (b.dataset_hash,o.player_id,o.endpoint,o.source_path,o.raw_height,o.height_cm)
 IS DISTINCT FROM (h.dataset_hash,h.player_id,h.endpoint,h.source_path,h.raw_height,h.observed_cm)
 ${
   retained
     ? `AND NOT ($2::text IS NOT NULL AND NOT EXISTS (SELECT FROM proposed WHERE unit_id=h.evidence_game_id)
 AND EXISTS(SELECT FROM height_bundle hb JOIN height_observation obs USING(dataset_id,snapshot_id,unit_id,source_bundle_hash,extraction_version)
 WHERE hb.dataset_id=$1 AND hb.snapshot_id=$2 AND (hb.unit_id,hb.source_bundle_hash,hb.extraction_version,obs.observation_sequence)=(h.evidence_game_id,h.evidence_bundle_hash,h.evidence_extraction_version,h.evidence_sequence)
 AND (hb.dataset_hash,obs.player_id,obs.endpoint,obs.source_path,obs.raw_height,obs.height_cm) IS NOT DISTINCT FROM (h.dataset_hash,h.player_id,h.endpoint,h.source_path,h.raw_height,h.observed_cm)))`
     : ""
 }`,
    "Height evidence mismatch",
    retained ? [d, retained] : [],
  );
  await c.query("SET LOCAL enable_nestloop=on;SET LOCAL enable_mergejoin=on");
}
async function publish(
  c: PoolClient,
  data: Original,
  prior: string,
  s: string,
) {
  const { m, ns } = data,
    d = m.dataset_id;
  await sealTypedRelease(c, data);
  await snapshotHeader(c, m, "original", prior, s);
  await inherit(c, d, prior, s, "original", false);
  await c.query(
    "INSERT INTO history_store.binding SELECT dataset_id,$1,release_id FROM history_store.binding WHERE dataset_id=$2 AND snapshot_id=$3",
    [s, d, prior],
  );
  await c.query(
    `INSERT INTO history_store.link SELECT dataset_id,$1,unit_id,source_revision,facts_dataset_id,
 CASE WHEN is_current THEN $1 ELSE facts_snapshot_id END,facts_revision FROM editions`,
    [s],
  );
  await c.query("INSERT INTO original_store.binding VALUES ($1,$2,$3)", [
    d,
    s,
    m.release_id,
  ]);
  await c.query(
    `INSERT INTO coverage SELECT dataset_id,$1,unit_id,revision,domain,availability,completeness,population_kind,target_count,observed_count,eligible_count,excluded_count,reason_code
 FROM coverage WHERE dataset_id=$2 AND snapshot_id=$3`,
    [s, d, prior],
  );
  await c.query(
    `INSERT INTO coverage(dataset_id,snapshot_id,unit_id,revision,domain,availability,completeness,population_kind,target_count,observed_count)
 SELECT dataset_id,$1,unit_id,local_rev,domain,CASE WHEN n>0 THEN 'available' ELSE 'unavailable' END,
 CASE WHEN n>0 THEN 'complete' ELSE 'unknown' END,'census',n,n FROM proposed
 JOIN (SELECT unit_id,sum(batter_count) batters,sum(pitcher_count) pitchers,sum(detail_count) details FROM ${ns}.original_scope GROUP BY 1) x USING(unit_id)
 LEFT JOIN (SELECT unit_id,sum(observation_count) heights FROM ${ns}.height_bundle GROUP BY 1) h USING(unit_id)
 CROSS JOIN LATERAL (VALUES ('official_batter_line',batters),('official_pitcher_line',pitchers),('relay_detail',details),('height_observation',coalesce(heights,0))) y(domain,n)`,
    [s],
  );
  await c.query(
    "ANALYZE history_store.link;ANALYZE history_store.binding;ANALYZE original_store.binding;ANALYZE analysis_v1.snapshot_member",
  );
  return 0;
}
async function verify(
  c: PoolClient,
  { m }: Original,
  s: string,
  prior: string,
  retained?: string,
) {
  const d = m.dataset_id;
  await inherit(c, d, prior, s, "original", true);
  await c.query("SET LOCAL enable_nestloop=off;SET LOCAL enable_mergejoin=off");
  const changed = await c.query(
    `WITH stored AS (SELECT * FROM game_history WHERE dataset_id=$1 AND snapshot_id=$2)
 SELECT 1 FROM stored g FULL JOIN editions e USING(unit_id,source_revision)
 WHERE (g.release_id,g.facts_dataset_id,g.facts_snapshot_id,g.facts_revision,g.is_current)
 IS DISTINCT FROM (e.release_id,e.facts_dataset_id,CASE WHEN e.is_current THEN $2 ELSE e.facts_snapshot_id END,e.facts_revision,e.is_current) LIMIT 1`,
    [d, s],
  );
  check(!changed.rowCount, "History changed");
  for (const f of m.files) {
    if (f.role === "origin") continue;
    const n = await c.query(
      `SELECT count(*)::int n FROM ${f.role} WHERE dataset_id=$1 AND snapshot_id=$2 AND release_id=$3`,
      [d, s, m.release_id],
    );
    check(n.rows[0].n === f.row_count, "Original readback: " + f.role);
  }
}
export async function importOriginal(
  pool: Pool | PoolClient,
  dir: string,
  prior: string,
  verifyOnly = false,
  retained?: string,
) {
  const data = await stageOriginal(pool, dir);
  return publishSupplement(pool, data, prior, verifyOnly, "original", {
    install: installTypedRelease,
    prepare: (client, rows, base) => prepare(client, rows, base, retained),
    publish,
    verify,
  });
}
