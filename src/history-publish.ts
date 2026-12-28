import type { Pool, PoolClient } from "pg";
import { stageHistory, keys, type History } from "./history-stage.ts";
import { readTyped } from "./detail-stage.ts";
import { installTypedRelease, sealTypedRelease } from "./typed-release.ts";
import { snapshotHeader } from "./detail-publish.ts";
import { inherit } from "./snapshot-inherit.ts";
import { check } from "./facts.ts";
import { publishSupplement } from "./supplement.ts";
const corrections = {
  correction_edition: "season,revision",
  correction_notice: "season,revision,notice_sequence",
  correction_participant: "season,revision,notice_sequence,participant_index",
  correction_stat: "season,revision,notice_sequence,stat_index",
  correction_assessment: "notice_id,case_version",
  correction_candidate: "notice_id,case_version,candidate_id",
  correction_action: "notice_id,action_sequence",
  correction_target: "notice_id,action_sequence",
  correction_unverified: "game_id,base_revision",
};

async function prepare(
  c: PoolClient,
  { m, ns, parts, archives, input, records }: History,
  prior: string,
) {
  check(
    Object.keys(records).join() === Object.keys(corrections).join(),
    "Correction roles",
  );
  await c.query(
    "SET LOCAL work_mem='96MB'; SET LOCAL join_collapse_limit=1; SET LOCAL DateStyle='ISO, YMD'",
  );
  for (const { role } of m.files) {
    await c.query("LOCK TABLE " + ns + "." + role + " IN SHARE MODE");
    await readTyped(c, m, role, parts.get(role) ?? [], ns, keys);
  }
  const d = m.dataset_id;
  await c.query(
    `CREATE TEMP TABLE proposed ON COMMIT DROP AS
 SELECT o.dataset_id,o.unit_id,o.revision,sm.revision local_rev FROM ${ns}.origin o
 JOIN snapshot_member sm USING(dataset_id,unit_id)
 JOIN source_run a ON (a.dataset_id,a.unit_id,a.revision)=(sm.dataset_id,sm.unit_id,sm.revision)
 JOIN ${ns}.game_version g ON g.dataset_id=o.dataset_id AND g.unit_id=o.unit_id
 WHERE sm.snapshot_id=$1 AND sm.dataset_id=$2 AND a.source_revision=o.revision
 AND g.source_revision=o.revision AND g.revision=o.revision AND (o.source_document_hash,o.source_projection_hash)=(g.document_hash,g.projection_hash)`,
    [prior, d],
  );
  await c.query("CREATE UNIQUE INDEX ON proposed(unit_id); ANALYZE proposed");
  const totals = (
    await c.query(
      "SELECT (SELECT count(*)::int FROM proposed) got,count(*)::int expected FROM snapshot_member WHERE dataset_id=$1 AND snapshot_id=$2",
      [d, prior],
    )
  ).rows[0];
  check(
    totals.got === input.games.length && totals.expected === totals.got,
    "Expected matching audit snapshot",
  );
  await c.query(
    `CREATE TEMP TABLE versions ON COMMIT DROP AS
 WITH targets AS (SELECT * FROM json_to_recordset($1) t(revision integer,dataset_id text,snapshot_id text)
 UNION ALL SELECT NULL::integer,$2,$3)
 SELECT sm.unit_id,t.dataset_id facts_dataset_id,t.snapshot_id facts_snapshot_id,sm.revision facts_revision,
 u.source_revision::integer source_revision,u.source_document_hash,u.source_projection_hash,e.source_hash bundle_hash,
 b.batch flow_batch,t.revision layer
 FROM targets t JOIN snapshot_member sm USING(dataset_id,snapshot_id)
 JOIN unit_revision u ON (u.dataset_id,u.unit_id,u.revision)=(sm.dataset_id,sm.unit_id,sm.revision)
 JOIN validation v ON (v.dataset_id,v.unit_id,v.revision)=(sm.dataset_id,sm.unit_id,sm.revision) AND v.check_id='game-base'
 JOIN evidence e ON e.dataset_id=v.dataset_id AND e.evidence_id=v.evidence_id
 JOIN pitch_store.flow_revision b ON (b.dataset_id,b.unit_id,b.revision)=(sm.dataset_id,sm.unit_id,sm.revision) AND b.source_revision=u.source_revision::integer`,
    [JSON.stringify(archives), d, prior],
  );
  await c.query(
    "CREATE UNIQUE INDEX ON versions(unit_id,source_revision);ANALYZE versions;SET LOCAL enable_nestloop=off; SET LOCAL enable_mergejoin=off",
  );
  const reject = async (sql: string, msg: string) =>
    check(!(await c.query(sql + " LIMIT 1")).rowCount, msg);
  await reject(
    `WITH chain AS (SELECT g.*,lag(source_revision) OVER w prev,lag(document_hash) OVER w prev_hash
 FROM ${ns}.game_version g WINDOW w AS (PARTITION BY unit_id ORDER BY source_revision))
 SELECT 1 FROM chain g FULL JOIN versions v USING(unit_id,source_revision) LEFT JOIN proposed p USING(unit_id)
 WHERE g.unit_id IS NULL OR v.unit_id IS NULL OR p.unit_id IS NULL OR g.dataset_id<>p.dataset_id OR g.revision<>p.revision
 OR (v.layer IS NULL)<>(g.source_revision=g.revision) OR v.layer<>g.source_revision
 OR (g.document_hash,g.projection_hash,g.source_bundle_hash,g.parent_revision,g.base_document_hash) IS DISTINCT FROM
 (v.source_document_hash,v.source_projection_hash,v.bundle_hash,g.prev,g.prev_hash)`,
    "Version chain mismatch",
  );
  await reject(
    `WITH expected AS (
 SELECT v.unit_id,v.source_revision,e.event_seq,e.event_id,e.kind,e.relay_order,e.source_event_id,p.play_seq
 FROM versions v JOIN flow_store.play_event e ON (e.dataset_id,e.unit_id,e.revision,e.batch)=(v.facts_dataset_id,v.unit_id,v.source_revision,v.flow_batch)
 JOIN flow_store.play p ON (p.dataset_id,p.unit_id,p.revision,p.batch,p.play_id)=(e.dataset_id,e.unit_id,e.revision,e.batch,e.play_id))
 SELECT 1 FROM expected e FULL JOIN ${ns}.relay_source r USING(unit_id,source_revision,event_seq)
 LEFT JOIN proposed a USING(unit_id) WHERE e.unit_id IS NULL OR r.unit_id IS NULL
 OR (r.dataset_id,r.revision,r.event_id,r.kind,r.play_seq,r.relay_order,r.source_event_id) IS DISTINCT FROM
 (a.dataset_id,a.revision,e.event_id,e.kind,e.play_seq,e.relay_order,e.source_event_id)`,
    "Relay linkage mismatch",
  );
  await reject(
    `SELECT 1 FROM ${ns}.game_version g LEFT JOIN
 (SELECT unit_id,source_revision,count(*) n FROM ${ns}.relay_source GROUP BY 1,2) r USING(unit_id,source_revision)
 WHERE g.relay_count IS DISTINCT FROM r.n`,
    "Relay count mismatch",
  );
  await c.query("SET LOCAL enable_nestloop=on;SET LOCAL enable_mergejoin=on");
}

