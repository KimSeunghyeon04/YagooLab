import { openCommonDatabase } from "./analysis-database.js";
import { CommonSeasonRepository, AnalysisWorkspace } from "@bw/persistence";
import type { AppConfig, loadAnalysisConfig } from "./config.js";
import { AnalysisModelService } from "./analysis-model-service.js";
import { AnalysisModelJobManager } from "./jobs/analysis-model-job-manager.js";
import { AnalysisPreparationManager } from "./jobs/analysis-preparation-manager.js";

async function startAnalysisServices(
  config: Pick<AppConfig, "workspacePath" | "analysisAutoRefresh">,
  source: ReturnType<typeof openCommonDatabase>,
  workspace: AnalysisWorkspace,
) {
  const analysisModelJobs = new AnalysisModelJobManager(
    workspace.analysisModelJobs,
    new AnalysisModelService(source, workspace, config.workspacePath),
    undefined,
    undefined,
    (error) =>
      process.stderr.write(
        JSON.stringify({
          level: "error",
          event: "analysis_model_refresh_failed",
          message: error instanceof Error ? error.message : "Unknown model error",
        }) + "\n",
      ),
  );
  await analysisModelJobs.start();
  const analysisPreparation = new AnalysisPreparationManager(
    new CommonSeasonRepository(source),
    workspace.analysisPreparation,
    analysisModelJobs,
    undefined,
    (error) =>
      process.stderr.write(
        JSON.stringify({
          level: "error",
          event: "analysis_preparation_failed",
          message: error instanceof Error ? error.message : "Unknown refresh error",
        }) + "\n",
      ),
    config.analysisAutoRefresh,
  );

  return { analysisModelJobs, analysisPreparation };
}

export async function createAnalysisRuntime(config: ReturnType<typeof loadAnalysisConfig>) {
  const commonDatabase = openCommonDatabase(config);
  const workspace = await AnalysisWorkspace.open(config.workspacePath);
  try {
    const services = await startAnalysisServices(config, commonDatabase, workspace);
    if (config.analysisAutoRefresh) services.analysisPreparation.start();
    return {
      workspace,
      commonDatabase,
      ...services,
      async close() {
        try {
          await Promise.all([
            services.analysisPreparation.close(),
            services.analysisModelJobs.close(),
          ]);
        } finally {
          await commonDatabase.pool.end();
          await workspace.close();
        }
      },
    };
  } catch (error) {
    await commonDatabase.pool.end();
    await workspace.close();
    throw error;
  }
}
