import { createHash } from "node:crypto";
import {
  canonicalStringify,
  PITCH_CALIBRATION_PARAMETERS,
  type PitchCalibrationCoefficient,
  type PitchCalibrationProfile,
  type PitchCalibrationSeason,
  type PitchCalibrationStatus,
} from "@bw/contracts";
import {
  aggregateCalibrationCells,
  alignPitchTrajectory,
  fitPitchCalibration,
  pitchCalibrationWindowStart,
  type AlignedPitchTrajectory,
  type PitchCalibrationCell,
} from "@bw/game-core";
import type { PitchAnalysisRow } from "./pitch-analysis-repository.js";
import { calibrationAnchor, standardAnalysisVenueIds } from "./analysis-venues.js";
const universe = standardAnalysisVenueIds;
export const pitchCalibrationHash = (value: unknown): string =>
  createHash("sha256").update(canonicalStringify(value)).digest("hex");

export function middlePlaneTrajectory(row: PitchAnalysisRow): AlignedPitchTrajectory | null {
  return row.supported && row.trackingId !== null
    ? alignPitchTrajectory({ ...row, crossPlateY: PITCH_CALIBRATION_PARAMETERS.plateYFeet })
    : null;
}

export function preparePitchCalibrationCells(
  rows: readonly (PitchAnalysisRow & { parkId?: string | null })[],
): PitchCalibrationCell[] {
  return aggregateCalibrationCells(
    rows,
    PITCH_CALIBRATION_PARAMETERS.minCellPitches,
    (row) => row.parkId ?? null,
    middlePlaneTrajectory,
  );
}
export function calculatePitchCalibration(
  season: number,
  sourceHash: string,
  rows: readonly PitchAnalysisRow[],
  previous: PitchCalibrationSeason | null = null,
): PitchCalibrationSeason {
  const dates = [...new Set(rows.map((r) => r.gameDate))].sort();
  const cells = preparePitchCalibrationCells(rows);
  const days = new Map<string, PitchCalibrationCell[]>();
  for (const cell of cells) {
    const group = days.get(cell.gameDate) ?? [];
    group.push(cell);
    days.set(cell.gameDate, group);
  }
  // Hash each day's aggregates once. A new game leaves earlier training windows
  // unchanged; a correction invalidates exactly the windows containing its cells.
  const dayHashes = [...days]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([date, group]) => [date, pitchCalibrationHash(group)] as const);
  const reuse = new Map(
    (previous?.season === season ? previous.profiles : []).map((p) => [p.asOf, p]),
  );
  const parks = universe(season);
  const profiles = dates.map((asOf): PitchCalibrationProfile => {
    const windowStart = pitchCalibrationWindowStart(asOf);
    const fingerprints = dayHashes.filter(
      ([date]) => date >= windowStart && date < asOf && date.startsWith(`${season}-`),
    );
    const inputHash = pitchCalibrationHash({
      parameters: PITCH_CALIBRATION_PARAMETERS,
      season,
      asOf,
      parks,
      fingerprints,
    });
    const known = reuse.get(asOf);
    if (known?.inputHash === inputHash) return structuredClone(known);
    return { ...fitPitchCalibration(cells, asOf, parks, calibrationAnchor(season)), inputHash };
  });
  return { modelVersion: PITCH_CALIBRATION_PARAMETERS.modelVersion, season, sourceHash, profiles };
}

export function pitchCalibrationLookup(calibration: PitchCalibrationSeason) {
  const values = new Map<string, Map<string, PitchCalibrationCoefficient>>();
  for (const profile of calibration.profiles) {
    if (profile.status === "ready")
      values.set(profile.asOf, new Map(profile.coefficients.map((c) => [c.parkId, c])));
  }
  return (
    row: PitchAnalysisRow,
  ): { status: PitchCalibrationStatus; coefficient: PitchCalibrationCoefficient | null } => {
    const parkId = row.parkId ?? null;
    if (parkId === null) return { status: "unsupported_park", coefficient: null };
    const coefficient = values.get(row.gameDate)?.get(parkId) ?? null;
    return { status: coefficient === null ? "insufficient_data" : "applied", coefficient };
  };
}

export function validPitchCalibrationSeason(value: PitchCalibrationSeason): boolean {
  const parks = universe(value.season);
  let previous = "";
  return value.profiles.every((p) => {
    if (
      p.asOf <= previous ||
      !p.asOf.startsWith(`${value.season}-`) ||
      p.windowStart !== pitchCalibrationWindowStart(p.asOf) ||
      (p.lastTrainingDate !== null &&
        (p.lastTrainingDate < p.windowStart || p.lastTrainingDate >= p.asOf))
    )
      return false;
    previous = p.asOf;
    if (p.status !== "ready") return p.coefficients.length === 0 && p.covariance.length === 0;
    return (
      p.coefficients.length === parks.length &&
      p.coefficients.every(
        (c, i) =>
          c.parkId === parks[i] &&
          c.games >= PITCH_CALIBRATION_PARAMETERS.minGames &&
          c.pitchers >= PITCH_CALIBRATION_PARAMETERS.minPitchers,
      ) &&
      p.covariance.length === parks.length * 2 &&
      p.covariance.every((row) => row.length === parks.length * 2)
    );
  });
}
