import type { PitchCall, PlateResult } from "@bw/contracts";

export function isFoulPitchCall(call: PitchCall): boolean {
  return call === "foul" || call === "foul_bunt" || call === "foul_tip";
}

export function isHit(result: PlateResult): boolean {
  return result === "single" || result === "double" || result === "triple" || result === "home_run";
}
