import { testArchive } from "./archive-db.ts";
import { strict as assert } from "node:assert";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Pool } from "pg";
import { hash } from "../src/analysis-profile.ts";
import { importOriginal } from "../src/original-publish.ts";

export async function testOriginal(
  pool: Pool,
  dir: string,
  d: string,
  prior: string,
) {
  const source_bundle_hash = hash("bundle"),
    source_revision = 7;
  const data = {
    origin: [
      {
        source_document_hash: hash("doc"),
        source_projection_hash: hash("proj"),
        bundle_count: 2,
      },
    ],
    original_scope: [
      {
        source_revision,
        document_hash: hash("doc"),
        projection_hash: hash("proj"),
        source_bundle_hash,
        batter_count: 1,
        pitcher_count: 1,
        detail_count: 0,
      },
    ],
    official_batter_line: [
      {
        source_revision,
        record_index: 0,
        player_id: "001",
        side: "away",
        plate_appearances: null,
        at_bats: 1,
        runs: 0,
        hits: 0,
        doubles: null,
        triples: null,
        home_runs: 0,
        runs_batted_in: 0,
        walks: 0,
        intentional_walks: null,
        hit_by_pitch: null,
        strikeouts: 1,
        sacrifice_bunts: null,
        sacrifice_flies: null,
      },
    ],
    official_pitcher_line: [
      {
        source_revision,
        record_index: 0,
        player_id: "002",
        side: "home",
        batters_faced: 1,
        outs_recorded: 1,
        hits: 0,
        runs: 0,
        earned_runs: 0,
        walks: 0,
        intentional_walks: null,
        hit_by_pitch: 0,
        strikeouts: 1,
        pitches: 3,
        strikes: null,
      },
    ],
    relay_detail: [
      {
        source_revision,
        event_seq: 1,
        event_id: "e1",
        kind: "review",
        inning: 1,
        half: "top",
        administrative_code: null,
        review_decision: null,
        reviewed_event_id: null,
        observed_balls: 0,
        observed_strikes: 0,
        observed_outs: 0,
        observed_base1: null,
        observed_base2: null,
        observed_base3: null,
        observed_away_score: 0,
        observed_home_score: 0,
      },
    ],
    height_bundle: [1, 2].map((extraction_version) => ({
      source_bundle_hash,
      extraction_version,
      season: 2025,
      dataset_hash: hash("height"),
      observation_count: 1,
    })),
    height_observation: [1, 2].map((extraction_version) => ({
      source_bundle_hash,
      extraction_version,
      observation_sequence: 0,
      player_id: "001",
      height_cm: extraction_version === 1 ? null : 180,
      raw_height: extraction_version === 1 ? "  ?  " : "180",
      endpoint: "box",
      source_path: "row",
    })),
  };
  function bundle() {
    const files = Object.entries(data).map(([role, rows]) => {
      const body = rows
        .map(
          (row) =>
            JSON.stringify({
              dataset_id: d,
              unit_id: "g",
              revision: 7,
              ...row,
            }) + "\n",
        )
        .join("");
      writeFileSync(join(dir, role + ".jsonl"), body);
      return { role, row_count: rows.length, content_hash: hash(body) };
    });
    const m = {
      contract_version: "analysis_v1",
      profile: "game-original/1",
      dataset_id: d,
      provider_version: "demo",
      adapter_version: "demo",
      publication_policy: "local-only",
      files,
    };
    writeFileSync(
      join(dir, "manifest.json"),
      JSON.stringify({
        ...m,
        release_id: hash(JSON.stringify(m)),
        acquired_at: "2001-01-01T00:00:00.000Z",
      }) + "\n",
    );
  }
  const [scope] = data.original_scope,
    [batter] = data.official_batter_line,
    [, chosen] = data.height_observation;
  assert.ok(scope && batter && chosen);
  scope.detail_count = 1;
  bundle();
  await assert.rejects(
    importOriginal(pool, dir, prior),
    /Relay detail mismatch/,
  );
  data.relay_detail = [];
  scope.detail_count = 0;
  batter.side = "home";
  bundle();
  await assert.rejects(importOriginal(pool, dir, prior), /outside roster/);
  batter.side = "away";
  chosen.raw_height = "180.0";
  bundle();
  await assert.rejects(importOriginal(pool, dir, prior), /Height evidence/);
  chosen.raw_height = "180";
  bundle();
  const r = await importOriginal(pool, dir, prior);
  assert.equal(r.new_revisions, 0);
  assert.equal(
    (await importOriginal(pool, dir, prior, true)).snapshot_id,
    r.snapshot_id,
  );
  const ids = [d, r.snapshot_id];
  assert.deepEqual(
    (
      await pool.query(
        "SELECT b.plate_appearances,b.runs,p.earned_runs,p.strikes FROM official_batter_line b JOIN official_pitcher_line p USING(dataset_id,snapshot_id,unit_id,source_revision) WHERE dataset_id=$1 AND snapshot_id=$2 AND b.is_current",
        ids,
      )
    ).rows,
    [{ plate_appearances: null, runs: 0, earned_runs: 0, strikes: null }],
  );
  assert.deepEqual(
    (
      await pool.query(
        "SELECT height_cm,raw_height FROM height_observation WHERE dataset_id=$1 AND snapshot_id=$2 ORDER BY extraction_version",
        ids,
      )
    ).rows,
    [
      { height_cm: null, raw_height: "  ?  " },
      { height_cm: 180, raw_height: "180" },
    ],
  );
  assert.equal(
    (
      await pool.query(
        "SELECT 1 FROM replay_event WHERE dataset_id=$1 AND snapshot_id=$2 AND facts_snapshot_id=$2",
        ids,
      )
    ).rowCount,
    4,
  );
  assert.equal(
    (
      await pool.query(
        "SELECT 1 FROM official_batter_line WHERE dataset_id=$1 AND snapshot_id=$2",
        [d, prior],
      )
    ).rowCount,
    0,
  );
  await assert.rejects(
    pool.query("UPDATE original_store.height_observation SET height_cm=170"),
    /sealed relation/,
  );
  await testArchive(pool, dir, d, r.snapshot_id);
}
