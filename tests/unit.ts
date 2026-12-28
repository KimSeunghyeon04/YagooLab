import { test } from "node:test";
import assert from "node:assert/strict";
import { analyze, fingerprint } from "../src/facts.ts";
import { loadSeed } from "../src/retrosheet.ts";
import { battingStatistics } from "../src/batting.ts";
test("source totals and play evidence", () => {
  const r = analyze(loadSeed());
  assert.deepEqual(
    r.teams.map((t) => [
      t.runs,
      t.hits,
      t.errors,
      t.plateAppearances,
      t.atBats,
      t.walks,
      t.strikeouts,
    ]),
    [
      [5, 7, 0, 45, 33, 9, 7],
      [2, 4, 2, 34, 30, 4, 6],
    ],
  );
  assert.deepEqual(r.teams[0]?.innings, [0, 0, 0, 1, 0, 0, 0, 4, 0]);
  assert.equal(r.checks.length, 380);
  assert.deepEqual(
    r.g.plays.filter((p) => !p.pa).map((p) => p.pn),
    [9, 20, 25, 81],
  );
  const b = r.players.find((p) => p.player === "ohtas001");
  assert.equal(b?.avg, 0.4);
  assert.equal(b?.atBats, 5);
  assert.deepEqual(
    b?.rows.filter((p) => p.bases).map((p) => p.pn),
    [19, 68],
  );
  assert.deepEqual(
    r.players
      .filter((p) => p.outs)
      .reduce((a, p) => [a[0] + p.bf, a[1] + p.outs] as [number, number], [
        0, 0,
      ] as [number, number]),
    [79, 54],
  );
  assert.equal(r.players.find((p) => p.player === "azocj001")?.avg, null);
  assert.equal(r.teams[0]?.avg, 7 / 33);
  assert.equal(r.teams[0]?.obp, 17 / 45);
});
test("canonical representation and no opportunities", () => {
  assert.equal(
    fingerprint({ z: -0, a: "e\u0301" }),
    fingerprint({ a: "é", z: 0 }),
  );
  assert.throws(() => fingerprint([undefined]));
  const batter = battingStatistics({
    hits: 2,
    atBats: 4,
    doubles: 1,
    triples: 0,
    homeRuns: 1,
    walks: 1,
    hitByPitch: 0,
    sacrificeFlies: 1,
    plateAppearances: 6,
    strikeouts: 1,
  });
  assert.equal(batter.avg, 0.5);
  assert.equal(batter.ops, 2);
});
test("invalid states, missing evidence, unknown fields, duplicate and reordered rows must fail", () => {
  const seed = loadSeed();
  function item<T>(a: T[], i: number) {
    const v = a[i];
    assert.ok(v);
    return v;
  }
  for (const mutate of [
    (s: typeof seed) => {
      item(s.plays, 10).pre = 2;
      item(s.plays, 9).post = 1;
    },
    (s: typeof seed) => {
      item(s.plays, 0).away = 1;
    },
    (s: typeof seed) => {
      item(s.plays, 1).pn = 1;
    },
    (s: typeof seed) => {
      item(s.plays, 19).pa = 1;
    },
    (s: typeof seed) => {
      item(s.plays, 1).b1 = null;
    },
    (s: typeof seed) => {
      s.references.pop();
    },
    (s: typeof seed) => {
      item(s.references, 0).expected = 6;
    },
    (s: typeof seed) => {
      item(s.plays, 19).a2 = "other";
    },
    (s: typeof seed) => {
      s.header.awayRuns = 6;
    },
    (s: typeof seed) => {
      s.plays.reverse();
    },
    (s: typeof seed) => {
      Object.assign(s.header, { raw: "forbidden" });
    },
  ]) {
    const s = structuredClone(seed);
    mutate(s);
    assert.throws(() => analyze(s));
  }
});
