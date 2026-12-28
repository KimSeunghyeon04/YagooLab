import { readFileSync } from "node:fs";
import type { PoolClient, Pool } from "pg";
import { check } from "./facts.ts";
import { transferTransaction as transaction } from "./transfer-transaction.ts";
import { fingerprint } from "./analysis-profile.ts";
import { snapshot, revisions } from "./detail-publish.ts";
import {
  pitchManifest,
  schema,
  names,
  tables,
  readback,
  type PitchBundle,
} from "./pitch-stage.ts";
import { inspectPitch } from "./pitch-validation.ts";

type Audit = Awaited<ReturnType<typeof inspectPitch>>;
async function checkFlow(
  c: PoolClient,
  m: PitchBundle,
  previous: string,
  rows: Audit,
) {
  const ns = schema(m);
  await c.query(
    `CREATE TEMP TABLE proposed ON COMMIT DROP AS
 SELECT o.*,a.items,a.detail,a.metrics,g.final_state_id,u.revision AS base_revision,u.facts_hash,u.validation_hash,
 b.batch AS flow_batch,coalesce(ex.revision,last.revision+1) local_rev,last.revision AS parent,ex.revision IS NULL AS fresh
 FROM ${ns}.origin o JOIN json_to_recordset($1) a(id text,items jsonb,detail text,metrics jsonb) ON a.id=o.unit_id
 JOIN snapshot_member sm ON sm.dataset_id=o.dataset_id AND sm.unit_id=o.unit_id AND sm.snapshot_id=$2
 JOIN unit_revision u ON (u.dataset_id,u.unit_id,u.revision)=(sm.dataset_id,sm.unit_id,sm.revision)
 JOIN game g ON (g.dataset_id,g.unit_id,g.revision)=(u.dataset_id,u.unit_id,u.revision)
 JOIN flow_store.binding b ON (b.dataset_id,b.unit_id,b.revision)=(u.dataset_id,u.unit_id,u.revision)
 JOIN LATERAL (SELECT max(revision) revision FROM unit_revision v WHERE v.dataset_id=o.dataset_id AND v.unit_id=o.unit_id) last ON true
 LEFT JOIN pitch_store.binding ex ON (ex.dataset_id,ex.unit_id,ex.base_revision,ex.detail_hash)=(u.dataset_id,u.unit_id,u.revision,a.detail)
 WHERE o.dataset_id=$3 AND u.source_revision=o.revision::text AND u.source_document_hash=o.source_document_hash
 AND u.source_projection_hash=o.source_projection_hash AND g.season=o.season AND g.final_state_id IS NOT NULL`,
    [JSON.stringify(rows), previous, m.dataset_id],
  );
  await c.query("CREATE UNIQUE INDEX ON proposed(unit_id); ANALYZE proposed");
  const size = (
    await c.query(
      "SELECT (SELECT count(*) FROM snapshot_member WHERE dataset_id=$1 AND snapshot_id=$2)::int AS required,(SELECT count(*) FROM proposed)::int AS found",
      [m.dataset_id, previous],
    )
  ).rows[0];
  check(
    size.required === rows.length && size.found === rows.length,
    "Expected matching flow snapshot and source revisions",
  );
  const bad = async (sql: string, msg: string) => {
    check(!(await c.query(sql + " LIMIT 1")).rowCount, msg);
  };
  await bad(
    `SELECT 1 FROM ${ns}.pitch_type GROUP BY pitch_type_id HAVING count(DISTINCT (display_name,mapping_version,family))<>1`,
    "Conflicting pitch type",
  );
  await bad(
    `SELECT 1 FROM (SELECT DISTINCT dataset_id,profile_id,method,x_axis,y_axis,z_axis,origin,length_unit,velocity_unit,acceleration_unit,transform_version,plate_reference,valid_from,valid_to FROM ${ns}.measurement_profile
 UNION SELECT * FROM analysis_v1.measurement_profile) profiles GROUP BY dataset_id,profile_id HAVING count(*)>1`,
    "Profile changed",
  );
  await bad(
    `SELECT 1 FROM ${ns}.player_context x JOIN proposed u USING(dataset_id,unit_id,revision)
 WHERE NOT EXISTS (SELECT FROM participant r WHERE (r.dataset_id,r.unit_id,r.revision,r.player_id)=(u.dataset_id,u.unit_id,u.base_revision,x.player_id))`,
    "Player outside roster",
  );
  // Scan source partitions only for the pinned flow. Compare every event before
  // exposing inherited states or changing the last-pitch references.
  await c.query("SET LOCAL enable_nestloop=off;SET LOCAL enable_mergejoin=off");
  await bad(
    `WITH events AS (
 SELECT e.unit_id,e.event_id,e.play_id,pe.pa_id,pe.pitch_event_no,pe.actual_pitch_no
 FROM flow_store.play_event e JOIN proposed u ON (e.dataset_id,e.unit_id,e.revision,e.batch)=(u.dataset_id,u.unit_id,u.revision,u.flow_batch)
 JOIN flow_store.pa_event pe ON (e.dataset_id,e.unit_id,e.revision,e.batch,e.event_id)=(pe.dataset_id,pe.unit_id,pe.revision,pe.batch,pe.event_id)
 WHERE e.kind='pitch')
 SELECT 1 FROM events e FULL JOIN ${ns}.pitch p USING(unit_id,event_id)
 WHERE p.pitch_id IS NULL OR e.play_id IS NULL OR
 (p.play_id,p.pa_id,p.pitch_event_no,p.actual_pitch_no) IS DISTINCT FROM
 (e.play_id,e.pa_id,e.pitch_event_no,e.actual_pitch_no)`,
    "PA event / pitch mismatch",
  );
  await bad(
    `WITH plays AS (
 SELECT f.unit_id,f.play_id,f.before_state_id,f.after_state_id,f.inning,f.half FROM flow_store.play f
 JOIN proposed u ON (f.dataset_id,f.unit_id,f.revision,f.batch)=(u.dataset_id,u.unit_id,u.revision,u.flow_batch) WHERE f.kind='pitch')
 SELECT 1 FROM plays f FULL JOIN ${ns}.pitch p USING(unit_id,play_id)
 WHERE p.pitch_id IS NULL OR f.before_state_id IS NULL OR
 (p.before_state_id,p.after_state_id,p.inning,p.half) IS DISTINCT FROM
 (f.before_state_id,f.after_state_id,f.inning,f.half)`,
    "Pitch state mismatch",
  );
  await bad(
    `WITH a AS (
 SELECT f.unit_id,f.pa_id,f.completed FROM flow_store.plate_appearance f
 JOIN proposed u ON (f.dataset_id,f.unit_id,f.revision,f.batch)=(u.dataset_id,u.unit_id,u.revision,u.flow_batch))
 SELECT 1 FROM a FULL JOIN ${ns}.pa_finish t USING(unit_id,pa_id)
 WHERE a.pa_id IS NULL OR t.pa_id IS NULL OR (NOT a.completed AND t.terminal_pitch_id IS NOT NULL)`,
    "PA termination mismatch",
  );
  await bad(
    `WITH source AS (
 SELECT f.unit_id,f.side,f.player_id,f.pitches,f.strikes FROM pitching_line f JOIN proposed u
 ON (f.dataset_id,f.unit_id,f.revision)=(u.dataset_id,u.unit_id,u.base_revision)),
 detail AS (SELECT unit_id,CASE batting_side WHEN 'away' THEN 'home' ELSE 'away' END side,pitcher_id player_id,
 count(*) pitches,count(*) FILTER(WHERE strike) strikes FROM ${ns}.pitch WHERE actual GROUP BY 1,2,3)
 SELECT 1 FROM source s FULL JOIN detail d USING(unit_id,side,player_id)
 WHERE s.player_id IS NULL OR s.pitches<>coalesce(d.pitches,0) OR s.strikes<>coalesce(d.strikes,0)`,
    "Pitcher totals",
  );
  await c.query("SET LOCAL enable_nestloop=on;SET LOCAL enable_mergejoin=on");
}
async function cover(c: PoolClient, s: string, m: PitchBundle) {
  await c.query("INSERT INTO pitch_store.scope VALUES ($1,$2,$3)", [
    m.dataset_id,
    s,
    m.release_id,
  ]);
  await c.query(
    `INSERT INTO coverage(dataset_id,snapshot_id,unit_id,revision,domain,availability,completeness,population_kind,target_count,observed_count,eligible_count,excluded_count,reason_code)
 SELECT dataset_id,$1,unit_id,local_rev,domain,
 CASE WHEN n=0 THEN 'unavailable' WHEN n=target THEN 'available' ELSE 'partial' END,
 CASE WHEN n=target THEN 'complete' ELSE 'incomplete' END,'census',target,n,n,target-n,
 CASE WHEN n<target THEN 'not_observed' END
 FROM proposed p CROSS JOIN LATERAL (SELECT (p.metrics->>'actual')::integer target) pop
 CROSS JOIN LATERAL (VALUES ('zone',(p.metrics->>'zones')::int),('pitch_type',(p.metrics->>'typed')::int),
 ('pitch_speed',(p.metrics->>'speed')::int),('linked_actual',(p.metrics->>'tracked')::int),('pitch_location',(p.metrics->>'located')::int)) x(domain,n)`,
    [s],
  );
}
async function verifyViews(c: PoolClient, m: PitchBundle, s: string) {
  for (const r of [
    "pitch",
    "tracking",
    "pitch_tracking",
    "strike_zone",
    "pitch_context",
    "player_context",
  ]) {
    const bySnapshot = [
      "strike_zone",
      "pitch_context",
      "player_context",
    ].includes(r);
    const diff = await c.query(
      `WITH n AS (SELECT f.unit_id,count(*) n FROM analysis_v1.${r} f JOIN snapshot_member sm
 USING(dataset_id,unit_id,revision${bySnapshot ? ",snapshot_id" : ""}) WHERE sm.dataset_id=$1 AND sm.snapshot_id=$2 GROUP BY f.unit_id)
 SELECT 1 FROM proposed p LEFT JOIN n USING(unit_id)
 LEFT JOIN coverage v ON v.dataset_id=p.dataset_id AND v.unit_id=p.unit_id AND v.snapshot_id=$2 AND v.domain=$3
 WHERE coalesce((p.items->$3::text->>'n')::int,0)<>coalesce(n.n,0) OR v.observed_count IS DISTINCT FROM coalesce(n.n,0) LIMIT 1`,
      [m.dataset_id, s, r],
    );
    check(!diff.rowCount, "Snapshot count " + r);
  }
  const wrong = await c.query(
    `WITH selected AS (
 SELECT a.unit_id,a.pa_id,a.last_pitch_id,a.terminal_pitch_id
 FROM analysis_v1.plate_appearance a JOIN snapshot_member sm USING(dataset_id,unit_id,revision)
 WHERE sm.dataset_id=$1 AND sm.snapshot_id=$2)
 SELECT 1 FROM selected a FULL JOIN ${schema(m)}.pa_finish x USING(unit_id,pa_id)
 WHERE a.pa_id IS NULL OR x.pa_id IS NULL OR (a.last_pitch_id,a.terminal_pitch_id) IS DISTINCT FROM (x.last_pitch_id,x.terminal_pitch_id) LIMIT 1`,
    [m.dataset_id, s],
  );
  check(!wrong.rowCount, "PA readback");
}

