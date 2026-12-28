import {
  summarizePitchQuality,
  summarizeMatchupModel,
  analyzePitchAngles,
  estimatePitchReleases,
  comparePitcherWorkload,
  trainParkEnvironment,
} from "@bw/game-core";
import {
  trainPitchQualityFromFacts,
  preparePitchAnalysisReference,
  calculatePitchAnalysisSample,
  calculatePitchCalibration,
} from "@bw/persistence";
import type { Computation, ComputationResult } from "./computation-protocol.js";

const { computeRunModel }: typeof import("./run-model-computation.js") = await import(
  new URL(
    import.meta.url.endsWith(".ts") ? "./run-model-computation.ts" : "./run-model-computation.js",
    import.meta.url,
  ).href
);

export function compute(input: Computation): ComputationResult | Promise<ComputationResult> {
  switch (input.kind) {
    case "workload_comparison":
      return {
        kind: input.kind,
        value: comparePitcherWorkload(
          input.query,
          input.scope,
          input.pitcherId,
          input.sourceHash,
          input.history,
          input.cells,
        ),
      };
    case "pitch_angles":
      return {
        kind: input.kind,
        value: analyzePitchAngles(input.rows, input.scope, input.pitcherId, input.sourceHash),
      };
    case "pitch_release":
      return { kind: input.kind, value: estimatePitchReleases(input.rows) };
    case "matchup_summary":
      return {
        kind: input.kind,
        value: summarizeMatchupModel(
          input.query,
          input.scope,
          input.sourceHash,
          input.pitcherRows,
          input.batterRows,
          input.model,
          input.modelHash,
        ),
      };
    case "pitch_quality_model":
      return {
        kind: input.kind,
        value: trainPitchQualityFromFacts(input.rows, input.sourceHash, input.through),
      };
    case "pitch_quality_summary":
      return {
        kind: input.kind,
        value: summarizePitchQuality(
          input.rows,
          input.scope,
          input.pitcherId,
          input.sourceHash,
          input.model,
          input.modelHash,
        ),
      };
    case "park_model":
      return {
        kind: "park_model",
        value: trainParkEnvironment(input.rows, input.sourceHash, input.through),
      };
    case "run_model":
      return { kind: "run_model", value: computeRunModel(input) };
    case "warmup":
      return { kind: "warmup", value: null };
    case "pitch_reference":
      return {
        kind: input.kind,
        value: preparePitchAnalysisReference(input.rows, input.calibration ?? null),
      };
    case "pitch_calibration":
      return {
        kind: input.kind,
        value: calculatePitchCalibration(
          input.season,
          input.sourceHash,
          input.rows,
          input.previous,
        ),
      };
    case "pitch_sample":
      return {
        kind: input.kind,
        value: calculatePitchAnalysisSample(
          input.season,
          input.pitcherId,
          input.sourceHash,
          input.rows,
          input.reference,
          input.calibration,
          input.releaseRows,
        ),
      };
  }
}
