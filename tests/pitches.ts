import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzePitches } from "../src/pitches.ts";
import { syntheticPitches } from "../examples/pitches.ts";
import {
  compareCells,
  pitchGrid,
  batterCourseRates,
} from "../src/engine/pitch-outcomes.ts";
import { qualityByType } from "../src/engine/pitch-quality.ts";
import {
  locatePitch,
  alignPitchTrajectory,
} from "../src/engine/pitch-trajectory.ts";
import { clusterPitchPositions } from "../src/engine/pitch-clustering.ts";

test("use all deliveries for mix but only located pitches for the grid", () => {
  const { rows, controls, policy } = syntheticPitches();
  const r = analyzePitches(rows, controls, policy);
  assert.deepEqual(
    r.profile.groups.map((g) => [g.pitchType, g.usageRate, g.shapeCount]),
    [
      ["A", 2 / 5, 2],
      ["B", 2 / 5, 2],
      [null, 1 / 5, 0],
    ],
  );
  assert.equal(r.arsenal[0]?.pitches, 5);
  assert.equal(r.byCount[0]?.key, "1-2");
  assert.equal(r.total.swingRate, 2 / 5);
  assert.equal(r.total.whiffRate, 1 / 2);
  assert.equal(r.total.swingingStrikeRate, 1 / 5);
  assert.equal(r.total.cswRate, 2 / 5);
  assert.equal(r.total.putAwayRate, 2 / 5);
  assert.equal(r.total.inPlayHitRate, 1);
  assert.equal(r.total.zoneKnown, 4);
  assert.equal(r.located, 4);
  assert.equal(r.cells.length, 25);
  assert.equal(r.cells[12]?.usageRate, 1 / 2);
  assert.equal(r.cells[14]?.whiffRate, 1);
  assert.equal(r.cells[0]?.whiffRate, null);
  assert.equal(r.cells[0]?.usageRate, 0);
  const other = analyzePitches(rows.slice(0, 2), [], policy);
  const diff = compareCells(r.cells, other.cells);
  assert.equal(diff[12]?.usageRate, 0.5);
  assert.equal(diff[14]?.usageRate, -0.5);
  assert.equal(diff[14]?.whiffRate, null);
  assert.throws(() => compareCells(r.cells, []));
  assert.throws(() => pitchGrid([1], () => ({ cell: 25 })));
});

test("keep the observed crossing and the aligned shape distinct", () => {
  const { rows, controls, policy } = syntheticPitches();
  const r = analyzePitches(rows, controls, policy);
  assert.equal(r.profile.groups[1]?.meanXCm, 38.1);
  assert.equal(r.profile.groups[1]?.calibratedXCm, null);
  assert.equal(r.profile.groups[1]?.meanArrivalMs, 500);
  assert.equal(r.angles[1]?.meanHeightCm, 91.44);
  assert.equal(r.clusters?.status, "ready");
  assert.deepEqual(r.clusters?.labels, [1, 1, 2, 2]);
  assert.equal(r.expectation.providerGroups[1]?.outside90Count, 2);
  assert.equal(r.distribution?.sampleCount, 4);
  const p = rows[2];
  assert.ok(p?.tracking && p.zone);
  const row = { ...p.tracking, crossPlateX: 1, inZone: true };
  const crossing = locatePitch(row, p.zone);
  assert.equal(crossing?.xCm, 30.48);
  assert.equal(crossing?.cell, 14);
  assert.equal(crossing?.inZone, true);
  assert.equal(locatePitch({ ...row, inZone: null }, p.zone), null);
  assert.equal(locatePitch(row, { ...p.zone, halfWidthFeet: 0 }), null);
  assert.equal(alignPitchTrajectory({ ...row, y0: 49 }), null);
  assert.throws(() =>
    clusterPitchPositions([], 0, {
      ...policy.clustering.parameters,
      regularization: 0,
    }),
  );
});

test("leave estimated results empty without a reference or sufficient controls", () => {
  const { rows, controls, policy } = syntheticPitches();
  const full = analyzePitches(rows, controls, policy);
  const pair = full.discipline.courseComparison.paired[1];
  assert.equal(pair?.key, "in-out");
  assert.equal(pair?.matchedPitches, 2);
  assert.equal(pair?.expectationDifference, 0.25);
  assert.equal(full.discipline.summary[1]?.leagueSwingRate, 5 / 20);
  assert.equal(full.discipline.coverage.excludedSituations, 1);
  const small = analyzePitches(rows, controls.slice(0, 19), policy);
  assert.equal(small.discipline.summary[1]?.matchedPitches, 0);
  assert.equal(small.discipline.summary[1]?.difference, null);
  const missing = analyzePitches(rows, controls, { ...policy, reference: [] });
  assert.equal(missing.located, 4);
  assert.equal(missing.discipline.coverage.comparisonPitches, 0);
  assert.equal(
    missing.discipline.courseComparison.conventional.batter.chaseRate,
    1 / 2,
  );
  assert.equal(
    missing.discipline.courseComparison.common.batter.chaseRate,
    null,
  );
  assert.equal(missing.profile.groups[1]?.meanXCm, null);
  assert.equal(missing.clusters, null);
  assert.equal(
    missing.quality.find((g) => g.pitchType === "B")?.whiff.expected,
    null,
  );
  assert.equal(analyzePitches([], [], policy).cells[0]?.usageRate, null);
});

test("expected whiffs average per-pitch products, conditional targets retain their denominators", () => {
  const { rows } = syntheticPitches();
  const subset = rows.slice(2, 4);
  const result = qualityByType(
    subset,
    subset.map((row) => ({ row })),
    {
      swing: (_, i) => (i === 0 ? 0.25 : 0.75),
      whiff: (_, i) => (i === 0 ? 1 : 0.5),
      calledStrike: null,
    },
  )[0];
  assert.equal(result?.swing.samples, 2);
  assert.equal(result?.whiff.samples, 1);
  assert.equal(result?.whiff.expected, 0.5);
  assert.equal(result?.whiffPerPitch.expected, 0.3125);
  assert.equal(result?.calledStrike.samples, 1);
  assert.equal(result?.calledStrike.expected, null);
  assert.equal(result?.calledStrike.difference, null);
});

test("home runs add three extra bases but leave the BABIP denominator", () => {
  const rates = batterCourseRates(
    [
      { swing: true, whiff: false },
      { swing: true, whiff: true },
    ],
    {
      ab: 4,
      hits: 2,
      totalBases: 5,
      homeRuns: 1,
      doubles: 0,
      triples: 0,
      strikeouts: 1,
      sacrificeFlies: 1,
      avg: 0.5,
      slg: 1.25,
    },
    () => false,
  );
  assert.equal(rates.iso, 3 / 4);
  assert.equal(rates.babip, 1 / 3);
  assert.equal(rates.contactRate, 1 / 2);
});
