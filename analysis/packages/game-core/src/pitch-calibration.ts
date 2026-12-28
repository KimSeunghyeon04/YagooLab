import {
  PITCH_CALIBRATION_PARAMETERS as parameters,
  type PitchCalibrationProfile,
} from "@bw/contracts";
import {
  fitPitchCalibration as fit,
  pitchCalibrationWindowStart as start,
  type PitchCalibrationCell,
} from "@bw/engine/pitch-calibration.js";
export type { PitchCalibrationCell };
export function pitchCalibrationWindowStart(asOf: string) {
  return start(asOf, parameters.windowDays);
}
export function fitPitchCalibration(
  cells: readonly PitchCalibrationCell[],
  asOf: string,
  parkUniverse: readonly string[],
  anchorPark: string,
): Omit<PitchCalibrationProfile, "inputHash"> {
  return fit(cells, asOf, parkUniverse, anchorPark, parameters);
}
