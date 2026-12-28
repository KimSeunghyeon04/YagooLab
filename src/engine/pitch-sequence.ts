import {
  pitchComparisonStart,
  pitchStateAtPlane,
  PITCH_COMPARISON_START_FEET,
  type PitchTrajectoryInput,
} from "./pitch-trajectory.js";
export type SequencePitch = PitchTrajectoryInput & {
  gameId: string;
  revision: number;
  pitchSequence: number;
  paId: string | null;
  pitcherId: string | null;
  batterId: string | null;
  pitchType: string | null;
  actual: boolean;
  interveningChange: boolean;
  speedKph: number | null;
  supported: boolean;
  trackingId: string | null;
  crossPlateX: number | null;
  swing: boolean;
  whiff: boolean;
  calledStrike: boolean;
};
/** Provider coordinates, with no endpoint bias correction extended to the middle of the trajectory. */
export function pitchPositionAtPlane(row: SequencePitch, y: number) {
  if (!row.supported || row.trackingId === null) return null;
  const point = pitchStateAtPlane(row, y);
  if (point === null) return null;
  const start = y <= PITCH_COMPARISON_START_FEET ? pitchComparisonStart(row) : null;
  return {
    xCm: point.x * 30.48,
    zCm: point.z * 30.48,
    timeMs: start === null ? null : (point.seconds - start.seconds) * 1000,
  };
}

export function pitchPairs<T extends SequencePitch>(
  input: readonly T[],
  pitcherId: string,
  planeYFeet: number,
  accept: (previous: T, current: T) => boolean,
) {
  if (!Number.isFinite(planeYFeet) || planeYFeet < 0)
    throw new RangeError("Invalid comparison plane");
  const rows = [...input].sort((a, b) =>
    a.gameId === b.gameId
      ? a.revision === b.revision
        ? a.pitchSequence - b.pitchSequence
        : a.revision - b.revision
      : a.gameId < b.gameId
        ? -1
        : 1,
  );
  const pairs: {
      previous: T;
      current: T;
      planeDistanceCm: number | null;
      planeTimeDifferenceMs: number | null;
      speedDifferenceKph: number | null;
      arrivalDistanceCm: number | null;
    }[] = [],
    coverage = {
      targetPitches: 0,
      noPrevious: 0,
      nonActualBoundary: 0,
      playerChange: 0,
      eligiblePairs: 0,
      filteredPairs: 0,
      geometryPairs: 0,
    };
  for (let i = 0; i < rows.length; i++) {
    const current = rows[i];
    if (current === undefined || !current.actual || current.pitcherId !== pitcherId) continue;
    coverage.targetPitches++;
    const previous = rows[i - 1];
    if (
      previous === undefined ||
      previous.gameId !== current.gameId ||
      previous.revision !== current.revision ||
      current.paId === null ||
      previous.paId !== current.paId
    ) {
      coverage.noPrevious++;
      continue;
    }
    if (!previous.actual) {
      coverage.nonActualBoundary++;
      continue;
    }
    if (
      previous.pitcherId !== current.pitcherId ||
      previous.batterId !== current.batterId ||
      current.batterId === null ||
      current.interveningChange
    ) {
      coverage.playerChange++;
      continue;
    }
    coverage.eligiblePairs++;
    if (!accept(previous, current)) continue;
    const a = pitchPositionAtPlane(previous, planeYFeet),
      b = pitchPositionAtPlane(current, planeYFeet);
    const aTime = a?.timeMs ?? null,
      bTime = b?.timeMs ?? null;
    const ap =
        previous.crossPlateY === null ? null : pitchPositionAtPlane(previous, previous.crossPlateY),
      bp = current.crossPlateY === null ? null : pitchPositionAtPlane(current, current.crossPlateY);
    pairs.push({
      previous,
      current,
      planeDistanceCm: a === null || b === null ? null : Math.hypot(a.xCm - b.xCm, a.zCm - b.zCm),
      planeTimeDifferenceMs: aTime === null || bTime === null ? null : bTime - aTime,
      speedDifferenceKph:
        previous.speedKph === null || current.speedKph === null
          ? null
          : current.speedKph - previous.speedKph,
      arrivalDistanceCm:
        ap === null || bp === null || previous.crossPlateX === null || current.crossPlateX === null
          ? null
          : Math.hypot((current.crossPlateX - previous.crossPlateX) * 30.48, bp.zCm - ap.zCm),
    });
  }
  coverage.filteredPairs = pairs.length;
  coverage.geometryPairs = pairs.filter((p) => p.planeDistanceCm !== null).length;
  const groups = new Map<string, typeof pairs>();
  for (const pair of pairs) {
    const key = JSON.stringify([pair.previous.pitchType, pair.current.pitchType]),
      group = groups.get(key) ?? [];
    group.push(pair);
    groups.set(key, group);
  }
  const divide = (a: number, b: number) => (b === 0 ? null : a / b);
  return {
    coverage,
    pairs,
    groups: [...groups]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, values]) => {
        const avg = (f: (r: (typeof pairs)[number]) => number | null) => {
          let sum = 0,
            count = 0;
          for (const row of values) {
            const value = f(row);
            if (value === null) continue;
            sum += value;
            count++;
          }
          return { mean: divide(sum, count), count };
        };
        const swings = values.filter((p) => p.current.swing).length,
          whiffs = values.filter((p) => p.current.whiff).length,
          calledStrikes = values.filter((p) => p.current.calledStrike).length,
          planeDistance = avg((p) => p.planeDistanceCm),
          planeTimeDifference = avg((p) => p.planeTimeDifferenceMs),
          speedDifference = avg((p) => p.speedDifferenceKph),
          arrivalDistance = avg((p) => p.arrivalDistanceCm);
        return {
          key,
          pairs: values.length,
          swings,
          whiffs,
          calledStrikes,
          swingRate: divide(swings, values.length),
          whiffRate: divide(whiffs, swings),
          calledStrikeRate: divide(calledStrikes, values.length),
          geometryPairs: planeDistance.count,
          planeDistancePairs: planeDistance.count,
          planeTimeDifferencePairs: planeTimeDifference.count,
          speedDifferencePairs: speedDifference.count,
          arrivalDistancePairs: arrivalDistance.count,
          meanPlaneDistanceCm: planeDistance.mean,
          meanPlaneTimeDifferenceMs: planeTimeDifference.mean,
          meanSpeedDifferenceKph: speedDifference.mean,
          meanArrivalDistanceCm: arrivalDistance.mean,
        };
      }),
  };
}
