import { parseComparison } from "../src/periods.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { segment, sequences, type Observation } from "../src/sequence.ts";
import {
  emptyTable,
  observe,
  mean,
  playValue,
  verifyValues,
} from "../src/expectancy.ts";
import { synthetic } from "./synthetic.ts";
import { loadSeed } from "../src/retrosheet.ts";
const obs = (sequence: string, nump: number | null, pn = 1): Observation => ({
  sequence,
  nump,
  pn,
  day: "20240320",
  site: "test",
  left1: null,
  left2: null,
  left3: null,
  responsible: null,
});
test("only new deliveries, respect markers, discrepancies and unknown counts", () => {
  const first = obs("CB", 2);
  assert.equal(segment(first), "CB");
  assert.equal(segment(obs("CB.F.B*BFS", 5), first), "FBBFS");
  assert.equal(segment(obs("CB.F.B*BFS", 5)), null);
  assert.equal(segment(obs("CBB", 1), first), null);
  assert.equal(segment(obs("CB.B", 1), first), "B");
  assert.equal(segment(obs("BC.F.B*BFS", 5), first), null);
  assert.equal(segment(obs("CB.F.B*BFS", 6), first), null);
  assert.equal(segment(obs("AVN123+*.>", 0)), "");
  assert.equal(segment(obs("", null)), null);
  assert.equal(segment(obs("?B", 1)), null);
  const g = loadSeed();
  g.extra = {
    slots: [],
    schedule: { automatic: 2, resume: null },
    observations: g.plays.map((p) => obs("", null, p.pn)),
  };
  g.extra.observations[8] = obs("CB", 2, 9);
  g.extra.observations[9] = obs("CB.F.B*BFS", 5, 10);
  const seq = sequences(g);
  assert.deepEqual(
    seq.slice(8, 10).map((x) => x.actual),
    ["CB", "FBBFS"],
  );
  assert.equal(seq[10]?.linked, false);
});
test("one start before a steal, never the result row of the same PA", () => {
  const g = synthetic();
  const p = g.plays[0];
  assert.ok(p);
  const single = { ...p, bases: 1, runs: 0, a1: "A" };
  const sb = { ...p, pn: 2, pa: 0, ab: 0, bases: 0, runs: 0, b1: "A", a2: "A" };
  const homer = { ...p, pn: 3, runs: 2, b2: "A" };
  const outs = g.plays
    .slice(1, 4)
    .map((q, i) => ({ ...q, away: 2, pn: i + 4 }));
  g.plays = [single, sb, homer, ...outs];
  const counts = emptyTable();
  observe(g, counts);
  assert.deepEqual(counts[0], { runs: 2, count: 2 });
  assert.deepEqual(counts[1], { runs: 2, count: 1 });
  assert.equal(mean(counts, 2), null);
  assert.equal(playValue(sb, counts).value, null);
  assert.deepEqual(verifyValues([g.plays], counts), { checked: 0, skipped: 1 });
  counts[2] = { count: 4, runs: 9 };
  assert.equal(playValue(sb, counts).value, 0.25);
  assert.equal(playValue(homer, counts).value, 0.75);
  assert.deepEqual(verifyValues([g.plays], counts), { checked: 1, skipped: 0 });
  const last = outs[2];
  assert.ok(last);
  assert.equal(playValue(last, counts).end, 0);
  assert.equal(playValue({ ...homer, inning: 9, side: 1 }, counts).end, null);
  assert.equal(
    playValue({ ...homer, inning: 9, side: 1, away: 2 }, counts).end,
    1,
  );
  const late = emptyTable();
  observe({ ...g, plays: g.plays.map((p) => ({ ...p, inning: 9 })) }, late);
  assert.deepEqual(late, emptyTable());
  assert.throws(
    () => verifyValues([[single, homer, ...outs]], counts),
    /가치 합/,
  );
});
test("a runner out ends a partial PA with its pitches and no synthetic result", () => {
  const g = synthetic();
  const [hr, k1, k2, k3] = g.plays;
  assert.ok(hr && k1 && k2 && k3);
  g.plays = [
    { ...hr, bases: 1, runs: 0, a1: "A" },
    ...[k1, k2].map((p) => ({ ...p, away: 0, b1: "A", a1: "A" })),
    { ...k3, away: 0, pa: 0, ab: 0, k: 0, b1: "A", code: "CS2" },
  ];
  g.extra = {
    slots: [],
    schedule: { automatic: 2, resume: null },
    observations: g.plays.map((p) => obs("B>C", 2, p.pn)),
  };
  const seq = sequences(g).at(-1);
  assert.equal(seq?.partial, true);
  assert.equal(seq?.actual, "BC");
  const table = emptyTable();
  observe(g, table);
  assert.deepEqual(table[17], { count: 1, runs: 0 });
  assert.equal(
    g.plays.reduce((a, p) => a + p.pa, 0),
    3,
  );
});

test("validate calendar days and bounds independently", () => {
  const parse = (start: string, end: string) =>
    parseComparison(["batter", "x", "20240229", "20240229", start, end]);
  assert.throws(() => parse("20240230", "20240301"));
  assert.throws(() => parse("20240301", "20240229"));
  assert.deepEqual(parse("20240228", "20240229").second, {
    from: "20240228",
    to: "20240229",
  });
});
