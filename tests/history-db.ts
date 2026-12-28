import { testOriginal } from "./original-db.ts";
import { strict as assert } from "node:assert";
import type { Pool } from "pg";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { hash } from "../src/analysis-profile.ts";
import { importHistory } from "../src/history-publish.ts";

export async function testHistory(
  pool: Pool,
  dir: string,
  d: string,
  prior: string,
) {
  const key = { dataset_id: d, unit_id: "g", revision: 7 };
  const corrections = {
    correction_edition: [
      {
        season: 2001,
        revision: 1,
        source_bundle_hash: hash("edition"),
        source_page_count: 1,
        notice_count: 1,
        sealed_at: "2001-01-01T00:00:00Z",
        is_current: true,
      },
    ],
    correction_notice: [
      {
        season: 2001,
        revision: 1,
        notice_sequence: 1,
        notice_id: "n1",
        notice_hash: hash("notice"),
        source_page_sequence: 1,
        source_row_index: 0,
        series_id: 1,
        series_name: "demo",
        record_number: 1,
        game_date: "2001-01-01",
        weekday_text: "Mon",
        away_team_name: "A",
        home_team_name: "B",
        doubleheader_number: null,
        venue_name: "park",
        inning: 1,
        half: "top",
        batting_order: 1,
        decision_before: "single",
        decision_after: "error",
        before_record_text: "1B",
        after_record_text: "E",
        content_text: "review",
        correction_date_text: "2001-01-01",
      },
    ],
    correction_participant: [],
    correction_stat: [],
    correction_assessment: [
      {
        notice_id: "n1",
        season: 2001,
        source_revision: 1,
        notice_sequence: 1,
        case_version: 2,
        status: "resolved",
        game_id: "g",
        game_revision: 7,
        document_hash: hash("doc"),
        event_id: "e3",
        batter_player_id: null,
        pitcher_player_id: null,
        reason_code: "review",
        reason_message: "done",
        proposal_hash: null,
        approved_document_hash: hash("other"),
        applied_revision: 7,
        assessed_at: "2001-01-01T00:02:00Z",
        publication: 1,
        active: true,
        legacy_publication_started_at: null,
        decision_sequence: 1,
        checked_decision_sequence: null,
        checked_matchup_generation: null,
        effective_status: "resolved",
        assessment_current: true,
      },
    ],
    correction_candidate: [
      {
        notice_id: "n1",
        case_version: 1,
        candidate_id: "a",
        candidate_order: 1,
        game_id: "g",
        game_revision: 7,
        document_hash: hash("doc"),
        event_id: "e3",
        batter_player_id: null,
        pitcher_player_id: null,
        label: "test",
        confidence_reason: "manual",
      },
    ],
    correction_action: [
      {
        notice_id: "n1",
        action_sequence: 1,
        case_version: 1,
        action_kind: "resolved",
        candidate_id: null,
        reason: null,
        proposal_hash: null,
        document_hash: hash("doc"),
        applied_revision: 7,
        created_at: "2001-01-01T00:01:00Z",
        notice_publication: null,
        target_decision_sequence: null,
        target_game_id: null,
        target_game_revision: null,
        target_document_hash: null,
        target_event_id: null,
        verified_matchup_generation: null,
        applied_game_id: "g",
      },
    ],
    correction_target: [],
    correction_unverified: [],
  };

  const raw = "  A\r\n가  ";
  function bundle(order: number, parent: number | null, applied = 7) {
    const correctionText =
      JSON.stringify({
        ...corrections,
        correction_action: corrections.correction_action.map((a) => ({
          ...a,
          applied_revision: applied,
        })),
      }) + "\n";
    writeFileSync(join(dir, "corrections.json"), correctionText);
    const data = {
      origin: [
        {
          source_document_hash: hash("doc"),
          source_projection_hash: hash("proj"),
        },
      ],
      game_version: [
        {
          source_revision: 7,
          parent_revision: parent,
          base_document_hash: parent ? hash("earlier") : null,
          document_hash: hash("doc"),
          projection_hash: hash("proj"),
          source_bundle_hash: hash("bundle"),
          provider: "sample",
          source_game_id: "g",
          schema_version: "1",
          projection_version: 4,
          collected_at_text: "sample",
          created_at: "2001-01-01T00:00:00Z",
          sealed_at: "2001-01-01T00:00:01Z",
          relay_count: 4,
        },
      ],
      relay_source: [
        "substitution",
        "batter_start",
        "pitch",
        "plate_result",
      ].map((kind, i) => ({
        source_revision: 7,
        event_seq: i,
        event_id: "e" + i,
        kind,
        play_seq: i,
        relay_order: i === 1 ? order : 0,
        identity_kind: "manual",
        source_event_id: null,
        source_endpoint: null,
        source_block_index: null,
        source_event_index: null,
        relay_text: i === 1 ? raw : String(i),
      })),
    };
    const files = Object.entries(data).map(([role, values]) => {
      const body = values
        .map((x) => JSON.stringify({ ...key, ...x }) + "\n")
        .join("");
      writeFileSync(join(dir, role + ".jsonl"), body);
      return { role, row_count: values.length, content_hash: hash(body) };
    });
    const meta = {
      contract_version: "analysis_v1",
      profile: "game-history/1",
      dataset_id: d,
      provider_version: "demo",
      adapter_version: "demo",
      publication_policy: "local-only",
      files,
      archives: [],
      corrections_hash: hash(correctionText),
    };
    writeFileSync(
      join(dir, "manifest.json"),
      JSON.stringify({
        ...meta,
        release_id: hash(JSON.stringify(meta)),
        acquired_at: "2001-01-01T00:00:00.000Z",
      }) + "\n",
    );
  }
  bundle(0, 6);
  await assert.rejects(importHistory(pool, dir, prior), /Version chain/);
  bundle(1, null);
  await assert.rejects(importHistory(pool, dir, prior), /Relay linkage/);
  bundle(0, null, 6);
  await assert.rejects(
    importHistory(pool, dir, prior),
    /Correction game or event/,
  );
  bundle(0, null);
  const [r, second] = await Promise.all([
    importHistory(pool, dir, prior),
    importHistory(pool, dir, prior),
  ]);
  assert.equal(r.snapshot_id, second.snapshot_id);
  assert.notEqual(r.known, second.known);
  assert.deepEqual(
    (
      await pool.query(
        "SELECT applied_game_id,applied_revision FROM correction_action WHERE dataset_id=$1 AND snapshot_id=$2",
        [d, r.snapshot_id],
      )
    ).rows,
    [{ applied_game_id: "g", applied_revision: 7 }],
  );
  assert.equal(
    (await importHistory(pool, dir, prior, true)).snapshot_id,
    r.snapshot_id,
  );
  assert.deepEqual(
    (
      await pool.query(
        "SELECT source_revision,event_id,relay_text FROM replay_event WHERE dataset_id=$1 AND snapshot_id=$2 AND play_seq=1",
        [d, r.snapshot_id],
      )
    ).rows,
    [{ source_revision: 7, event_id: "e1", relay_text: raw }],
  );
  assert.equal(
    (
      await pool.query(
        "SELECT 1 FROM game_history WHERE dataset_id=$1 AND snapshot_id=$2",
        [d, prior],
      )
    ).rowCount,
    0,
  );
  await assert.rejects(
    pool.query("UPDATE history_store.relay_source SET relay_text=''"),
    /sealed relation/,
  );
  await testOriginal(pool, dir, d, r.snapshot_id);
}
