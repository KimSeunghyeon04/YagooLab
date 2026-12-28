import type { Pool, PoolClient } from "pg";
import { fingerprint } from "./analysis-profile.ts";
import { snapshotHeader } from "./detail-publish.ts";
import { check } from "./facts.ts";
import { referenceData, type ReferenceData } from "./reference.ts";
import { matchSourceGames, inherit } from "./snapshot-inherit.ts";
import { publishSupplement } from "./supplement.ts";

const tables = [
  "reference_set",
  "batting_weight",
  "fip_weight",
  "zone_rule",
  "trajectory_rule",
  "calibration_rule",
  "calibration_venue",
] as const;
async function prepare(
  c: PoolClient,
  { m, input }: ReferenceData,
  prior: string,
  s: string,
) {
  const d = m.dataset_id;
  await matchSourceGames(c, d, prior, input.games);
  check(
    (
      await c.query(
        "SELECT 1 FROM coverage WHERE dataset_id=$1 AND snapshot_id=$2 AND domain='identity_link' AND availability='available'",
        [d, prior],
      )
    ).rowCount === input.games.length,
    "Expected complete identity snapshot",
  );
  const records: Record<(typeof tables)[number], object[]> = {
    reference_set: [],
    batting_weight: [],
    fip_weight: [],
    zone_rule: [],
    trajectory_rule: [],
    calibration_rule: [],
    calibration_venue: [],
  };
  for (const r of input.references) {
    const { values, ...meta } = r;
    const source_hash = fingerprint(r);
    const ref_id = fingerprint([d, source_hash]);
    records.reference_set.push({
      ...meta,
      dataset_id: d,
      snapshot_id: s,
      ref_id,
      source_hash,
      evidence_id: fingerprint([m.release_id, ref_id]),
    });
    records[r.kind].push({ dataset_id: d, snapshot_id: s, ref_id, ...values });
    if (r.kind === "calibration_rule")
      for (const venue_id of r.values.venues)
        records.calibration_venue.push({
          dataset_id: d,
          snapshot_id: s,
          ref_id,
          venue_id,
        });
  }
  for (const name of tables)
    await c.query(
      `CREATE TEMP TABLE wanted_${name} ON COMMIT DROP AS SELECT * FROM json_populate_recordset(NULL::analysis_v1.${name},$1)`,
      [JSON.stringify(records[name])],
    );
  const bad = await c.query(
    `
SELECT 1 FROM wanted_trajectory_rule w WHERE NOT EXISTS (
 SELECT 1 FROM pitch_type t WHERE t.dataset_id=$1 AND t.snapshot_id=$2 AND t.pitch_type_id=w.reference_pitch_type_id)
UNION ALL SELECT 1 FROM wanted_calibration_venue w WHERE NOT EXISTS (
 SELECT 1 FROM venue v WHERE v.dataset_id=$1 AND v.snapshot_id=$2 AND v.venue_id=w.venue_id)
LIMIT 1`,
    [d, prior],
  );
  check(!bad.rowCount, "Unknown pitch type or venue");
  const mismatch = await c.query(
    `SELECT 1 FROM strike_zone z
 JOIN proposed p ON p.unit_id=z.unit_id AND p.local_rev=z.revision
 JOIN wanted_reference_set r ON r.season=p.season AND r.competition=p.competition
 JOIN wanted_zone_rule w ON w.ref_id=r.ref_id AND w.method=z.method
 WHERE z.dataset_id=$1 AND z.snapshot_id=$2 AND z.height_cm IS NOT NULL
 AND (abs(z.top_ft-z.height_cm*w.top_ratio/30.48)>1e-10 OR abs(z.bottom_ft-z.height_cm*w.bottom_ratio/30.48)>1e-10
 OR abs(z.half_width_ft-w.half_width_ft)>1e-10) LIMIT 1`,
    [d, prior],
  );
  check(!mismatch.rowCount, "Zone rule contradicts adopted zones");
  await c.query(
    `CREATE TEMP TABLE wanted_coverage (LIKE coverage) ON COMMIT DROP`,
  );
  await c.query(
    `INSERT INTO wanted_coverage
 SELECT dataset_id,$3,unit_id,revision,domain,availability,completeness,population_kind,target_count,observed_count,eligible_count,excluded_count,reason_code
 FROM coverage WHERE dataset_id=$1 AND snapshot_id=$2 AND domain<>'reference_set'`,
    [d, prior, s],
  );
  await c.query(
    `INSERT INTO wanted_coverage(dataset_id,snapshot_id,unit_id,revision,domain,availability,completeness,population_kind,target_count,observed_count,eligible_count,excluded_count,reason_code)
 WITH counts AS (
 SELECT p.unit_id,count(r.ref_id) n,count(r.ref_id) FILTER(WHERE r.kind<>'calibration_rule' OR v.venue_id IS NOT NULL) eligible
 FROM proposed p LEFT JOIN wanted_reference_set r USING(season,competition)
 LEFT JOIN wanted_calibration_venue v ON v.ref_id=r.ref_id AND v.venue_id=p.venue_id GROUP BY p.unit_id)
 SELECT p.dataset_id,$1,p.unit_id,p.local_rev,'reference_set',CASE WHEN eligible=5 THEN 'available' WHEN eligible>0 THEN 'partial' ELSE 'unavailable' END,
 CASE WHEN n=5 THEN 'complete' ELSE 'incomplete' END,'census',5,n,eligible,5-eligible,
 CASE WHEN eligible<n THEN 'venue_outside_set' WHEN n<5 THEN 'missing_reference' END FROM proposed p JOIN counts USING(unit_id)`,
    [s],
  );
}

