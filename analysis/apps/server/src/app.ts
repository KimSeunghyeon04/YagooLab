import { Type } from "@sinclair/typebox";
import { ObservedExpectancySchema, ObservedGameSchema } from "@bw/contracts";
import { observedGame, observedExpectancy } from "@bw/persistence";
import { apiError } from "./routes/http.js";
import { LeagueCatalogSchema, type League } from "@bw/contracts";
import { inLeague } from "./league-context.js";
import { readLeague } from "./league-profile.js";
import { leagueConfigs } from "./config.js";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import Fastify, { type FastifyInstance, type FastifyServerFactory } from "fastify";
import { CommonReplayRepository } from "@bw/persistence";
import type { loadAnalysisConfig } from "./config.js";
import { installHttpErrorHandler } from "./http-error-handler.js";
import { installLocalRequestBoundary } from "./local-request-boundary.js";
import { ReplayService } from "./replay-service.js";
import { replayRoutes } from "./routes/replay.js";
import { playerStatisticsRoutes } from "./routes/player-statistics.js";
import { analysisRoutes } from "./routes/analysis.js";
import { analysisModelRoutes } from "./routes/analysis-models.js";
import { analysisPreparationRoutes } from "./routes/analysis-preparation.js";
import { analysisSystemRoutes } from "./routes/system.js";
import { createAnalysisRuntime } from "./runtime.js";

function baseApp(serverFactory?: FastifyServerFactory, primary?: string) {
  const app = Fastify({
    logger: { level: process.env.LOG_LEVEL?.trim() || "info" },
    trustProxy: false,
    ...(primary
      ? {
          rewriteUrl: (request: { url?: string | undefined }) => {
            const url = request.url ?? "/";
            if (url.split("?")[0] === "/api/v2/leagues") return url;
            const scoped = /^\/api\/leagues\/([a-z][a-z0-9-]{0,39})(\/v2\/.*)$/.exec(url);
            if (scoped) return "/" + scoped[1] + "/api" + scoped[2];
            return url.startsWith("/api/v2/") || url.startsWith("/health/")
              ? "/" + primary + url
              : url;
          },
        }
      : {}),
    ...(serverFactory === undefined ? {} : { serverFactory }),
  }).withTypeProvider<TypeBoxTypeProvider>();
  installHttpErrorHandler(app);
  installLocalRequestBoundary(app);
  return app;
}
type AnalysisRuntime = Awaited<ReturnType<typeof createAnalysisRuntime>>;
function registerAnalysis(
  app: FastifyInstance,

  runtime: AnalysisRuntime,
  shared: AnalysisRuntime["commonDatabase"],
) {
  app.register(analysisRoutes, {
    statisticsSource: shared,

    references: runtime.workspace.pitchReferences,
    disciplinePrepared: runtime.workspace.disciplinePrepared,
    calibrations: runtime.workspace.pitchCalibrations,
    summaries: runtime.workspace.analysisCoverage,
    runModels: runtime.workspace.runExpectancy,
    parkModels: runtime.workspace.parkEnvironment,
    qualityModels: runtime.workspace.pitchQuality,
    matchupModels: runtime.workspace.matchupModels,
    ...(runtime.analysisPreparation === undefined
      ? {}
      : { preparation: runtime.analysisPreparation }),
  });
  if (runtime.analysisModelJobs !== undefined)
    app.register(analysisModelRoutes, { jobs: runtime.analysisModelJobs });
}
export function createAnalysisApp(
  config: ReturnType<typeof loadAnalysisConfig>,
  runtime: AnalysisRuntime,
  serverFactory?: FastifyServerFactory,
): FastifyInstance {
  const app = baseApp(serverFactory);
  attachRoutes(app, config, runtime);
  return app;
}
function attachRoutes(
  app: FastifyInstance,
  config: ReturnType<typeof loadAnalysisConfig>,
  runtime: AnalysisRuntime,
  recordsOnly = false,
) {
  const shared = runtime.commonDatabase;
  app.register(analysisSystemRoutes, { config, source: shared });
  app.register(analysisPreparationRoutes, { preparation: runtime.analysisPreparation });
  app.addHook("onClose", async () => runtime.close());
  if (recordsOnly) {
    app.register(playerStatisticsRoutes, { pool: shared, recordsOnly });
    return;
  }
  const repository = new CommonReplayRepository(shared);
  const replayService = new ReplayService(repository);
  app.register(replayRoutes, { repository, replayService });
  registerAnalysis(app, runtime, shared);
  app.addHook("onClose", async () => replayService.close());
}

export async function createLeagueApp(serverFactory?: FastifyServerFactory) {
  const configs = leagueConfigs(),
    primary = configs[0]?.key;
  if (!primary) throw Error("No analysis league");
  const app = baseApp(serverFactory, primary);
  const leagues: League[] = [];
  for (const config of configs) {
    const { context, label, partial, observations } = await readLeague(config);
    leagues.push({
      key: context.key,
      recordsOnly: context.recordsOnly,
      ...(observations.length ? { observations } : {}),
      label,
      partial,
      first: context.rules.first,
      zones: context.rules.zones,
      baseline: context.rules.baseline,
    });
    app.register(
      async (child) => {
        child.addHook("onRequest", (_request, _reply, next) => inLeague(context, next));
        if (partial.length)
          child.addHook("preHandler", async (request, reply) => {
            if (!request.routeOptions.url?.includes("/analysis/statistics/")) return;
            const q = request.query;
            const years = ["season", "compareSeason"].flatMap((k) =>
              typeof q === "object" && q !== null && Reflect.has(q, k)
                ? [Number(Reflect.get(q, k))]
                : [],
            );
            if (!years.length || years.some((year) => partial.includes(year)))
              return reply
                .code(422)
                .send(
                  apiError(
                    request.id,
                    "partial_records",
                    "domain",
                    "일부 공식 기록이 제공되지 않았습니다. 제공 기록에서 확인하세요.",
                    false,
                  ),
                );
          });
        await inLeague(context, async () => {
          const runtime = await createAnalysisRuntime(
            context.recordsOnly ? { ...config, analysisAutoRefresh: false } : config,
          );
          attachRoutes(child, config, runtime, context.recordsOnly);
          if (observations.length) {
            const host = child.withTypeProvider<TypeBoxTypeProvider>();
            host.get(
              "/api/v2/analysis/observed-expectancy",
              {
                schema: {
                  querystring: Type.Object(
                    { season: Type.Integer({ minimum: 1000, maximum: 2200 }) },
                    { additionalProperties: false },
                  ),
                  response: { 200: ObservedExpectancySchema },
                },
              },
              (r) => observedExpectancy(runtime.commonDatabase, r.query.season),
            );
            host.get(
              "/api/v2/analysis/observed-game",
              {
                schema: {
                  querystring: Type.Object(
                    {
                      game: Type.String({ minLength: 1, maxLength: 512 }),
                      revision: Type.Integer({ minimum: 1 }),
                    },
                    { additionalProperties: false },
                  ),
                  response: { 200: ObservedGameSchema },
                },
              },
              (r) => observedGame(runtime.commonDatabase, r.query.game, r.query.revision),
            );
          }
        });
      },
      { prefix: "/" + context.key },
    );
  }
  app.get(
    "/api/v2/leagues",
    { schema: { response: { 200: LeagueCatalogSchema } } },
    async () => leagues,
  );
  return app;
}