async function publish(c: PoolClient, data: History, prior: string, s: string) {
  const { m, ns, records } = data;
  const d = m.dataset_id,
    batch = m.release_id;
  if (await sealTypedRelease(c, data)) {
    for (const role of Object.keys(corrections)) {
      await c.query(
        `INSERT INTO history_store.${role} SELECT * FROM json_populate_recordset(NULL::history_store.${role},$1)`,
        [
          JSON.stringify(
            records[role]?.map((row) => {
              check(row && typeof row === "object", "Correction row");
              return { ...row, dataset_id: d, release_id: batch };
            }),
          ),
        ],
      );
    }
  }
  await snapshotHeader(c, m, "history", prior, s);
  await inherit(c, d, prior, s, "history", false);
  await c.query("INSERT INTO history_store.binding VALUES ($1,$2,$3)", [
    d,
    s,
    batch,
  ]);
  await c.query(
    `INSERT INTO history_store.link SELECT $1,$2,unit_id,source_revision,facts_dataset_id,
 CASE WHEN layer IS NULL THEN $2 ELSE facts_snapshot_id END,facts_revision FROM versions`,
    [d, s],
  );
  await c.query(
    `INSERT INTO coverage SELECT dataset_id,$1,unit_id,revision,domain,availability,completeness,population_kind,target_count,observed_count,eligible_count,excluded_count,reason_code
 FROM coverage WHERE dataset_id=$2 AND snapshot_id=$3`,
    [s, d, prior],
  );
  await c.query(
    `INSERT INTO coverage(dataset_id,snapshot_id,unit_id,revision,domain,availability,completeness,population_kind,target_count,observed_count)
 SELECT dataset_id,$1,unit_id,local_rev,domain,'available','complete','census',n,n FROM (
 SELECT p.dataset_id,p.unit_id,p.local_rev,count(*) games,sum(g.relay_count) events FROM proposed p JOIN ${ns}.game_version g USING(unit_id) GROUP BY 1,2,3) x
 CROSS JOIN LATERAL (VALUES ('game_history',games),('replay_event',events)) y(domain,n)`,
    [s],
  );
  await c.query(
    "ANALYZE history_store.link;ANALYZE history_store.binding;ANALYZE analysis_v1.snapshot_member",
  );
  return 0;
}

