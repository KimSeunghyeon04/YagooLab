// Run after building analysis. Compares the default league to the sealed season, never to export files.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Pool } from "pg";
import { openSeason, getSnapshot, seasonGame } from "../src/season.ts";
import { battingStatistics, emptyBattingTotals } from "../src/engine/rates.ts";
import { sequences } from "../src/sequence.ts";
import { seasonDataset } from "../src/retrosheet.ts";
import { createLeagueApp } from "../analysis/apps/server/dist/app.js";
const original = await openSeason();
assert(original);
const db = new Pool({
  host: "127.0.0.1",
  port: Number(process.env.BW_PORT),
  database: process.env.BW_DATABASE,
  user: process.env.BW_USER,
  password: readFileSync(process.env.BW_KEY, "utf8").trim(),
  options:
    "-c default_transaction_read_only=on -c search_path=pg_catalog,analysis_v1",
});
const app = await createLeagueApp();
async function api(path) {
  const res = await app.inject("/api/v2/analysis/" + path);
  assert.equal(res.statusCode, 200, path + " " + res.body.slice(0, 300));
  return res.json();
}
const counts = {
  games: 0,
  plays: 0,
  checks: 0,
  nonBattingZeros: 0,
  batting: 0,
  pitching: 0,
  team: 0,
};
try {
  const legacy = await getSnapshot(original);
  const accepted = legacy.members.filter((m) => m.rev);
  const cells = await api("observed-expectancy?season=2024");
  assert.deepEqual(
    cells,
    legacy.cells.map((c, state) => ({ state, ...c })),
  );
  const current = async () =>
    (
      await db.query(
        "SELECT snapshot_id FROM current_snapshot WHERE dataset_id=$1",
        [seasonDataset],
      )
    ).rows[0].snapshot_id;
  const sid = await current();
  const read = async (sql, ids) =>
    (await db.query(sql, [seasonDataset, sid, ids])).rows;
  const scope = ` FROM snapshot_member m JOIN game_team t USING(dataset_id,unit_id,revision) `;
  const filter = ` WHERE m.dataset_id=$1 AND m.snapshot_id=$2 AND m.unit_id=ANY($3) `;
  const totals = { batting: new Map(), pitching: new Map() };
  function add(role, team, player, line) {
    for (const key of [team, team + "/" + player]) {
      const total = totals[role].get(key) ?? {};
      for (const [k, v] of Object.entries(line)) total[k] = (total[k] ?? 0) + v;
      totals[role].set(key, total);
    }
  }
  assert.equal(
    (
      await db.query(
        "select count(*)::int n from snapshot_member where dataset_id=$1 and snapshot_id=$2",
        [seasonDataset, sid],
      )
    ).rows[0].n,
    accepted.length,
  );
  for (let start = 0; start < accepted.length; start += 100) {
    const batch = accepted.slice(start, start + 100),
      ids = batch.map((m) => m.game);
    const lines = await read(
      `SELECT m.unit_id,t.team_id,r.player_id,b.plate_appearances AS "plateAppearances",b.at_bats AS "atBats",b.hits,b.doubles,b.triples,b.home_runs AS "homeRuns",b.walks,b.strikeouts,b.hit_by_pitch AS "hitByPitch",b.sacrifice_flies AS "sacrificeFlies",p.batters_faced AS bf,p.outs_recorded AS outs,p.pitches
 ` +
        scope +
        ` JOIN participant r USING(dataset_id,unit_id,revision,side)
 LEFT JOIN batting_line b USING(dataset_id,unit_id,revision,side,player_id)
 LEFT JOIN pitching_line p USING(dataset_id,unit_id,revision,side,player_id)` +
        filter,
      ids,
    );
    const byKey = new Map(
      lines.map((r) => [[r.unit_id, r.team_id, r.player_id].join("/"), r]),
    );
    const games = await read(
      `SELECT m.unit_id,t.team_id,t.final_runs AS runs,b.plate_appearances AS "plateAppearances",b.at_bats AS "atBats",b.hits,b.walks,b.strikeouts,u.source_document_hash AS digest ` +
        scope +
        ` JOIN team_line b USING(dataset_id,unit_id,revision,side) JOIN unit_revision u USING(dataset_id,unit_id,revision) ` +
        filter +
        "AND b.role='batting'",
      ids,
    );
    const plays = await read(
      `SELECT m.unit_id,play_number AS pn,source_row AS row,inning,bottom::int AS side,batting_team AS bat,fielding_team AS pit,batter,pitcher,source_event AS code,away_score AS away,home_score AS home,runs,outs_before AS pre,outs_after AS post,first_before AS b1,second_before AS b2,third_before AS b3,first_after AS a1,second_after AS a2,third_after AS a3,pa_complete::int AS pa,at_bat::int AS ab,hit_bases AS bases,walk::int AS walk,strikeout::int AS k,hit_by_pitch::int AS hbp,sacrifice_fly::int AS sf,errors,coalesce(source_sequence,'') AS sequence,pitch_count AS nump,delivered_codes AS actual,marker,to_char(played_on,'YYYYMMDD') AS day,venue AS site,responsible_runner AS responsible,left_first AS left1,left_second AS left2,left_third AS left3 FROM snapshot_member m JOIN observed_play o USING(dataset_id,unit_id,revision) ` +
        filter +
        " ORDER BY m.unit_id,play_number",
      ids,
    );
    const grouped = Map.groupBy(plays, (r) => r.unit_id);
    for (const m of batch) {
      const { g, checks } = await seasonGame(original, m),
        seq = sequences(g);
      const records = grouped.get(m.game);
      assert.equal(records.length, g.plays.length);
      const errors = new Map();
      for (const [
        i,
        {
          unit_id,
          sequence,
          nump,
          actual,
          marker,
          day,
          site,
          responsible,
          left1,
          left2,
          left3,
          ...play
        },
      ] of records.entries()) {
        assert.deepEqual(play, g.plays[i]);
        assert.deepEqual(
          {
            pn: play.pn,
            sequence,
            nump,
            day,
            site,
            responsible,
            left1,
            left2,
            left3,
          },
          g.extra.observations[i],
        );
        assert.equal(actual, seq[i].actual || null);
        assert.equal(marker, seq[i].marker);
        errors.set(play.pit, (errors.get(play.pit) ?? 0) + play.errors);
        counts.plays++;
      }
      for (const t of games.filter((r) => r.unit_id === m.game)) {
        assert.equal(t.digest, m.digest);
        t.errors = errors.get(t.team_id);
        byKey.set(m.game + "/" + t.team_id + "/", t);
      }
      const slots = new Set(g.extra.slots.map((x) => x.team + "/" + x.player));
      for (const r of checks) {
        const id = [m.game, r.team, r.player].join("/");
        const found = byKey.get(id);
        assert(found, id);
        if (r.kind === "batting" && !slots.has(r.team + "/" + r.player)) {
          assert.equal(found[r.field], null);
          assert.equal(r.actual, 0);
          counts.nonBattingZeros++;
          continue;
        }
        assert.equal(found[r.field], r.actual, id + " " + r.field);
        counts.checks++;
        if (r.kind !== "teamstats")
          add(r.kind, r.team, r.player, {
            [r.field === "bf"
              ? "battersFaced"
              : r.field === "outs"
                ? "outsRecorded"
                : r.field]: r.actual,
          });
      }
      counts.games++;
    }
    if (counts.games % 500 === 0) console.log(counts.games);
  }
  for (const kind of ["batting", "pitching"]) {
    for (const group of ["team", "player"]) {
      const seen = new Set();
      for (let page = 1; ; page++) {
        const result = await api(
          "statistics/" +
            kind +
            "?season=2024&limit=200&group=" +
            group +
            "&page=" +
            page,
        );
        for (const row of result.rows) {
          const key = row.teamId + (row.playerId ? "/" + row.playerId : "");
          assert(!seen.has(key));
          seen.add(key);
          const t = totals[kind].get(key);
          assert(t, key);
          const expected =
            kind === "batting"
              ? battingStatistics({ ...emptyBattingTotals(), ...t })
              : t;
          for (const [prop, value] of Object.entries(expected))
            assert.equal(row[prop], value, key + " " + prop);
          if (group === "team") counts.team++;
          else counts[kind]++;
        }
        if (seen.size === result.total) break;
        assert(result.rows.length);
      }
      assert.equal(
        seen.size,
        [...totals[kind].keys()].filter(
          (k) => k.includes("/") === (group === "player"),
        ).length,
      );
    }
  }
  const stats = async (id) =>
    await api("statistics/player-seasons?player=" + id);
  const hitter = (await stats("ohtas001")).batting[0],
    pitcher = (await stats("skubt001")).pitching[0];
  assert.deepEqual(
    [
      hitter.hits,
      hitter.homeRuns,
      hitter.atBats,
      pitcher.outsRecorded,
      pitcher.strikeouts,
    ],
    [197, 54, 636, 558, 216],
  );
  const partial = (await stats("varll001")).pitching[0];
  assert.equal(partial.pitches, null);
  assert.equal(partial.strikes, null);
  const missing = (
    await api(
      "statistics/player-games?season=2024&player=varll001&role=pitcher",
    )
  ).rows.find((r) => r.gameId === "BOS202409200");
  assert.deepEqual(
    [missing.battersFaced, missing.outsRecorded, missing.pitches],
    [5, 4, null],
  );
  assert.deepEqual(await api("observed-game?game=SDN202403200&revision=2"), []);
  const game = await api("observed-game?game=SDN202403200&revision=1");
  assert.equal(
    game.length,
    accepted.find((m) => m.game === "SDN202403200").rows,
  );
  assert.equal(await current(), sid);
  console.log(JSON.stringify({ sid, counts, cells, hitter, pitcher }, null, 2));
} finally {
  await app.close();
  await original.end();
  await db.end();
}
