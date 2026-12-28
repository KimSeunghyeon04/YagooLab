import { join } from "node:path";
import { readFileSync } from "node:fs";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { hash, manifest } from "./analysis-profile.ts";
import { check } from "./facts.ts";
import { stageTyped } from "./detail-stage.ts";
import { digest, id } from "./supplement.ts";

import { loadBase } from "./analysis-load.ts";
import { importFlow } from "./flow-publish.ts";
import { importPitches } from "./pitch-publish.ts";
import { flowManifest, stageFlow } from "./flow-stage.ts";
import { pitchManifest, stagePitchBundle } from "./pitch-stage.ts";
export const keys = {
  origin: "unit_id",
  game_version: "source_revision",
  relay_source: "source_revision,event_seq",
};
type Role = keyof typeof keys;
const roles = z.enum(["origin", "game_version", "relay_source"]);
const wire = z.strictObject({
  contract_version: z.literal("analysis_v1"),
  profile: z.literal("game-history/1"),
  dataset_id: id,
  provider_version: id,
  adapter_version: id,
  publication_policy: z.literal("local-only"),
  files: z
    .array(
      z.strictObject({
        role: roles,
        row_count: z.int().nonnegative(),
        content_hash: digest,
      }),
    )
    .length(roles.options.length),
  archives: z.array(
    z.strictObject({
      revision: z.int().positive(),
      dataset_id: z.string().regex(/^archive-[a-f0-9]{64}$/),
      base: digest,
      flow: digest,
      pitch: digest,
    }),
  ),
  corrections_hash: digest,
  release_id: digest,
  acquired_at: z.iso.datetime(),
});
const base =
  'dataset_id text COLLATE "C", unit_id text COLLATE "C", revision integer NOT NULL, ';

const shapes: Record<Role, string> = {
  origin:
    base +
    "source_document_hash text NOT NULL,source_projection_hash text NOT NULL",
  game_version:
    base +
    `source_revision integer CHECK(source_revision BETWEEN 1 AND revision),parent_revision integer,base_document_hash text,
 document_hash text NOT NULL,projection_hash text NOT NULL,source_bundle_hash text NOT NULL,provider text NOT NULL,source_game_id text NOT NULL,schema_version text NOT NULL,projection_version integer NOT NULL CHECK(projection_version>0),collected_at_text text NOT NULL,created_at text NOT NULL,sealed_at text NOT NULL,relay_count integer NOT NULL CHECK(relay_count>0),
 CHECK((parent_revision IS NULL)=(base_document_hash IS NULL) AND parent_revision=source_revision-1 AND created_at::timestamptz<=sealed_at::timestamptz)`,
  relay_source:
    base +
    `source_revision integer,event_seq integer CHECK(event_seq>=0),event_id text COLLATE "C" NOT NULL,kind text NOT NULL,play_seq integer NOT NULL CHECK(play_seq>=0),relay_order integer NOT NULL CHECK(relay_order>=0),identity_kind text NOT NULL,source_event_id text,source_endpoint text,source_block_index integer,source_event_index integer,relay_text text NOT NULL,
 CHECK((identity_kind='manual' AND num_nonnulls(source_event_id,source_endpoint,source_block_index,source_event_index)=0)
 OR (identity_kind='source' AND num_nonnulls(source_event_id,source_endpoint,source_block_index,source_event_index)=4 AND source_block_index>=0 AND source_event_index>=0))`,
};
export async function stageHistory(
  pool: Pool | PoolClient,
  dir: string,
  verify: boolean,
) {
  const raw = readFileSync(join(dir, "manifest.json"), "utf8");
  const m = wire.parse(JSON.parse(raw));
  const { release_id, acquired_at, ...header } = m;
  check(
    acquired_at.length > 0 &&
      JSON.stringify(m) + "\n" === raw &&
      hash(JSON.stringify(header)) === release_id &&
      m.files.every((f, i) => roles.options[i] === f.role),
    "Invalid history manifest",
  );
  const ns = "history_" + release_id.slice(0, 40);

  const corrections = readFileSync(join(dir, "corrections.json"), "utf8");
  check(hash(corrections) === m.corrections_hash, "Correction checksum");
  const records = z
    .record(z.string(), z.array(z.unknown()))
    .parse(JSON.parse(corrections));
  check(JSON.stringify(records) + "\n" === corrections, "Correction format");
  const archives = [];
  const seen = new Set<number>();
  for (const a of m.archives) {
    const path = join(dir, String(a.revision)),
      baseDir = join(path, "base"),
      flow = join(path, "flow"),
      pitch = join(path, "pitch");
    const b = manifest(baseDir).m,
      f = flowManifest(flow),
      p = pitchManifest(pitch);
    check(
      !seen.has(a.revision) &&
        a.dataset_id !== m.dataset_id &&
        [b, f, p].every((x) => x.dataset_id === a.dataset_id) &&
        a.base === b.release_id &&
        a.flow === f.release_id &&
        a.pitch === p.release_id,
      "Unexpected archive",
    );
    seen.add(a.revision);
    const first = await loadBase(pool, baseDir, verify ? "verify" : "import");
    check(first, "Missing archive base");
    const hasRelease = async (release: string) =>
      (
        await pool.query(
          "SELECT 1 FROM analysis_v1.source_release WHERE dataset_id=$1 AND release_id=$2",
          [a.dataset_id, release],
        )
      ).rowCount === 1;
    if (!verify && !(await hasRelease(a.flow))) await stageFlow(pool, flow, f);
    const second = await importFlow(pool, flow, first.snapshot_id, verify);
    if (!verify && !(await hasRelease(a.pitch)))
      await stagePitchBundle(pool, pitch, p);
    const last = await importPitches(pool, pitch, second.snapshot_id, verify);
    archives.push({
      revision: a.revision,
      dataset_id: a.dataset_id,
      snapshot_id: last.snapshot_id,
    });
  }
  const parts = await stageTyped<Role>(pool, dir, m, ns, keys, shapes);
  const games = parts.get("origin") ?? [];
  check(games.length, "Empty history");
  return { m, ns, parts, input: { games }, archives, records };
}
export type History = Awaited<ReturnType<typeof stageHistory>>;
