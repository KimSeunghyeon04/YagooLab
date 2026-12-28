import type { PoolClient } from "pg";
import { check } from "./facts.ts";
import { fingerprint, hash } from "./analysis-profile.ts";
import {
  tables as flowTables,
  schema as flowSchema,
  type Flow,
} from "./flow-stage.ts";
import {
  tables as pitchTables,
  schema as pitchSchema,
  type PitchBundle,
} from "./pitch-stage.ts";
type Detail = Flow | PitchBundle;
function layout(m: Detail) {
  return m.profile === "game-flow/1"
    ? {
        store: "flow_store",
        tables: flowTables,
        ns: flowSchema(m),
        label: "flow" as const,
      }
    : {
        store: "pitch_store",
        tables: pitchTables,
        ns: pitchSchema(m),
        label: "pitch" as const,
      };
}
const base = [
  "game_team",
  "participant",
  "roster_position",
  "batting_line",
  "pitching_line",
  "running_line",
  "team_line",
];

async function attach(c: PoolClient, m: Detail) {
  const { ns, tables, store } = layout(m);
  for (const role of tables) {
    // Source keys never enter identifiers. All identifiers come from the role list
    // and the release digest. The PK and the attachment are both per transfer.
    const table = ns + "." + role;
    await c.query(`ALTER TABLE ${table} ADD COLUMN batch text COLLATE "C" NOT NULL DEFAULT '${m.release_id}',
 ADD CHECK(batch='${m.release_id}');
 ALTER TABLE ${store}.${role} ATTACH PARTITION ${table} FOR VALUES IN ('${m.release_id}')`);
  }
  for (const n of ["origin", ...tables])
    await c.query(
      `CREATE TRIGGER frozen BEFORE INSERT OR DELETE OR UPDATE OR TRUNCATE ON ${ns}.${n} FOR EACH STATEMENT EXECUTE FUNCTION analysis_v1.protect_history()`,
    );
}
async function copyBase(c: PoolClient, calendar: boolean) {
  for (const name of ["game", ...base]) {
    const cols = (
      await c.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns WHERE table_schema='analysis_v1' AND table_name=$1 ORDER BY ordinal_position`,
        [name],
      )
    ).rows.map((r) => r.column_name);
    check(
      cols.length > 3 && cols.every((n) => /^[a-z_0-9]+$/.test(n)),
      "Base columns",
    );
    const fields = cols.map((n) =>
      n === "revision"
        ? "p.local_rev"
        : calendar &&
            name === "game" &&
            ["normal_end", "end_reason", "scheduled_start"].includes(n)
          ? "p." + n
          : n === "final_state_id"
            ? "p.final_state_id"
            : "f." + n,
    );
    const join =
      "(f.dataset_id,f.unit_id,f.revision)=(p.dataset_id,p.unit_id,p.base_revision)";
    const written = await c.query(
      `INSERT INTO analysis_v1.${name} SELECT ${fields} FROM ${name} f JOIN proposed p ON ${join} WHERE p.fresh`,
    );
    const diff =
      await c.query(`WITH expected AS (SELECT ${fields} FROM ${name} f JOIN proposed p ON ${join} WHERE p.fresh),
 actual AS (SELECT f.* FROM ${name} f JOIN proposed p ON (f.dataset_id,f.unit_id,f.revision)=(p.dataset_id,p.unit_id,p.local_rev) WHERE p.fresh)
 SELECT 1 FROM ((TABLE expected EXCEPT TABLE actual) UNION ALL (TABLE actual EXCEPT TABLE expected)) delta LIMIT 1`);
    check(!diff.rowCount, "Base readback " + name);
    console.log(name, written.rowCount, "copied");
  }
}
export async function revisions(c: PoolClient, m: Detail) {
  const { label } = layout(m);
  const d = m.dataset_id,
    batch = m.release_id;
  const isNew = !(
    await c.query(
      "SELECT 1 FROM source_release WHERE dataset_id=$1 AND release_id=$2",
      [d, batch],
    )
  ).rowCount;
  if (isNew) {
    await c.query(
      `INSERT INTO source_release VALUES ($1,$2,$3,$4,$5,$6,'local-only','${m.profile}')`,
      [
        d,
        batch,
        m.provider_version,
        m.acquired_at,
        m.adapter_version,
        hash(JSON.stringify(m) + "\n"),
      ],
    );
    await c.query(
      `INSERT INTO source_file(dataset_id,release_id,file_id,role,content_hash,row_count)
 SELECT $1,$2,role,role,content_hash,row_count FROM json_to_recordset($3) f(role text,content_hash text,row_count bigint)`,
      [d, batch, JSON.stringify(m.files)],
    );
    await attach(c, m);
  }
  return sealUnits(c, m, label);
}

type Publication = Pick<
  Detail,
  | "release_id"
  | "dataset_id"
  | "provider_version"
  | "adapter_version"
  | "publication_policy"
> & { profile: string };
export async function sealUnits(
  c: PoolClient,
  m: Publication,
  label: "flow" | "pitch" | "calendar" | "audit",
) {
  const batch = m.release_id;
  const previous = (
    await c.query(
      "SELECT unit_id,local_rev,facts_hash,validation_hash,detail,fresh FROM proposed ORDER BY unit_id",
    )
  ).rows;
  const list = previous
    .filter((r) => r.fresh)
    .map((r) => ({
      id: r.unit_id,
      facts: fingerprint([m.profile, r.facts_hash, r.detail]),
      valid: fingerprint([
        label + "-check/1",
        m.provider_version,
        m.adapter_version,
        r.validation_hash,
        r.detail,
      ]),
    }));
  if (list.length) {
    await c.query(
      `INSERT INTO unit_revision(dataset_id,unit_id,revision,release_id,unit_kind,source_unit_id,facts_hash,validation_hash,sealed_at,parent_revision,source_revision,source_document_hash,source_projection_hash)
 SELECT p.dataset_id,p.unit_id,p.local_rev,$1,'game',b.source_unit_id,x.facts,x.valid,now(),p.parent,b.source_revision,b.source_document_hash,b.source_projection_hash
 FROM proposed p JOIN unit_revision b ON (b.dataset_id,b.unit_id,b.revision)=(p.dataset_id,p.unit_id,p.base_revision)
 JOIN json_to_recordset($2) x(id text,facts text,valid text) ON x.id=p.unit_id WHERE fresh`,
      [batch, JSON.stringify(list)],
    );
    if (label === "calendar" || label === "audit") {
      // The new header retains both the flow link and the immutable pitch partition.
      await c.query(`INSERT INTO pitch_store.binding
        SELECT dataset_id,unit_id,local_rev,flow_revision,revision,pitch_batch,detail FROM proposed WHERE fresh`);
    } else
      await c.query(
        `INSERT INTO ${label}_store.binding
 SELECT dataset_id,unit_id,local_rev,base_revision,revision,$1,detail FROM proposed WHERE fresh`,
        [batch],
      );
    if (label !== "calendar")
      await c.query(
        `INSERT INTO evidence(dataset_id,evidence_id,release_id,method,transform_version,file_id,source_hash)
 SELECT b.dataset_id,b.validation_hash,$1,'game-${label}',$2,'origin',p.detail FROM proposed p
 JOIN unit_revision b ON (b.dataset_id,b.unit_id,b.revision)=(p.dataset_id,p.unit_id,p.local_rev) WHERE p.fresh`,
        [batch, m.adapter_version],
      );
    await c.query(`INSERT INTO validation(dataset_id,unit_id,revision,check_id,check_version,status,severity,scope_kind,subject_hash,evidence_id)
 SELECT b.dataset_id,b.unit_id,b.revision,'game-${label}','1','pass','blocking','game',b.facts_hash,${label === "calendar" ? "p.end_evidence" : "b.validation_hash"} FROM proposed p
 JOIN unit_revision b ON (b.dataset_id,b.unit_id,b.revision)=(p.dataset_id,p.unit_id,p.local_rev) WHERE p.fresh`);
    await c.query(`INSERT INTO validation SELECT v.dataset_id,v.unit_id,p.local_rev,v.check_id,v.check_version,v.status,v.severity,v.scope_kind,v.subject_hash,v.reason_code,v.evidence_id
 FROM proposed p JOIN validation v ON (v.dataset_id,v.unit_id,v.revision)=(p.dataset_id,p.unit_id,p.base_revision) WHERE p.fresh AND v.check_id<>'game-${label}'`);
    await copyBase(c, label === "calendar");
  }
  return list.length;
}

export async function snapshot(
  c: PoolClient,
  m: Detail,
  prior: string,
  s: string,
) {
  const { tables, label } = layout(m);
  await snapshotHeader(c, m, label, prior, s);
  await c.query(
    `INSERT INTO game_context SELECT g.dataset_id,$1,g.unit_id,p.local_rev,g.competition,g.venue_id,g.rule_id,g.classification_hash
 FROM game_context g JOIN proposed p USING(dataset_id,unit_id) WHERE g.snapshot_id=$2`,
    [s, prior],
  );
  await c.query(
    `INSERT INTO coverage SELECT g.dataset_id,$1,g.unit_id,p.local_rev,g.domain,g.availability,g.completeness,g.population_kind,g.target_count,g.observed_count,g.eligible_count,g.excluded_count,g.reason_code
 FROM coverage g JOIN proposed p USING(dataset_id,unit_id) WHERE g.snapshot_id=$2 AND NOT (g.domain=ANY($3::text[]))`,
    [s, prior, label === "pitch" ? [...tables, "zone"] : tables],
  );
  await c.query(
    `INSERT INTO coverage(dataset_id,snapshot_id,unit_id,revision,domain,availability,completeness,population_kind,target_count,observed_count)
 SELECT p.dataset_id,$1,p.unit_id,p.local_rev,k,'available','complete','census',coalesce((items->k->>'n')::int,0),coalesce((items->k->>'n')::int,0)
 FROM proposed p CROSS JOIN unnest($2::text[]) k`,
    [
      s,
      label === "pitch"
        ? [
            "pitch",
            "tracking",
            "pitch_tracking",
            "pitch_context",
            "strike_zone",
            "player_context",
          ]
        : tables,
    ],
  );
}

export async function snapshotHeader(
  c: PoolClient,
  m: Publication,
  label: string,
  prior: string,
  s: string,
  rules?: string,
  identities?: string,
) {
  const d = m.dataset_id;
  const members = (
    await c.query(
      "SELECT u.unit_id,u.revision,u.facts_hash,u.validation_hash FROM proposed p JOIN unit_revision u ON (u.dataset_id,u.unit_id,u.revision)=(p.dataset_id,p.unit_id,p.local_rev) ORDER BY u.unit_id",
    )
  ).rows;
  const meta = (
    await c.query(
      "SELECT * FROM snapshot WHERE dataset_id=$1 AND snapshot_id=$2",
      [d, prior],
    )
  ).rows[0];
  const memberHash = fingerprint(members);
  const supplements = fingerprint([
    label + "-coverage/1",
    meta.supplements_hash,
    m.release_id,
  ]);
  const snapshotHash = fingerprint([
    s,
    memberHash,
    supplements,
    rules ?? meta.rules_hash,
    identities ?? meta.identities_hash,
    m.publication_policy,
  ]);
  await c.query(
    "INSERT INTO snapshot VALUES ($1,$2,'analysis_v1',$3,$4,$5,$6,$7,now(),$8)",
    [
      d,
      s,
      rules ?? meta.rules_hash,
      identities ?? meta.identities_hash,
      supplements,
      memberHash,
      snapshotHash,
      prior,
    ],
  );
  await c.query(
    "INSERT INTO snapshot_member SELECT dataset_id,$1,unit_id,local_rev FROM proposed",
    [s],
  );
}
