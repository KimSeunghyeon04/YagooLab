import { join } from "node:path";
import { readFileSync } from "node:fs";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { hash } from "./analysis-profile.ts";
import { check } from "./facts.ts";
import { stageTyped } from "./detail-stage.ts";
import { digest, id } from "./supplement.ts";

export const keys = {
  origin: "unit_id",
  original_scope: "source_revision",
  official_batter_line: "source_revision,record_index",
  official_pitcher_line: "source_revision,record_index",
  relay_detail: "source_revision,event_seq",
  height_bundle: "source_bundle_hash,extraction_version",
  height_observation:
    "source_bundle_hash,extraction_version,observation_sequence",
};
type Role = keyof typeof keys;
const roles = z.enum([
  "origin",
  "original_scope",
  "official_batter_line",
  "official_pitcher_line",
  "relay_detail",
  "height_bundle",
  "height_observation",
]);
const wire = z.strictObject({
  contract_version: z.literal("analysis_v1"),
  profile: z.literal("game-original/1"),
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

  release_id: digest,
  acquired_at: z.iso.datetime(),
});
const base =
  'dataset_id text COLLATE "C", unit_id text COLLATE "C", revision integer NOT NULL, ';

const version = base + "source_revision integer CHECK(source_revision>0),";
const line =
  version +
  `record_index integer CHECK(record_index>=0),player_id text COLLATE "C" NOT NULL CHECK(player_id<>''),side text NOT NULL CHECK(side IN ('home','away')),`;
function stats(fields: string) {
  return fields
    .split(" ")
    .map((field) => {
      const optional = field.endsWith("?"),
        name = optional ? field.slice(0, -1) : field;
      return (
        name +
        " integer " +
        (optional ? "" : "NOT NULL ") +
        "CHECK(" +
        name +
        ">=0)"
      );
    })
    .join(",");
}
const bundle =
  base +
  `source_bundle_hash text COLLATE "C" CHECK(source_bundle_hash ~ '^[a-f0-9]{64}$'),extraction_version integer CHECK(extraction_version>0),`;
const shapes: Record<Role, string> = {
  origin:
    base +
    "source_document_hash text NOT NULL,source_projection_hash text NOT NULL,bundle_count integer NOT NULL CHECK(bundle_count>=0)",
  original_scope:
    version +
    "document_hash text NOT NULL,projection_hash text NOT NULL,source_bundle_hash text NOT NULL," +
    stats("batter_count pitcher_count detail_count"),
  official_batter_line:
    line +
    stats(
      "plate_appearances? at_bats runs hits doubles? triples? home_runs runs_batted_in walks intentional_walks? hit_by_pitch? strikeouts sacrifice_bunts? sacrifice_flies?",
    ),
  official_pitcher_line:
    line +
    stats(
      "batters_faced outs_recorded hits runs earned_runs walks intentional_walks? hit_by_pitch strikeouts pitches? strikes?",
    ),
  relay_detail:
    version +
    `event_seq integer CHECK(event_seq>=0),event_id text COLLATE "C" NOT NULL,kind text NOT NULL,
 inning integer NOT NULL CHECK(inning>0),half text NOT NULL CHECK(half IN ('top','bottom')),
 administrative_code text,review_decision text,reviewed_event_id text,observed_balls integer,observed_strikes integer,observed_outs integer,observed_base1 text,observed_base2 text,observed_base3 text,observed_away_score integer,observed_home_score integer,
 CHECK((kind='administrative' AND administrative_code IS NOT NULL AND review_decision IS NULL AND reviewed_event_id IS NULL)
 OR (kind='review' AND administrative_code IS NULL))`,
  height_bundle:
    bundle +
    "season integer NOT NULL,dataset_hash text NOT NULL CHECK(dataset_hash ~ '^[a-f0-9]{64}$'),observation_count integer NOT NULL CHECK(observation_count>=0)",
  height_observation:
    bundle +
    `observation_sequence integer CHECK(observation_sequence>=0),player_id text COLLATE "C" NOT NULL CHECK(player_id<>''),height_cm integer CHECK(height_cm BETWEEN 100 AND 250),raw_height text,endpoint text NOT NULL,source_path text NOT NULL`,
};
export async function stageOriginal(pool: Pool | PoolClient, dir: string) {
  const raw = readFileSync(join(dir, "manifest.json"), "utf8");
  const m = wire.parse(JSON.parse(raw));
  const { release_id, acquired_at, ...header } = m;
  check(
    acquired_at.length > 0 &&
      JSON.stringify(m) + "\n" === raw &&
      hash(JSON.stringify(header)) === release_id &&
      m.files.every((f, i) => roles.options[i] === f.role),
    "Invalid original manifest",
  );
  const ns = "original_" + release_id.slice(0, 40);

  const parts = await stageTyped<Role>(pool, dir, m, ns, keys, shapes);
  const games = parts.get("origin") ?? [];
  check(games.length, "Empty originals");

  return { m, ns, parts, input: { games } };
}
export type Original = Awaited<ReturnType<typeof stageOriginal>>;
