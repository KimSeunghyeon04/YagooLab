import { test } from "node:test";
import { strict as assert } from "node:assert";
import {
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { publishBundle } from "../src/bundle-publish.ts";
import { loadBase } from "../src/analysis-load.ts";
import { hash, roles, manifest } from "../src/analysis-profile.ts";

function sample() {
  const player = { side: "away", player_id: "001" };
  return {
    origin: [
      {
        source_unit_id: "g",
        source_document_hash: hash("doc"),
        source_projection_hash: hash("proj"),
        source_bundle_hash: hash("bundle"),
        competition: "regular",
        classification_hash: null,
      },
    ],
    game: [
      {
        season: 2025,
        official_date: "2025-03-01",
        status: "final",
        ...{
          completion_date: null,
          scheduled_start: null,
          actual_start: null,
          doubleheader_no: null,
          scheduled_innings: null,
          stadium_label: null,
          end_reason: null,
          normal_end: null,
          final_state_id: null,
        },
      },
    ],
    game_team: [
      { side: "away", team_id: "A", display_name: "A", final_runs: 0 },
      { side: "home", team_id: "H", display_name: "H", final_runs: 0 },
    ],
    participant: [
      {
        ...player,
        ...{
          display_name: null,
          roster_order: null,
          starter: null,
          batting_order: null,
          appeared: null,
        },
      },
      {
        side: "home",
        player_id: "002",
        ...{
          display_name: null,
          roster_order: null,
          starter: null,
          batting_order: null,
          appeared: null,
        },
      },
    ],
    roster_position: [],
    batting_line: [
      {
        ...player,
        ...{
          plate_appearances: null,
          at_bats: null,
          runs: null,
          hits: null,
          doubles: null,
          triples: null,
          home_runs: null,
          runs_batted_in: null,
          walks: null,
          intentional_walks: null,
          hit_by_pitch: null,
          strikeouts: null,
          sacrifice_bunts: null,
          sacrifice_flies: null,
        },
        at_bats: 4,
        hits: 2,
      },
    ],
    pitching_line: [
      {
        side: "home",
        player_id: "002",
        ...{
          batters_faced: null,
          outs_recorded: null,
          hits: null,
          runs: null,
          earned_runs: null,
          walks: null,
          intentional_walks: null,
          hit_by_pitch: null,
          strikeouts: null,
          pitches: null,
          strikes: null,
          home_runs_allowed: null,
        },
        outs_recorded: 9,
      },
    ],
    running_line: [],
  };
}
function bundle(
  dir: string,
  d: string,
  rows = sample(),
  revision = 7,
  omitRunning = false,
) {
  const files = roles
    .filter((r) => r !== "observed_play")
    .filter((r) => !omitRunning || r !== "running_line")
    .map((role) => {
      const data = rows[role]
        .map(
          (r) =>
            JSON.stringify({ dataset_id: d, unit_id: "g", revision, ...r }) +
            "\n",
        )
        .join("");
      writeFileSync(join(dir, role + ".jsonl"), data);
      return { role, row_count: rows[role].length, content_hash: hash(data) };
    });
  const body = {
    contract_version: "analysis_v1",
    profile: "game-base/1",
    dataset_id: d,
    league_id: "test",
    namespace: "test",
    source_kind: "test",
    provider_version: "1",
    adapter_version: "1",
    synthetic: true,
    publication_policy: "local-only",
    notice: "test",
    scope_text: "test",
    files,
  };
  writeFileSync(
    join(dir, "manifest.json"),
    JSON.stringify({
      ...body,
      release_id: hash(JSON.stringify(body)),
      acquired_at: new Date().toISOString(),
    }) + "\n",
  );
}

test("game-base profile, rollback, corrections, historical reads", async (t) => {
  const { BW_DATABASE: database, BW_PORT: port, BW_KEY: key } = process.env;
  if (!database?.match(/^bw_test_[a-z0-9_]+$/) || !port || !key)
    throw Error("Requires initialized isolated bw_test_*");
  const pool = new Pool({
    host: "127.0.0.1",
    port: Number(port),
    user: "bw_owner",
    password: readFileSync(key, "utf8").trim(),
    database,
    options: "-c search_path=pg_catalog,analysis_v1",
  });
  const dir = mkdtempSync(join(tmpdir(), "bw-")),
    d = randomUUID();
  t.after(async () => {
    await pool.end();
    rmSync(dir, { recursive: true });
  });
  const count = async () =>
    Number(
      (
        await pool.query(
          "SELECT count(*) FROM unit_revision WHERE dataset_id=$1",
          [d],
        )
      ).rows[0].count,
    );
  bundle(dir, d);
  assert.equal(manifest(dir).m.files.length, 8);
  const batch = join(dir, "batch");
  mkdirSync(join(batch, "base"), { recursive: true });
  bundle(join(batch, "base"), d);
  await assert.rejects(publishBundle(pool, batch, "empty"), /ENOENT.*flow/);
  assert.equal(await count(), 0);
  assert.equal(
    (
      await pool.query("SELECT 1 FROM current_snapshot WHERE dataset_id=$1", [
        d,
      ])
    ).rowCount,
    0,
  );
  await loadBase(pool, dir, "validate");
  assert.equal(await count(), 0);
  const first = await loadBase(pool, dir, "import");
  assert.ok(first);
  const a = first.snapshot_id;
  await assert.rejects(
    publishBundle(pool, batch, "empty"),
    /Publication changed/,
  );
  assert.equal((await loadBase(pool, dir, "import"))?.snapshot_id, a);
  assert.equal((await loadBase(pool, dir, "verify"))?.current, true);
  assert.deepEqual(
    (
      await pool.query(
        "SELECT hits,at_bats,walks FROM team_line WHERE dataset_id=$1 AND role='batting'",
        [d],
      )
    ).rows,
    [{ hits: 2, at_bats: 4, walks: null }],
  );
  assert.deepEqual(
    (
      await pool.query(
        "SELECT outs_recorded,earned_runs FROM team_line WHERE dataset_id=$1 AND role='pitching'",
        [d],
      )
    ).rows,
    [{ outs_recorded: 9, earned_runs: null }],
  );
  await assert.rejects(
    pool.query("UPDATE batting_line SET hits=1 WHERE dataset_id=$1", [d]),
    /sealed/,
  );
  await assert.rejects(
    pool.query(
      "INSERT INTO running_line(dataset_id,unit_id,revision,side,player_id,runs) VALUES ($1,'g',1,'away','001',0)",
      [d],
    ),
    /sealed/,
  );
  writeFileSync(join(dir, "running_line.jsonl"), "{}\n");
  await assert.rejects(loadBase(pool, dir, "import", a), /fields/);
  bundle(dir, d);
  const batting = join(dir, "batting_line.jsonl");
  const validLine = readFileSync(batting, "utf8");
  writeFileSync(batting, validLine.replace('"hits":2', '"hits":1'));
  await assert.rejects(loadBase(pool, dir, "import", a), /digest mismatch/);
  writeFileSync(batting, validLine.replace('"hits":2', '"hits":1,"hits":2'));
  await assert.rejects(loadBase(pool, dir, "import", a), /duplicate key/);
  const conflict = sample();
  Object.assign(conflict.batting_line[0] ?? {}, { runs: 1 });
  bundle(dir, d, conflict);
  await assert.rejects(loadBase(pool, dir, "import", a), /opponent mismatch/);
  const dup = sample();
  const home = dup.participant[1];
  assert.ok(home);
  dup.participant.push({ ...home });
  bundle(dir, d, dup);
  await assert.rejects(loadBase(pool, dir, "import", a), /PK order/);
  const invalid = sample();
  assert.ok(invalid.batting_line[0]);
  invalid.batting_line[0].hits = 5;
  bundle(dir, d, invalid);
  await assert.rejects(loadBase(pool, dir, "import", a), /check constraint/);
  const orphan = sample();
  orphan.participant.shift();
  bundle(dir, d, orphan, 8);
  await assert.rejects(loadBase(pool, dir, "import", a), /foreign key/);
  const other = randomUUID();
  bundle(dir, other, sample(), 7, true);
  await loadBase(pool, dir, "import");
  assert.deepEqual(
    (
      await pool.query(
        "SELECT availability,observed_count FROM coverage WHERE dataset_id=$1 AND domain='running_line'",
        [other],
      )
    ).rows,
    [{ availability: "unavailable", observed_count: null }],
  );
  assert.deepEqual(
    (
      await pool.query(
        "SELECT availability,observed_count FROM coverage WHERE dataset_id=$1 AND domain='running_line'",
        [d],
      )
    ).rows,
    [{ availability: "partial", observed_count: "0" }],
  );
  const reclassified = sample();
  assert.ok(reclassified.origin[0]);
  reclassified.origin[0].competition = "other";
  bundle(dir, d, reclassified);
  const b = (await loadBase(pool, dir, "import", a))?.snapshot_id;
  assert.ok(b && b !== a);
  assert.equal(await count(), 1);
  const changed = sample();
  assert.ok(changed.batting_line[0]);
  changed.batting_line[0].hits = 1;
  bundle(dir, d, changed, 8);
  await assert.rejects(loadBase(pool, dir, "import", a), /previous snapshot/);
  const last = await loadBase(pool, dir, "import", b);
  assert.ok(last && last.current);
  assert.equal(await count(), 2);
  bundle(dir, d);
  assert.equal((await loadBase(pool, dir, "import"))?.current, false);
  assert.equal(
    (
      await pool.query(
        "SELECT snapshot_id FROM current_snapshot WHERE dataset_id=$1",
        [d],
      )
    ).rows[0].snapshot_id,
    last.snapshot_id,
  );
  assert.deepEqual(
    (
      await pool.query(
        "SELECT revision,hits FROM batting_line WHERE dataset_id=$1 ORDER BY revision",
        [d],
      )
    ).rows,
    [
      { revision: 1, hits: 2 },
      { revision: 2, hits: 1 },
    ],
  );
});
import { flowManifest, stageFlow, names } from "../src/flow-stage.ts";
import { importFlow } from "../src/flow-publish.ts";
import { validateGame } from "../src/flow-validation.ts";
function flowFixture() {
  return {
    origin: [
      {
        source_document_hash: hash("doc"),
        source_projection_hash: hash("proj"),
        final_state_id: "s4",
      },
    ],
    game_state: [
      {
        state_id: "s0",
        inning: 1,
        half: "top",
        half_active: true,
        balls: 0,
        strikes: 0,
        outs: 0,
        base_mask: 0,
        away_score: 0,
        home_score: 0,
        batter_id: null,
        pitcher_id: null,
        active_away_pitcher_id: null,
        active_home_pitcher_id: null,
        active_pa_id: null,
        pa_start_batter_id: null,
        pa_start_pitcher_id: null,
        walk_responsible_pitcher_id: null,
        strikeout_responsible_batter_id: null,
        pa_actual_pitches: null,
      },
      {
        state_id: "s1",
        inning: 1,
        half: "top",
        half_active: true,
        balls: 0,
        strikes: 0,
        outs: 0,
        base_mask: 0,
        away_score: 0,
        home_score: 0,
        batter_id: null,
        pitcher_id: null,
        active_away_pitcher_id: null,
        active_home_pitcher_id: null,
        active_pa_id: null,
        pa_start_batter_id: null,
        pa_start_pitcher_id: null,
        walk_responsible_pitcher_id: null,
        strikeout_responsible_batter_id: null,
        pa_actual_pitches: null,
      },
      {
        state_id: "s2",
        inning: 1,
        half: "top",
        half_active: true,
        balls: 0,
        strikes: 0,
        outs: 0,
        base_mask: 0,
        away_score: 0,
        home_score: 0,
        batter_id: null,
        pitcher_id: null,
        active_away_pitcher_id: null,
        active_home_pitcher_id: null,
        active_pa_id: "a",
        pa_start_batter_id: null,
        pa_start_pitcher_id: null,
        walk_responsible_pitcher_id: null,
        strikeout_responsible_batter_id: null,
        pa_actual_pitches: null,
      },
      {
        state_id: "s3",
        inning: 1,
        half: "top",
        half_active: true,
        balls: 0,
        strikes: 0,
        outs: 0,
        base_mask: 0,
        away_score: 0,
        home_score: 0,
        batter_id: null,
        pitcher_id: null,
        active_away_pitcher_id: null,
        active_home_pitcher_id: null,
        active_pa_id: "a",
        pa_start_batter_id: null,
        pa_start_pitcher_id: null,
        walk_responsible_pitcher_id: null,
        strikeout_responsible_batter_id: null,
        pa_actual_pitches: null,
      },
      {
        state_id: "s4",
        inning: 1,
        half: "top",
        half_active: true,
        balls: 0,
        strikes: 0,
        outs: 0,
        base_mask: 1,
        away_score: 0,
        home_score: 0,
        batter_id: null,
        pitcher_id: null,
        active_away_pitcher_id: null,
        active_home_pitcher_id: null,
        active_pa_id: null,
        pa_start_batter_id: null,
        pa_start_pitcher_id: null,
        walk_responsible_pitcher_id: null,
        strikeout_responsible_batter_id: null,
        pa_actual_pitches: null,
      },
    ],
    occupied_base: [
      {
        state_id: "s4",
        base_no: 1,
        runner_id: "001",
        responsible_pitcher_id: "002",
      },
    ],
    play: [
      {
        play_id: "p0",
        play_seq: 0,
        kind: "substitution",
        applied: true,
        inning: 1,
        half: "top",
        batting_side: "away",
        before_state_id: "s0",
        after_state_id: "s1",
        runs_scored: 0,
        occurred_on: null,
        occurred_at: null,
        venue_key: null,
        source_play_id: null,
      },
      {
        play_id: "p1",
        play_seq: 1,
        kind: "batter_start",
        applied: true,
        inning: 1,
        half: "top",
        batting_side: "away",
        before_state_id: "s1",
        after_state_id: "s2",
        runs_scored: 0,
        occurred_on: null,
        occurred_at: null,
        venue_key: null,
        source_play_id: null,
      },
      {
        play_id: "p2",
        play_seq: 2,
        kind: "pitch",
        applied: true,
        inning: 1,
        half: "top",
        batting_side: "away",
        before_state_id: "s2",
        after_state_id: "s3",
        runs_scored: 0,
        occurred_on: null,
        occurred_at: null,
        venue_key: null,
        source_play_id: null,
      },
      {
        play_id: "p3",
        play_seq: 3,
        kind: "plate_result",
        applied: true,
        inning: 1,
        half: "top",
        batting_side: "away",
        before_state_id: "s3",
        after_state_id: "s4",
        runs_scored: 0,
        occurred_on: null,
        occurred_at: null,
        venue_key: null,
        source_play_id: null,
      },
    ],
    play_event: [
      {
        event_id: "e0",
        event_seq: 0,
        kind: "substitution",
        play_id: "p0",
        relay_order: 0,
        source_event_id: null,
        display_text: null,
      },
      {
        event_id: "e1",
        event_seq: 1,
        kind: "batter_start",
        play_id: "p1",
        relay_order: 0,
        source_event_id: null,
        display_text: null,
      },
      {
        event_id: "e2",
        event_seq: 2,
        kind: "pitch",
        play_id: "p2",
        relay_order: 0,
        source_event_id: null,
        display_text: null,
      },
      {
        event_id: "e3",
        event_seq: 3,
        kind: "plate_result",
        play_id: "p3",
        relay_order: 0,
        source_event_id: null,
        display_text: null,
      },
    ],
    substitution: [
      {
        event_id: "e0",
        side: "home",
        role: "pitcher",
        incoming_player_id: "002",
        outgoing_player_id: null,
        batting_order: null,
        field_position: null,
      },
    ],
    plate_appearance: [
      {
        pa_id: "a",
        pa_seq: 0,
        boundary: "both",
        inning: 1,
        half: "top",
        batting_side: "away",
        start_event_id: "e1",
        end_event_id: "e3",
        start_play_id: "p1",
        end_play_id: "p3",
        start_state_id: "s1",
        start_batter_id: "001",
        start_pitcher_id: "002",
        batter_id: "001",
        pitcher_id: "002",
        result: "single",
        batted_ball_type: null,
        is_bunt: null,
        credited_rbi: null,
        completed: true,
        termination_reason: "plate_result",
        actual_pitch_count: 1,
        counts_as_pa: true,
        counts_as_ab: true,
        counts_as_bf: true,
        last_pitch_id: null,
        terminal_pitch_id: null,
      },
    ],
    pa_event: [
      {
        pa_id: "a",
        event_no: 0,
        event_id: "e1",
        pitch_event_no: null,
        actual_pitch_no: null,
      },
      {
        pa_id: "a",
        event_no: 1,
        event_id: "e2",
        pitch_event_no: 1,
        actual_pitch_no: 1,
      },
      {
        pa_id: "a",
        event_no: 2,
        event_id: "e3",
        pitch_event_no: null,
        actual_pitch_no: null,
      },
    ],
    movement: [
      {
        movement_id: "m",
        play_id: "p3",
        outcome: "safe",
        derived: true,
        move_seq: 0,
        source_event_id: null,
        event_id: "e3",
        runner_id: "001",
        from_base: 0,
        to_base: 1,
        out_kind: null,
        supersedes_third_out: null,
        responsible_pitcher_id: "002",
        context_kind: "plate_result",
        plate_result_event_id: "e3",
        reason: "plate_result",
        steal_ruling: null,
      },
    ],
  };
}
test("play chain, masks, event evidence and partial credits", () => {
  const valid = flowFixture();
  for (const rows of Object.values(valid))
    for (const row of rows)
      Object.assign(row, { unit_id: "g", dataset_id: "test", revision: 7 });
  const state = valid.game_state[4],
    a = valid.plate_appearance[0],
    m = valid.movement[0],
    p = valid.play[1];
  assert.ok(state && a && m && p);
  const x = validateGame(valid);
  assert.equal(x.totals.away.pa, 1);
  assert.equal(x.totals.home.pitches, 1);
  state.base_mask = 0;
  assert.throws(() => validateGame(valid), /Base mask/);
  state.base_mask = 1;
  p.before_state_id = "s0";
  assert.throws(() => validateGame(valid), /chain/);
  p.before_state_id = "s1";
  m.event_id = "e1";
  assert.throws(() => validateGame(valid), /Movement/);
  m.event_id = "e3";
  a.completed = false;
  assert.throws(() => validateGame(valid), /credit/);
});
test("flow publication keeps the base immutable and rejects stale or damaged transfers", async (t) => {
  const { BW_DATABASE: database, BW_PORT: port, BW_KEY: key } = process.env;
  if (!database?.match(/^bw_test_[a-z0-9_]+$/) || !port || !key)
    throw Error("Requires initialized isolated bw_test_*");
  const pool = new Pool({
    host: "127.0.0.1",
    port: Number(port),
    user: "bw_owner",
    password: readFileSync(key, "utf8").trim(),
    database,
    options: "-c search_path=pg_catalog,analysis_v1",
  });
  const dir = mkdtempSync(join(tmpdir(), "flow-")),
    d = randomUUID();
  t.after(async () => {
    await pool.end();
    rmSync(dir, { recursive: true });
  });
  const input = sample(),
    line = input.batting_line[0];
  assert.ok(line);
  line.at_bats = 1;
  line.hits = 1;
  const game = input.game[0];
  assert.ok(game);
  Object.assign(game, { scheduled_innings: 9 });
  bundle(dir, d, input);
  const initial = await loadBase(pool, dir, "import");
  assert.ok(initial);
  const prev = initial.snapshot_id;
  const rows = flowFixture();
  const files = names.map((role) => {
    const body = rows[role]
      .map(
        (r) =>
          JSON.stringify({ dataset_id: d, unit_id: "g", revision: 7, ...r }) +
          "\n",
      )
      .join("");
    writeFileSync(join(dir, role + ".jsonl"), body);
    return { role, row_count: rows[role].length, content_hash: hash(body) };
  });
  const body = {
    contract_version: "analysis_v1",
    profile: "game-flow/1",
    dataset_id: d,
    provider_version: "1",
    adapter_version: "1",
    publication_policy: "local-only",
    files,
  };
  writeFileSync(
    join(dir, "manifest.json"),
    JSON.stringify({
      ...body,
      release_id: hash(JSON.stringify(body)),
      acquired_at: new Date().toISOString(),
    }) + "\n",
  );
  await stageFlow(pool, dir, flowManifest(dir));
  await assert.rejects(importFlow(pool, dir, hash("stale")), /current base/);
  const added = await importFlow(pool, dir, prev);
  assert.equal(added.new_revisions, 1);
  assert.equal((await importFlow(pool, dir, prev, true)).new_revisions, 0);
  assert.equal(
    (await importFlow(pool, dir, prev)).snapshot_id,
    added.snapshot_id,
  );
  assert.deepEqual(
    (
      await pool.query(
        "SELECT revision,final_state_id FROM game WHERE dataset_id=$1 ORDER BY revision",
        [d],
      )
    ).rows,
    [
      { revision: 1, final_state_id: null },
      { revision: 2, final_state_id: "s4" },
    ],
  );
  assert.deepEqual(
    (
      await pool.query(
        "SELECT revision,actual_pitch_count,counts_as_pa FROM plate_appearance WHERE dataset_id=$1",
        [d],
      )
    ).rows,
    [{ revision: 2, actual_pitch_count: 1, counts_as_pa: true }],
  );
  writeFileSync(join(dir, "movement.jsonl"), "");
  await assert.rejects(importFlow(pool, dir, prev), /Invalid file/);
  assert.equal(
    (
      await pool.query(
        "SELECT snapshot_id FROM current_snapshot WHERE dataset_id=$1",
        [d],
      )
    ).rows[0].snapshot_id,
    added.snapshot_id,
  );
  await testPitches(pool, dir, d, added.snapshot_id);
});
import {
  pitchManifest,
  stagePitchBundle,
  names as pitchFiles,
} from "../src/pitch-stage.ts";
import { importPitches } from "../src/pitch-publish.ts";
function pitchFixture() {
  return {
    origin: [
      {
        source_document_hash: hash("doc"),
        source_projection_hash: hash("proj"),
        season: 2025,
      },
    ],
    pitch: [
      {
        pitch_id: "e2",
        pitch_seq: 0,
        event_id: "e2",
        play_id: "p2",
        pa_id: "a",
        pitch_event_no: 1,
        actual_pitch_no: 1,
        source_pitch_id: "src",
        source_game_id: null,
        source_pa_id: null,
        occurred_on: null,
        inning: 1,
        half: "top",
        batting_side: "away",
        batter_id: "001",
        pitcher_id: "002",
        before_state_id: "s2",
        after_state_id: "s3",
        actual: true,
        pitch_call: "in_play",
        pitch_type_raw: "fast",
        speed_kph: 140,
        ball: false,
        strike: true,
        called_strike: false,
        swing: true,
        whiff: false,
        foul: false,
        in_play: true,
        csw: false,
      },
    ],
    tracking: [
      {
        tracking_id: "t",
        profile_id: "ft",
        resolution: "linked",
        tracking_seq: 0,
        source_pitch_id: "src",
        source_pitch_ordinal: null,
        source_pa_id: null,
        canonical_tracking_id: null,
        exclusion_reason: null,
        observed_at: null,
        inning: null,
        half: null,
        pitcher_id: null,
        batter_id: null,
        observed_stance: null,
        x0: null,
        y0: null,
        z0: null,
        vx0: null,
        vy0: null,
        vz0: null,
        ax: null,
        ay: null,
        az: null,
        cross_plate_x: 0.00001,
        cross_plate_y: null,
        cross_plate_z: 2,
        source_zone_top: null,
        source_zone_bottom: null,
      },
      {
        tracking_id: "x",
        profile_id: "ft",
        resolution: "excluded",
        tracking_seq: 1,
        source_pitch_id: "src",
        source_pitch_ordinal: null,
        source_pa_id: null,
        canonical_tracking_id: null,
        exclusion_reason: "bad",
        observed_at: null,
        inning: null,
        half: null,
        pitcher_id: null,
        batter_id: null,
        observed_stance: null,
        x0: null,
        y0: null,
        z0: null,
        vx0: null,
        vy0: null,
        vz0: null,
        ax: null,
        ay: null,
        az: null,
        cross_plate_x: null,
        cross_plate_y: null,
        cross_plate_z: null,
        source_zone_top: null,
        source_zone_bottom: null,
      },
    ],
    pitch_tracking: [{ pitch_id: "e2", tracking_id: "t" }],
    pitch_context: [
      {
        pitch_id: "e2",
        pitch_type_id: "fb",
        type_map_version: "1",
        zone_id: "zone",
        resolved_stance: "L",
        pitcher_hand: "R",
      },
    ],
    strike_zone: [
      {
        zone_id: "zone",
        method: "test",
        top_ft: 3,
        bottom_ft: 1,
        half_width_ft: 0.8,
        rule_id: null,
        height_cm: 180,
      },
    ],
    player_context: [
      {
        player_id: "001",
        registered_stance: "S",
        throwing_hand: null,
        height_cm: 180,
        birth_year: null,
      },
      {
        player_id: "002",
        registered_stance: null,
        throwing_hand: "R",
        height_cm: null,
        birth_year: null,
      },
    ],
    pitch_type: [
      {
        pitch_type_id: "fb",
        display_name: "fast",
        mapping_version: "1",
        family: null,
      },
    ],
    measurement_profile: [
      {
        profile_id: "ft",
        method: "test",
        x_axis: "right",
        y_axis: "pitcher",
        z_axis: "up",
        origin: "plate",
        length_unit: "ft",
        velocity_unit: "ft/s",
        acceleration_unit: "ft/s2",
        transform_version: "1",
        plate_reference: null,
        valid_from: null,
        valid_to: null,
      },
    ],
    pa_finish: [{ pa_id: "a", last_pitch_id: "e2", terminal_pitch_id: "e2" }],
  };
}
async function testPitches(
  pool: Pool,
  dir: string,
  d: string,
  previous: string,
) {
  const data = pitchFixture();
  async function stage() {
    const files = pitchFiles.map((role) => {
      const body = data[role]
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
      return { role, row_count: data[role].length, content_hash: hash(body) };
    });
    const body = {
      contract_version: "analysis_v1",
      profile: "game-pitch/1",
      dataset_id: d,
      provider_version: "1",
      adapter_version: "1",
      publication_policy: "local-only",
      files,
    };
    writeFileSync(
      join(dir, "manifest.json"),
      JSON.stringify({
        ...body,
        release_id: hash(JSON.stringify(body)),
        acquired_at: new Date().toISOString(),
      }) + "\n",
    );
    await stagePitchBundle(pool, dir, pitchManifest(dir));
  }
  const p = data.pitch[0],
    link = data.pitch_tracking[0];
  assert.ok(p && link);
  p.after_state_id = "s4";
  await stage();
  await assert.rejects(
    importPitches(pool, dir, previous),
    /Pitch state mismatch/,
  );
  p.after_state_id = "s3";
  link.tracking_id = "x";
  await stage();
  await assert.rejects(
    importPitches(pool, dir, previous),
    /Ambiguous tracking link/,
  );
  link.tracking_id = "t";
  await stage();
  const report = await importPitches(pool, dir, previous);
  assert.equal(report.new_revisions, 1);
  assert.equal(
    (await importPitches(pool, dir, previous, true)).new_revisions,
    0,
  );
  assert.equal(
    (await importPitches(pool, dir, previous)).snapshot_id,
    report.snapshot_id,
  );
  assert.deepEqual(
    (
      await pool.query(
        "SELECT revision,last_pitch_id,terminal_pitch_id FROM plate_appearance WHERE dataset_id=$1 ORDER BY revision",
        [d],
      )
    ).rows,
    [
      { revision: 2, last_pitch_id: null, terminal_pitch_id: null },
      { revision: 3, last_pitch_id: "e2", terminal_pitch_id: "e2" },
    ],
  );
  assert.deepEqual(
    (
      await pool.query(
        "SELECT revision,tracking_id,resolution,cross_plate_x FROM tracking WHERE dataset_id=$1 ORDER BY tracking_id",
        [d],
      )
    ).rows,
    [
      {
        revision: 3,
        tracking_id: "t",
        resolution: "linked",
        cross_plate_x: 1e-5,
      },
      {
        revision: 3,
        tracking_id: "x",
        resolution: "excluded",
        cross_plate_x: null,
      },
    ],
  );
  assert.equal(
    (
      await pool.query(
        "SELECT count(*)::int n FROM pitch_tracking WHERE dataset_id=$1",
        [d],
      )
    ).rows[0].n,
    1,
  );
  assert.deepEqual(
    (
      await pool.query(
        "SELECT f.revision,t.display_name,z.bottom_ft,p.registered_stance FROM pitch f JOIN pitch_context c USING(dataset_id,unit_id,revision,pitch_id) JOIN pitch_type t USING(dataset_id,snapshot_id,pitch_type_id) JOIN strike_zone z USING(dataset_id,snapshot_id,unit_id,revision,zone_id) JOIN player_context p USING(dataset_id,snapshot_id,unit_id,revision) WHERE dataset_id=$1 AND p.player_id=f.batter_id",
        [d],
      )
    ).rows,
    [
      {
        revision: 3,
        display_name: "fast",
        bottom_ft: 1,
        registered_stance: "S",
      },
    ],
  );
  await testCalendar(pool, dir, d, report.snapshot_id);
}
import { importCalendar } from "../src/calendar-publish.ts";
async function testCalendar(pool: Pool, dir: string, d: string, prior: string) {
  const common = {
    season: 2025,
    competition: "regular",
    official_date: "2025-03-01",
    unit_id: "g",
    source_unit_id: "g",
  };
  const game = {
    ...common,
    revision: 7,
    source_document_hash: hash("doc"),
    source_projection_hash: hash("proj"),
    status: "final",
    scheduled_innings: 9,
    scheduled_start: "2025-03-01T10:00:00.000Z",
    stadium_label: null,
    normal_end: false,
    end_reason: "called_game",
    end_basis: "explicit",
    rule_id: "r",
    venue_id: "v",
    classification_hash: null,
  };
  const match = { ...common, schedule_id: "s", page_hash: hash("page") };
  const data = {
    seasons: [
      { season: 2025, classification_hash: null, model_scope_hash: null },
    ],
    venues: [{ venue_id: "v", display_name: "Field", time_zone: null }],
    rules: [
      {
        rule_id: "r",
        season: 2025,
        competition: "regular",
        rule_version: "1",
        scheduled_innings: 9,
        inning_limit: 11,
        allow_draw: true,
      },
    ],
    schedule: [
      match,
      {
        ...match,
        unit_id: null,
        source_unit_id: "other",
        schedule_id: "missing",
      },
    ],
    games: [game],
  };
  function write() {
    const raw = JSON.stringify(data) + "\n";
    const body = {
      contract_version: "analysis_v1",
      profile: "game-calendar/1",
      dataset_id: d,
      provider_version: "1",
      adapter_version: "1",
      publication_policy: "local-only",
      content_hash: hash(raw),
    };
    writeFileSync(join(dir, "calendar.json"), raw);
    writeFileSync(
      join(dir, "manifest.json"),
      JSON.stringify({
        ...body,
        release_id: hash(JSON.stringify(body)),
        acquired_at: new Date().toISOString(),
      }) + "\n",
    );
  }
  match.official_date = "2025-03-02";
  write();
  await assert.rejects(importCalendar(pool, dir, prior), /Schedule link/);
  match.official_date = common.official_date;
  game.normal_end = true;
  write();
  await assert.rejects(importCalendar(pool, dir, prior), /ending/);
  game.normal_end = false;
  game.revision = 8;
  write();
  await assert.rejects(importCalendar(pool, dir, prior), /matching pitch/);
  game.revision = 7;
  write();
  await assert.rejects(
    importCalendar(pool, dir, hash("stale")),
    /current pitch/,
  );
  const report = await importCalendar(pool, dir, prior);
  assert.equal(report.new_revisions, 1);
  assert.equal((await importCalendar(pool, dir, prior, true)).known, true);
  assert.equal((await importCalendar(pool, dir, prior)).new_revisions, 0);
  assert.deepEqual(
    (
      await pool.query(
        "SELECT revision,end_reason,normal_end,venue_id,rule_id FROM game JOIN game_context USING(dataset_id,unit_id,revision) WHERE dataset_id=$1 AND revision>=3 ORDER BY revision",
        [d],
      )
    ).rows,
    [
      {
        revision: 3,
        end_reason: null,
        normal_end: null,
        venue_id: null,
        rule_id: null,
      },
      {
        revision: 4,
        end_reason: "called_game",
        normal_end: false,
        venue_id: "v",
        rule_id: "r",
      },
    ],
  );
  assert.deepEqual(
    (
      await pool.query(
        "SELECT unit_id,status,home_team_id,away_team_id FROM schedule_game WHERE dataset_id=$1 ORDER BY schedule_id",
        [d],
      )
    ).rows,
    [
      {
        unit_id: null,
        status: "unknown",
        home_team_id: null,
        away_team_id: null,
      },
      { unit_id: "g", status: "final", home_team_id: "H", away_team_id: "A" },
    ],
  );
  assert.deepEqual(
    (
      await pool.query(
        "SELECT p.pitch_id,t.tracking_id,a.terminal_pitch_id FROM pitch p JOIN pitch_context c USING(dataset_id,unit_id,revision,pitch_id) JOIN pitch_tracking t USING(dataset_id,unit_id,revision,pitch_id) JOIN plate_appearance a USING(dataset_id,unit_id,revision,pa_id) WHERE p.dataset_id=$1 AND p.revision=4",
        [d],
      )
    ).rows,
    [{ pitch_id: "e2", tracking_id: "t", terminal_pitch_id: "e2" }],
  );
  await assert.rejects(
    pool.query(
      "UPDATE calendar_store.venue SET display_name='Other' WHERE dataset_id=$1",
      [d],
    ),
    /sealed relation/,
  );
  await testIdentity(pool, dir, d, report.snapshot_id);
}
import { importIdentity } from "../src/identity-publish.ts";
async function testIdentity(pool: Pool, dir: string, d: string, prior: string) {
  const game = {
    unit_id: "g",
    revision: 7,
    season: 2025,
    official_date: "2025-03-01",
    competition: "regular",
    classification_hash: null,
    source_document_hash: hash("doc"),
    source_projection_hash: hash("proj"),
    roster_size: 2,
  };
  const player = {
    entity_kind: "player",
    entity_id: "001",
    canonical_id: "001",
    identity_key: "source:001",
    catalog_id: "person:1",
    resolution: "reviewed",
  };
  const other = { ...player, entity_id: "002", identity_key: "source:002" };
  const teams = ["A", "H"].map((t) => ({
    entity_kind: "team",
    entity_id: t,
    canonical_id: t,
    identity_key: t,
    catalog_id: t,
    resolution: "catalog",
  }));
  const record = {
    player_id: "001",
    display_name: "Name",
    birth_year: 1995,
    first_season: 2018,
    last_season: 2025,
  };
  const stint = {
    season: 2025,
    revision: 2,
    stint_sequence: 0,
    stint_kind: "first_team_registration",
    player_identity_key: "source:001",
    team_identity_key: "A",
    player_catalog_id: "person:1",
    team_catalog_id: "A",
    valid_from: "2025-02-25",
    valid_to: "2025-03-02",
    left_censored: true,
    right_censored: false,
  };
  const data = {
    games: [game],
    links: [player, other, ...teams],
    profiles: [record],
    clubs: [
      { player_id: "001", club_order: 1, club_name: "Old", joined_on: null },
      {
        player_id: "001",
        club_order: 2,
        club_name: "New",
        joined_on: "2024-02-01",
      },
    ],
    registry: [
      { season: 2025, revision: 2, source_bundle_hash: hash("registry") },
    ],
    stints: [stint],
    career_hash: hash("career"),
    birth_hash: hash("birth"),
  };
  function write() {
    const raw = JSON.stringify(data) + "\n";
    const body = {
      contract_version: "analysis_v1",
      profile: "game-identity/1",
      dataset_id: d,
      provider_version: "1",
      adapter_version: "1",
      publication_policy: "local-only",
      content_hash: hash(raw),
    };
    writeFileSync(join(dir, "identity.json"), raw);
    writeFileSync(
      join(dir, "manifest.json"),
      JSON.stringify({
        ...body,
        release_id: hash(JSON.stringify(body)),
        acquired_at: new Date().toISOString(),
      }) + "\n",
    );
  }
  other.resolution = "provisional";
  write();
  await assert.rejects(importIdentity(pool, dir, prior), /Provisional/);
  other.resolution = "reviewed";
  stint.revision = 1;
  write();
  await assert.rejects(
    importIdentity(pool, dir, prior),
    /registration interval/,
  );
  stint.revision = 2;
  game.roster_size = 1;
  write();
  await assert.rejects(importIdentity(pool, dir, prior), /Incomplete roster/);
  game.roster_size = 2;
  write();
  await assert.rejects(
    importIdentity(pool, dir, hash("stale")),
    /current calendar/,
  );
  const result = await importIdentity(pool, dir, prior);
  assert.equal(result.new_revisions, 0);
  assert.equal((await importIdentity(pool, dir, prior, true)).known, true);
  assert.equal(
    (await importIdentity(pool, dir, prior)).snapshot_id,
    result.snapshot_id,
  );
  const key = [d, result.snapshot_id];
  assert.deepEqual(
    (
      await pool.query(
        "SELECT player_id,team_id,start_date,end_date,stint_order FROM player_season WHERE dataset_id=$1 AND snapshot_id=$2 ORDER BY player_id",
        key,
      )
    ).rows,
    [
      {
        player_id: "001",
        team_id: "A",
        start_date: null,
        end_date: null,
        stint_order: null,
      },
      {
        player_id: "002",
        team_id: "H",
        start_date: null,
        end_date: null,
        stint_order: null,
      },
    ],
  );
  assert.deepEqual(
    (
      await pool.query(
        "SELECT player_id,team_id,games FROM player_club_span WHERE dataset_id=$1 AND snapshot_id=$2 ORDER BY team_id",
        key,
      )
    ).rows,
    [
      { player_id: "001", team_id: "A", games: 1 },
      { player_id: "001", team_id: "H", games: 1 },
    ],
  );
  assert.equal(
    (
      await pool.query(
        "SELECT count(*)::int n FROM identity_link WHERE dataset_id=$1 AND snapshot_id=$2",
        [d, prior],
      )
    ).rows[0].n,
    0,
  );
  assert.equal(
    (
      await pool.query(
        "SELECT count(*)::int n FROM player_context WHERE dataset_id=$1 AND snapshot_id=$2 AND birth_year=1995",
        key,
      )
    ).rows[0].n,
    2,
  );
  assert.equal(
    (
      await pool.query(
        "SELECT count(*)::int n FROM player_context WHERE dataset_id=$1 AND snapshot_id=$2 AND birth_year IS NOT NULL",
        [d, prior],
      )
    ).rows[0].n,
    0,
  );
  assert.equal(
    (
      await pool.query(
        "SELECT count(*)::int n FROM registration_stint WHERE dataset_id=$1 AND snapshot_id=$2 AND left_censored",
        key,
      )
    ).rows[0].n,
    1,
  );
  assert.equal(
    (
      await pool.query(
        "SELECT count(*)::int n FROM schedule_game WHERE dataset_id=$1 AND snapshot_id=$2",
        key,
      )
    ).rows[0].n,
    2,
  );
  await assert.rejects(
    pool.query(
      "UPDATE identity_store.link SET canonical_id='broken' WHERE dataset_id=$1",
      [d],
    ),
    /sealed relation/,
  );
  const { roster_size, ...source } = game;
  assert.equal(roster_size, 2);
  await testReference(pool, dir, d, result.snapshot_id, source);
}

import { importReference } from "../src/reference-publish.ts";
async function testReference(
  pool: Pool,
  dir: string,
  d: string,
  prior: string,
  game: { revision: number; season: number; competition: string },
) {
  const scope = {
    season: game.season,
    competition: game.competition,
    method_version: "demo/1",
  };
  const zone = {
    method: "test",
    half_width_ft: 0.8,
    top_ratio: 0.508,
    bottom_ratio: 30.48 / 180,
  };
  const flight = {
    reference_pitch_type_id: "fb",
    start_y_ft: 48,
    middle_y_ft: 1,
    comparison_y_ft: 24,
  };
  const calibration = {
    anchor_venue_id: "v",
    window_days: 60,
    half_life_days: 5,
    min_cell_pitches: 4,
    max_cell_weight: 18,
    min_games: 3,
    min_pitchers: 10,
    venues: ["v"],
  };
  const refs = [
    {
      ...scope,
      kind: "batting_weight",
      values: {
        walk: 0.6,
        hit_by_pitch: 0.7,
        single: 0.8,
        double_hit: 1.2,
        triple_hit: 1.5,
        home_run: 1.9,
        min_opportunities: 300,
      },
    },
    {
      ...scope,
      kind: "fip_weight",
      values: { home_run: 13, walk_or_hbp: 3, strikeout: -2 },
    },
    { ...scope, kind: "zone_rule", values: zone },
    { ...scope, kind: "trajectory_rule", values: flight },
    { ...scope, kind: "calibration_rule", values: calibration },
  ];
  function write(references = refs) {
    const raw = JSON.stringify({ games: [game], references }) + "\n";
    const header = {
      contract_version: "analysis_v1",
      profile: "game-reference/1",
      dataset_id: d,
      provider_version: "1",
      adapter_version: "1",
      publication_policy: "local-only",
      content_hash: hash(raw),
    };
    writeFileSync(join(dir, "reference.json"), raw);
    writeFileSync(
      join(dir, "manifest.json"),
      JSON.stringify({
        ...header,
        release_id: hash(JSON.stringify(header)),
        acquired_at: new Date().toISOString(),
      }) + "\n",
    );
  }
  const run = () => importReference(pool, dir, prior);
  write([...refs, ...refs]);
  await assert.rejects(run(), /Duplicate/);
  game.revision = 6;
  write();
  await assert.rejects(run(), /source revisions/);
  game.revision = 7;
  zone.top_ratio = 0.6;
  write();
  await assert.rejects(run(), /adopted zones/);
  zone.top_ratio = 0.508;
  flight.comparison_y_ft = 48;
  write();
  await assert.rejects(run(), /planes/);
  flight.comparison_y_ft = 24;
  flight.reference_pitch_type_id = "absent";
  write();
  await assert.rejects(run(), /Unknown pitch/);
  flight.reference_pitch_type_id = "fb";
  calibration.venues = ["missing"];
  write();
  await assert.rejects(run(), /Anchor/);
  calibration.venues = ["v", "missing"];
  write();
  await assert.rejects(run(), /venue/);
  calibration.venues = ["v"];
  write();
  assert.equal(
    (
      await pool.query(
        "SELECT snapshot_id FROM current_snapshot WHERE dataset_id=$1",
        [d],
      )
    ).rows[0].snapshot_id,
    prior,
  );
  const result = await run();
  assert.equal(result.new_revisions, 0);
  assert.equal(result.references, 5);
  assert.equal((await run()).known, true);
  assert.equal(
    (await importReference(pool, dir, prior, true)).snapshot_id,
    result.snapshot_id,
  );
  const key = [d, result.snapshot_id];
  assert.deepEqual(
    (
      await pool.query(
        `SELECT b.walk,b.hit_by_pitch,b.single,b.double_hit,b.triple_hit,b.home_run,b.min_opportunities,
f.home_run hr,f.walk_or_hbp,f.strikeout,z.top_ratio,t.reference_pitch_type_id,t.comparison_y_ft,c.window_days,v.venue_id
FROM batting_weight b JOIN fip_weight f USING(dataset_id,snapshot_id) JOIN zone_rule z USING(dataset_id,snapshot_id)
JOIN trajectory_rule t USING(dataset_id,snapshot_id) JOIN calibration_rule c USING(dataset_id,snapshot_id)
JOIN calibration_venue v ON (c.dataset_id,c.snapshot_id,c.ref_id)=(v.dataset_id,v.snapshot_id,v.ref_id)
WHERE b.dataset_id=$1 AND b.snapshot_id=$2`,
        key,
      )
    ).rows,
    [
      {
        walk: 0.6,
        hit_by_pitch: 0.7,
        single: 0.8,
        double_hit: 1.2,
        triple_hit: 1.5,
        home_run: 1.9,
        min_opportunities: 300,
        hr: 13,
        walk_or_hbp: 3,
        strikeout: -2,
        top_ratio: 0.508,
        reference_pitch_type_id: "fb",
        comparison_y_ft: 24,
        window_days: 60,
        venue_id: "v",
      },
    ],
  );
  assert.equal(
    (
      await pool.query(
        "SELECT 1 FROM reference_set WHERE dataset_id=$1 AND snapshot_id=$2",
        [d, prior],
      )
    ).rowCount,
    0,
  );
  assert.equal(
    (
      await pool.query(
        "SELECT 1 FROM identity_link WHERE dataset_id=$1 AND snapshot_id=$2",
        key,
      )
    ).rowCount,
    4,
  );
  assert.equal(
    (
      await pool.query(
        "SELECT 1 FROM coverage WHERE dataset_id=$1 AND snapshot_id=$2 AND domain='reference_set' AND eligible_count=5 AND availability='available'",
        key,
      )
    ).rowCount,
    1,
  );
  await assert.rejects(
    pool.query(
      "UPDATE reference_store.fip_weight SET strikeout=0 WHERE dataset_id=$1",
      [d],
    ),
    /sealed relation/,
  );
  await testAudit(pool, dir, d, result.snapshot_id);
}
import { testAudit } from "./audit-db.ts";
