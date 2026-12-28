import { join } from "node:path";
import { readFileSync } from "node:fs";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { hash, fingerprint } from "./analysis-profile.ts";
import { check } from "./facts.ts";
import { stageTyped } from "./detail-stage.ts";
import { digest, id } from "./supplement.ts";

export const keys = {
  origin: "unit_id",
  player_decision: "player_id",
  profile_observation: "observation_sequence",
  height_choice: "player_id",
  hand_source: "pitcher_id",
  tracking_origin: "tracking_sequence",
  source_issue: "issue_index",
  issue_detail: "issue_index,detail_index",
};
export type Role = keyof typeof keys;
const roles = z.enum([
  "origin",
  "player_decision",
  "profile_observation",
  "height_choice",
  "hand_source",
  "tracking_origin",
  "source_issue",
  "issue_detail",
]);
const wire = z.strictObject({
  contract_version: z.literal("analysis_v1"),
  profile: z.literal("game-audit/1"),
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
const actor = "player_id text COLLATE \"C\" NOT NULL CHECK(player_id<>''), ";
const shapes: Record<Role, string> = {
  origin:
    base +
    `source_document_hash text NOT NULL,source_projection_hash text NOT NULL,source_bundle_hash text NOT NULL,
 projection_version integer NOT NULL CHECK(projection_version>0),issue_count integer NOT NULL CHECK(issue_count>=0),
 warning_count integer NOT NULL CHECK(warning_count=issue_count),blocking_count integer NOT NULL CHECK(blocking_count=0)`,
  player_decision:
    base +
    actor +
    `registered_stance text,throwing_hand text,height_cm integer,stance_basis text NOT NULL,hand_basis text NOT NULL`,
  profile_observation:
    base +
    "observation_sequence integer CHECK(observation_sequence>=0)," +
    actor +
    `batting_side text CHECK(batting_side IN ('L','R','S')),raw_value text,endpoint text NOT NULL CHECK(endpoint<>''),source_path text NOT NULL CHECK(source_path<>''),dataset_hash text NOT NULL CHECK(dataset_hash ~ '^[a-f0-9]{64}$'),declared_hand text CHECK(declared_hand IN ('L','R'))`,
  height_choice:
    base +
    actor +
    `height_cm integer NOT NULL CHECK(height_cm BETWEEN 100 AND 250),source_kind text NOT NULL CHECK(source_kind IN ('same_game','same_season','official_profile')),extraction_version integer NOT NULL CHECK(extraction_version>0),
 evidence_game_id text,evidence_bundle_hash text,evidence_extraction_version integer,evidence_sequence integer,dataset_hash text,endpoint text,source_path text,raw_height text,observed_cm integer,official_season integer,evidence_hash text,reported_value text,reported_unit text,checked_on date,official_cm integer,
 CHECK(CASE WHEN source_kind='official_profile' THEN
  num_nonnulls(official_season,evidence_hash,reported_value,reported_unit,checked_on,official_cm)=6 AND evidence_hash ~ '^[a-f0-9]{64}$' AND official_cm=height_cm
 AND num_nonnulls(evidence_game_id,evidence_bundle_hash,evidence_extraction_version,evidence_sequence,dataset_hash,endpoint,source_path,raw_height,observed_cm)=0
 ELSE num_nonnulls(evidence_game_id,evidence_bundle_hash,evidence_extraction_version,evidence_sequence,dataset_hash,endpoint,source_path,observed_cm)=8
 AND evidence_extraction_version>0 AND evidence_sequence>=0 AND observed_cm=height_cm AND evidence_bundle_hash ~ '^[a-f0-9]{64}$' AND dataset_hash ~ '^[a-f0-9]{64}$'
 AND num_nonnulls(official_season,evidence_hash,reported_value,reported_unit,checked_on,official_cm)=0 END)`,
  hand_source:
    base +
    `pitcher_id text COLLATE "C",pitcher_hand text NOT NULL CHECK(pitcher_hand IN ('L','R')),reported_hand text NOT NULL,checked_on date NOT NULL,evidence_hash text NOT NULL CHECK(evidence_hash ~ '^[a-f0-9]{64}$')`,
  tracking_origin:
    base +
    `tracking_sequence integer CHECK(tracking_sequence>=0),tracking_id text COLLATE "C" NOT NULL,source_endpoint text NOT NULL CHECK(source_endpoint<>''),source_block_index integer NOT NULL CHECK(source_block_index>=0),source_row_index integer NOT NULL CHECK(source_row_index>=0),resolution_kind text NOT NULL,pitch_event_id text,canonical_tracking_id text,exclusion_reason text,exclusion_note text`,
  source_issue:
    base +
    `issue_index integer CHECK(issue_index>=0),code text NOT NULL CHECK(code<>''),category text NOT NULL,severity text NOT NULL CHECK(severity='warning'),message text NOT NULL,event_id text,event_sequence integer,record_identity text,source_event_id text,source_endpoint text,source_block_index integer,source_event_index integer,
 CHECK(num_nonnulls(source_endpoint,source_block_index,source_event_index) IN (0,3) AND source_block_index>=0 AND source_event_index>=0)`,
  issue_detail:
    base +
    `issue_index integer,detail_index integer CHECK(detail_index>=0),field text NOT NULL,expected_type text NOT NULL,expected_text text,expected_number double precision,expected_boolean boolean,actual_type text NOT NULL,actual_text text,actual_number double precision,actual_boolean boolean`,
};
export async function stageAudit(pool: Pool | PoolClient, dir: string) {
  const raw = readFileSync(join(dir, "manifest.json"), "utf8");
  const m = wire.parse(JSON.parse(raw));
  const { release_id, acquired_at, ...header } = m;
  check(
    acquired_at.length > 0 &&
      JSON.stringify(m) + "\n" === raw &&
      hash(JSON.stringify(header)) === release_id &&
      m.files.every((f, i) => roles.options[i] === f.role),
    "Invalid audit manifest",
  );
  const ns = "audit_" + release_id.slice(0, 40);
  const parts = await stageTyped<Role>(pool, dir, m, ns, keys, shapes);
  const units = new Map<string, Record<string, string>>();
  for (const role of roles.options)
    for (const part of parts.get(role) ?? []) {
      if (role === "origin") units.set(part.unit_id, {});
      const item = units.get(part.unit_id);
      check(item, "Unexpected evidence unit");
      item[role] = part.h;
    }
  check(units.size > 0, "Empty audit");
  const games = Array.from(units, ([unit_id, files]) => ({
    unit_id,
    detail: fingerprint([m.adapter_version, files]),
  }));
  return { m, ns, parts, input: { games } };
}
export type Audit = Awaited<ReturnType<typeof stageAudit>>;