async function rules(
  c: PoolClient,
  { m, input }: ReferenceData,
  prior: string,
) {
  const parent = (
    await c.query(
      "SELECT rules_hash FROM snapshot WHERE dataset_id=$1 AND snapshot_id=$2",
      [m.dataset_id, prior],
    )
  ).rows[0];
  return fingerprint([
    "reference/1",
    parent.rules_hash,
    m.adapter_version,
    input.references,
  ]);
}

async function publish(
  c: PoolClient,
  data: ReferenceData,
  prior: string,
  s: string,
) {
  const { m, manifestHash, input } = data,
    d = m.dataset_id;
  const added = await c.query(
    "INSERT INTO source_release VALUES($1,$2,$3,$4,$5,$6,'local-only',$7) ON CONFLICT DO NOTHING",
    [
      d,
      m.release_id,
      m.provider_version,
      m.acquired_at,
      m.adapter_version,
      manifestHash,
      m.profile,
    ],
  );
  if (added.rowCount) {
    await c.query(
      "INSERT INTO source_file(dataset_id,release_id,file_id,role,content_hash,row_count) VALUES ($1,$2,'reference','reference',$3,$4)",
      [
        d,
        m.release_id,
        m.content_hash,
        input.games.length + input.references.length,
      ],
    );
    await c.query(
      `INSERT INTO evidence(dataset_id,evidence_id,release_id,method,transform_version,file_id,source_hash,source_event_id)
 SELECT $1,evidence_id,$2,method_version,$3,'reference',source_hash,ref_id FROM wanted_reference_set`,
      [d, m.release_id, m.adapter_version],
    );
  }
  await snapshotHeader(
    c,
    m,
    "reference",
    prior,
    s,
    await rules(c, data, prior),
  );
  await inherit(c, d, prior, s, "reference", false);
  for (const name of tables)
    await c.query(
      `INSERT INTO reference_store.${name} SELECT * FROM wanted_${name}`,
    );
  await c.query("INSERT INTO coverage SELECT * FROM wanted_coverage");
  return 0;
}

async function verify(
  c: PoolClient,
  data: ReferenceData,
  s: string,
  prior: string,
) {
  const { m } = data,
    d = m.dataset_id;
  const meta = await c.query(
    `SELECT 1 FROM snapshot a JOIN snapshot b ON a.dataset_id=b.dataset_id AND a.previous_snapshot_id=b.snapshot_id
 JOIN source_file f ON f.dataset_id=a.dataset_id AND f.release_id=$4 AND f.content_hash=$5 AND f.file_id='reference'
 WHERE a.dataset_id=$1 AND a.snapshot_id=$2 AND b.snapshot_id=$3 AND a.rules_hash=$6
 AND a.members_hash=b.members_hash AND a.identities_hash=b.identities_hash`,
    [d, s, prior, m.release_id, m.content_hash, await rules(c, data, prior)],
  );
  check(meta.rowCount === 1, "Reference snapshot metadata");
  await inherit(c, d, prior, s, "reference", true);
  for (const name of [...tables, "coverage"]) {
    const diff = await c.query(
      `WITH stored AS (SELECT * FROM analysis_v1.${name} WHERE dataset_id=$1 AND snapshot_id=$2)
 SELECT 1 FROM ((TABLE wanted_${name} EXCEPT ALL TABLE stored) UNION ALL (TABLE stored EXCEPT ALL TABLE wanted_${name})) delta LIMIT 1`,
      [d, s],
    );
    check(!diff.rowCount, "Reference readback " + name);
  }
  const linked = await c.query(
    `SELECT count(*)::int AS n FROM wanted_reference_set r JOIN evidence e
 ON e.dataset_id=r.dataset_id AND e.evidence_id=r.evidence_id AND e.source_hash=r.source_hash AND e.source_event_id=r.ref_id
 AND e.method=r.method_version WHERE e.release_id=$1 AND e.file_id='reference' AND e.transform_version=$2`,
    [m.release_id, m.adapter_version],
  );
  check(
    linked.rows[0].n === data.input.references.length,
    "Reference evidence",
  );
}
export async function importReference(
  pool: Pool | PoolClient,
  dir: string,
  prior: string,
  verifyOnly = false,
) {
  const data = referenceData(dir);
  const report = await publishSupplement(
    pool,
    data,
    prior,
    verifyOnly,
    "reference",
    { prepare, publish, verify },
  );
  return { ...report, references: data.input.references.length };
}
