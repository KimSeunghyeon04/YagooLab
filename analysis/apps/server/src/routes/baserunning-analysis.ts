import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { Type } from "@sinclair/typebox";
import {
  ApiErrorSchema,
  AnalysisScopeQuerySchema,
  BaserunningResponseSchema,
  type BaserunningResponse,
} from "@bw/contracts";
import { BaserunningAnalysisRepository, type StatisticsSource } from "@bw/persistence";
import { BoundedReadCache } from "../bounded-read-cache.js";
export const baserunningAnalysisRoutes: FastifyPluginAsyncTypebox<{
  pool: StatisticsSource;
}> = async (app, { pool }) => {
  const summaries = new BoundedReadCache<
    Pick<BaserunningResponse, "players" | "teams" | "sourceHash">
  >(8 * 1024 * 1024, 16, 300_000);
  const repository = new BaserunningAnalysisRepository(pool, summaries),
    response = { 200: BaserunningResponseSchema, 400: ApiErrorSchema, 500: ApiErrorSchema };
  app.get(
    "/api/v2/analysis/baserunning",
    { schema: { querystring: AnalysisScopeQuerySchema, response } },
    (request) => repository.read(request.query),
  );
  app.get(
    "/api/v2/analysis/baserunning/:playerId",
    {
      schema: {
        params: Type.Object(
          { playerId: Type.String({ minLength: 1, maxLength: 200 }) },
          { additionalProperties: false },
        ),
        querystring: AnalysisScopeQuerySchema,
        response,
      },
    },
    (request) => repository.read(request.query, request.params.playerId),
  );
};
