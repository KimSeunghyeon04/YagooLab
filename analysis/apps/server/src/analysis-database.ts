import { activeContext } from "./league-context.js";
import { Pool } from "pg";
import type { StatisticsSource } from "@bw/persistence";
import type { AppConfig } from "./config.js";

type AnalysisConfig = AppConfig;

export function openCommonDatabase(config: AnalysisConfig, max = 4, verify = true) {
  const shared = config.statisticsDatabase;

  const { datasetId, ...connection } = shared;
  const pool = new Pool({
    ...connection,
    options: "-c default_transaction_read_only=on",
    max,
    connectionTimeoutMillis: 5000,
  });
  pool.on("error", (error) =>
    process.stderr.write(
      JSON.stringify({ level: "error", event: "analysis_db_idle_error", message: error.message }) +
        "\n",
    ),
  );
  const scope = verify ? activeContext() : undefined;
  let accepted = scope?.snapshot;
  return {
    pool,
    datasetId,
    async acceptsSnapshot(id: string) {
      if (!scope || accepted === id) return true;
      const { readLeague } = await import("./league-profile.js");
      const profile = await readLeague(config);
      if (
        profile.context.snapshot !== id ||
        profile.context.recordsOnly !== scope.recordsOnly ||
        JSON.stringify(profile.context.rules) !== JSON.stringify(scope.rules)
      )
        return false;
      accepted = id;
      return true;
    },
  };
}

export function openTrainingDatabase(config: AnalysisConfig): {
  pool: Pool;
  source: StatisticsSource;
} {
  const common = openCommonDatabase(config, 1);
  return { pool: common.pool, source: common };
}