export async function importPitches(
  pool: Pool | PoolClient,
  dir: string,
  previous: string,
  verify = false,
) {
  const m = pitchManifest(dir),
    ns = schema(m),
    d = m.dataset_id;
  check(/^[a-f0-9]{64}$/.test(previous), "Expected previous flow snapshot");
  const s = fingerprint(["pitch-snapshot/1", d, previous, m.release_id]);
  const audit = await inspectPitch(dir, m);
  console.log(audit.length, "games validated");
  return transaction(pool, async (c) => {
    await c.query(
      "SET LOCAL search_path=pg_catalog,analysis_v1;SET LOCAL work_mem='64MB';SET LOCAL max_parallel_workers_per_gather=0;SET LOCAL jit=off;SET LOCAL TIME ZONE 'UTC'",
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
    if (!known) {
      check(current === previous, "Expected current flow snapshot");
      await c.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('analysis_v1/pitch-install',0))",
      );
      if (
        !(await c.query("SELECT to_regclass('pitch_store.binding') b")).rows[0]
          .b
      )
        await c.query(
          readFileSync(
            new URL("../database/analysis-pitch.sql", import.meta.url),
            "utf8",
          ),
        );
    }
    for (const role of names)
      await c.query("LOCK TABLE " + ns + "." + role + " IN SHARE MODE");
    await checkFlow(c, m, previous, audit);
    console.log("Flow and pitcher totals reconciled");
    for (const role of names) {
      await readback(
        c,
        m,
        role,
        audit.flatMap((a) => {
          const x = a.items[role];
          return x ? [{ unit_id: String(a.id), ...x }] : [];
        }),
      );
      console.log("Read back", role);
    }
    let fresh = 0;
    if (!known) {
      fresh = await revisions(c, m);
      await snapshot(c, m, previous, s);
      await cover(c, s, m);
      for (const role of tables) await c.query("ANALYZE pitch_store." + role);
      await c.query(
        "ANALYZE pitch_store.binding;ANALYZE pitch_store.scope;ANALYZE analysis_v1.snapshot_member;ANALYZE analysis_v1.current_snapshot",
      );
    }
    // Stable hash joins avoid a many-to-many scan on a shared game key.
    await c.query(
      "SET LOCAL enable_nestloop=off;SET LOCAL enable_mergejoin=off",
    );
    await verifyViews(c, m, s);
    if (!known)
      check(
        (
          await c.query(
            "UPDATE current_snapshot SET snapshot_id=$1 WHERE dataset_id=$2 AND snapshot_id=$3",
            [s, d, previous],
          )
        ).rowCount === 1,
        "Concurrent publication",
      );
    return {
      dataset_id: d,
      previous_snapshot_id: previous,
      snapshot_id: s,
      current: !known || current === s,
      known,
      games: audit.length,
      new_revisions: fresh,
    };
  });
}
