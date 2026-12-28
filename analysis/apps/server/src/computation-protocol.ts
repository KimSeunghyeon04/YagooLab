import type { RunModelComputation, RunModel } from "./run-model-computation.js";
import type {
  PitchAnalysisSample,
  PitchReference,
  PitchCalibrationSeason,
  ParkEnvironmentRow,
  ParkEnvironmentModel,
  PitchQualityRow,
  PitchQualityModel,
  PitchQualityResponse,
  AnalysisScope,
  MatchupModel,
  MatchupModelResponse,
  MatchupQuery,
  PitchAnglesResponse,
  PitchReleaseGroup,
  AnalysisScopeQuery,
  WorkloadAppearance,
  WorkloadComparisonCell,
  WorkloadComparisonResponse,
} from "@bw/contracts";
import type { PitchAnalysisRow } from "@bw/persistence";

// Internal messages connect this executable's own modules. External documents and commands
// are strictly decoded by the same public compiler/command entry points in either executor.
export type Computation =
  | {
      kind: "workload_comparison";
      query: AnalysisScopeQuery;
      scope: AnalysisScope;
      pitcherId: string;
      sourceHash: string;
      history: readonly WorkloadAppearance[];
      cells: readonly WorkloadComparisonCell[];
    }
  | {
      kind: "pitch_angles";
      rows: readonly PitchAnalysisRow[];
      scope: AnalysisScope;
      pitcherId: string;
      sourceHash: string;
    }
  | {
      kind: "pitch_release";
      rows: readonly PitchAnalysisRow[];
    }
  | {
      kind: "matchup_summary";
      query: MatchupQuery;
      scope: AnalysisScope;
      sourceHash: string;
      pitcherRows: readonly PitchQualityRow[];
      batterRows: readonly PitchQualityRow[];
      model: MatchupModel | null;
      modelHash: string | null;
    }
  | {
      kind: "pitch_quality_model";
      rows: readonly PitchQualityRow[];
      through: number;
      sourceHash: string;
    }
  | {
      kind: "pitch_quality_summary";
      rows: readonly PitchQualityRow[];
      scope: AnalysisScope;
      pitcherId: string;
      sourceHash: string;
      model: PitchQualityModel | null;
      modelHash: string | null;
    }
  | { kind: "park_model"; rows: readonly ParkEnvironmentRow[]; through: number; sourceHash: string }
  | RunModelComputation
  | { kind: "warmup" }
  | {
      kind: "pitch_calibration";
      season: number;
      sourceHash: string;
      rows: readonly PitchAnalysisRow[];
      previous: PitchCalibrationSeason | null;
    }
  | {
      kind: "pitch_reference";
      rows: readonly PitchAnalysisRow[];
      calibration?: PitchCalibrationSeason;
    }
  | {
      kind: "pitch_sample";
      season: number;
      pitcherId: string;
      sourceHash: string;
      rows: readonly PitchAnalysisRow[];
      reference: PitchReference["reference"];
      calibration: PitchCalibrationSeason;
      releaseRows?: readonly PitchAnalysisRow[];
    };
export type ComputationResult =
  | { kind: "workload_comparison"; value: WorkloadComparisonResponse }
  | { kind: "pitch_angles"; value: PitchAnglesResponse }
  | { kind: "pitch_release"; value: PitchReleaseGroup[] }
  | { kind: "matchup_summary"; value: MatchupModelResponse }
  | { kind: "pitch_quality_model"; value: PitchQualityModel }
  | { kind: "pitch_quality_summary"; value: PitchQualityResponse }
  | { kind: "park_model"; value: ParkEnvironmentModel }
  | { kind: "run_model"; value: RunModel }
  | { kind: "warmup"; value: null }
  | { kind: "pitch_reference"; value: PitchReference["reference"] }
  | { kind: "pitch_calibration"; value: PitchCalibrationSeason }
  | { kind: "pitch_sample"; value: PitchAnalysisSample };
export type ComputationReply =
  | { id: number; ok: true; result: ComputationResult }
  | {
      id: number;
      ok: false;
      error: string;
    };
export interface ComputationRequest {
  id: number;
  input: Computation;
  append: boolean;
  complete: boolean;
}

export interface ComputationRunner {
  run(input: Computation, signal?: AbortSignal): Promise<ComputationResult>;
}
