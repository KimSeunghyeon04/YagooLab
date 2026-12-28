import { createHash } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import { join } from "node:path";
import type { PoolClient } from "pg";
import { z } from "zod";
import { canonicalStringify } from "./canonical-json.ts";
import { check } from "./facts.ts";

export const roles = [
  "origin",
  "game",
  "game_team",
  "participant",
  "roster_position",
  "batting_line",
  "pitching_line",
  "running_line",
  "observed_play",
] as const;
const field = z
  .string()
  .min(1)
  .refine((x) => x === x.normalize("NFC") && !x.includes("\0"));
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const schema = z.strictObject({
  contract_version: z.literal("analysis_v1"),
  profile: z.literal("game-base/1"),
  dataset_id: field,
  league_id: field,
  namespace: field,
  source_kind: field,
  provider_version: field,
  adapter_version: field,
  synthetic: z.boolean(),
  publication_policy: z.literal("local-only"),
  notice: field,
  scope_text: field,
  files: z
    .array(
      z.strictObject({
        role: z.enum(roles),
        row_count: z.int().nonnegative(),
        content_hash: digest,
      }),
    )
    .min(3)
    .max(roles.length),
  release_id: digest,
  acquired_at: z.iso.datetime(),
});
export type Manifest = z.infer<typeof schema>;
export function hash(s: string) {
  return createHash("sha256").update(s).digest("hex");
}
export function fingerprint(x: unknown) {
  return hash(canonicalStringify(x));
}
function parse(line: string, where: string): unknown {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    throw Error("JSON: " + where);
  }
  check(
    JSON.stringify(value) === line,
    "Noncompact JSON or duplicate key: " + where,
  );
  return value;
}
export function manifest(dir: string) {
  const raw = readFileSync(join(dir, "manifest.json"));
  const m = schema.parse(
    parse(
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
        .decode(raw)
        .replace(/\n$/, ""),
      "manifest",
    ),
  );
  const { release_id, acquired_at, ...body } = m;
  check(
    roles.slice(0, 3).every((r, i) => m.files[i]?.role === r) &&
      m.files.every(
        (f, i) =>
          roles.indexOf(f.role) >
            roles.indexOf(m.files[i - 1]?.role ?? "origin") || i === 0,
      ) &&
      m.files[0]?.row_count,
    "Missing, duplicate or unsorted files",
  );
  check(hash(JSON.stringify(body)) === release_id, "Invalid release hash");
  return { m, manifestHash: createHash("sha256").update(raw).digest("hex") };
}

// Use the target's actual field definitions. Never let recordset coercion
// silently discard extra fields, cast strings to counts or fill absent keys.
type Column = { name: string; kind: string; required: boolean };
function accepts(c: Column, x: unknown) {
  if (x === null) return !c.required;
  if (c.kind === "int4")
    return typeof x === "number" && Number.isSafeInteger(x);
  if (c.kind === "bool") return typeof x === "boolean";
  if (
    typeof x !== "string" ||
    !x.length ||
    x !== x.normalize("NFC") ||
    x.includes("\0")
  )
    return false;
  if (c.kind === "date") return /^\d{4}-\d\d-\d\d$/.test(x);
  if (c.kind === "timestamptz")
    return z.iso.datetime({ precision: 3 }).safeParse(x).success;
  return c.kind === "text";
}

