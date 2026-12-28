import type { StatisticsSource } from "@bw/persistence";
import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import type {
  AnalysisCoverageWorkspace,
  DisciplinePreparedWorkspace,
  PitchReferenceWorkspace,
  PitchCalibrationWorkspace,
  RunExpectancyWorkspace,
  ParkEnvironmentWorkspace,
  PitchQualityWorkspace,
  MatchupModelWorkspace,
  PitchOutcomeSnapshot,
} from "@bw/persistence";
import { createPitchAnalysisComputation } from "../pitch-analysis-computation.js";
import { ComputationPool } from "../computation-pool.js";
import { BoundedReadCache } from "../bounded-read-cache.js";
import { pitchAnalysisRoutes } from "./pitch-analysis.js";
import { batterDisciplineRoutes } from "./batter-discipline.js";
import { analysisCoverageRoutes } from "./analysis-coverage.js";
import { playerStatisticsRoutes } from "./player-statistics.js";
import { batterProfileRoutes } from "./batter-profile.js";
import { pitcherChangesRoutes } from "./pitcher-changes.js";
import { pitchSequenceRoutes } from "./pitch-sequences.js";
import { baserunningAnalysisRoutes } from "./baserunning-analysis.js";
import { pitcherWorkloadRoutes } from "./pitcher-workload.js";
import { matchupRoutes } from "./matchups.js";
import { runValueRoutes } from "./run-value.js";
import { pitchQualityRoutes } from "./pitch-quality.js";
import { parkEnvironmentRoutes } from "./park-environment.js";
import { pitchLocationRoutes } from "./pitch-location.js";
import { pitchAnglesRoutes } from "./pitch-angles.js";
import { pitchReleaseRoutes } from "./pitch-release.js";
import { leaguePitchUsageRoutes } from "./league-pitch-usage.js";
import type { AnalysisPreparationManager } from "../jobs/analysis-preparation-manager.js";

type Options = {
  statisticsSource: StatisticsSource;

  summaries: Pick<AnalysisCoverageWorkspace, "read" | "write">;
  references: Pick<PitchReferenceWorkspace, "getOrCreate">;
  disciplinePrepared: Pick<DisciplinePreparedWorkspace, "read" | "write">;
  calibrations: Pick<PitchCalibrationWorkspace, "getOrCreate">;
  runModels: Pick<RunExpectancyWorkspace, "read" | "readCount" | "readWin">;
  qualityModels: Pick<PitchQualityWorkspace, "read">;
  matchupModels: Pick<MatchupModelWorkspace, "read">;
  parkModels: Pick<ParkEnvironmentWorkspace, "read">;
  preparation?: Pick<AnalysisPreparationManager, "attachReadPreparation">;
};
/** Composition only: trajectory and fixed-model consumers share a bounded CPU pool. */
export const analysisRoutes: FastifyPluginAsyncTypebox<Options> = async (app, context) => {
  const workers = new ComputationPool(1, 16);
  const computation = createPitchAnalysisComputation(workers);
  const outcomeSamples = new BoundedReadCache<PitchOutcomeSnapshot>(16 * 1024 * 1024, 32, 300_000);
  const prepareSeason: ((season: number, signal: AbortSignal) => Promise<void>)[] = [];
  const analysisSource = context.statisticsSource;
  await app.register(playerStatisticsRoutes, {
    pool: analysisSource,
    onPrepare: (prepare) => prepareSeason.push(prepare),
  });
  await app.register(leaguePitchUsageRoutes, {
    pool: analysisSource,
    onPrepare: (prepare) => prepareSeason.push(prepare),
  });
  await app.register(pitchAnalysisRoutes, {
    ...context,
    pool: analysisSource,
    computation,
    onPrepare: (prepare) => prepareSeason.push(prepare),
  });
  await app.register(batterDisciplineRoutes, {
    pool: analysisSource,
    references: context.references,
    disciplinePrepared: context.disciplinePrepared,
    computeReference: computation.reference,
    onPrepare: (prepare) => prepareSeason.push(prepare),
  });
  await app.register(analysisCoverageRoutes, {
    pool: analysisSource,
    calibrations: context.calibrations,
    calibrate: computation.calibration,
    summaries: context.summaries,
    onPrepare: (prepare) => prepareSeason.push(prepare),
  });
  if (context.preparation !== undefined) {
    const detach = context.preparation.attachReadPreparation(async (season, signal) => {
      const errors: unknown[] = [];
      for (const prepare of prepareSeason) {
        signal.throwIfAborted();
        try {
          await prepare(season, signal);
        } catch (error: unknown) {
          signal.throwIfAborted();
          errors.push(error);
        }
      }
      if (errors.length > 0)
        throw new AggregateError(errors, `${season} season reads preparation failed`);
    });
    app.addHook("preClose", async () => detach());
  }
  await app.register(pitchLocationRoutes, { pool: analysisSource, outcomeSamples });
  await app.register(pitchAnglesRoutes, { pool: analysisSource, computation: workers });
  await app.register(pitchReleaseRoutes, { pool: analysisSource, computation: workers });
  await app.register(runValueRoutes, { pool: analysisSource, models: context.runModels });
  await app.register(pitchQualityRoutes, {
    pool: analysisSource,
    models: context.qualityModels,
    computation: workers,
  });
  await app.register(parkEnvironmentRoutes, { pool: analysisSource, models: context.parkModels });
  await app.register(matchupRoutes, {
    pool: analysisSource,
    models: context.matchupModels,
    computation: workers,
  });
  await app.register(pitcherWorkloadRoutes, { pool: analysisSource, computation: workers });
  await app.register(baserunningAnalysisRoutes, { pool: analysisSource });
  await app.register(pitchSequenceRoutes, { pool: analysisSource, computation: workers });
  await app.register(pitcherChangesRoutes, { ...context, pool: analysisSource, computation });
  await app.register(batterProfileRoutes, { pool: analysisSource, outcomeSamples });
  app.addHook("onClose", async () => {
    outcomeSamples.clear();
    await workers.close();
  });
};
