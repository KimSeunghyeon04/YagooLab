import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { join } from "node:path";
import type { Pool, PoolClient } from "pg";
import { transferTransaction as transaction } from "./transfer-transaction.ts";
import { check } from "./facts.ts";

type Transfer<R extends string> = {
  profile?: string;
  dataset_id: string;
  files: { role: R; row_count: number; content_hash: string }[];
};
// Non-game sources (e.g. a schedule page) are grouped by the first
// column of their declared primary key. Only profile-owned identifiers enter SQL.
function groupColumn(m: Transfer<string>, key: string) {
  return m.profile === "game-raw/1" ? (key.split(",")[0] ?? "") : "unit_id";
}
export type Part = { unit_id: string; n: number; h: string };
async function transfer<R extends string>(
  c: PoolClient,
  dir: string,
  m: Transfer<R>,
  f: Transfer<R>["files"][number],
  write: boolean,
  ns: string,
  group: string,
) {
  const role = f.role,
    target = ns + "." + role;
  const file = createHash("sha256"),
    decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const parts: Part[] = [];
  let pending = "",
    unit = "",
    n = 0,
    total = 0,
    h = createHash("sha256");
  function endUnit() {
    if (n) parts.push({ unit_id: unit, n, h: h.digest("hex") });
    n = 0;
    h = createHash("sha256");
  }
  const stream = createReadStream(join(dir, role + ".jsonl"), {
    highWaterMark: 1024 * 1024,
  });
  for await (const chunk of stream) {
    file.update(chunk);
    const lines = (pending + decoder.decode(chunk, { stream: true })).split(
      "\n",
    );
    pending = lines.pop() ?? "";
    check(pending.length < 1000000, "Oversize row");
    for (const line of lines) {
      const v = JSON.parse(line);
      const key = v[group];
      check(
        v.dataset_id === m.dataset_id &&
          typeof key === "string" &&
          key.length > 0 &&
          (m.profile === "game-raw/1" ||
            (Number.isSafeInteger(v.revision) && v.revision > 0)),
        "Invalid key in " + role,
      );
      if (unit !== key) {
        check(
          Buffer.compare(Buffer.from(unit), Buffer.from(key)) < 0,
          "Unsorted units",
        );
        endUnit();
        unit = key;
      }
      h.update(line + "\n");
      n++;
      total++;
    }
    if (write && lines.length)
      await c.query(
        `INSERT INTO ${target} SELECT * FROM json_populate_recordset(NULL::${target},$1::json)`,
        ["[" + lines.join(",") + "]"],
      );
  }
  endUnit();
  check(
    !decoder.decode() &&
      !pending &&
      total === f.row_count &&
      file.digest("hex") === f.content_hash,
    "Checksum or row count: " + role,
  );
  return parts;
}