async function* lines(path: string, expected: string) {
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }),
    h = createHash("sha256");
  let pending = "";
  for await (const bytes of createReadStream(path)) {
    h.update(bytes);
    const rows = (pending + decoder.decode(bytes, { stream: true })).split(
      "\n",
    );
    pending = rows.pop() ?? "";
    check(pending.length < 1048576, "Line too long");
    yield* rows;
  }
  check(!pending && !decoder.decode(), "Missing final LF");
  check(h.digest("hex") === expected, "File digest mismatch");
}
type Unit = {
  revision: number;
  h: ReturnType<typeof createHash>;
  counts: Record<string, number>;
  evidence: string;
  context: unknown;
};
function compare(a: unknown[], b: unknown[]) {
  for (let i = 0; i < a.length; i++) {
    const x = a[i],
      y = b[i];
    if (x === y) continue;
    if (typeof x === "number" && typeof y === "number") return x - y;
    return Buffer.compare(Buffer.from(String(x)), Buffer.from(String(y)));
  }
  return 0;
}
export async function stage(c: PoolClient, m: Manifest, dir: string) {
  const units = new Map<string, Unit>();
  await c.query(`CREATE TEMP TABLE in_origin(
 dataset_id text COLLATE "C" NOT NULL, unit_id text COLLATE "C" NOT NULL, revision integer NOT NULL CHECK(revision>0),
 source_unit_id text NOT NULL UNIQUE, source_document_hash text NOT NULL, source_projection_hash text NOT NULL,
 source_bundle_hash text NOT NULL, competition text NOT NULL, classification_hash text,
 PRIMARY KEY(dataset_id,unit_id)) ON COMMIT DROP`);
  for (const name of roles) {
    const f = m.files.find((x) => x.role === name);
    if (name === "observed_play" && !f) continue;
    if (name !== "origin")
      await c.query(
        `CREATE TEMP TABLE in_${name} (LIKE analysis_v1.${name} INCLUDING CONSTRAINTS INCLUDING INDEXES) ON COMMIT DROP`,
      );
    if (!f) continue;
    const cols = (
      await c.query<Column>(
        `SELECT attname AS name,typname AS kind,attnotnull AS required FROM pg_attribute JOIN pg_type ON atttypid=pg_type.oid WHERE attrelid=$1::regclass AND attnum>0 AND NOT attisdropped ORDER BY attnum`,
        ["pg_temp.in_" + name],
      )
    ).rows;
    let rows = 0,
      previous: unknown[] | undefined;
    const batch: string[] = [];
    async function flush() {
      if (batch.length)
        await c.query(
          `INSERT INTO in_${name} SELECT * FROM json_populate_recordset(NULL::in_${name},$1::json)`,
          ["[" + batch.join(",") + "]"],
        );
      batch.length = 0;
    }
    for await (const line of lines(
      join(dir, name + ".jsonl"),
      f.content_hash,
    )) {
      const where = name + " " + ++rows;
      const row = parse(line, where);
      if (!row || typeof row !== "object" || Array.isArray(row))
        throw Error(where);
      const v: Record<string, unknown> = Object.fromEntries(
        Object.entries(row),
      );
      check(Object.keys(v).length === cols.length, where + " fields");
      for (const col of cols)
        check(
          Object.hasOwn(v, col.name) && accepts(col, v[col.name]),
          where + " " + col.name,
        );
      if (
        v.dataset_id !== m.dataset_id ||
        typeof v.unit_id !== "string" ||
        typeof v.revision !== "number"
      )
        throw Error(where);
      if (name === "game")
        check(v.final_state_id === null, "Base cannot reference flow states");
      const key = [
        v.unit_id,
        v.revision,
        v.side,
        v.player_id,
        v.position_order,
        v.play_number,
      ];
      check(!previous || compare(previous, key) < 0, where + " PK order");
      previous = key;
      if (name === "origin") {
        for (const k of [
          "source_document_hash",
          "source_projection_hash",
          "source_bundle_hash",
        ])
          digest.parse(v[k]);
        const { competition, classification_hash, ...evidence } = v;
        units.set(v.unit_id, {
          revision: v.revision,
          h: createHash("sha256").update("game-base/1\n"),
          counts: {},
          evidence: fingerprint([
            evidence,
            m.adapter_version,
            m.provider_version,
            "base-check/1",
          ]),
          context: [competition, classification_hash],
        });
      } else {
        const u = units.get(v.unit_id);
        if (!u || u.revision !== v.revision) throw Error(where + " revision");
        u.counts[name] = (u.counts[name] ?? 0) + 1;
        delete v.revision;
        u.h.update(canonicalStringify([name, v]) + "\n");
      }
      batch.push(line);
      if (batch.length === 3000) await flush();
    }
    await flush();
    check(f.row_count === rows, name + " count");
    await c.query("ANALYZE in_" + name);
  }
  const digests = Array.from(units, ([id, u]) => {
    check(
      u.counts.game === 1 && u.counts.game_team === 2,
      "Game needs two sides",
    );
    return {
      id,
      facts: u.h.digest("hex"),
      validation: u.evidence,
      context: u.context,
      counts: u.counts,
    };
  });
  return digests;
}
