import { join } from "node:path";
import { stageTyped, readTyped, type Part } from "./detail-stage.ts";
import { readFileSync } from "node:fs";

import { z } from "zod";
import type { Pool, PoolClient } from "pg";
import { check } from "./facts.ts";
import { hash, fingerprint } from "./analysis-profile.ts";

export const tables = [
  "game_state",
  "occupied_base",
  "play",
  "play_event",
  "substitution",
  "plate_appearance",
  "pa_event",
  "movement",
] as const;
export const names = ["origin", ...tables] as const;
export type Role = (typeof names)[number];
const pk: Record<Role, string> = {
  origin: "unit_id",
  game_state: "state_id",
  occupied_base: "state_id,base_no",
  play: "play_id",
  play_event: "event_id",
  substitution: "event_id",
  plate_appearance: "pa_id",
  pa_event: "pa_id,event_no",
  movement: "movement_id",
};
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const text = z
  .string()
  .min(1)
  .refine((s) => s.normalize("NFC") === s);
const wire = z.strictObject({
  contract_version: z.literal("analysis_v1"),
  profile: z.literal("game-flow/1"),
  dataset_id: text,
  provider_version: text,
  adapter_version: text,
  publication_policy: z.literal("local-only"),
  files: z
    .array(
      z.strictObject({
        role: z.enum(names),
        row_count: z.int().nonnegative(),
        content_hash: digest,
      }),
    )
    .length(names.length),
  release_id: digest,
  acquired_at: z.iso.datetime(),
});
export type Flow = z.infer<typeof wire>;
export function flowManifest(dir: string) {
  const bytes = readFileSync(join(dir, "manifest.json"), "utf8");
  const m = wire.parse(JSON.parse(bytes));
  const { release_id, acquired_at, ...release } = m;
  check(
    JSON.stringify(m) + "\n" === bytes &&
      hash(JSON.stringify(release)) === release_id &&
      names.every((n, i) => m.files[i]?.role === n),
    "Invalid flow manifest",
  );
  return m;
}
export function schema(m: Flow) {
  return "flow_" + m.release_id.slice(0, 40);
}
export function readback(c: PoolClient, m: Flow, role: Role, parts: Part[]) {
  return readTyped(c, m, role, parts, schema(m), pk);
}
export function stageFlow(pool: Pool | PoolClient, dir: string, m: Flow) {
  return stageTyped<Role>(pool, dir, m, schema(m), pk, {
    origin:
      'dataset_id text COLLATE "C",unit_id text COLLATE "C",revision integer,source_document_hash text,source_projection_hash text,final_state_id text COLLATE "C"',
  });
}
export function summarize(parts: Map<Role, Part[]>) {
  const rows = new Map<string, Record<string, { n: number; h: string }>>();
  for (const role of names) {
    const list = parts.get(role);
    if (!list) throw Error("Incomplete transfer");
    for (const { unit_id, n, h } of list) {
      if (role === "origin") rows.set(unit_id, {});
      const r = rows.get(unit_id);
      if (!r) throw Error("Unknown game");
      r[role] = { n, h };
    }
  }
  return Array.from(rows, ([id, items]) => ({
    id,
    detail: fingerprint(items),
    items,
  }));
}
