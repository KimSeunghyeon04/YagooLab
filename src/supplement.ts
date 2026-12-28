import type { Pool, PoolClient } from "pg";
import { transaction } from "./store.ts";
import { fingerprint } from "./analysis-profile.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { hash } from "./analysis-profile.ts";
import { check } from "./facts.ts";

export const id = z
  .string()
  .min(1)
  .refine((s) => s.normalize("NFC") === s && !s.includes("\0"));
export const digest = z.string().regex(/^[a-f0-9]{64}$/);

const manifest = z.strictObject({
  contract_version: z.literal("analysis_v1"),
  profile: z.enum([
    "game-calendar/1",
    "game-identity/1",
    "game-reference/1",
    "game-archive/1",
  ]),
  dataset_id: id,
  provider_version: id,
  adapter_version: id,
  publication_policy: z.literal("local-only"),
  content_hash: digest,
  release_id: digest,
  acquired_at: z.iso.datetime(),
});
export function unique<T, K>(rows: T[], key: (r: T) => K) {
  const map = new Map(rows.map((r) => [key(r), r]));
  check(map.size === rows.length, "Duplicate supplement key");
  return map;
}
function decode(raw: string): unknown {
  const value: unknown = JSON.parse(raw);
  check(
    JSON.stringify(value) + "\n" === raw,
    "Expected compact JSON with unique keys",
  );
  return value;
}
export function readSupplement(
  dir: string,
  role: "calendar" | "identity" | "reference" | "archive",
) {
  const read = (file: string) =>
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      readFileSync(join(dir, file)),
    );
  const raw = read("manifest.json");
  const m = manifest.parse(decode(raw));
  const { release_id, acquired_at, ...header } = m;
  check(m.profile === "game-" + role + "/1", "Unexpected profile");
  const data = read(role + ".json");
  check(
    acquired_at.length > 0 &&
      hash(JSON.stringify(header)) === release_id &&
      hash(data) === m.content_hash,
    "Supplement fingerprint",
  );
  return { m, data: decode(data), manifestHash: hash(raw) };
}
export async function publishSupplement<
  T extends {
    m: { dataset_id: string; release_id: string };
    input: { games: unknown[] };
  },
>(
  pool: Pool | PoolClient,
  data: T,
  prior: string,
  verifyOnly: boolean,
  role:
    | "calendar"
    | "identity"
    | "reference"
    | "audit"
    | "history"
    | "original"
    | "archive"
    | "raw",
  steps: {
    archiveAnchor?: ArchiveAnchor;
    install?: (c: PoolClient, data: T) => Promise<void>;
    prepare: (
      c: PoolClient,
      data: T,
      prior: string,
      s: string,
    ) => Promise<void>;
    publish: (
      c: PoolClient,
      data: T,
      prior: string,
      s: string,
    ) => Promise<number>;
    verify: (c: PoolClient, data: T, s: string, prior: string) => Promise<void>;
  },
) {
  const { m, input } = data,
    d = m.dataset_id;
  check(/^[a-f0-9]{64}$/.test(prior), "Expected previous snapshot");
  const s = fingerprint([role + "-snapshot/1", d, prior, m.release_id]);
  const run = async (c: PoolClient) => {
    await c.query(
      "SET LOCAL search_path=pg_catalog,analysis_v1;SET LOCAL max_parallel_workers_per_gather=0;SET LOCAL jit=off;SET LOCAL work_mem='64MB';SET LOCAL TIME ZONE 'UTC'",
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
          [d, s, prior],
        )
      ).rowCount === 1;
    if (verifyOnly) check(known, role + " snapshot not found");
    // A later schedule can describe the same immutable historical pitches.
    // The outer archive pins this branch by ID and validates it against its
    // own history. Never redirect a previously published archive branch.
    const branch = steps.archiveAnchor !== undefined && current !== prior;
    if (branch)
      check(
        "release" in pool &&
          (role === "calendar" || role === "audit") &&
          steps.archiveAnchor?.dataset_id !== d &&
          !!current,
        "Invalid archive branch",
      );
    if (!known && !branch)
      check(
        current === prior,
        "Expected current " +
          (
            {
              calendar: "pitch",
              identity: "calendar",
              reference: "identity",
              audit: "reference",
              history: "audit",
              original: "history",
              archive: "original",
              raw: "archive",
            } as const
          )[role] +
          " snapshot",
      );
    await steps.prepare(c, data, prior, s);
    let fresh = 0;
    if (!known) {
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
        "analysis_v1/" + role + "-install",
      ]);
      if (
        !(
          await c.query("SELECT to_regclass($1) installed", [
            role === "audit" ||
            role === "history" ||
            role === "original" ||
            role === "archive" ||
            role === "raw"
              ? role + "_store.binding"
              : role === "reference"
                ? "reference_store.reference_set"
                : role + "_store.season",
          ])
        ).rows[0].installed
      ) {
        if (steps.install) await steps.install(c, data);
        await c.query(
          readFileSync(
            new URL("../database/analysis-" + role + ".sql", import.meta.url),
            "utf8",
          ),
        );
      }
      fresh = await steps.publish(c, data, prior, s);
    }
    await steps.verify(c, data, s, prior);
    if (!known && !branch)
      check(
        (
          await c.query(
            "UPDATE current_snapshot SET snapshot_id=$1 WHERE dataset_id=$2 AND snapshot_id=$3",
            [s, d, prior],
          )
        ).rowCount === 1,
        "Concurrent publication",
      );
    return {
      dataset_id: d,
      previous_snapshot_id: prior,
      snapshot_id: s,
      current: (!known && !branch) || current === s,
      known,
      games: input.games.length,
      new_revisions: fresh,
    };
  };
  // Nested publications use the caller's transaction, including pointer updates.
  return "release" in pool ? run(pool) : transaction(pool, run);
}
export type ArchiveAnchor = {
  dataset_id: string;
  snapshot_id: string;
  retained?: string;
};
