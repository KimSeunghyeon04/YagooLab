import { readFileSync } from "node:fs";
import type { PoolClient, Pool } from "pg";
import {
  flowManifest,
  names,
  tables,
  readback,
  schema,
  type Flow,
} from "./flow-stage.ts";
import { inspect } from "./flow-validation.ts";
import { check } from "./facts.ts";
import { revisions, snapshot } from "./detail-publish.ts";
import { fingerprint } from "./analysis-profile.ts";
import { transferTransaction as transaction } from "./transfer-transaction.ts";
type Audit = Awaited<ReturnType<typeof inspect>>;
async function install(c: PoolClient) {
  await c.query(
    "SELECT pg_advisory_xact_lock(hashtextextended('analysis_v1/flow-install',0))",
  );
  if (
    !(await c.query("SELECT to_regclass('flow_store.binding') b")).rows[0].b
  ) {
    await c.query(
      readFileSync(
        new URL("../database/analysis-flow.sql", import.meta.url),
        "utf8",
      ),
    );
  }
}
async function checkBase(
  c: PoolClient,
  m: Flow,
  previous: string,
  audit: Audit,
) {
  const ns = schema(m);
  await c.query(
    `CREATE TEMP TABLE proposed ON COMMIT DROP AS
 SELECT o.*,a.detail,a.items,a.home,a.away,a.totals,a.people,b.revision AS base_revision,b.facts_hash,b.validation_hash,
 coalesce(ex.revision,last.revision+1) AS local_rev,last.revision AS parent,ex.revision IS NULL AS fresh
 FROM ${ns}.origin o
 JOIN json_to_recordset($1) a(id text,detail text,items jsonb,home integer,away integer,totals jsonb,people jsonb) ON a.id=o.unit_id
 JOIN snapshot_member sm ON sm.dataset_id=o.dataset_id AND sm.unit_id=o.unit_id AND sm.snapshot_id=$2
 JOIN unit_revision b ON (b.dataset_id,b.unit_id,b.revision)=(sm.dataset_id,sm.unit_id,sm.revision)
 JOIN game g ON (g.dataset_id,g.unit_id,g.revision)=(b.dataset_id,b.unit_id,b.revision)
 JOIN LATERAL (SELECT max(revision) revision FROM unit_revision v WHERE v.dataset_id=o.dataset_id AND v.unit_id=o.unit_id) last ON true
 LEFT JOIN flow_store.binding ex ON (ex.dataset_id,ex.unit_id,ex.base_revision,ex.detail_hash)=(b.dataset_id,b.unit_id,b.revision,a.detail)
 WHERE o.dataset_id=$3 AND b.source_revision=o.revision::text AND b.source_document_hash=o.source_document_hash
 AND b.source_projection_hash=o.source_projection_hash AND g.final_state_id IS NULL`,
    [JSON.stringify(audit), previous, m.dataset_id],
  );
  await c.query("CREATE UNIQUE INDEX ON proposed(unit_id); ANALYZE proposed");
  const size = (
    await c.query(
      "SELECT (SELECT count(*) FROM snapshot_member WHERE dataset_id=$1 AND snapshot_id=$2)::int AS required,(SELECT count(*) FROM proposed)::int AS found",
      [m.dataset_id, previous],
    )
  ).rows[0];
  check(
    size.required === audit.length && size.found === audit.length,
    "Base membership or source revision mismatch",
  );
  const mismatch = await c.query(`SELECT 1 FROM proposed p JOIN game_team g ON
 (g.dataset_id,g.unit_id,g.revision)=(p.dataset_id,p.unit_id,p.base_revision)
 LEFT JOIN team_line b ON (b.dataset_id,b.unit_id,b.revision,b.side,b.role)=(g.dataset_id,g.unit_id,g.revision,g.side,'batting')
 LEFT JOIN team_line t ON (t.dataset_id,t.unit_id,t.revision,t.side,t.role)=(g.dataset_id,g.unit_id,g.revision,g.side,'pitching')
 WHERE g.final_runs IS DISTINCT FROM CASE g.side WHEN 'home' THEN p.home ELSE p.away END
 OR b.plate_appearances<>(p.totals->g.side->>'pa')::int OR b.at_bats<>(p.totals->g.side->>'ab')::int
 OR t.batters_faced<>(p.totals->g.side->>'bf')::int OR t.pitches<>(p.totals->g.side->>'pitches')::int LIMIT 1`);
  check(!mismatch.rowCount, "Score or PA / AB / BF / pitch count mismatch");
  const roster =
    await c.query(`SELECT 1 FROM proposed p CROSS JOIN LATERAL jsonb_array_elements(p.people) z
 WHERE NOT EXISTS (SELECT 1 FROM participant t WHERE
 (t.dataset_id,t.unit_id,t.revision,t.side,t.player_id)=(p.dataset_id,p.unit_id,p.base_revision,z->>0,z->>1)) LIMIT 1`);
  check(!roster.rowCount, "Participant outside team");
}
async function verifySelection(
  c: PoolClient,
  m: Flow,
  s: string,
  expected: Audit,
) {
  for (const role of tables) {
    const mismatch = await c.query(
      `WITH actual AS (
 SELECT f.unit_id,count(*) AS n FROM analysis_v1.${role} f JOIN snapshot_member sm USING(dataset_id,unit_id,revision)
 WHERE sm.dataset_id=$1 AND sm.snapshot_id=$2 GROUP BY f.unit_id)
 SELECT 1 FROM proposed p LEFT JOIN actual a USING(unit_id)
 LEFT JOIN coverage cv ON (cv.dataset_id,cv.snapshot_id,cv.unit_id,cv.revision,cv.domain)=(p.dataset_id,$2,p.unit_id,p.local_rev,$3)
 WHERE coalesce(a.n,0)<>coalesce((p.items->$3::text->>'n')::int,0)
 OR cv.observed_count IS DISTINCT FROM coalesce(a.n,0) LIMIT 1`,
      [m.dataset_id, s, role],
    );
    check(!mismatch.rowCount, "Published count " + role);
  }
  const n = await c.query(
    `SELECT 1 FROM snapshot_member sm JOIN game g USING(dataset_id,unit_id,revision)
 JOIN flow_store.binding b USING(dataset_id,unit_id,revision)
 JOIN proposed p ON p.dataset_id=b.dataset_id AND p.unit_id=b.unit_id AND p.local_rev=b.revision
 AND p.detail=b.detail_hash AND p.final_state_id=g.final_state_id
 WHERE sm.dataset_id=$1 AND sm.snapshot_id=$2`,
    [m.dataset_id, s],
  );
  check(n.rowCount === expected.length, "Snapshot references");
}
async function publish(
  pool: Pool | PoolClient,
  m: Flow,
  audit: Audit,
  previous: string,
  verify = false,
) {
  const d = m.dataset_id,
    ns = schema(m);
  check(/^[a-f0-9]{64}$/.test(previous), "Specify the base snapshot");
  const s = fingerprint(["flow-snapshot/1", d, previous, m.release_id]);
  return transaction(pool, async (c) => {
    await c.query(
      "SET LOCAL search_path=pg_catalog,analysis_v1; SET LOCAL work_mem='96MB'; SET LOCAL jit=off; SET LOCAL TIME ZONE 'UTC'",
    );
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [d]);
    const current = (
      await c.query(
        "SELECT snapshot_id FROM current_snapshot WHERE dataset_id=$1 FOR UPDATE",
        [d],
      )
    ).rows[0]?.snapshot_id;
    const known =
      (
        await c.query(
          "SELECT 1 FROM snapshot WHERE dataset_id=$1 AND snapshot_id=$2 AND previous_snapshot_id=$3",
          [d, s, previous],
        )
      ).rowCount === 1;
    if (verify) check(known, "Snapshot not found");
    if (!known) check(current === previous, "Expected current base snapshot");
    if (!known) await install(c);
    for (const role of names)
      await c.query("LOCK TABLE " + ns + "." + role + " IN SHARE MODE");
    await checkBase(c, m, previous, audit);
    console.log("Base reconciled");
    for (const role of names) {
      const parts = audit.flatMap((a) => {
        const v = a.items[role];
        return v ? [{ unit_id: String(a.id), ...v }] : [];
      });
      await readback(c, m, role, parts);
      console.log("Read back", role);
    }
    let fresh = 0;
    if (!known) {
      fresh = await revisions(c, m);
      await snapshot(c, m, previous, s);
      // The planner needs parent statistics too, especially for two joins
      // from play to the same partitioned state table.
      for (const role of tables) await c.query("ANALYZE flow_store." + role);
      await c.query(
        "ANALYZE flow_store.binding; ANALYZE analysis_v1.snapshot_member; ANALYZE analysis_v1.current_snapshot",
      );
    }
    await verifySelection(c, m, s, audit);
    if (!known) {
      const swap = await c.query(
        "UPDATE current_snapshot SET snapshot_id=$1 WHERE dataset_id=$2 AND snapshot_id=$3",
        [s, d, previous],
      );
      check(swap.rowCount === 1, "Concurrent publication");
    }
    return {
      dataset_id: d,
      snapshot_id: s,
      previous_snapshot_id: previous,
      current: !known || current === s,
      known,
      games: audit.length,
      new_revisions: fresh,
    };
  });
}
export async function importFlow(
  pool: Pool | PoolClient,
  dir: string,
  previous: string,
  verify = false,
) {
  const m = flowManifest(dir);
  const audit = await inspect(dir, m);
  return publish(pool, m, audit, previous, verify);
}
