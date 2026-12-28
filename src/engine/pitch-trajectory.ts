export interface PitchTrajectoryInput {
  readonly x0: number | null;
  readonly y0: number | null;
  readonly z0: number | null;
  readonly vx0: number | null;
  readonly vy0: number | null;
  readonly vz0: number | null;
  readonly ax: number | null;
  readonly ay: number | null;
  readonly az: number | null;
  readonly crossPlateY: number | null;
}

export interface AlignedPitchTrajectory {
  readonly distance: number;
  readonly vy: number;
  readonly ay: number;
  readonly lateralAcceleration: number;
  readonly verticalAcceleration: number;
  readonly speedKph: number;
  readonly arrivalSeconds: number;
}

export interface PitchTrajectoryComparison {
  readonly xCm: number;
  readonly zCm: number;
  readonly arrivalMs: number;
  readonly timingDifferenceMs: number;
  readonly distanceToPlateCm: number;
  readonly extrapolated: boolean;
}

const FT_CM = 30.48;
export const PITCH_COMPARISON_START_FEET = 50;

export function crossingTime(distance: number, vy: number, ay: number): number | null {
  if (!(distance > 0) || !(vy < 0)) return null;
  const discriminant = vy * vy - 2 * ay * distance;
  if (!(discriminant >= 0) || !Number.isFinite(discriminant)) return null;
  // Rationalized first root avoids cancellation and also handles linear motion.
  const time = (2 * distance) / (-vy + Math.sqrt(discriminant));
  return time > 0 && Number.isFinite(time) && vy + ay * time < 0 ? time : null;
}

/** Signed time along the same inbound branch, including before the original reference plane. */
export function pitchTimeAtPlane(y0: number, vy0: number, ay: number, y: number): number | null {
  const distance = y0 - y;
  if (distance === 0) return 0;
  if (distance > 0) return crossingTime(distance, vy0, ay);
  const backward = crossingTime(-distance, vy0, -ay);
  return backward === null ? null : -backward;
}

/** Position and velocity at a plane reached by the original trajectory. */
export function pitchStateAtPlane(input: Omit<PitchTrajectoryInput, "crossPlateY">, y: number) {
  const { x0, y0, z0, vx0, vy0, vz0, ax, ay, az } = input;
  if (
    x0 === null ||
    y0 === null ||
    z0 === null ||
    vx0 === null ||
    vy0 === null ||
    vz0 === null ||
    ax === null ||
    ay === null ||
    az === null ||
    ![x0, y0, z0, vx0, vy0, vz0, ax, ay, az, y].every(Number.isFinite) ||
    z0 < 0 ||
    vy0 >= 0 ||
    y < 0 ||
    y > y0
  )
    return null;

  const seconds = pitchTimeAtPlane(y0, vy0, ay, y);
  if (seconds === null) return null;
  const state = {
    y,
    seconds,
    x: x0 + vx0 * seconds + (ax * seconds * seconds) / 2,
    z: z0 + vz0 * seconds + (az * seconds * seconds) / 2,
    vx: vx0 + ax * seconds,
    vy: vy0 + ay * seconds,
    vz: vz0 + az * seconds,
  };
  return state.z >= 0 && Object.values(state).every(Number.isFinite) ? state : null;
}

export function pitchComparisonStart(input: Omit<PitchTrajectoryInput, "crossPlateY">) {
  return pitchStateAtPlane(input, PITCH_COMPARISON_START_FEET);
}

/** Approach angles of the observed trajectory at an explicit plane, before tangent alignment or park correction. */
export function pitchApproachAngles(input: PitchTrajectoryInput, plateYFeet: number) {
  const state = pitchStateAtPlane(input, plateYFeet);
  if (state === null || state.seconds === 0) return null;
  const result = {
    vaaDegrees: (Math.atan2(state.vz, -state.vy) * 180) / Math.PI,
    haaDegrees: (Math.atan2(state.vx, -state.vy) * 180) / Math.PI,
    heightCm: state.z * FT_CM,
    sideCm: state.x * FT_CM,
  };
  return Object.values(result).every(Number.isFinite) ? result : null;
}

