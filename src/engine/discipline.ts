type CourseRow = { eligible: boolean; inZone: boolean | null; swing: boolean };
export type DisciplinePoint = {
  balls: number;
  strikes: number;
  pitchType: string | null;
  stance: string | null;
  speedKph: number | null;
  cell: number;
  inZone: boolean;
  swing: boolean;
  whiff: boolean;
  expectedInZone: boolean | null;
  deltaXCm: number | null;
  deltaZCm: number | null;
  deltaMs: number | null;
};
export interface DisciplineTally {
  pitches: number;
  swings: number;
}
export interface WeightedDisciplineSample<T> extends DisciplineTally {
  sample: T;
}
const rate = (n: number, d: number): number | null => (d === 0 ? null : n / d);

function courseRates(rows: Iterable<WeightedDisciplineSample<Pick<CourseRow, "inZone">>>) {
  let zonePitches = 0;
  let zoneSwings = 0;
  let outsidePitches = 0;
  let outsideSwings = 0;
  for (const { sample, pitches, swings } of rows) {
    if (sample.inZone === null) continue;
    if (sample.inZone) {
      zonePitches += pitches;
      zoneSwings += swings;
    } else {
      outsidePitches += pitches;
      outsideSwings += swings;
    }
  }
  const pitches = zonePitches + outsidePitches;
  const swings = zoneSwings + outsideSwings;
  return {
    pitches,
    swings,
    zonePitches,
    zoneSwings,
    outsidePitches,
    outsideSwings,
    zoneRate: rate(zonePitches, pitches),
    swingRate: rate(swings, pitches),
    chaseRate: rate(outsideSwings, outsidePitches),
    zoneSwingRate: rate(zoneSwings, zonePitches),
  };
}

export function conventionalCourseRates(rows: readonly CourseRow[]) {
  return courseRates(rows.filter((p) => p.eligible).map(unitDisciplineSample));
}

export function unitDisciplineSample<T extends { swing: boolean }>(
  sample: T,
): WeightedDisciplineSample<T> {
  return { sample, pitches: 1, swings: Number(sample.swing) };
}

function compareDisciplineCourses(
  targetRows: readonly CourseRow[],
  controlRows: readonly WeightedDisciplineSample<CourseRow>[],
  selected: readonly DisciplinePoint[],
  controls: readonly WeightedDisciplineSample<DisciplinePoint>[],
  minControls: number,
) {
  const target = selected.filter((p) => p.expectedInZone !== null);
  const league = controls.filter(({ sample }) => sample.expectedInZone !== null);
  const course = new Map<string, DisciplineTally>();
  const expectation = new Map<string, DisciplineTally>();
  const add = (map: Map<string, DisciplineTally>, key: string, p: DisciplineTally) => {
    const count = map.get(key) ?? { pitches: 0, swings: 0 };
    count.pitches += p.pitches;
    count.swings += p.swings;
    map.set(key, count);
  };
  for (const p of league) {
    if (p.sample.inZone) continue;
    const key = stratum(p.sample);
    add(course, key, p);
    add(expectation, JSON.stringify([key, p.sample.expectedInZone]), p);
  }
  const keys = ["outside", "in-out", "out-out"] as const;
  const tallies = keys.map((key) => ({
    key,
    pitches: 0,
    swings: 0,
    matchedPitches: 0,
    matchedSwings: 0,
    courseExpected: 0,
    expectationExpected: 0,
  }));
  for (const p of target) {
    if (p.inZone) continue;
    const key = stratum(p);
    const c = course.get(key);
    const e = expectation.get(JSON.stringify([key, p.expectedInZone]));
    for (const g of tallies) {
      if (g.key !== "outside" && g.key !== (p.expectedInZone ? "in-out" : "out-out")) continue;
      g.pitches++;
      g.swings += Number(p.swing);
      // Both estimates must describe the same target pitches and use the same eligible
      // league pool. Only the additional expected-zone condition changes between them.
      if (c === undefined || e === undefined || c.pitches < minControls || e.pitches < minControls)
        continue;
      g.matchedPitches++;
      g.matchedSwings += Number(p.swing);
      g.courseExpected += c.swings / c.pitches;
      g.expectationExpected += e.swings / e.pitches;
    }
  }
  return {
    conventional: {
      batter: conventionalCourseRates(targetRows),
      league: courseRates(controlRows),
    },
    common: { batter: courseRates(target.map(unitDisciplineSample)), league: courseRates(league) },
    paired: tallies.map(({ courseExpected, expectationExpected, ...g }) => ({
      ...g,
      matchedSwingRate: rate(g.matchedSwings, g.matchedPitches),
      courseLeagueSwingRate: rate(courseExpected, g.matchedPitches),
      expectationLeagueSwingRate: rate(expectationExpected, g.matchedPitches),
      courseDifference: rate(g.matchedSwings - courseExpected, g.matchedPitches),
      expectationDifference: rate(g.matchedSwings - expectationExpected, g.matchedPitches),
    })),
  };
}
const cuts = [-40, -20, 0, 20, 40];
const bin = (value: number, boundaries: readonly number[]): number => {
  const index = boundaries.findIndex((limit) => value < limit);
  return index < 0 ? boundaries.length : index;
};

