import {
  ApiErrorSchema,
  ReplayCatalogCalendarSchema,
  ReplayCatalogPageSchema,
  ReplayCatalogQuerySchema,
  ReplayFramePageSchema,
  ReplayFramesQuerySchema,
  ReplayManifestSchema,
  RevisionCatalogSchema,
} from "@bw/contracts";
import { type CommonReplayRepository } from "@bw/persistence";
import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import type { RouteContext } from "./context.js";
import { GameParamsSchema, RevisionParamsSchema } from "./schemas.js";

export const replayRoutes: FastifyPluginAsyncTypebox<
  Pick<RouteContext, "replayService"> & {
    repository: Pick<CommonReplayRepository, "calendar" | "catalog" | "revisions">;
  }
> = async (app, context) => {
  app.get(
    "/api/v2/replay/games",
    {
      schema: { querystring: ReplayCatalogQuerySchema, response: { 200: ReplayCatalogPageSchema } },
    },
    async (request) => context.repository.catalog(request.query),
  );
  app.get(
    "/api/v2/replay/calendar",
    { schema: { response: { 200: ReplayCatalogCalendarSchema } } },
    async () => context.repository.calendar(),
  );
  app.get(
    "/api/v2/games/:gameId/revisions",
    {
      schema: {
        params: GameParamsSchema,
        response: { 200: RevisionCatalogSchema, 404: ApiErrorSchema },
      },
    },
    async (request) => context.repository.revisions(request.params.gameId),
  );

  app.get(
    "/api/v2/games/:gameId/revisions/:revision/replay-manifest",
    {
      schema: {
        params: RevisionParamsSchema,
        response: { 200: ReplayManifestSchema, 404: ApiErrorSchema, 500: ApiErrorSchema },
      },
    },
    async (request) =>
      context.replayService.manifest(request.params.gameId, request.params.revision),
  );

  app.get(
    "/api/v2/games/:gameId/revisions/:revision/replay-frames",
    {
      schema: {
        params: RevisionParamsSchema,
        querystring: ReplayFramesQuerySchema,
        response: {
          200: ReplayFramePageSchema,
          400: ApiErrorSchema,
          404: ApiErrorSchema,
          500: ApiErrorSchema,
        },
      },
    },
    async (request) =>
      context.replayService.frames(
        request.params.gameId,
        request.params.revision,
        request.query.cursor,
        request.query.limit,
      ),
  );
};
