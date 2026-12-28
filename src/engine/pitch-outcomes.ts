const divide = (n: number, d: number) => (d === 0 ? null : n / d);
export type PitchResponse = {
  swing: boolean;
  whiff: boolean;
  calledStrike: boolean;
  csw: boolean;
  inPlay: boolean;
  inZone: boolean | null;
  strikes: number;
};
type Terminal = "strikeout" | "in_play_hit" | "in_play_out" | null;
export function pitchRates<T extends PitchResponse>(
  groupKey: string,
  selected: readonly T[],
  terminal: (row: T) => Terminal,
) {
  let swings = 0,
    whiffs = 0,
    calledStrikes = 0,
    csw = 0,
    inPlay = 0,
    zoneKnown = 0,
    zonePitches = 0,
    zoneSwings = 0,
    outsidePitches = 0,
    outsideSwings = 0;
  let twoStrikePitches = 0,
    terminalStrikeouts = 0,
    results = 0,
    inPlayHits = 0;
  for (const row of selected) {
    swings += Number(row.swing);
    whiffs += Number(row.whiff);
    calledStrikes += Number(row.calledStrike);
    csw += Number(row.csw);
    inPlay += Number(row.inPlay);
    if (row.inZone !== null) {
      zoneKnown++;
      if (row.inZone) {
        zonePitches++;
        zoneSwings += Number(row.swing);
      } else {
        outsidePitches++;
        outsideSwings += Number(row.swing);
      }
    }
    if (row.strikes === 2) twoStrikePitches++;
    const result = terminal(row);
    if (result === "strikeout" && row.strikes === 2) terminalStrikeouts++;
    if (result === "in_play_hit" || result === "in_play_out") {
      results++;
      inPlayHits += Number(result === "in_play_hit");
    }
  }
  const pitches = selected.length;
  return {
    key: groupKey,
    pitches,
    swings,
    whiffs,
    calledStrikes,
    csw,
    inPlay,
    zoneKnown,
    zonePitches,
    zoneSwings,
    outsidePitches,
    outsideSwings,
    twoStrikePitches,
    terminalStrikeouts,
    inPlayResults: results,
    inPlayHits,
    swingRate: divide(swings, pitches),
    whiffRate: divide(whiffs, swings),
    swingingStrikeRate: divide(whiffs, pitches),
    calledStrikeRate: divide(calledStrikes, pitches),
    cswRate: divide(csw, pitches),
    zoneRate: divide(zonePitches, zoneKnown),
    chaseRate: divide(outsideSwings, outsidePitches),
    zoneSwingRate: divide(zoneSwings, zonePitches),
    putAwayRate: divide(terminalStrikeouts, twoStrikePitches),
    inPlayHitRate: divide(inPlayHits, results),
  };
}
export function groupedPitchRates<
  T extends PitchResponse & { pitchType: string | null; balls: number; stance: string | null },
>(
  selected: readonly T[],
  summarize: (key: string, rows: readonly T[]) => ReturnType<typeof pitchRates>,
  labels: { unknownType: string; unknownStance: string },
) {
  const group = (getKey: (r: T) => string) => {
    const map = new Map<string, T[]>();
    for (const row of selected) {
      const id = getKey(row),
        values = map.get(id) ?? [];
      values.push(row);
      map.set(id, values);
    }
    return [...map]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([id, values]) => summarize(id, values));
  };

  return {
    byType: group((r) => r.pitchType ?? labels.unknownType),
    byCount: group((r) => r.balls + "-" + r.strikes),
    byStance: group((r) => r.stance ?? labels.unknownStance),
  };
}
/** Keep unlocated pitches in the original sample, never in a grid cell. */
export function pitchGrid<T, P extends { cell: number }>(
  rows: readonly T[],
  locate: (row: T) => P | null,
) {
  const points: P[] = [];
  const cellRows = Array.from({ length: 25 }, (): T[] => []);
  for (const row of rows) {
    const point = locate(row);
    if (point === null) continue;
    const cell = cellRows[point.cell];
    if (!cell) throw new RangeError("Invalid pitch cell");
    points.push(point);
    cell.push(row);
  }
  return { points, cellRows };
}
export function cellUsage<T extends { pitches: number }>(cells: readonly T[], located: number) {
  return cells.map((cell) => ({ ...cell, usageRate: divide(cell.pitches, located) }));
}
type CellRates = {
  usageRate: number | null;
  whiffRate: number | null;
  cswRate: number | null;
  inPlayHitRate: number | null;
};
export function compareCells(a: readonly CellRates[], b: readonly CellRates[]) {
  if (a.length !== b.length) throw new Error("Mismatched location grids");
  const difference = (x: number | null, y: number | null) =>
    x === null || y === null ? null : y - x;
  return a.map((cell, index) => {
    const other = b[index];
    if (other === undefined) throw new Error("Missing comparison location cell");
    return {
      cell: index,
      usageRate: difference(cell.usageRate, other.usageRate),
      whiffRate: difference(cell.whiffRate, other.whiffRate),
      cswRate: difference(cell.cswRate, other.cswRate),
      inPlayHitRate: difference(cell.inPlayHitRate, other.inPlayHitRate),
    };
  });
}
export function batterCourseRates<T extends { swing: boolean; whiff: boolean }>(
  pitches: readonly T[],
  counts: {
    ab: number;
    hits: number;
    totalBases: number;
    strikeouts: number;
    homeRuns: number;
    doubles: number;
    triples: number;
    sacrificeFlies: number;
    avg: number | null;
    slg: number | null;
  },
  foul: (p: T) => boolean,
) {
  const { ab, hits, totalBases, strikeouts, homeRuns, doubles, triples, sacrificeFlies, avg, slg } =
    counts;
  let swings = 0,
    fouls = 0,
    contacts = 0;
  for (const pitch of pitches) {
    if (!pitch.swing) continue;
    swings++;
    fouls += Number(foul(pitch));
    contacts += Number(!pitch.whiff);
  }
  const babipHits = hits - homeRuns;
  const babipBalls = ab - strikeouts - homeRuns + sacrificeFlies;
  const extraBases = totalBases - hits;
  return {
    ab,
    hits,
    totalBases,
    extraBases,
    doubles,
    triples,
    homeRuns,
    babipHits,
    babipBalls,
    avg,
    slg,
    babip: divide(babipHits, babipBalls),
    iso: divide(extraBases, ab),
    homeRunRate: divide(homeRuns, ab),
    fouls,
    foulRate: divide(fouls, swings),
    contacts,
    contactRate: divide(contacts, swings),
  };
}
