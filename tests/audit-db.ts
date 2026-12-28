import { testHistory } from "./history-db.ts";
import { strict as assert } from "node:assert";
import type { Pool } from "pg";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { hash, fingerprint } from "../src/analysis-profile.ts";
import { importAudit } from "../src/audit-publish.ts";

export async function testAudit(
  pool: Pool,
  dir: string,
  d: string,
  prior: string,
) {
  const run = {
    source_document_hash: hash("doc"),
    source_projection_hash: hash("proj"),
    source_bundle_hash: hash("bundle"),
    projection_version: 4,
    issue_count: 1,
    warning_count: 1,
    blocking_count: 0,
  };
  const player = {
    player_id: "001",
    registered_stance: "S",
    throwing_hand: null,
    height_cm: 180,
    stance_basis: "declared",
    hand_basis: "not_observed",
  };
  const pitcher = {
    player_id: "002",
    registered_stance: null,
    throwing_hand: "R",
    height_cm: null,
    stance_basis: "not_observed",
    hand_basis: "official",
  };
  const height = {
    player_id: "001",
    height_cm: 180,
    source_kind: "same_game",
    extraction_version: 2,
    evidence_game_id: "g",
    evidence_bundle_hash: hash("bundle"),
    evidence_extraction_version: 2,
    evidence_sequence: 0,
    dataset_hash: hash("height"),
    endpoint: "box",
    source_path: "row",
    raw_height: "180",
    observed_cm: 180,
    official_season: null,
    evidence_hash: null,
    reported_value: null,
    reported_unit: null,
    checked_on: null,
    official_cm: null,
  };
  const tracking = {
    tracking_sequence: 0,
    tracking_id: "t",
    source_endpoint: "demo",
    source_block_index: 2,
    source_row_index: 7,
    resolution_kind: "linked",
    pitch_event_id: "e2",
    canonical_tracking_id: null,
    exclusion_reason: null,
    exclusion_note: null,
  };
  const issue = {
    issue_index: 0,
    code: "sample.warning",
    category: "source",
    severity: "warning",
    message: "Test",
    event_id: "e2",
    event_sequence: 2,
    record_identity: null,
    source_event_id: null,
    source_endpoint: null,
    source_block_index: null,
    source_event_index: null,
  };
  const rows = {
    origin: [run],
    player_decision: [player, pitcher],
    profile_observation: [
      {
        observation_sequence: 0,
        player_id: "001",
        batting_side: "S",
        raw_value: "switch",
        endpoint: "box",
        source_path: "row",
        dataset_hash: hash("profiles"),
        declared_hand: null,
      },
    ],
    height_choice: [height],
    hand_source: [
      {
        pitcher_id: "002",
        pitcher_hand: "R",
        reported_hand: "right",
        checked_on: "2025-03-01",
        evidence_hash: hash("hand"),
      },
    ],
    tracking_origin: [
      tracking,
      {
        ...tracking,
        tracking_sequence: 1,
        tracking_id: "x",
        source_row_index: 8,
        resolution_kind: "excluded",
        pitch_event_id: null,
        exclusion_reason: "bad",
      },
    ],
    source_issue: [issue],
    issue_detail: [
      {
        issue_index: 0,
        detail_index: 0,
        field: "order",
        expected_type: "number",
        expected_text: null,
        expected_number: 3,
        expected_boolean: null,
        actual_type: "number",
        actual_text: null,
        actual_number: 7,
        actual_boolean: null,
      },
    ],
  };
  function write() {
    const files = Object.entries(rows).map(([role, values]) => {
      const text = values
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
      writeFileSync(join(dir, role + ".jsonl"), text);
      return { role, row_count: values.length, content_hash: hash(text) };
    });
    const header = {
      contract_version: "analysis_v1",
      profile: "game-audit/1",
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
        acquired_at: new Date().toISOString(),
      }) + "\n",
    );
  }
  const submit = () => importAudit(pool, dir, prior);
  rows.player_decision.pop();
  write();
  await assert.rejects(submit(), /Roster coverage/);
  rows.player_decision.push(pitcher);
  height.source_kind = "same_season";
  write();
  await assert.rejects(submit(), /Height source/);
  height.source_kind = "same_game";
  pitcher.hand_basis = "declared";
  write();
  await assert.rejects(submit(), /Profile selection/);
  pitcher.hand_basis = "official";
  tracking.pitch_event_id = "e3";
  write();
  await assert.rejects(submit(), /Tracking evidence/);
  tracking.pitch_event_id = "e2";
  const detail = rows.issue_detail.at(0);
  assert.ok(detail);
  detail.actual_type = "string";
  write();
  await assert.rejects(submit(), /detail value/);
  detail.actual_type = "number";
  issue.event_sequence = 3;
  write();
  await assert.rejects(submit(), /Warning event/);
  issue.event_sequence = 2;
  assert.equal(
    (
      await pool.query(
        "SELECT snapshot_id FROM current_snapshot WHERE dataset_id=$1",
        [d],
      )
    ).rows[0].snapshot_id,
    prior,
  );
  write();
  const result = await submit();
  assert.equal(result.new_revisions, 1);
  assert.equal((await submit()).known, true);
  assert.equal(
    (await importAudit(pool, dir, prior, true)).snapshot_id,
    result.snapshot_id,
  );
  const key = [d, result.snapshot_id];
  const rev = (
    await pool.query(
      "SELECT revision FROM snapshot_member WHERE dataset_id=$1 AND snapshot_id=$2",
      key,
    )
  ).rows[0].revision;
  assert.deepEqual(
    (
      await pool.query(
        "SELECT status,severity,reason_code FROM validation WHERE dataset_id=$1 AND revision=$2 AND check_id='source-issue/0'",
        [d, rev],
      )
    ).rows,
    [{ status: "fail", severity: "warning", reason_code: "sample.warning" }],
  );
  assert.deepEqual(
    (
      await pool.query(
        "SELECT source_row_index,pitch_event_id,exclusion_reason FROM tracking_origin WHERE dataset_id=$1 AND revision=$2 ORDER BY tracking_sequence",
        [d, rev],
      )
    ).rows,
    [
      { source_row_index: 7, pitch_event_id: "e2", exclusion_reason: null },
      { source_row_index: 8, pitch_event_id: null, exclusion_reason: "bad" },
    ],
  );
  assert.deepEqual(
    (
      await pool.query(
        "SELECT field_name,value_kind,reason_code FROM field_evidence WHERE dataset_id=$1 AND row_hash=$2 AND field_name='throwing_hand'",
        [
          d,
          fingerprint([
            "player_context",
            d,
            result.snapshot_id,
            "g",
            String(rev),
            "002",
          ]),
        ],
      )
    ).rows,
    [
      {
        field_name: "throwing_hand",
        value_kind: "official",
        reason_code: "official",
      },
    ],
  );
  assert.equal(
    (await pool.query("SELECT 1 FROM field_evidence WHERE dataset_id=$1", [d]))
      .rowCount,
    9,
  );
  assert.equal(
    (
      await pool.query(
        "SELECT 1 FROM player_context WHERE dataset_id=$1 AND snapshot_id=$2 AND birth_year=1995",
        key,
      )
    ).rowCount,
    2,
  );
  assert.equal(
    (
      await pool.query(
        "SELECT 1 FROM validation JOIN snapshot_member USING(dataset_id,unit_id,revision) WHERE dataset_id=$1 AND snapshot_id=$2 AND check_id='source-run'",
        [d, prior],
      )
    ).rowCount,
    0,
  );
  await assert.rejects(
    pool.query(
      "UPDATE audit_store.player_decision SET height_cm=1 WHERE dataset_id=$1",
      [d],
    ),
    /sealed relation/,
  );
  await testHistory(pool, dir, d, result.snapshot_id);
}