export function deltaGroup(value: number | null): string | null {
  return value === null ? null : String(bin(value, cuts));
}

export const stratum = (p: DisciplinePoint): string =>
  JSON.stringify([
    p.balls,
    p.strikes,
    p.pitchType,
    p.stance,
    p.speedKph === null ? null : Math.floor(p.speedKph / 5),
    p.cell,
    p.inZone,
  ]);
export function aggregateSamples<T extends { swing: boolean }>(
  samples: readonly T[],
  key: (sample: T) => string,
): WeightedDisciplineSample<T>[] {
  const groups = new Map<string, WeightedDisciplineSample<T>>();
  for (const sample of samples) {
    const group = key(sample);
    const tally = groups.get(group);
    if (tally === undefined) groups.set(group, unitDisciplineSample(sample));
    else {
      tally.pitches++;
      tally.swings += Number(sample.swing);
    }
  }
  return [...groups.values()];
}

function summarize(
  keys: readonly string[],
  selected: readonly DisciplinePoint[],
  controls: readonly WeightedDisciplineSample<DisciplinePoint>[],
  groupKey: (p: DisciplinePoint) => string | null,
  minControls: number,
) {
  const league = new Map<string, DisciplineTally>();
  const groupTotals = new Map<string, number>();
  for (const { sample, pitches, swings } of controls) {
    const group = groupKey(sample);
    if (group === null) continue;
    groupTotals.set(group, (groupTotals.get(group) ?? 0) + pitches);
    const key = JSON.stringify([group, stratum(sample)]);
    const entry = league.get(key) ?? { pitches: 0, swings: 0 };
    entry.pitches += pitches;
    entry.swings += swings;
    league.set(key, entry);
  }
  const groups = new Map(
    keys.map((key) => [
      key,
      {
        key,
        pitches: 0,
        swings: 0,
        whiffs: 0,
        matchedPitches: 0,
        matchedSwings: 0,
        expected: 0,
      },
    ]),
  );
  for (const p of selected) {
    const key = groupKey(p);
    if (key === null) continue;
    const g = groups.get(key);
    if (g === undefined) throw new Error("Unknown discipline group");
    g.pitches++;
    g.swings += Number(p.swing);
    g.whiffs += Number(p.whiff);
    const comparison = league.get(JSON.stringify([key, stratum(p)]));
    if (comparison !== undefined && comparison.pitches >= minControls) {
      g.matchedPitches++;
      g.matchedSwings += Number(p.swing);
      g.expected += comparison.swings / comparison.pitches;
    }
  }
  return [...groups.values()].map(({ expected, ...g }) => ({
    ...g,
    swingRate: rate(g.swings, g.pitches),
    whiffRate: rate(g.whiffs, g.swings),
    matchedSwingRate: rate(g.matchedSwings, g.matchedPitches),
    leaguePitches: groupTotals.get(g.key) ?? 0,
    leagueSwingRate: rate(expected, g.matchedPitches),
    difference: rate(g.matchedSwings - expected, g.matchedPitches),
  }));
}

export function disciplineCoverage(
  targetRows: readonly { eligible: boolean }[],
  selected: readonly Pick<DisciplinePoint, "expectedInZone">[],
  leagueLocationPitches: number,
) {
  const eligible = targetRows.filter((p) => p.eligible).length;
  return {
    actualPitches: targetRows.length,
    excludedSituations: targetRows.length - eligible,
    missingLocation: eligible - selected.length,
    locationPitches: selected.length,
    comparisonPitches: selected.filter((p) => p.expectedInZone !== null).length,
    leagueLocationPitches,
  };
}

export function disciplineGroups(
  targetRows: readonly CourseRow[],
  controlRows: readonly WeightedDisciplineSample<CourseRow>[],
  selected: readonly DisciplinePoint[],
  controls: readonly WeightedDisciplineSample<DisciplinePoint>[],
  minControls: number,
) {
  if (!Number.isSafeInteger(minControls) || minControls < 1)
    throw new RangeError("Invalid minimum control count");
  const summarizeGroups = (keys: string[], key: (p: DisciplinePoint) => string | null) =>
    summarize(keys, selected, controls, key, minControls);
  const deviation = (axis: "deltaXCm" | "deltaZCm" | "deltaMs") =>
    summarizeGroups(["0", "1", "2", "3", "4", "5"], (p) => deltaGroup(p[axis]));
  const summaryKeys = ["zone", "outside"];
  return {
    summary: summarizeGroups(summaryKeys, (p) => (p.inZone ? "zone" : "outside")),
    courseComparison: compareDisciplineCourses(
      targetRows,
      controlRows,
      selected,
      controls,
      minControls,
    ),
    cells: summarizeGroups(
      Array.from({ length: 25 }, (_, i) => String(i)),
      (p) => String(p.cell),
    ),
    transitions: summarizeGroups(["in-in", "in-out", "out-in", "out-out"], (p) =>
      p.expectedInZone === null
        ? null
        : `${p.expectedInZone ? "in" : "out"}-${p.inZone ? "in" : "out"}`,
    ),
    deviations: {
      x: deviation("deltaXCm"),
      z: deviation("deltaZCm"),
      timing: deviation("deltaMs"),
    },
  };
}