export async function readTyped<R extends string>(
  c: PoolClient,
  m: Transfer<R>,
  role: R,
  parts: Part[],
  ns: string,
  pk: Record<R, string>,
) {
  const target = ns + "." + role;
  const group = groupColumn(m, pk[role]);
  // The profile fixes field and PK order. Hashing PostgreSQL's typed rows also
  // detects discarded columns, duplicate keys, missing NULLs and coercions.
  const columns = (
    await c.query<{ attname: string }>(
      "SELECT attname FROM pg_attribute WHERE attrelid=$1::regclass AND attnum>0 AND NOT attisdropped AND attname<>'batch' ORDER BY attnum",
      [target],
    )
  ).rows.map((x) => x.attname);
  check(
    columns.length > 0 && columns.every((k) => /^[a-z_0-9]+$/.test(k)),
    "Column name",
  );
  const diff = await c.query<{ unit_id: string }>(
    `WITH actual AS (
 SELECT ${group} AS unit_id,count(*) n,encode(sha256(convert_to(string_agg(row_to_json(t)::text||chr(10),'' ORDER BY ${pk[role]}),'UTF8')),'hex') h
 FROM (SELECT ${columns} FROM ${target}) t GROUP BY ${group})
 SELECT unit_id FROM actual FULL JOIN json_to_recordset($1) e(unit_id text,n bigint,h text) USING(unit_id)
 WHERE (actual.n,actual.h) IS DISTINCT FROM (e.n,e.h)`,
    [JSON.stringify(parts)],
  );
  if (!diff.rowCount) return;
  // PostgreSQL and JSON.stringify can spell the same finite float differently.
  // Re-encode only affected units in JS and compare the original wire bytes.
  check(
    [
      "tracking",
      "pitch",
      "player_context",
      "strike_zone",
      "issue_detail",
    ].includes(role),
    "Typed readback mismatch: " + role,
  );
  const expected = new Map(parts.map((r) => [r.unit_id, r]));
  for (let i = 0; i < diff.rows.length; i += 16) {
    const ids = diff.rows.slice(i, i + 16).map((r) => r.unit_id);
    const rows = (
      await c.query<{ unit_id: string; body: unknown[] }>(
        `SELECT unit_id,json_agg(row_to_json(t) ORDER BY ${pk[role]}) body FROM (SELECT ${columns} FROM ${target} WHERE dataset_id=$1 AND unit_id=ANY($2::text[])) t GROUP BY unit_id`,
        [m.dataset_id, ids],
      )
    ).rows;
    check(rows.length === ids.length, "Missing unit " + role);
    for (const r of rows) {
      const h = createHash("sha256");
      for (const row of r.body) {
        if (
          role === "tracking" &&
          row &&
          typeof row === "object" &&
          "observed_at" in row &&
          typeof row.observed_at === "string"
        )
          row.observed_at = new Date(row.observed_at).toISOString();
        h.update(JSON.stringify(row) + "\n");
      }
      check(
        expected.get(r.unit_id)?.h === h.digest("hex"),
        "Typed readback mismatch: " + role,
      );
    }
  }
}
export async function stageTyped<R extends string>(
  pool: Pool | PoolClient,
  dir: string,
  m: Transfer<R>,
  ns: string,
  pk: Record<R, string>,
  shapes: Partial<Record<R, string>>,
) {
  await transaction(pool, async (c) => {
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [ns]);
    await c.query(
      `CREATE SCHEMA IF NOT EXISTS ${ns}; REVOKE ALL ON SCHEMA ${ns} FROM PUBLIC`,
    );
  });
  const queue = [...m.files];
  const result = new Map<R, Part[]>();
  async function worker() {
    for (let f = queue.shift(); f; f = queue.shift()) {
      const file = f;
      const role = file.role,
        target = ns + "." + role;
      const parts = await transaction(pool, async (c) => {
        await c.query(
          "SET LOCAL work_mem='96MB';SET LOCAL maintenance_work_mem='128MB';SET LOCAL jit=off",
        );
        await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
          target,
        ]);
        const write = !(await c.query("SELECT to_regclass($1) AS t", [target]))
          .rows[0].t;
        if (write) {
          const shape = shapes[role] ?? "LIKE analysis_v1." + role;
          await c.query(`CREATE TABLE ${target}(${shape})`);
        }
        const a = await transfer(
          c,
          dir,
          m,
          file,
          write,
          ns,
          groupColumn(m, pk[role]),
        );
        if (write) {
          if (m.profile === "game-raw/1")
            await c.query(
              `ALTER TABLE ${target} ADD PRIMARY KEY(dataset_id,${pk[role]})`,
            );
          else if (role === "origin")
            await c.query(`ALTER TABLE ${target} ADD PRIMARY KEY(unit_id)`);
          else
            await c.query(
              `ALTER TABLE ${target} ADD PRIMARY KEY(dataset_id,unit_id,revision,${pk[role]})`,
            );
          await c.query("ANALYZE " + target);
        }
        await readTyped(c, m, role, a, ns, pk);
        return a;
      });
      result.set(role, parts);
      console.log(role, file.row_count, "verified");
    }
  }
  if ("release" in pool) {
    await worker();
    return result;
  }
  const settled = await Promise.allSettled([worker(), worker(), worker()]);
  for (const r of settled) if (r.status === "rejected") throw r.reason;
  return result;
}
