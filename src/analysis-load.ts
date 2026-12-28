import type { Pool, PoolClient } from "pg";
import { check } from "./facts.ts";
import { transferTransaction as transaction } from "./transfer-transaction.ts";
import {
  manifest,
  roles,
  stage,
  fingerprint,
  type Manifest,
} from "./analysis-profile.ts";

function basicRoles(m: Manifest) {
  return roles.filter(
    (r) =>
      r !== "origin" &&
      (r !== "observed_play" || m.files.some((f) => f.role === r)),
  );
}
function facts(m: Manifest) {
  return [...basicRoles(m), "team_line"];
}
const unavailable = [
  "play",
  "play_event",
  "substitution",
  "movement",
  "plate_appearance",
  "pa_event",
  "pitch",
  "tracking",
  "pitch_tracking",
  "game_state",
  "occupied_base",
  "pitch_sample",
  "roster_history",
  "zone",
  "rule_set",
  "schedule_game",
  "reference_set",
];
const noPublish = Symbol("rollback");
async function totals(c: PoolClient) {
  await c.query(
    "CREATE TEMP TABLE in_team_line (LIKE team_line INCLUDING CONSTRAINTS INCLUDING INDEXES) ON COMMIT DROP",
  );
  for (const role of ["batting", "pitching", "running"]) {
    const cols = (
      await c.query<{ name: string }>(
        `SELECT attname AS name FROM pg_attribute WHERE attrelid=$1::regclass AND attnum>5 AND NOT attisdropped ORDER BY attnum`,
        ["analysis_v1." + role + "_line"],
      )
    ).rows.map((x) => x.name);
    check(
      cols.every((k) => /^[a-z_]+$/.test(k)),
      "Metric identifier",
    );
    const sums = cols.map(
      (k) => "CASE WHEN count(" + k + ")=count(*) THEN sum(" + k + ") END",
    );
    await c.query(`INSERT INTO in_team_line(dataset_id,unit_id,revision,side,role,${cols.map((k) => (k === "home_runs_allowed" ? "home_runs" : k))})
 SELECT dataset_id,unit_id,revision,side,'${role}',${sums} FROM in_${role}_line GROUP BY 1,2,3,4 HAVING num_nonnulls(${sums})>0`);
  }
  const mismatch = await c.query(`SELECT 1 FROM in_game_team g
 LEFT JOIN in_team_line b ON g.unit_id=b.unit_id AND g.side=b.side AND b.role='batting'
 LEFT JOIN in_team_line p ON g.unit_id=p.unit_id AND g.side<>p.side AND p.role='pitching'
 WHERE g.final_runs<>b.runs OR g.final_runs<>p.runs OR b.runs<>p.runs
 OR b.hits<>p.hits OR b.home_runs<>p.home_runs OR b.plate_appearances<>p.batters_faced
 OR b.walks<>p.walks OR b.intentional_walks<>p.intentional_walks OR b.strikeouts<>p.strikeouts
 OR b.hit_by_pitch<>p.hit_by_pitch LIMIT 1`);
  check(!mismatch.rowCount, "Team / opponent mismatch");
}
async function release(c: PoolClient, m: Manifest, manifestHash: string) {
  const d = m.dataset_id;
  await c.query(
    "INSERT INTO dataset VALUES ($1,$2,$3,$4,$5,$6,$7,NULL) ON CONFLICT DO NOTHING",
    [
      d,
      m.league_id,
      m.source_kind,
      m.namespace,
      m.synthetic,
      m.publication_policy,
      m.notice,
    ],
  );
  check(
    (
      await c.query(
        "SELECT 1 FROM dataset WHERE dataset_id=$1 AND league_id=$2 AND source_kind=$3 AND namespace=$4 AND synthetic=$5 AND publication_policy=$6 AND notice=$7",
        [
          d,
          m.league_id,
          m.source_kind,
          m.namespace,
          m.synthetic,
          m.publication_policy,
          m.notice,
        ],
      )
    ).rowCount,
    "Dataset policy/namespace changed",
  );
  const added = await c.query(
    "INSERT INTO source_release VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING",
    [
      d,
      m.release_id,
      m.provider_version,
      m.acquired_at,
      m.adapter_version,
      manifestHash,
      m.publication_policy,
      m.scope_text,
    ],
  );
  if (!added.rowCount) return;
  await c.query(
    `INSERT INTO source_file(dataset_id,release_id,file_id,role,content_hash,row_count)
 SELECT $1,$2,role,role,content_hash,row_count FROM json_to_recordset($3) f(role text,content_hash text,row_count bigint) ON CONFLICT DO NOTHING`,
    [d, m.release_id, JSON.stringify(m.files)],
  );
}
async function choose(c: PoolClient, units: Awaited<ReturnType<typeof stage>>) {
  await c.query(
    `CREATE TEMP TABLE chosen ON COMMIT DROP AS
 SELECT o.*,u.facts,u.validation,
 coalesce(same.revision,coalesce(last.revision,0)+1) AS local_rev,
 last.revision AS parent,same.revision IS NULL AS fresh
 FROM in_origin o JOIN json_to_recordset($1) u(id text,facts text,validation text) ON o.unit_id=u.id
 LEFT JOIN LATERAL (
 SELECT revision FROM unit_revision v WHERE (v.dataset_id,v.unit_id)=(o.dataset_id,o.unit_id)
 ORDER BY revision DESC LIMIT 1) last ON true
 LEFT JOIN LATERAL (
 SELECT revision FROM unit_revision v WHERE (v.dataset_id,v.unit_id)=(o.dataset_id,o.unit_id)
 AND v.facts_hash=u.facts AND v.validation_hash=u.validation ORDER BY revision LIMIT 1) same ON true`,
    [JSON.stringify(units)],
  );
  await c.query("CREATE UNIQUE INDEX ON chosen(unit_id); ANALYZE chosen");
  const members = (
    await c.query(
      'SELECT unit_id,local_rev,facts,validation FROM chosen ORDER BY unit_id COLLATE "C"',
    )
  ).rows;
  check(members.length === units.length, "Unit mapping");
  return members;
}
async function insertFacts(c: PoolClient, m: Manifest) {
  await c.query(
    `INSERT INTO unit_revision(dataset_id,unit_id,revision,release_id,unit_kind,source_unit_id,facts_hash,validation_hash,sealed_at,parent_revision,source_revision,source_document_hash,source_projection_hash)
 SELECT dataset_id,unit_id,local_rev,$1,'game',source_unit_id,facts,validation,now(),parent,revision::text,source_document_hash,source_projection_hash FROM chosen WHERE fresh`,
    [m.release_id],
  );
  await c.query(
    `INSERT INTO evidence(dataset_id,evidence_id,release_id,method,transform_version,file_id,source_hash)
 SELECT dataset_id,validation,$1,'source_bundle',$2,'origin',source_bundle_hash FROM chosen WHERE fresh`,
    [m.release_id, m.adapter_version],
  );
  await c.query(`INSERT INTO validation(dataset_id,unit_id,revision,check_id,check_version,status,severity,scope_kind,subject_hash,evidence_id)
 SELECT dataset_id,unit_id,local_rev,'game-base','1','pass','blocking','game',facts,validation FROM chosen WHERE fresh`);
  for (const [name, source] of [
    ["player", "participant"],
    ["team", "game_team"],
  ]) {
    await c.query(
      `INSERT INTO ${name} SELECT DISTINCT dataset_id,${name}_id,$1,${name}_id FROM in_${source} ON CONFLICT DO NOTHING`,
      [m.namespace],
    );
  }
  for (const name of facts(m)) {
    await c.query(
      `INSERT INTO analysis_v1.${name} SELECT i.* FROM in_${name} i JOIN chosen USING(unit_id) WHERE fresh`,
    );
  }
}
async function verifyFacts(c: PoolClient, d: string, s: string, m: Manifest) {
  for (const name of facts(m)) {
    const bad = await c.query(
      `WITH stored AS (
 SELECT t.* FROM analysis_v1.${name} t JOIN snapshot_member m USING(dataset_id,unit_id,revision)
 WHERE m.dataset_id=$1 AND m.snapshot_id=$2)
 SELECT 1 FROM ((TABLE stored EXCEPT TABLE in_${name}) UNION ALL (TABLE in_${name} EXCEPT TABLE stored)) diff LIMIT 1`,
      [d, s],
    );
    check(!bad.rowCount, "Readback: " + name);
  }
  const bad = await c.query(
    `SELECT 1 FROM chosen o
 LEFT JOIN game_context g ON g.dataset_id=o.dataset_id AND g.unit_id=o.unit_id AND g.revision=o.local_rev AND g.snapshot_id=$1
 LEFT JOIN unit_revision u ON u.dataset_id=o.dataset_id AND u.unit_id=o.unit_id AND u.revision=o.local_rev
 LEFT JOIN validation v ON v.dataset_id=o.dataset_id AND v.unit_id=o.unit_id AND v.revision=o.local_rev AND v.check_id='game-base'
 LEFT JOIN evidence e ON e.dataset_id=o.dataset_id AND e.evidence_id=v.evidence_id
 WHERE (o.competition,o.classification_hash,o.facts,o.validation,o.source_unit_id,o.revision::text,o.source_document_hash,o.source_projection_hash,o.source_bundle_hash,'pass'::text)
 IS DISTINCT FROM (g.competition,g.classification_hash,u.facts_hash,u.validation_hash,u.source_unit_id,u.source_revision,u.source_document_hash,u.source_projection_hash,e.source_hash,v.status) LIMIT 1`,
    [s],
  );
  check(!bad.rowCount, "Readback: evidence / context");
  check(
    (
      await c.query(
        "SELECT (SELECT count(*) FROM chosen)=(SELECT count(*) FROM snapshot_member WHERE dataset_id=$1 AND snapshot_id=$2) AS ok",
        [d, s],
      )
    ).rows[0].ok,
    "Member count",
  );
}
async function snapshot(
  c: PoolClient,
  m: Manifest,
  units: Awaited<ReturnType<typeof stage>>,
  members: unknown[],
  current: string,
  mode: string,
  expected: string,
) {
  const d = m.dataset_id;
  const basic = basicRoles(m);
  const supplied = basic.filter((k) => m.files.some((f) => f.role === k));
  const omitted = [
    ...unavailable,
    ...basic.filter((k) => !supplied.includes(k)),
  ];
  const memberHash = fingerprint(members),
    identity = fingerprint(["source-ids", m.namespace]),
    rules = fingerprint([]),
    supplements = fingerprint([
      units.map((u) => [u.id, u.context, u.counts]),
      omitted,
      "base-coverage/1",
    ]);
  const s = fingerprint([
    m.contract_version,
    d,
    m.league_id,
    m.source_kind,
    m.synthetic,
    m.publication_policy,
    m.notice,
    m.scope_text,
    memberHash,
    identity,
    rules,
    supplements,
  ]);
  const known =
    (
      await c.query(
        "SELECT 1 FROM snapshot WHERE dataset_id=$1 AND snapshot_id=$2 AND snapshot_hash=$2 AND members_hash=$3 AND identities_hash=$4 AND rules_hash=$5 AND supplements_hash=$6",
        [d, s, memberHash, identity, rules, supplements],
      )
    ).rowCount === 1;
  if (mode === "verify") check(known, "No matching sealed snapshot");
  if (mode === "import" && !known)
    check(expected === current, "Expected previous snapshot differs");
  for (const name of facts(m)) {
    await c.query(
      `UPDATE in_${name} i SET revision=o.local_rev FROM chosen o WHERE i.unit_id=o.unit_id AND i.revision<>o.local_rev; ANALYZE in_${name}`,
    );
  }
  if (!known) {
    await insertFacts(c, m);
    await c.query(
      "INSERT INTO snapshot VALUES ($1,$2,$3,$4,$5,$6,$7,$2,now(),$8)",
      [
        d,
        s,
        m.contract_version,
        rules,
        identity,
        supplements,
        memberHash,
        current === "empty" ? null : current,
      ],
    );
    await c.query(
      "INSERT INTO snapshot_member SELECT dataset_id,$1,unit_id,local_rev FROM chosen",
      [s],
    );
    await c.query(
      "INSERT INTO game_context(dataset_id,snapshot_id,unit_id,revision,competition,classification_hash) SELECT dataset_id,$1,unit_id,local_rev,competition,classification_hash FROM chosen",
      [s],
    );
  }
  await c.query(
    "CREATE TEMP TABLE expected_coverage (LIKE coverage INCLUDING CONSTRAINTS INCLUDING INDEXES) ON COMMIT DROP",
  );
  await c.query(
    `INSERT INTO expected_coverage(dataset_id,snapshot_id,unit_id,revision,domain,availability,completeness,population_kind,observed_count,reason_code)
 SELECT o.dataset_id,$1,o.unit_id,o.local_rev,x.domain,
 CASE WHEN x.n IS NULL THEN 'unavailable' WHEN x.domain IN ('game','game_team') THEN 'available' ELSE 'partial' END,
 CASE WHEN x.domain IN ('game','game_team') THEN 'complete' ELSE 'unknown' END,
 CASE WHEN x.domain IN ('game','game_team') THEN 'census' ELSE 'unknown' END,x.n,
 CASE WHEN x.n IS NULL THEN 'unsupported' WHEN x.domain NOT IN ('game','game_team') THEN 'scope_unknown' END
 FROM chosen o JOIN json_to_recordset($2) a(id text,counts jsonb) ON o.unit_id=a.id
 CROSS JOIN LATERAL (
 SELECT k AS domain,coalesce((a.counts->>k)::bigint,0) AS n FROM unnest($3::text[]) k
 UNION ALL SELECT 'team_line',count(*) FROM in_team_line t WHERE t.unit_id=o.unit_id
 UNION ALL SELECT k,NULL::bigint FROM unnest($4::text[]) k
 ) x`,
    [s, JSON.stringify(units), supplied, omitted],
  );
  if (!known)
    await c.query("INSERT INTO coverage SELECT * FROM expected_coverage");
  const diff = await c.query(
    `WITH actual AS (SELECT * FROM coverage WHERE dataset_id=$1 AND snapshot_id=$2)
 SELECT 1 FROM ((TABLE actual EXCEPT TABLE expected_coverage) UNION ALL (TABLE expected_coverage EXCEPT TABLE actual)) x LIMIT 1`,
    [d, s],
  );
  check(!diff.rowCount, "Readback: coverage");
  await verifyFacts(c, d, s, m);
  if (!known && mode === "import")
    await c.query(
      `INSERT INTO current_snapshot VALUES ($1,$2)
 ON CONFLICT(dataset_id) DO UPDATE SET snapshot_id=excluded.snapshot_id`,
      [d, s],
    );
  const stats = (
    await c.query(
      "SELECT count(*)::int AS games,count(*) FILTER(WHERE fresh)::int AS new_revisions FROM chosen",
    )
  ).rows[0];
  return {
    dataset_id: d,
    snapshot_id: s,
    current: known ? s === current : mode === "import",
    mode,
    known,
    ...stats,
  };
}
export async function loadBase(
  pool: Pool | PoolClient,
  dir: string,
  mode: "import" | "validate" | "verify",
  expected = "empty",
) {
  const { m, manifestHash } = manifest(dir);
  let result: Awaited<ReturnType<typeof snapshot>> | undefined;
  try {
    await transaction(pool, async (c) => {
      await c.query(
        "SET LOCAL search_path = pg_catalog, analysis_v1; SET LOCAL TIME ZONE 'UTC'; SET LOCAL work_mem = '64MB'",
      );
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
        m.dataset_id,
      ]);
      const current =
        (
          await c.query(
            "SELECT snapshot_id FROM current_snapshot WHERE dataset_id=$1 FOR UPDATE",
            [m.dataset_id],
          )
        ).rows[0]?.snapshot_id ?? "empty";
      const units = await stage(c, m, dir);
      await totals(c);
      const members = await choose(c, units);
      if (mode !== "verify") await release(c, m, manifestHash);
      result = await snapshot(c, m, units, members, current, mode, expected);
      if (mode !== "import") throw noPublish;
    });
  } catch (e) {
    if (e !== noPublish) throw e;
  }
  return result;
}
