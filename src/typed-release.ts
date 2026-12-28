import type { PoolClient } from "pg";
import { hash } from "./analysis-profile.ts";
import type { History } from "./history-stage.ts";
import type { Original } from "./original-stage.ts";
import type { Raw } from "./raw-stage.ts";
type Data = History | Original | Raw;
function store(data: Data) {
  return data.m.profile === "game-history/1"
    ? "history_store"
    : data.m.profile === "game-raw/1"
      ? "raw_store"
      : "original_store";
}
export async function installTypedRelease(c: PoolClient, data: Data) {
  const { m, ns } = data;
  const target = store(data);
  await c.query(
    `CREATE SCHEMA ${target};REVOKE ALL ON SCHEMA ${target} FROM PUBLIC`,
  );
  for (const { role } of m.files)
    await c.query(`CREATE TABLE ${target}.${role}(LIKE ${ns}.${role},batch text COLLATE "C" NOT NULL) PARTITION BY LIST(batch);
 CREATE TRIGGER frozen BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON ${target}.${role} FOR EACH STATEMENT EXECUTE FUNCTION protect_history()`);
}

export async function sealTypedRelease(c: PoolClient, data: Data) {
  const { m, ns } = data;
  const schema = store(data);
  const d = m.dataset_id,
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
      [
        d,
        batch,
        JSON.stringify([
          ...m.files,
          ...("records" in data
            ? [
                {
                  role: "corrections",
                  content_hash: data.m.corrections_hash,
                  row_count: Object.values(data.records).reduce(
                    (n, x) => n + x.length,
                    0,
                  ),
                },
              ]
            : []),
        ]),
      ],
    );
    for (const { role } of m.files) {
      const target = ns + "." + role;
      await c.query(`ALTER TABLE ${target} ADD COLUMN batch text COLLATE "C" NOT NULL DEFAULT '${batch}', ADD CHECK(batch='${batch}');
 ALTER TABLE ${schema}.${role} ATTACH PARTITION ${target} FOR VALUES IN ('${batch}');
 CREATE TRIGGER frozen BEFORE INSERT OR DELETE OR UPDATE OR TRUNCATE ON ${target} FOR EACH STATEMENT EXECUTE FUNCTION protect_history();
 ANALYZE ${schema}.${role}`);
    }
  }
  return Boolean(added.rowCount);
}
