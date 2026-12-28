import { PITCH_SEQUENCE_PLANE_FEET } from "@bw/contracts";
import type {
  PitchSequenceRow,
  PitchSequenceQuery,
  PitchSequenceResponse,
  AnalysisScope,
  PitchReleaseGroup,
} from "@bw/contracts";
import { pitchPairs } from "@bw/engine/pitch-sequence.js";
export { pitchPositionAtPlane } from "@bw/engine/pitch-sequence.js";
import { matchesPitchOutcome } from "./pitch-outcomes.js";
export function analyzePitchSequences(
  query: PitchSequenceQuery,
  pitcherId: string,
  scope: AnalysisScope,
  sourceHash: string,
  input: readonly PitchSequenceRow[],
  releaseGroups: readonly PitchReleaseGroup[] = [],
): PitchSequenceResponse {
  const planeYFeet = PITCH_SEQUENCE_PLANE_FEET;
  const result = pitchPairs(
    input,
    pitcherId,
    planeYFeet,
    (previous, current) =>
      matchesPitchOutcome(current, query) &&
      (query.previousType === undefined || query.previousType === previous.pitchType) &&
      (query.cohort !== "discipline" || current.eligible),
  );
  return {
    query,
    pitcherId,
    scope,
    sourceHash,
    planeYFeet,
    releaseGroups: [...releaseGroups],
    ...result,
  };
}
