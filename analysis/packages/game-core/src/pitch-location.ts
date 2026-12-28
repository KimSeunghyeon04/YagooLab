import type { DisciplineRow } from "@bw/contracts";
import { locatePitch } from "@bw/engine/pitch-trajectory.js";
import { resolveBatterStrikeZone } from "./strike-zone.js";
type Input = Pick<
  DisciplineRow,
  | "season"
  | "batterHeightCm"
  | "supported"
  | "trackingId"
  | "inZone"
  | "crossPlateX"
  | "crossPlateY"
  | "y0"
  | "z0"
  | "vy0"
  | "vz0"
  | "ay"
  | "az"
>;
/** Actual observed course. This intentionally does not apply the middle-plane shape calibration. */
export function observedPitchLocation(row: Input) {
  if (!row.supported || row.trackingId === null) return null;
  const zone = resolveBatterStrikeZone(row.season, row.batterHeightCm);
  return zone === null ? null : locatePitch(row, zone);
}
