import { qualityByType } from "@bw/engine/pitch-quality.js";
import type {
  PitchQualityModel,
  PitchQualityRow,
  PitchQualityResponse,
  AnalysisScope,
} from "@bw/contracts";
import { prepareQualityRows, qualityCohort } from "./pitch-quality-features.js";
import { prepareQualityPredictors } from "@bw/engine/pitch-quality-target.js";

export function summarizePitchQuality(
  rows: readonly PitchQualityRow[],
  scope: AnalysisScope,
  pitcherId: string,
  sourceHash: string,
  model: PitchQualityModel | null,
  modelHash: string | null,
): PitchQualityResponse {
  const compatible = scope.competition === "regular" && model?.trainedThrough === scope.season - 1,
    usable = compatible ? model : null,
    prepared = prepareQualityRows(rows, usable !== null),
    cohort = usable === null ? null : qualityCohort(prepared, usable.preprocessing),
    samples = cohort?.samples ?? [];
  const predictors =
    usable === null
      ? []
      : prepareQualityPredictors(
          samples,
          usable.preprocessing,
          usable.targets.map((target) => (target.adopted ? target.fitted : null)),
        );
  const evaluated =
    cohort === null
      ? prepared.filter((r) => r.eligible).map((row) => ({ row, key: "", features: [] }))
      : samples;
  return {
    version: 1,
    scope,
    pitcherId,
    sourceHash,
    modelHash: usable === null ? null : modelHash,
    trainedThrough: usable?.trainedThrough ?? null,
    status:
      scope.competition !== "regular"
        ? "scope_mismatch"
        : usable === null
          ? "model_unavailable"
          : usable.targets.some((m) => m.adopted)
            ? "ready"
            : "not_adopted",
    coverage: cohort?.coverage ?? {
      actual: rows.length,
      ineligible: rows.filter((r) => !r.eligible).length,
      missing: 0,
      calibrationUnsupported: 0,
      outOfSupport: 0,
      modelUnavailable: rows.filter((r) => r.eligible).length,
      used: 0,
    },
    models:
      usable?.targets.map((m) => ({
        target: m.target,
        adopted: m.adopted,
        kind: m.fitted.kind,
        evaluation: m.evaluation,
      })) ?? [],
    groups: qualityByType(rows, evaluated, {
      swing: predictors[0] ?? null,
      whiff: predictors[1] ?? null,
      calledStrike: predictors[2] ?? null,
    }),
  };
}
