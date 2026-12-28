import { compareSeason, parseComparison } from "../src/periods.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  openSeason,
  getSnapshot,
  seasonGame,
  examples,
} from "../src/season.ts";
import { sequences } from "../src/sequence.ts";
import { playValue, verifyValues, halves } from "../src/expectancy.ts";
import { analyze } from "../src/facts.ts";
test("pinned 2024 release and scope", async () => {
  const pool = await openSeason();
  assert.ok(pool);
  try {
    const s = await getSnapshot(pool);
    assert.ok(s);
    assert.equal(s.members.length, 2429);
    assert.equal(
      s.members.reduce((n, m) => n + m.rows, 0),
      189536,
    );
    assert.deepEqual(
      s.members.filter((m) => !m.rev).map((m) => m.game),
      ["CHA202404010", "KCA202404250", "MIN202407040", "NYA202405050"],
    );
    assert.equal(s.members.filter((m) => m.resume).length, 3);
    assert.equal(s.members.filter((m) => m.walkoff).length, 208);
    assert.equal(s.members.filter((m) => m.innings > 9).length, 216);
    assert.equal(
      s.members.reduce((a, m) => a + m.pa, 0),
      182203,
    );
    assert.equal(
      s.members.reduce((a, m) => a + m.pitches, 0),
      708526,
    );
    assert.equal(
      s.cells.reduce((a, c) => a + c.count, 0),
      164510,
    );
    assert.equal((await examples(pool, s)).size, 24);
    assert.deepEqual(s.cells[0], { count: 40583, runs: 19929 });
  } finally {
    await pool.end();
  }
});
test("compare sealed team and player lines across overlapping or empty periods", async () => {
  const pool = await openSeason();
  assert.ok(pool);
  try {
    const compare = (role: string, id: string, from = "20240320") =>
      compareSeason(
        pool,
        parseComparison([role, id, "20240320", "20240320", from, "20240321"]),
      );
    const hitter = await compare("batter", "ohtas001", "20240321");
    assert.ok(hitter.metrics && "avg" in hitter.metrics);
    assert.equal(hitter.metrics.avg.difference, -0.2);
    assert.deepEqual(hitter.metrics.obp.second, {
      value: 1 / 6,
      numerator: 1,
      denominator: 6,
    });
    assert.equal(hitter.second.teams[0]?.evidence[0]?.game, "LAN202403210");
    const team = await compare("team", "LAN");
    assert.ok(team.metrics && "avg" in team.metrics);
    assert.equal(team.metrics.plateAppearances.second.value, 95);
    assert.equal(team.metrics.avg.second.value, 23 / 75);
    const pitcher = await compare("pitcher", "darvy001");
    assert.ok(pitcher.metrics && "era" in pitcher.metrics);
    assert.equal(pitcher.metrics.battersFaced.first.value, 17);
    assert.equal(pitcher.metrics.outsRecorded.first.value, 11);
    assert.equal(pitcher.metrics.era.first.value, null);
    assert.equal(pitcher.metrics.pitches.second.value, null);
    const staff = await compare("staff", "SDN");
    assert.ok(staff.metrics && "era" in staff.metrics);
    assert.equal(staff.metrics.battersFaced.second.value, 95);
    assert.equal(staff.metrics.kRate.second.value, 16 / 95);
    const noGame = await compare("pitcher", "darvy001", "20240321");
    assert.equal(noGame.metrics, null);
    assert.equal(noGame.second.totals, null);
  } finally {
    await pool.end();
  }
});
test("special plays and seal", async () => {
  const pool = await openSeason();
  assert.ok(pool);
  try {
    const s = await getSnapshot(pool);
    assert.ok(s);
    const read = async (id: string) => {
      const m = s.members.find((x) => x.game === id);
      assert.ok(m);
      return seasonGame(pool, m);
    };
    const seoul = await read("SDN202403200");
    assert.deepEqual(
      sequences(seoul.g)
        .slice(8, 10)
        .map((p) => p.actual),
      ["CB", "FBBFS"],
    );
    const sb = seoul.g.plays[19];
    assert.ok(sb);
    assert.equal(sb.pa, 0);
    assert.equal(playValue(sb, s.cells).value, 1728 / 4986 - 2801 / 12266);
    assert.equal(sequences(seoul.g)[20]?.linked, true);
    const resumed = await read("BOS202406260");
    assert.deepEqual(
      resumed.players
        .filter((p) => p.player === "jansd001")
        .map((p) => [p.team, p.plateAppearances, p.atBats])
        .sort(),
      [
        ["BOS", 4, 4],
        ["TOR", 0, 0],
      ],
    );
    assert.equal(sequences(resumed.g)[10]?.interrupted, true);
    assert.equal(resumed.g.extra?.observations[10]?.day, "20240826");
    const change = sequences((await read("NYN202403300")).g)[61];
    assert.equal(change?.change, true);
    assert.equal(change?.actual, "BBB");
    const partial = await read("SDN202403280");
    assert.equal(sequences(partial.g)[31]?.partial, true);
    const pitcher = partial.players.find((p) => p.player === "darvy001");
    assert.deepEqual([pitcher?.bf, pitcher?.outs], [20, 15]);
    const unknown = sequences((await read("BOS202409200")).g)[94];
    assert.equal(unknown?.marker, false);
    assert.equal(unknown?.actual, null);
    const sub = await read("LAN202403210");
    const runner = sub.g.extra?.slots.find((x) => x.player === "azocj001");
    assert.ok(runner);
    runner.runner = 0;
    assert.throws(() => analyze(sub.g), /대주자/);
    const extra = await read("MIA202403280");
    const start = extra.g.plays[81];
    assert.ok(start);
    assert.equal(start.b2, "davih001");
    start.b2 = start.batter;
    assert.throws(() => analyze(extra.g), /자동주자 타순/);
    start.b2 = null;
    assert.throws(() => analyze(extra.g), /연장 시작/);
    const pitcherSkip = await read("OAK202404020");
    assert.equal(pitcherSkip.g.plays[88]?.b2, "abrew002");
    const prevSlot = pitcherSkip.g.extra?.slots.find(
      (s) => s.player === "wincj001",
    );
    assert.ok(prevSlot);
    prevSlot.slot = 7;
    assert.throws(() => analyze(pitcherSkip.g), /자동주자 타순/);
    const walk = await read("TEX202403280");
    const last = walk.g.plays.at(-1);
    assert.ok(last);
    assert.equal(playValue(last, s.cells).value, null);
    assert.deepEqual(verifyValues(halves(walk.g), s.cells), {
      checked: 19,
      skipped: 1,
    });
    await assert.rejects(
      pool.query("update bw.cell set n=n where false"),
      /sealed season/,
    );
  } finally {
    await pool.end();
  }
});
