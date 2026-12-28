import assert from "node:assert/strict";
import { test } from "node:test";
import {
  compareBattingLines,
  comparePitchingLines,
  emptyBattingTotals,
  battingStatistics,
  pitchingStatistics,
} from "../src/engine/rates.ts";
import { fipReference, pitchingFip } from "../src/engine/fip.ts";
import {
  battingValuePerOpportunity,
  leagueBattingValueReference,
  relativeBattingValue,
  relativePitchingValue,
  careerRelativeValue,
} from "../src/engine/relative-value.ts";
import {
  emptyTable,
  mean,
  occupiedBases,
  reIndex,
  reState,
  recordRuns,
  runValue,
  conserved,
} from "../src/engine/re24.ts";

const line = {
  plateAppearances: 8,
  atBats: 4,
  hits: 2,
  doubles: 1,
  triples: 0,
  homeRuns: 1,
  walks: 2,
  intentionalWalks: 1,
  hitByPitch: 1,
  sacrificeFlies: 1,
  strikeouts: 1,
};
test("distinct denominators and explicit reference populations", () => {
  const stats = battingStatistics(line);
  assert.equal(stats.totalBases, 6);
  assert.equal(stats.ops, 5 / 8 + 6 / 4);
  assert.equal(stats.kRate, 1 / 8);
  const weights = [1, 2, 3, 4, 5, 6] as const;
  assert.equal(battingValuePerOpportunity(line, weights), 13 / 7);
  assert.equal(battingValuePerOpportunity(line, [2, 2, 3, 4, 5, 6]), 14 / 7);
  const small = {
    ...line,
    atBats: 4,
    hits: 0,
    doubles: 0,
    homeRuns: 0,
    walks: 0,
    intentionalWalks: 0,
    hitByPitch: 0,
    sacrificeFlies: 0,
  };
  const big = { ...small, atBats: 8, hits: 4 };
  const league = { ...small, atBats: 12, hits: 4 };
  const r = leagueBattingValueReference(league, [small, big], weights, 4);
  assert.ok(r);
  assert.equal(r.leagueRate, 1);
  assert.equal(r.standardDeviation, 0.75);
  assert.equal(relativeBattingValue(big, r), 2 / 3);
  assert.equal(relativePitchingValue(big, r), -2 / 3);
  assert.equal(
    leagueBattingValueReference(league, [small, big], weights, 5),
    undefined,
  );
  assert.equal(
    leagueBattingValueReference(league, [big, big], weights, 4),
    undefined,
  );
  assert.equal(
    careerRelativeValue([
      [1, 4],
      [null, 0],
      [-2, 8],
    ]),
    -1,
  );
  assert.equal(
    careerRelativeValue([
      [1, 4],
      [null, 1],
    ]),
    null,
  );
});
test("incomplete earned runs and season-specific FIP inputs", () => {
  const p = {
    outsRecorded: 6,
    battersFaced: 8,
    walks: 1,
    hitByPitch: 1,
    strikeouts: 3,
    games: 2,
    knownErGames: 1,
    knownEarnedRuns: 2,
    knownErOuts: 3,
  };
  const stats = pitchingStatistics(p);
  assert.equal(stats.kMinusBbRate, 0.25);
  assert.equal(stats.era, null);
  assert.equal(stats.knownGamesEra, 18);
  const league = { ...p, outsRecorded: 27, homeRuns: 1, earnedRuns: 4 };
  const r = fipReference([9, 3, -2], league);
  assert.equal(r?.constant, 3);
  assert.equal(pitchingFip(p, 1, r), 7.5);
  assert.equal(pitchingFip(p, undefined, r), null);
  assert.equal(pitchingFip(p, 1, undefined), null);
  assert.equal(
    fipReference([9, 3, -2], { ...league, earnedRuns: null }),
    undefined,
  );
});
test("two outs and runners on the corners are state 21, never a terminal state", () => {
  const table = emptyTable();
  assert.equal(table.length, 24);
  assert.equal(occupiedBases(["a", null, "b"]), 5);
  assert.equal(reIndex(2, 5), 21);
  assert.deepEqual(reState(21), { outs: 2, bases: 5 });
  assert.equal(mean(table, 21), null);
  recordRuns(table, 21, 2);
  recordRuns(table, 21, 1);
  assert.equal(mean(table, 21), 1.5);
  assert.equal(mean(table, 20), null);
  assert.equal(runValue(2, 1.5, 0.25), 0.75);
  assert.equal(runValue(2, 1.5, null), null);
  assert.equal(conserved(2, 1.5, 0.5), true);
  assert.equal(conserved(2, 1.5, 0.25), false);
  assert.throws(() => reIndex(3, 0), RangeError);
  assert.throws(() => reIndex(0, 8), RangeError);
  assert.throws(() => recordRuns(table, 21, -1), RangeError);
});

test("combine counts before comparing rates, preserve unavailable observations", () => {
  const one = {
    ...emptyBattingTotals(),
    atBats: 1,
    plateAppearances: 1,
    hits: 1,
  };
  const diff = compareBattingLines([line, one], [one]);
  assert.deepEqual(diff.avg.first, {
    value: 3 / 5,
    numerator: 3,
    denominator: 5,
  });
  assert.equal(diff.avg.difference, 1 - 3 / 5);
  assert.equal(diff.obp.first.value, 6 / 9);
  assert.equal(diff.slg.first.value, 7 / 5);
  assert.equal(compareBattingLines([], [one]).ops.difference, null);
  const game = {
    games: 1,
    knownErGames: 1,
    knownErOuts: 9,
    knownEarnedRuns: 1,
    battersFaced: 11,
    outsRecorded: 9,
    pitches: 42,
    walks: 1,
    strikeouts: 4,
  };
  const partial = {
    ...game,
    knownErGames: 0,
    knownErOuts: 0,
    knownEarnedRuns: 0,
    pitches: null,
  };
  const p = comparePitchingLines([game, partial], [game]);
  assert.equal(p.era.first.value, null);
  assert.equal(p.era.difference, null);
  assert.equal(p.knownGamesEra.first.value, 3);
  assert.equal(p.pitches.first.value, null);
  assert.deepEqual(p.kMinusBbRate.first, {
    value: 8 / 22 - 2 / 22,
    numerator: 6,
    denominator: 22,
  });
});