export function alignPitchTrajectory(input: PitchTrajectoryInput): AlignedPitchTrajectory | null {
  const { ax, ay, az, crossPlateY } = input;
  const start = pitchComparisonStart(input);
  if (
    start === null ||
    ax === null ||
    ay === null ||
    az === null ||
    crossPlateY === null ||
    !Number.isFinite(crossPlateY) ||
    crossPlateY < 0
  )
    return null;
  const distance = start.y - crossPlateY;
  const arrivalSeconds = crossingTime(distance, start.vy, ay);
  if (arrivalSeconds === null) return null;
  const height = start.z + start.vz * arrivalSeconds + (az * arrivalSeconds ** 2) / 2;
  if (!(height >= 0) || !Number.isFinite(height)) return null;
  // Remove the initial tangent in distance space: x - x0 - (vx0/vy0)*(y-y0).
  // This aligns location and direction while retaining the observed flight clock.
  const result = {
    distance,
    vy: start.vy,
    ay,
    lateralAcceleration: ax - (start.vx * ay) / start.vy,
    verticalAcceleration: az - (start.vz * ay) / start.vy,
    speedKph: Math.hypot(start.vx, start.vy, start.vz) * 1.09728,
    arrivalSeconds,
  };
  return Object.values(result).every(Number.isFinite) ? result : null;
}

export function averagePitchTrajectory(
  samples: readonly AlignedPitchTrajectory[],
): AlignedPitchTrajectory | null {
  if (samples.length === 0) return null;
  const mean = (key: keyof AlignedPitchTrajectory): number => {
    let sum = 0;
    let correction = 0;
    for (const sample of samples) {
      const value = sample[key] / samples.length - correction;
      const next = sum + value;
      correction = next - sum - value;
      sum = next;
    }
    return sum;
  };
  const distance = mean("distance");
  const vy = mean("vy");
  const ay = mean("ay");
  // The crossing of the mean trajectory is not the mean of individual arrival times.
  const arrivalSeconds = crossingTime(distance, vy, ay);
  if (arrivalSeconds === null) return null;
  return {
    distance,
    vy,
    ay,
    arrivalSeconds,
    lateralAcceleration: mean("lateralAcceleration"),
    verticalAcceleration: mean("verticalAcceleration"),
    speedKph: mean("speedKph"),
  };
}

export function comparePitchTrajectory(
  pitch: AlignedPitchTrajectory,
  reference: AlignedPitchTrajectory,
): PitchTrajectoryComparison | null {
  const t = reference.arrivalSeconds;
  const result = {
    xCm: (((pitch.lateralAcceleration - reference.lateralAcceleration) * t ** 2) / 2) * FT_CM,
    zCm: (((pitch.verticalAcceleration - reference.verticalAcceleration) * t ** 2) / 2) * FT_CM,
    arrivalMs: pitch.arrivalSeconds * 1000,
    timingDifferenceMs: (pitch.arrivalSeconds - t) * 1000,
    distanceToPlateCm: (pitch.distance + pitch.vy * t + (pitch.ay * t ** 2) / 2) * FT_CM,
    extrapolated: pitch.arrivalSeconds < t,
  };
  return [
    result.xCm,
    result.zCm,
    result.arrivalMs,
    result.timingDifferenceMs,
    result.distanceToPlateCm,
  ].every(Number.isFinite)
    ? result
    : null;
}

export function summarizeAngles(
  points: readonly {
    pitchType: string | null;
    vaaDegrees: number;
    haaDegrees: number;
    heightCm: number;
    sideCm: number;
  }[],
) {
  const groups = new Map<
    string | null,
    { n: number; v: number; h: number; v2: number; h2: number; z: number; x: number }
  >();
  for (const p of points) {
    const g = groups.get(p.pitchType) ?? { n: 0, v: 0, h: 0, v2: 0, h2: 0, z: 0, x: 0 };
    g.n++;
    const dv = p.vaaDegrees - g.v,
      dh = p.haaDegrees - g.h;
    g.v += dv / g.n;
    g.h += dh / g.n;
    g.v2 += dv * (p.vaaDegrees - g.v);
    g.h2 += dh * (p.haaDegrees - g.h);
    g.z += (p.heightCm - g.z) / g.n;
    g.x += (p.sideCm - g.x) / g.n;
    groups.set(p.pitchType, g);
  }
  return [...groups]
    .sort(([a], [b]) => ((a ?? "") < (b ?? "") ? -1 : (a ?? "") > (b ?? "") ? 1 : 0))
    .map(([pitchType, g]) => ({
      pitchType,
      pitches: g.n,
      vaaDegrees: g.v,
      haaDegrees: g.h,
      sdVaaDegrees: g.n < 2 ? null : Math.sqrt(Math.max(0, g.v2) / (g.n - 1)),
      sdHaaDegrees: g.n < 2 ? null : Math.sqrt(Math.max(0, g.h2) / (g.n - 1)),
      meanHeightCm: g.z,
      meanSideCm: g.x,
    }));
}

