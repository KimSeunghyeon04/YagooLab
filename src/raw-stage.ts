import { join } from "node:path";
import { readFileSync } from "node:fs";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { hash } from "./analysis-profile.ts";
import { check } from "./facts.ts";
import { stageTyped } from "./detail-stage.ts";
import { digest, id } from "./supplement.ts";

export const keys = {
  origin: "unit_id,source_revision",
  relay_observation: "unit_id,source_revision,event_seq",
  relay_batter_start: "unit_id,source_revision,event_seq",
  relay_plate_result: "unit_id,source_revision,event_seq",
  relay_runner_advance: "unit_id,source_revision,event_seq",
  name_observation:
    "identity_key,entity_kind,observed_on,display_name,source_ref",
  catalog_entity: "catalog_id,entity_kind",
  catalog_identity: "identity_key,entity_kind",
  catalog_competition: "competition_id",
  catalog_season: "competition_id,season",
  catalog_team_season: "competition_id,season,team_id",
  catalog_venue: "venue_id",
  tracking_profile_source: "profile_id",
  schedule_edition: "dataset_hash",
  schedule_page: "dataset_hash,month,competition,day_of_month",
  schedule_entry: "dataset_hash,source_game_id",
  schedule_link: "dataset_hash,source_game_id",
  official_height_source: "player_id,season",
  official_hand_source: "unit_id,source_bundle_hash,pitcher_id",
  batting_profile_bundle: "unit_id,source_bundle_hash",
  height_selection_source: "unit_id,source_bundle_hash,player_id",
};
type Role = keyof typeof keys;
const roles = z.enum([
  "origin",
  "relay_observation",
  "relay_batter_start",
  "relay_plate_result",
  "relay_runner_advance",
  "name_observation",
  "catalog_entity",
  "catalog_identity",
  "catalog_competition",
  "catalog_season",
  "catalog_team_season",
  "catalog_venue",
  "tracking_profile_source",
  "schedule_edition",
  "schedule_page",
  "schedule_entry",
  "schedule_link",
  "official_height_source",
  "official_hand_source",
  "batting_profile_bundle",
  "height_selection_source",
]);
const wire = z.strictObject({
  contract_version: z.literal("analysis_v1"),
  profile: z.literal("game-raw/1"),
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

const text = 'text COLLATE "C"';
const digestColumn = (name: string) =>
  text + " CHECK(" + name + " ~ '^[a-f0-9]{64}$')";
const base = 'dataset_id text COLLATE "C" NOT NULL,';
const shapes: Record<Role, string> = {
  origin:
    base +
    `unit_id ${text} NOT NULL,
 source_revision integer NOT NULL,
 document_hash ${digestColumn("document_hash")} NOT NULL,
 projection_hash ${digestColumn("projection_hash")} NOT NULL,
 source_bundle_hash ${digestColumn("source_bundle_hash")} NOT NULL,
 is_current boolean NOT NULL,CHECK(source_revision>0)`,
  relay_observation:
    base +
    `unit_id ${text} NOT NULL,
 source_revision integer NOT NULL,
 event_seq integer NOT NULL,
 event_id ${text} NOT NULL,
 kind ${text} NOT NULL,
 inning integer NOT NULL,
 half ${text} NOT NULL,
 observed_balls integer,
 observed_strikes integer,
 observed_outs integer,
 observed_base1 ${text},
 observed_base2 ${text},
 observed_base3 ${text},
 observed_away_score integer,
 observed_home_score integer,CHECK(source_revision>0 AND event_seq>=0 AND inning>0 AND half IN ('top','bottom') AND kind IN ('batter_start','half_inning_start','pitch','plate_result','runner_advance','substitution'))`,
  relay_batter_start:
    base +
    `unit_id ${text} NOT NULL,
 source_revision integer NOT NULL,
 event_seq integer NOT NULL,
 event_id ${text} NOT NULL,
 batter_id ${text} NOT NULL,
 pitcher_id ${text} NOT NULL`,
  relay_plate_result:
    base +
    `unit_id ${text} NOT NULL,
 source_revision integer NOT NULL,
 event_seq integer NOT NULL,
 event_id ${text} NOT NULL,
 plate_result ${text} NOT NULL,
 batter_id ${text} NOT NULL,
 pitcher_id ${text} NOT NULL,
 credited_rbi integer,
 outs_recorded integer,
 batter_destination integer,
 batted_ball_type ${text},
 is_bunt boolean,CHECK(batter_destination BETWEEN 1 AND 4)`,
  relay_runner_advance:
    base +
    `unit_id ${text} NOT NULL,
 source_revision integer NOT NULL,
 event_seq integer NOT NULL,
 event_id ${text} NOT NULL,
 runner_id ${text} NOT NULL,
 from_base integer NOT NULL,
 to_base integer NOT NULL,
 runner_outcome ${text} NOT NULL,
 runner_out_kind ${text},
 supersedes_third_out boolean,
 responsible_pitcher_id ${text},
 runner_context_kind ${text} NOT NULL,
 plate_result_event_id ${text},
 runner_reason ${text}`,
  name_observation:
    base +
    `identity_key ${text} NOT NULL,
 entity_kind ${text} NOT NULL,
 observed_on date NOT NULL,
 display_name ${text} NOT NULL,
 source_ref ${text} NOT NULL,CHECK(entity_kind IN ('team','player'))`,
  catalog_entity:
    base +
    `catalog_id ${text} NOT NULL,
 entity_kind ${text} NOT NULL,
 provisional boolean NOT NULL,
 merged_into ${text},CHECK(entity_kind IN ('team','player'))`,
  catalog_identity:
    base +
    `identity_key ${text} NOT NULL,
 entity_kind ${text} NOT NULL,
 provider ${text} NOT NULL,
 external_id ${text} NOT NULL,
 catalog_id ${text} NOT NULL,
 resolution_kind ${text},CHECK(entity_kind IN ('team','player'))`,
  catalog_competition:
    base +
    `competition_id ${text} NOT NULL,
 display_name ${text} NOT NULL`,
  catalog_season:
    base +
    `competition_id ${text} NOT NULL,
 season integer NOT NULL`,
  catalog_team_season:
    base +
    `competition_id ${text} NOT NULL,
 season integer NOT NULL,
 team_id ${text} NOT NULL`,
  catalog_venue:
    base +
    `venue_id ${text} NOT NULL,
 display_name ${text} NOT NULL,
 valid_from date,
 valid_to date`,
  tracking_profile_source:
    base +
    `profile_id ${text} NOT NULL,
 provider ${text} NOT NULL,
 valid_from date,
 valid_to date,
 horizontal_unit ${text} NOT NULL,
 vertical_unit ${text} NOT NULL,
 velocity_unit ${text} NOT NULL,
 acceleration_unit ${text} NOT NULL,
 plate_reference ${text} NOT NULL,
 zone_formula_version integer,
 supports_zone boolean NOT NULL`,
  schedule_edition:
    base +
    `dataset_hash ${digestColumn("dataset_hash")} NOT NULL,
 season integer NOT NULL,
 parser_version integer NOT NULL,
 sealed boolean NOT NULL,
 is_current boolean NOT NULL,
 regular_model_dataset_hash ${digestColumn("regular_model_dataset_hash")},CHECK(sealed AND (is_current OR regular_model_dataset_hash IS NULL))`,
  schedule_page:
    base +
    `dataset_hash ${digestColumn("dataset_hash")} NOT NULL,
 month integer NOT NULL,
 competition ${text} NOT NULL,
 day_of_month integer NOT NULL,
 source_url ${text} NOT NULL,
 content_hash ${digestColumn("content_hash")} NOT NULL,
 artifact_key ${text} NOT NULL,
 collected_at ${text} NOT NULL,CHECK(month BETWEEN 1 AND 12 AND day_of_month BETWEEN 0 AND 31)`,
  schedule_entry:
    base +
    `dataset_hash ${digestColumn("dataset_hash")} NOT NULL,
 source_game_id ${text} NOT NULL,
 game_date date NOT NULL,
 competition ${text} NOT NULL,
 page_hash ${digestColumn("page_hash")} NOT NULL,
 unit_id ${text}`,
  schedule_link:
    base +
    `dataset_hash ${digestColumn("dataset_hash")} NOT NULL,
 source_game_id ${text} NOT NULL,
 matched_source_game_id ${text} NOT NULL`,
  official_height_source:
    base +
    `player_id ${text} NOT NULL,
 season integer NOT NULL,
 player_name ${text} NOT NULL,
 birth_date date NOT NULL,
 height_cm integer NOT NULL,
 reported_value ${text} NOT NULL,
 reported_unit ${text} NOT NULL,
 source_url ${text} NOT NULL,
 source_player_id ${text} NOT NULL,
 checked_on date NOT NULL,
 evidence_hash ${digestColumn("evidence_hash")} NOT NULL`,
  official_hand_source:
    base +
    `unit_id ${text} NOT NULL,
 source_bundle_hash ${digestColumn("source_bundle_hash")} NOT NULL,
 pitcher_id ${text} NOT NULL,
 pitcher_name ${text} NOT NULL,
 pitcher_hand ${text} NOT NULL,
 reported_hand ${text} NOT NULL,
 source_url ${text} NOT NULL,
 checked_on date NOT NULL,
 evidence_hash ${digestColumn("evidence_hash")} NOT NULL,CHECK(pitcher_hand IN ('L','R'))`,
  batting_profile_bundle:
    base +
    `unit_id ${text} NOT NULL,
 source_bundle_hash ${digestColumn("source_bundle_hash")} NOT NULL,
 season integer NOT NULL,
 dataset_hash ${digestColumn("dataset_hash")} NOT NULL,
 observation_count integer NOT NULL,
 sealed boolean NOT NULL,CHECK(sealed AND observation_count>=0)`,
  height_selection_source:
    base +
    `unit_id ${text} NOT NULL,
 source_bundle_hash ${digestColumn("source_bundle_hash")} NOT NULL,
 player_id ${text} NOT NULL,
 extraction_version integer NOT NULL,
 season integer NOT NULL,
 height_cm integer NOT NULL,
 source_kind ${text} NOT NULL,
 evidence_game_id ${text},
 evidence_bundle_hash ${digestColumn("evidence_bundle_hash")},
 evidence_extraction_version integer,
 evidence_sequence integer,
 official_season integer,
 official_player_id ${text}`,
};
export async function stageRaw(pool: Pool | PoolClient, dir: string) {
  const raw = readFileSync(join(dir, "manifest.json"), "utf8");
  const m = wire.parse(JSON.parse(raw));
  const { release_id, acquired_at, ...header } = m;
  check(
    acquired_at.length > 0 &&
      JSON.stringify(m) + "\n" === raw &&
      hash(JSON.stringify(header)) === release_id &&
      m.files.every((f, i) => roles.options[i] === f.role),
    "Invalid raw manifest",
  );
  const ns = "raw_" + release_id.slice(0, 40);

  const parts = await stageTyped<Role>(pool, dir, m, ns, keys, shapes);
  const games = parts.get("origin") ?? [];
  check(games.length, "Empty raws");

  return { m, ns, parts, input: { games } };
}
export type Raw = Awaited<ReturnType<typeof stageRaw>>;
