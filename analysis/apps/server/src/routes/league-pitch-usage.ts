import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import {
  ApiErrorSchema,
  LeaguePitchUsageQuerySchema,
  LeaguePitchUsageSchema,
  type LeaguePitchUsage,
} from "@bw/contracts";
import { readLeaguePitchUsage } from "@bw/persistence";
import { BoundedReadCache } from "../bounded-read-cache.js";
import type { StatisticsSource } from "@bw/persistence";

export const leaguePitchUsageRoutes: FastifyPluginAsyncTypebox<
  { pool: StatisticsSource } & {
    onPrepare?: (prepare: (season: number, signal: AbortSignal) => Promise<void>) => void;
  }
> = async (app, { pool, onPrepare }) => {
  const cache = new BoundedReadCache<LeaguePitchUsage>(512 * 1024, 64, 300_000);
  onPrepare?.(async (season) => {
    await readLeaguePitchUsage(pool, { season, competition: "regular" }, cache);
  });
  app.addHook("onClose", async () => cache.clear());
  app.get(
    "/api/v2/analysis/league-pitch-usage",
    {
      schema: {
        querystring: LeaguePitchUsageQuerySchema,
        response: { 200: LeaguePitchUsageSchema, 400: ApiErrorSchema, 500: ApiErrorSchema },
      },
    },
    (request) => readLeaguePitchUsage(pool, request.query, cache),
  );
};
