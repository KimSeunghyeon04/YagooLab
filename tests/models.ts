import assert from "node:assert/strict";
import { test } from "node:test";
import {
  exampleModels,
  examplePitch,
  calibrationCells,
  calibrationOptions,
  modelInputs,
  through,
  policy,
} from "../examples/models.js";
import {
  fitPitchCalibration,
  calibratePitchTrajectory,
} from "../src/engine/pitch-calibration.js";
import { pitchPairs } from "../src/engine/pitch-sequence.js";
import { trainPitchQuality } from "../src/engine/pitch-quality-training.js";
import { trainWinProbability } from "../src/engine/win-probability.js";
import { trainRunExpectancy } from "../src/engine/run-expectancy.js";
import { trainMatchupModel } from "../src/engine/matchup-training.js";
import {
  improvesBothSeasons,
  modelValidationSeasons,
  gameLossInterval,
} from "../src/engine/validation.js";

test("two aligned out-of-time wins and a strictly negative upper bound are required", () => {
  assert.deepEqual(modelValidationSeasons(2012, 2011), [2012]);
  assert.deepEqual(modelValidationSeasons(2013, 2011), [2012, 2013]);
  const scores = (x: number | null, y: number | null) => [
    { season: 7, value: x },
    { season: 8, value: y },
  ];
  const base = scores(3, 4);
  function wins(rows: typeof base, high = -1) {
    return improvesBothSeasons(rows, base, { high }, (r) => r.value);
  }
  assert.equal(wins(scores(2, 3)), true);
  assert.equal(wins(scores(2, 3), 0), false);
  assert.equal(wins(scores(2, 4)), false);
  assert.equal(wins(scores(2, null)), false);
  assert.equal(wins(scores(2, 3).reverse()), false);
  assert.equal(wins(scores(2, 3).slice(0, 1)), false);
  assert.deepEqual(
    gameLossInterval(
      Array.from({ length: 50 }, () => ({ sum: -4, samples: 2 })),
    ),
    { low: -2, high: -2 },
  );
});
test("six models use three training seasons and one holdout with conditional labels", () => {
  const { run, count, win, park, quality, matchup } = exampleModels();
  for (const m of [run, count, win, park, quality, matchup])
    assert.equal(m.trainedThrough, 2013);
  for (const m of [run, count]) {
    assert.equal(m.trainingSamples, 180);
    assert.equal(m.evaluation?.samples, 60);
    assert.equal(m.evaluation?.rmse, 0);
  }
  assert.equal(win.trainingStates, 180);
  assert.equal(win.evaluation?.states, 60);
  assert.deepEqual(
    park.metrics.map((m) => [m.fitted.trainingRows, m.evaluation?.rows]),
    [
      [360, 120],
      [360, 120],
    ],
  );
  for (const model of [quality, matchup]) {
    assert.deepEqual(
      model.validationPreprocessing.map((v) => v.season),
      [2012, 2013],
    );
    assert.deepEqual(
      model.targets.map((t) => [t.target, t.evaluation.samples]),
      [
        ["swing", 240],
        ["whiff", 120],
        ["called_strike", 120],
      ],
    );
  }
  assert.deepEqual(
    quality.targets.map((t) => [t.fitted.samples, t.fitted.positives]),
    [
      [720, 360],
      [360, 180],
      [360, 180],
    ],
  );
  assert.throws(
    () => trainMatchupModel([], quality, "parent", "other", policy),
    /source/,
  );
});
test("a changed holdout cannot alter preprocessing, validation or fitted parameters", () => {
  const { pitches, profiles, states } = modelInputs();
  const fit = (rows: typeof pitches) =>
    trainPitchQuality(rows, profiles, "source", through, policy);
  const a = fit(pitches);
  const b = fit(
    pitches
      .map((r) => (r.season === 2014 ? { ...r, speedKph: 200 } : r))
      .reverse(),
  );
  assert.deepEqual(a.preprocessing, b.preprocessing);
  assert.deepEqual(a.validationPreprocessing, b.validationPreprocessing);
  assert.deepEqual(
    a.targets.map(({ evaluation, ...t }) => t),
    b.targets.map(({ evaluation, ...t }) => t),
  );
  assert.equal(b.targets[0]?.evaluation.coverage.outOfSupport, 240);
  const runs = trainRunExpectancy(
    states.map((r) =>
      r.season === 2014 ? { ...r, remainingRuns: r.remainingRuns + 2 } : r,
    ),
    "sample",
    through,
    policy.firstSeason,
  );
  assert.equal(runs.evaluation?.rmse, 2);
  const win = trainWinProbability(
    states.map((r) => (r.season === 2011 ? { ...r, limit: 12 } : r)),
    "sample",
    through,
    policy.firstSeason,
    10,
    "short",
  );
  assert.equal(win.trainingStates, 120);
  assert.deepEqual(win.limits, [10]);
});
test("cross-park offsets exclude the cutoff day and preserve missing support", () => {
  const cells = calibrationCells(2011);
  const fit = fitPitchCalibration(
    [
      ...cells,
      ...cells.map((r) => ({ ...r, gameDate: "2011-05-01", lateral: 400 })),
    ],
    "2011-05-01",
    ["C", "B", "A"],
    "A",
    calibrationOptions,
  );
  assert.equal(fit.status, "ready");
  assert.equal(fit.trainingCells, 120);
  assert.equal(fit.lastTrainingDate, "2011-04-10");
  const c = fit.coefficients[2];
  assert.ok(c);
  assert.equal(c.parkId, "C");
  assert.ok(Math.abs(c.lateralBias - 2) < 1e-8);
  assert.ok(Math.abs(c.verticalBias + 1) < 1e-8);
  const adjusted = calibratePitchTrajectory(
    {
      distance: 48.5,
      vy: -125,
      ay: 0,
      lateralAcceleration: 7,
      verticalAcceleration: 2,
      speedKph: 140,
      arrivalSeconds: 48.5 / 125,
    },
    c,
  );
  assert.ok(Math.abs(adjusted.lateralAcceleration - 5) < 1e-8);
  assert.ok(Math.abs(adjusted.verticalAcceleration - 3) < 1e-8);
  assert.equal(
    fitPitchCalibration(
      cells,
      "2011-05-01",
      ["A", "B", "C", "D"],
      "A",
      calibrationOptions,
    ).status,
    "insufficient_data",
  );
});
test("pair before filtering, preserve boundaries and independent trajectory denominators", () => {
  const a = examplePitch(1),
    b = examplePitch(2),
    c = examplePitch(3);
  const group = pitchPairs([b, a], "p", 23.8, () => true).groups[0];
  assert.equal(group?.meanPlaneDistanceCm, 30.48);
  assert.equal(group?.meanPlaneTimeDifferenceMs, 0);
  assert.equal(group?.whiffRate, 1);
  const missing = pitchPairs(
    [a, { ...b, y0: 40, crossPlateX: null }],
    "p",
    23.8,
    () => true,
  ).groups[0];
  assert.equal(missing?.planeDistancePairs, 1);
  assert.equal(missing?.planeTimeDifferencePairs, 0);
  assert.equal(missing?.arrivalDistancePairs, 0);
  assert.equal(missing?.meanPlaneTimeDifferenceMs, null);
  assert.equal(
    pitchPairs([a, { ...b, revision: 2 }], "p", 23.8, () => true).pairs.length,
    0,
  );
  assert.equal(
    pitchPairs([a, { ...b, interveningChange: true }], "p", 23.8, () => true)
      .pairs.length,
    0,
  );
  const pairs = pitchPairs(
    [c, b, a],
    "p",
    23.8,
    (_, r) => r.pitchSequence === 3,
  ).pairs;
  assert.equal(pairs[0]?.previous.pitchSequence, 2);
  for (const boundary of [
    { actual: false },
    { paId: null },
    { batterId: "different" },
    { pitcherId: "relief" },
  ]) {
    assert.equal(
      pitchPairs([a, { ...b, ...boundary }, c], "p", 23.8, () => true).pairs
        .length,
      0,
    );
  }
});
