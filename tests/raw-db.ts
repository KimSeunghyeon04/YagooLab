import { strict as assert } from "node:assert";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Pool } from "pg";
import { hash } from "../src/analysis-profile.ts";
import { installIncrement } from "../src/increment.ts";
import { transaction } from "../src/store.ts";
import { importRaw } from "../src/raw-publish.ts";
import { keys } from "../src/raw-stage.ts";

export async function testRaw(
  pool: Pool,
  dir: string,
  d: string,
  prior: string,
) {
  const game = { unit_id: "g", source_revision: 7 };
  const source_bundle_hash = hash("bundle");
  const page = hash("page"),
    dataset_hash = hash("old");
  const result = {
    ...game,
    event_seq: 3,
    event_id: "e3",
    plate_result: "single",
    batter_id: "001",
    pitcher_id: "002",
    credited_rbi: 0,
    outs_recorded: null,
    batter_destination: 2,
    batted_ball_type: null,
    is_bunt: false,
  };
  const entry = {
    dataset_hash,
    source_game_id: "early",
    game_date: "2025-03-01",
    competition: "regular",
    page_hash: page,
    unit_id: null,
  };
  const hand = {
    unit_id: "g",
    source_bundle_hash,
    pitcher_id: "002",
    pitcher_name: "Pitcher",
    pitcher_hand: "R",
    reported_hand: "right",
    source_url: "https://example.org/hand",
    checked_on: "2025-03-01",
    evidence_hash: hash("hand"),
  };
  const data: Partial<Record<keyof typeof keys, object[]>> = {
    origin: [
      {
        ...game,
        document_hash: hash("doc"),
        projection_hash: hash("proj"),
        source_bundle_hash,
        is_current: true,
      },
    ],
    relay_observation: [
      "substitution",
      "batter_start",
      "pitch",
      "plate_result",
    ].map((kind, event_seq) => ({
      ...game,
      event_seq,
      event_id: "e" + event_seq,
      kind,
      inning: 1,
      half: "top",
      observed_balls: event_seq === 2 ? 0 : null,
      observed_strikes: null,
      observed_outs: null,
      observed_base1: null,
      observed_base2: null,
      observed_base3: null,
      observed_away_score: null,
      observed_home_score: null,
    })),
    relay_batter_start: [
      {
        ...game,
        event_seq: 1,
        event_id: "e1",
        batter_id: "001",
        pitcher_id: "002",
      },
    ],
    relay_plate_result: [result],
    name_observation: [
      {
        identity_key: "source:001",
        entity_kind: "player",
        observed_on: "2025-03-01",
        display_name: "Earlier",
        source_ref: "g",
      },
    ],
    catalog_entity: ["A", "H", "person:1"].map((catalog_id) => ({
      catalog_id,
      entity_kind: catalog_id === "person:1" ? "player" : "team",
      provisional: false,
      merged_into: null,
    })),
    catalog_identity: ["A", "H", "source:001", "source:002"].map(
      (identity_key) => ({
        identity_key,
        entity_kind: identity_key.length === 1 ? "team" : "player",
        provider: "demo",
        external_id: identity_key.split(":").pop(),
        catalog_id: identity_key.length === 1 ? identity_key : "person:1",
        resolution_kind: identity_key.length === 1 ? null : "reviewed",
      }),
    ),
    schedule_edition: [
      {
        dataset_hash,
        season: 2025,
        parser_version: 1,
        sealed: true,
        is_current: false,
        regular_model_dataset_hash: null,
      },
    ],
    schedule_page: [
      {
        dataset_hash,
        month: 3,
        competition: "regular",
        day_of_month: 0,
        source_url: "https://example.org/schedule",
        content_hash: page,
        artifact_key: "file",
        collected_at: "2025-03-01T00:00:00Z",
      },
    ],
    schedule_entry: [entry],
    schedule_link: [
      { dataset_hash, source_game_id: "early", matched_source_game_id: "g" },
    ],
    official_hand_source: [hand],
    batting_profile_bundle: [
      {
        unit_id: "g",
        source_bundle_hash,
        season: 2025,
        dataset_hash: hash("profiles"),
        observation_count: 1,
        sealed: true,
      },
    ],
    height_selection_source: [
      {
        unit_id: "g",
        source_bundle_hash,
        player_id: "001",
        extraction_version: 2,
        season: 2025,
        height_cm: 180,
        source_kind: "same_game",
        evidence_game_id: "g",
        evidence_bundle_hash: source_bundle_hash,
        evidence_extraction_version: 2,
        evidence_sequence: 0,
        official_season: null,
        official_player_id: null,
      },
    ],
  };
  function write() {
    const rows: Record<string, object[]> = data;
    const files = Object.keys(keys).map((role) => {
      const values = rows[role] ?? [];
      const text = values
        .map((x) => JSON.stringify({ dataset_id: d, ...x }) + "\n")
        .join("");
      writeFileSync(join(dir, role + ".jsonl"), text);
      return { role, row_count: values.length, content_hash: hash(text) };
    });
    const header = {
      contract_version: "analysis_v1",
      profile: "game-raw/1",
      dataset_id: d,
      provider_version: "1",
      adapter_version: "1",
      publication_policy: "local-only",
      files,
    };
    writeFileSync(
      join(dir, "manifest.json"),
      JSON.stringify({
        ...header,
        release_id: hash(JSON.stringify(header)),
        acquired_at: "2026-01-01T00:00:00.000Z",
      }) + "\n",
    );
  }
  result.event_id = "wrong";
  write();
  await assert.rejects(importRaw(pool, dir, prior), /Raw event mismatch/);
  result.event_id = "e3";
  entry.page_hash = hash("missing");
  write();
  await assert.rejects(importRaw(pool, dir, prior), /Schedule edition/);
  entry.page_hash = page;
  hand.pitcher_hand = "L";
  write();
  await assert.rejects(importRaw(pool, dir, prior), /Official hand mismatch/);
  hand.pitcher_hand = "R";
  write();
  const r = await importRaw(pool, dir, prior);
  assert.equal(
    (await importRaw(pool, dir, prior, true)).snapshot_id,
    r.snapshot_id,
  );
  assert.equal((await importRaw(pool, dir, prior)).known, true);
  // Upgrade an already published database. Verify that a full snapshot
  // still selects its original game rows and the migration is idempotent.
  await transaction(pool, async (c) => {
    await installIncrement(c);
    await installIncrement(c);
    const links = await c.query(
      "SELECT unit_id,source_revision FROM game_history WHERE dataset_id=$1 AND snapshot_id=$2 AND is_current",
      [d, r.snapshot_id],
    );
    assert.deepEqual(links.rows, [{ unit_id: "g", source_revision: 7 }]);
    assert.equal(
      (
        await c.query(
          "SELECT * FROM increment_store.batches WHERE dataset_id=$1 AND snapshot_id=$2",
          [d, r.snapshot_id],
        )
      ).rowCount,
      1,
    );
  });
  assert.deepEqual(
    (
      await pool.query(
        `SELECT o.event_seq,o.observed_balls,p.batter_destination
 FROM relay_observed_state o LEFT JOIN relay_plate_result p USING(dataset_id,snapshot_id,unit_id,source_revision,event_seq)
 WHERE o.dataset_id=$1 AND o.snapshot_id IN ($2,$3) AND o.event_seq>=2 ORDER BY 1`,
        [d, prior, r.snapshot_id],
      )
    ).rows,
    [
      { event_seq: 2, observed_balls: 0, batter_destination: null },
      { event_seq: 3, observed_balls: null, batter_destination: 2 },
    ],
  );
  assert.deepEqual(
    (
      await pool.query(
        "SELECT source_game_id,matched_source_game_id,is_current FROM schedule_link JOIN schedule_edition USING(dataset_id,snapshot_id,dataset_hash) WHERE dataset_id=$1 AND snapshot_id=$2",
        [d, r.snapshot_id],
      )
    ).rows,
    [
      {
        source_game_id: "early",
        matched_source_game_id: "g",
        is_current: false,
      },
    ],
  );
  await assert.rejects(
    pool.query("UPDATE raw_store.relay_observation SET observed_balls=0"),
    /sealed relation/,
  );
}
