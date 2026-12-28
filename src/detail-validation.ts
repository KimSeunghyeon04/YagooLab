import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { join } from "node:path";
import { check } from "./facts.ts";

import { fingerprint } from "./analysis-profile.ts";

export type Row = Record<string, string | number | boolean | null>;
type Group = { unit: string; rows: Row[]; h: string };

export function key(r: Row, k: string) {
  const x = r[k];
  if (typeof x !== "string" || !x.length || x.normalize("NFC") !== x)
    throw Error("Invalid key " + k);
  return x;
}
export function num(r: Row, k: string, lo = 0, hi = 2147483647) {
  const x = r[k];
  if (typeof x !== "number" || !Number.isSafeInteger(x) || x < lo || x > hi)
    throw Error("Invalid number " + k);
  return x;
}
export function index(rows: Row[], k: string) {
  const m = new Map(rows.map((row) => [key(row, k), row]));
  check(m.size === rows.length, "Duplicate " + k);
  return (id: Row[string] | undefined) => {
    const r = typeof id === "string" ? m.get(id) : undefined;
    if (!r) throw Error("Missing " + k);
    return r;
  };
}
export function ordered(rows: Row[], col: string) {
  const sorted = [...rows].sort((a, b) => num(a, col) - num(b, col));
  for (let i = 1; i < sorted.length; i++)
    check(sorted[i]?.[col] !== sorted[i - 1]?.[col], "Duplicate " + col);
  return sorted;
}
type Source<R extends string> = {
  dataset_id: string;
  files: { role: R; row_count: number; content_hash: string }[];
};
async function* groups<R extends string>(
  dir: string,
  m: Source<R>,
  f: Source<R>["files"][number],
) {
  let unit = "",
    rows: Row[] = [],
    h = createHash("sha256"),
    pending = "",
    total = 0;
  const file = createHash("sha256"),
    decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  for await (const chunk of createReadStream(join(dir, f.role + ".jsonl"), {
    highWaterMark: 262144,
  })) {
    file.update(chunk);
    const lines = (pending + decoder.decode(chunk, { stream: true })).split(
      "\n",
    );
    pending = lines.pop() ?? "";
    check(pending.length < 1000000, "Oversize row");
    for (const line of lines) {
      const row: Row = JSON.parse(line);
      check(row.dataset_id === m.dataset_id, "Dataset");
      const id = key(row, "unit_id");
      if (id !== unit) {
        if (unit) yield { unit, rows, h: h.digest("hex") };
        unit = id;
        rows = [];
        h = createHash("sha256");
      }
      rows.push(row);
      total++;
      h.update(line + "\n");
    }
  }
  if (unit) yield { unit, rows, h: h.digest("hex") };
  check(
    !pending &&
      !decoder.decode() &&
      file.digest("hex") === f.content_hash &&
      total === f.row_count,
    "Invalid file " + f.role,
  );
}
export async function inspectDetails<Role extends string, T>(
  dir: string,
  m: Source<Role>,
  names: readonly Role[],
  validateGame: (rows: Record<Role, Row[]>) => T,
) {
  type Game = Record<Role, Row[]>;
  const streams = m.files.map((f) => groups(dir, m, f));
  const head = new Map<Role, Group>();
  async function advance(i: number) {
    const s = streams[i],
      name = names[i];
    if (!s || !name) throw Error("Stream");
    const x = await s.next();
    if (x.done) head.delete(name);
    else head.set(name, x.value);
  }
  const report = [];
  try {
    for (let i = 0; i < names.length; i++) await advance(i);
    const first = names[0];
    if (first !== "origin") throw Error("Origin file");
    while (head.has(first)) {
      const id = head.get(first)?.unit;
      const rows: Partial<Game> = {},
        items: Record<string, { n: number; h: string }> = {};
      for (let i = 0; i < names.length; i++) {
        const role = names[i];
        if (!role) throw Error("Role");
        const x = head.get(role);
        if (x && x.unit === id) {
          rows[role] = x.rows;
          items[role] = { n: x.rows.length, h: x.h };
          await advance(i);
        } else rows[role] = [];
      }
      if (!isGame(rows, names)) throw Error("Missing group");
      report.push({ ...validateGame(rows), detail: fingerprint(items), items });
    }
    check(head.size === 0 && report.length > 0, "Unmatched games");
    return report;
  } finally {
    await Promise.all(streams.map((s) => s.return(undefined)));
  }
}
function isGame<R extends string>(
  g: Partial<Record<R, Row[]>>,
  names: readonly R[],
): g is Record<R, Row[]> {
  return names.every((n) => Array.isArray(g[n]));
}