async function verify(
  c: PoolClient,
  { m, records, ns }: History,
  s: string,
  prior: string,
  retained?: string,
) {
  const d = m.dataset_id;
  await inherit(c, d, prior, s, "history", true);
  const ids = [d, s];
  check(
    !(
      await c.query(
        `WITH stored AS (SELECT * FROM game_history WHERE dataset_id=$1 AND snapshot_id=$2)
 SELECT 1 FROM stored r FULL JOIN versions v USING(unit_id,source_revision)
 WHERE (r.facts_dataset_id,r.facts_snapshot_id,r.facts_revision,r.document_hash,r.release_id) IS DISTINCT FROM
 (v.facts_dataset_id,CASE WHEN v.layer IS NULL THEN $2 ELSE v.facts_snapshot_id END,v.facts_revision,v.source_document_hash,$3::text) LIMIT 1`,
        [...ids, m.release_id],
      )
    ).rowCount,
    "Version readback",
  );
  for (const [role, order] of Object.entries(corrections)) {
    const result = await c.query(
      `SELECT row_to_json(x) body FROM history_store.${role} x WHERE dataset_id=$1 AND release_id=$2 ORDER BY ${order}`,
      [d, m.release_id],
    );
    const rows = result.rows.map(({ body }) => {
      delete body.dataset_id;
      delete body.release_id;
      return body;
    });
    check(
      JSON.stringify(rows) === JSON.stringify(records[role]),
      "Correction readback: " + role,
    );
  }
  await c.query("SET LOCAL enable_nestloop=off;SET LOCAL enable_mergejoin=off");
  check(
    !(
      await c.query(
        `SELECT 1 FROM correction_edition e LEFT JOIN
 (SELECT season,revision,count(*) n FROM correction_notice WHERE dataset_id=$1 AND snapshot_id=$2 GROUP BY 1,2) r USING(season,revision)
 WHERE e.dataset_id=$1 AND e.snapshot_id=$2 AND e.notice_count<>coalesce(r.n,0) LIMIT 1`,
        ids,
      )
    ).rowCount,
    "Notice count mismatch",
  );
  check(
    !(
      await c.query(
        `WITH refs AS (
 SELECT game_id,game_revision,document_hash,event_id FROM correction_assessment WHERE dataset_id=$1 AND snapshot_id=$2
 UNION ALL SELECT game_id,game_revision,document_hash,event_id FROM correction_candidate WHERE dataset_id=$1 AND snapshot_id=$2
 UNION ALL SELECT target_game_id,target_game_revision,target_document_hash,target_event_id FROM correction_action WHERE dataset_id=$1 AND snapshot_id=$2
 UNION ALL SELECT applied_game_id,applied_revision,document_hash,NULL FROM correction_action WHERE dataset_id=$1 AND snapshot_id=$2 AND applied_revision IS NOT NULL
 UNION ALL SELECT game_id,base_revision,base_document_hash,event_id FROM correction_target WHERE dataset_id=$1 AND snapshot_id=$2
 UNION ALL SELECT game_id,applied_revision,NULL,NULL FROM correction_assessment WHERE dataset_id=$1 AND snapshot_id=$2 AND applied_revision IS NOT NULL)
 SELECT 1 FROM refs r LEFT JOIN versions v ON (v.unit_id,v.source_revision)=(r.game_id,r.game_revision)
 LEFT JOIN ${ns}.relay_source e ON (e.unit_id,e.source_revision,e.event_id)=(r.game_id,r.game_revision,r.event_id)
 WHERE ((r.game_revision IS NOT NULL AND (v.unit_id IS NULL OR r.document_hash<>v.source_document_hash)) OR
 (r.event_id IS NOT NULL AND e.event_id IS NULL))
 AND NOT ($3::text IS NOT NULL AND NOT EXISTS (SELECT FROM proposed WHERE unit_id=r.game_id)
 AND EXISTS(SELECT FROM game_history h WHERE h.dataset_id=$1 AND h.snapshot_id=$3 AND h.unit_id=r.game_id AND h.source_revision=r.game_revision AND (r.document_hash IS NULL OR r.document_hash=h.document_hash))
 AND (r.event_id IS NULL OR EXISTS(SELECT FROM replay_event a WHERE a.dataset_id=$1 AND a.snapshot_id=$3 AND a.unit_id=r.game_id AND a.source_revision=r.game_revision AND a.event_id=r.event_id))) LIMIT 1`,
        [...ids, retained ?? null],
      )
    ).rowCount,
    "Correction game or event mismatch",
  );
  const count = await c.query(
    "SELECT count(*)::int n FROM replay_event WHERE dataset_id=$1 AND snapshot_id=$2",
    ids,
  );
  check(
    count.rows[0].n ===
      m.files.find((f) => f.role === "relay_source")?.row_count,
    "Replay readback",
  );
}
export async function importHistory(
  pool: Pool | PoolClient,
  dir: string,
  prior: string,
  verifyOnly = false,
  retained?: string,
) {
  const data = await stageHistory(pool, dir, verifyOnly);
  return publishSupplement(pool, data, prior, verifyOnly, "history", {
    install: installTypedRelease,
    prepare,
    publish,
    verify: (client, rows, s, base) => verify(client, rows, s, base, retained),
  });
}
