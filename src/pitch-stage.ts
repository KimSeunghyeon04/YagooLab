import { join } from "node:path";
import { stageTyped, readTyped, type Part } from "./detail-stage.ts";
import { readFileSync } from "node:fs";

import { z } from "zod";
import type { Pool, PoolClient } from "pg";
import { check } from "./facts.ts";
import { hash } from "./analysis-profile.ts";

export const tables = [
  "pitch",
  "tracking",
  "pitch_tracking",
  "pitch_context",
  "strike_zone",
  "player_context",
  "pitch_type",
  "measurement_profile",
  "pa_finish",
] as const;
export const names = ["origin", ...tables] as const;
export type Role = (typeof names)[number];
const pk: Record<Role, string> = {
  origin: "unit_id",
  pitch: "pitch_id",
  tracking: "tracking_id",
  pitch_tracking: "pitch_id",
  pitch_context: "pitch_id",
  strike_zone: "zone_id",
  player_context: "player_id",
  pitch_type: "pitch_type_id",
  measurement_profile: "profile_id",
  pa_finish: "pa_id",
};
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const text = z
  .string()
  .min(1)
  .refine((s) => s.normalize("NFC") === s);
const wire = z.strictObject({
  contract_version: z.literal("analysis_v1"),
  profile: z.literal("game-pitch/1"),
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
export type PitchBundle = z.infer<typeof wire>;
export function pitchManifest(dir: string) {
  const bytes = readFileSync(join(dir, "manifest.json"), "utf8");
  const m = wire.parse(JSON.parse(bytes));
  const { release_id, acquired_at, ...release } = m;
  check(
    JSON.stringify(m) + "\n" === bytes &&
      hash(JSON.stringify(release)) === release_id &&
      names.every((n, i) => m.files[i]?.role === n),
    "Invalid pitch manifest",
  );
  return m;
}
export function schema(m: PitchBundle) {
  return "pitch_" + m.release_id.slice(0, 40);
}
export function readback(
  c: PoolClient,
  m: PitchBundle,
  role: Role,
  parts: Part[],
) {
  return readTyped(c, m, role, parts, schema(m), pk);
}
export function stagePitchBundle(
  pool: Pool | PoolClient,
  dir: string,
  m: PitchBundle,
) {
  return stageTyped<Role>(pool, dir, m, schema(m), pk, {
    pitch: "LIKE analysis_v1.pitch",
    tracking: "LIKE analysis_v1.tracking",
    pitch_tracking: "LIKE analysis_v1.pitch_tracking",
    pitch_context:
      'dataset_id text COLLATE "C",unit_id text COLLATE "C",revision integer,pitch_id text COLLATE "C",pitch_type_id text COLLATE "C",type_map_version text COLLATE "C",zone_id text COLLATE "C",resolved_stance text COLLATE "C",pitcher_hand text COLLATE "C"',
    strike_zone:
      'dataset_id text COLLATE "C",unit_id text COLLATE "C",revision integer,zone_id text COLLATE "C",method text COLLATE "C",top_ft double precision,bottom_ft double precision,half_width_ft double precision,rule_id text COLLATE "C",height_cm double precision',
    player_context:
      'dataset_id text COLLATE "C",unit_id text COLLATE "C",revision integer,player_id text COLLATE "C",registered_stance text COLLATE "C",throwing_hand text COLLATE "C",height_cm double precision,birth_year integer',
    pitch_type:
      'dataset_id text COLLATE "C",unit_id text COLLATE "C",revision integer,pitch_type_id text COLLATE "C",display_name text COLLATE "C",mapping_version text COLLATE "C",family text COLLATE "C"',
    measurement_profile:
      'dataset_id text COLLATE "C",unit_id text COLLATE "C",revision integer,profile_id text COLLATE "C",method text COLLATE "C",x_axis text COLLATE "C",y_axis text COLLATE "C",z_axis text COLLATE "C",origin text COLLATE "C",length_unit text COLLATE "C",velocity_unit text COLLATE "C",acceleration_unit text COLLATE "C",transform_version text COLLATE "C",plate_reference text COLLATE "C",valid_from date,valid_to date',
    pa_finish:
      'dataset_id text COLLATE "C",unit_id text COLLATE "C",revision integer,pa_id text COLLATE "C",last_pitch_id text COLLATE "C",terminal_pitch_id text COLLATE "C"',
    origin:
      'dataset_id text COLLATE "C",unit_id text COLLATE "C",revision integer,source_document_hash text,source_projection_hash text,season integer',
  });
}
