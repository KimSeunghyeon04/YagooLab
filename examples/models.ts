import { fingerprint } from "../src/facts.js";
import { trainCountRunExpectancy } from "../src/engine/count-run-expectancy.js";
import { trainRunExpectancy } from "../src/engine/run-expectancy.js";
import { trainWinProbability } from "../src/engine/win-probability.js";
import { trainParkEnvironment } from "../src/engine/park-model.js";
import { trainPitchQuality } from "../src/engine/pitch-quality-training.js";
import { trainMatchupModel } from "../src/engine/matchup-training.js";
import { fitPitchCalibration } from "../src/engine/pitch-calibration.js";
import {
  pitchPairs,
  type SequencePitch,
} from "../src/engine/pitch-sequence.js";

const parks = ["A", "B", "C"];
export const calibrationOptions = {
  windowDays: 90,
  halfLifeDays: 30,
  minCellPitches: 5,
  maxCellWeight: 20,
  minGames: 10,
  minPitchers: 5,
};

export function calibrationCells(season: number) {
  return Array.from({ length: 120 }, (_, i) => ({
    gameId: season + "-early-" + i,
    gameDate: season + "-04-10",
    pitcherId: "p" + (Math.floor(i / 3) % 10),
    parkId: parks[i % 3] ?? "A",
    pitchType: "FB",
    count: 10,
    lateral: 2 * ((i % 3) - 1),
    vertical: 1 - (i % 3),
    speed: 140,
    left: 0.5,
    balls: 1,
    strikes: 1,
  }));
}
export function examplePitch(pitchSequence: number): SequencePitch {
  return {
    gameId: "one",
    revision: 1,
    paId: "pa",
    pitchSequence,
    pitcherId: "p",
    batterId: "b",
    pitchType: pitchSequence % 2 ? "FB" : "SL",
    actual: true,
    interveningChange: false,
    speedKph: 140,
    supported: true,
    trackingId: String(pitchSequence),
    x0: pitchSequence - 1,
    y0: 50,
    z0: 6,
    vx0: 0,
    vy0: -125,
    vz0: -5,
    ax: 0,
    ay: 0,
    az: -30,
    crossPlateX: pitchSequence - 1,
    crossPlateY: 1.5,
    swing: pitchSequence === 2,
    whiff: pitchSequence === 2,
    calledStrike: false,
  };
}

export const policy = {
  firstSeason: 2011,
  referenceType: "FB",
  hash: fingerprint,
};
export const through = 2013;
export function modelInputs() {
  const years = [2011, 2012, 2013, 2014];
  const profiles = years.slice(0, -1).map((season) => {
    const cells = calibrationCells(season);
    return {
      season,
      profile: {
        ...fitPitchCalibration(
          cells,
          season + "-05-01",
          parks,
          "A",
          calibrationOptions,
        ),
        inputHash: fingerprint(cells),
      },
    };
  });
  const states = years.flatMap((season) =>
    Array.from({ length: 60 }, (_, i) => ({
      gameId: season + "-" + i,
      season,
      revision: 1,
      inning: 1 + (i % 8),
      half: "top" as const,
      outs: i % 3,
      bases: i % 8,
      remainingRuns: i % 4,
      balls: 0,
      strikes: 0,
      limit: 10,
      lead: 0,
      outcome: i % 3,
      weight: 1,
    })),
  );
  const sides = states.flatMap(({ gameId, revision, season }, i) =>
    (["home", "away"] as const).map((side) => ({
      gameId,
      revision,
      season,
      gameDate: season + "-05-10",
      parkId: parks[i % 3] ?? "A",
      side,
      teamId: side === "home" ? "X" : "Y",
      opponentId: side === "home" ? "Y" : "X",
      normalEnd: true,
      pa: 36,
      homeRuns: i % 3,
      completeHalves: 8,
      completeRuns: 2 + (i % 5),
    })),
  );
  const pitches = states.flatMap(({ gameId, revision, season }, i) =>
    Array.from({ length: 4 }, (_, j) => ({
      gameId,
      revision,
      season,
      pitchId: String(j),
      gameDate: season + "-05-10",
      pitcherId: "p" + (i % 10),
      batterId: "b" + (i % 6),
      parkId: parks[i % 3] ?? "A",
      pitchType: j < 2 ? "FB" : "SL",
      stance: "L",
      balls: 0,
      strikes: 0,
      swing: j % 2 === 0,
      whiff: j === 2,
      calledStrike: j === 1,
      eligible: true,
      speedKph: 140,
      location: { x: j / 4, z: 0.5 },
      trajectory: {
        distance: 48.5,
        vy: -125,
        ay: 0,
        lateralAcceleration: 2 * ((i % 3) - 1) + j,
        verticalAcceleration: 1 - (i % 3),
        speedKph: 140,
        arrivalSeconds: 48.5 / 125,
      },
    })),
  );
  return { profiles, states, sides, pitches };
}
export function exampleModels() {
  const { profiles, states, sides, pitches } = modelInputs();
  const hash = fingerprint({ profiles, pitches });
  const quality = trainPitchQuality(pitches, profiles, hash, through, policy);
  return {
    run: trainRunExpectancy(
      states,
      fingerprint(states),
      through,
      policy.firstSeason,
    ),
    count: trainCountRunExpectancy(
      states,
      states,
      fingerprint(states),
      through,
      policy.firstSeason,
    ),
    win: trainWinProbability(
      states,
      fingerprint(states),
      through,
      policy.firstSeason,
      10,
      "example-10",
    ),
    park: trainParkEnvironment(
      sides,
      fingerprint(sides),
      through,
      policy.firstSeason,
    ),
    quality,
    matchup: trainMatchupModel(
      pitches,
      quality,
      fingerprint(quality),
      hash,
      policy,
    ),
    calibration: profiles[0]?.profile,
    sequence: pitchPairs(
      [examplePitch(1), examplePitch(2)],
      "p",
      23.8,
      () => true,
    ),
  };
}