type Zone = { bottomFeet: number; topFeet: number; halfWidthFeet: number };
type Crossing = Pick<
  PitchTrajectoryInput,
  "crossPlateY" | "y0" | "z0" | "vy0" | "vz0" | "ay" | "az"
> & { crossPlateX: number | null; inZone: boolean | null };
/** Observed horizontal coordinate and height at the observed plane, in feet. */
export function locatePitch(row: Crossing, zone: Zone) {
  const { crossPlateX: x, crossPlateY: y, y0, z0, vy0, vz0, ay, az } = row;
  const { bottomFeet, topFeet } = zone;
  if (
    row.inZone === null ||
    x === null ||
    y === null ||
    y0 === null ||
    z0 === null ||
    vy0 === null ||
    vz0 === null ||
    ay === null ||
    az === null ||
    ![x, y, y0, z0, vy0, vz0, ay, az, bottomFeet, topFeet].every(Number.isFinite) ||
    !(zone.halfWidthFeet > 0) ||
    !Number.isFinite(zone.halfWidthFeet) ||
    bottomFeet < 0 ||
    topFeet <= bottomFeet ||
    y < 0
  )
    return null;
  const crossingSeconds = crossingTime(y0 - y, vy0, ay);
  if (crossingSeconds === null) return null;
  const z = z0 + vz0 * crossingSeconds + (az * crossingSeconds ** 2) / 2;
  const normalizedX = x / zone.halfWidthFeet,
    normalizedZ = (z - (bottomFeet + topFeet) / 2) / ((topFeet - bottomFeet) / 2);
  if (z < 0 || ![normalizedX, normalizedZ, x * FT_CM, z * FT_CM].every(Number.isFinite))
    return null;
  const bin = (value: number) => {
    const index = [-1, -1 / 3, 1 / 3, 1].findIndex((c) => value < c);
    return index < 0 ? 4 : index;
  };
  return {
    xFeet: x,
    zFeet: z,
    xCm: x * FT_CM,
    zCm: z * FT_CM,
    normalizedX,
    normalizedZ,
    crossingSeconds,
    bottomFeet,
    topFeet,
    inZone: row.inZone,
    cell: bin(normalizedZ) * 5 + bin(normalizedX),
  };
}

export function expectedCourse(
  row: PitchTrajectoryInput,
  location: NonNullable<ReturnType<typeof locatePitch>>,
  reference: AlignedPitchTrajectory | null,
  halfWidthFeet: number,
) {
  const { xFeet: x, zFeet: z, bottomFeet, topFeet, crossingSeconds } = location;
  const y = row.crossPlateY;
  let expectedXCm: number | null = null;
  let expectedZCm: number | null = null;
  let expectedInZone: boolean | null = null;
  let deltaMs: number | null = null;
  const start = reference === null ? null : pitchComparisonStart(row);
  if (start !== null && reference !== null && y !== null) {
    const r = reference;
    const distance = start.y - y;
    const expectedTime = crossingTime(distance, r.vy, r.ay);
    if (expectedTime !== null) {
      // Both clocks start at 50 ft. Restore this pitch's tangent there and use the season
      // reference curvature and crossing time for the counterfactual.
      const ex =
        start.x -
        (start.vx / start.vy) * distance +
        (r.lateralAcceleration * expectedTime ** 2) / 2;
      const ez =
        start.z -
        (start.vz / start.vy) * distance +
        (r.verticalAcceleration * expectedTime ** 2) / 2;
      const timeDifferenceMs = (crossingSeconds - start.seconds - expectedTime) * 1000;
      if (
        [ex * FT_CM, ez * FT_CM, (x - ex) * FT_CM, (z - ez) * FT_CM, timeDifferenceMs].every(
          Number.isFinite,
        )
      ) {
        expectedXCm = ex * FT_CM;
        expectedZCm = ez * FT_CM;
        expectedInZone = Math.abs(ex) <= halfWidthFeet && ez >= bottomFeet && ez <= topFeet;
        deltaMs = timeDifferenceMs;
      }
    }
  }
  return {
    expectedXCm,
    expectedZCm,
    expectedInZone,
    deltaMs,
    deltaXCm: expectedXCm === null ? null : x * FT_CM - expectedXCm,
    deltaZCm: expectedZCm === null ? null : z * FT_CM - expectedZCm,
  };
}
