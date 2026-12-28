import { leagueRules } from "@bw/game-core";
import { PublishedLinesSchema } from "@bw/contracts";
import { readPublishedLines } from "@bw/persistence";
import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import {
  ApiErrorSchema,
  PlayerDirectorySchema,
  PlayerGameRecordsQuerySchema,
  PlayerGameRecordsResponseSchema,
  PlayerLeagueResponseSchema,
  PlayerSplitQuerySchema,
  PlayerSplitResponseSchema,
  PlayerSeasonStatisticsQuerySchema,
  PlayerSeasonStatisticsResponseSchema,
  BattingStatisticsQuerySchema,
  PitchingStatisticsQuerySchema,
  BattingStatisticsResponseSchema,
  PitchingStatisticsResponseSchema,
  StatisticsPeriodQuerySchema,
  StatisticsPeriodResponseSchema,
  analysisPeriodQueries,
} from "@bw/contracts";
import { Type } from "@sinclair/typebox";
import { compareBattingPeriods, comparePitchingPeriods } from "@bw/game-core";
import { readAnalysisPeriodPair, periodSnapshot } from "../analysis-period-pair.js";
import {
  type StatisticsSource,
  PlayerDirectoryRepository,
  PlayerStatisticsRepository,
} from "@bw/persistence";

export const playerStatisticsRoutes: FastifyPluginAsyncTypebox<{
  pool: StatisticsSource;
  recordsOnly?: boolean;
  onPrepare?: (prepare: (season: number, signal: AbortSignal) => Promise<void>) => void;
}> = async (app, context) => {
  const repository = new PlayerStatisticsRepository(context.pool);
  app.get(
    "/api/v2/analysis/published-lines",
    {
      schema: {
        querystring: Type.Object(
          {
            season: Type.Integer({ minimum: 1000, maximum: 2200 }),
            offset: Type.Optional(Type.Integer({ minimum: 0, maximum: 10000000 })),
            search: Type.Optional(Type.String({ maxLength: 128 })),
            player: Type.Optional(Type.String({ maxLength: 512 })),
          },
          { additionalProperties: false },
        ),
        response: { 200: PublishedLinesSchema, 400: ApiErrorSchema, 500: ApiErrorSchema },
      },
    },
    (request) =>
      readPublishedLines(
        context.pool,
        request.query.season,
        request.query.offset ?? 0,
        request.query.search ?? "",
        request.query.player ?? "",
      ),
  );
  const directory = new PlayerDirectoryRepository(context.pool);
  context.onPrepare?.(async (_season, signal) => {
    await directory.prepare();
    signal.throwIfAborted();
    if (!leagueRules().partial.length) await repository.prepareRegularRecords(signal);
  });
  app.get(
    "/api/v2/analysis/statistics/player-league",
    {
      schema: {
        querystring: PlayerGameRecordsQuerySchema,
        response: { 200: PlayerLeagueResponseSchema, 400: ApiErrorSchema, 500: ApiErrorSchema },
      },
    },
    (request) => repository.playerLeague(request.query),
  );
  app.get(
    "/api/v2/analysis/players",
    {
      schema: {
        querystring: Type.Object({}, { additionalProperties: false }),
        response: { 200: PlayerDirectorySchema, 500: ApiErrorSchema },
      },
    },
    () => directory.list(),
  );
  app.get(
    "/api/v2/analysis/statistics/player-games",
    {
      schema: {
        querystring: PlayerGameRecordsQuerySchema,
        response: {
          200: PlayerGameRecordsResponseSchema,
          400: ApiErrorSchema,
          500: ApiErrorSchema,
        },
      },
    },
    (request) => repository.playerGames(request.query),
  );
  if (!context.recordsOnly)
    app.get(
      "/api/v2/analysis/statistics/player-splits",
      {
        schema: {
          querystring: PlayerSplitQuerySchema,
          response: { 200: PlayerSplitResponseSchema, 400: ApiErrorSchema, 500: ApiErrorSchema },
        },
      },
      (request) => repository.playerSplits(request.query),
    );
  app.get(
    "/api/v2/analysis/statistics/player-seasons",
    {
      schema: {
        querystring: PlayerSeasonStatisticsQuerySchema,
        response: {
          200: PlayerSeasonStatisticsResponseSchema,
          400: ApiErrorSchema,
          500: ApiErrorSchema,
        },
      },
    },
    (request) => repository.playerSeasons(request.query),
  );
  app.get(
    "/api/v2/analysis/statistics/:playerId/comparison",
    {
      schema: {
        params: Type.Object(
          { playerId: Type.String({ minLength: 1, maxLength: 200 }) },
          { additionalProperties: false },
        ),
        querystring: StatisticsPeriodQuerySchema,
        response: { 200: StatisticsPeriodResponseSchema, 400: ApiErrorSchema, 500: ApiErrorSchema },
      },
    },
    async (request) => {
      const { role, ...periods } = request.query;
      const { first, second } = analysisPeriodQueries(periods);
      const playerId = request.params.playerId;
      if (role === "batter") {
        const { first: a, second: b } = await readAnalysisPeriodPair(
          () => repository.compareBatting(first, second, playerId),
          () => repository.readSourceHash(first),
        );
        const pair = { first: a.response, second: b.response };
        if (
          pair.first.total > pair.first.rows.length ||
          pair.second.total > pair.second.rows.length
        )
          throw new Error("기간 비교 기록이 잘렸습니다.");
        return {
          playerId,
          query: request.query,
          first: periodSnapshot(first, pair.first.sourceHash, [
            { label: "팀별 기록", count: pair.first.total },
          ]),
          second: periodSnapshot(second, pair.second.sourceHash, [
            { label: "팀별 기록", count: pair.second.total },
          ]),
          metrics: compareBattingPeriods(pair.first.rows, pair.second.rows),
          warnings: [
            "수집 경기 기준입니다. 이적 전후 기록의 분자·분모를 합산하며 구종·카운트·코스 조건은 적용하지 않습니다.",
          ],
        };
      }
      const { first: a, second: b } = await readAnalysisPeriodPair(
        () => repository.comparePitching(first, second, playerId),
        () => repository.readSourceHash(first),
      );
      const pair = { first: a.response, second: b.response };
      if (pair.first.total > pair.first.rows.length || pair.second.total > pair.second.rows.length)
        throw new Error("기간 비교 기록이 잘렸습니다.");
      return {
        playerId,
        query: request.query,
        first: periodSnapshot(first, pair.first.sourceHash, [
          { label: "팀별 기록", count: pair.first.total },
        ]),
        second: periodSnapshot(second, pair.second.sourceHash, [
          { label: "팀별 기록", count: pair.second.total },
        ]),
        metrics: comparePitchingPeriods(pair.first.rows, pair.second.rows),
        warnings: [
          "자책점 미제공 경기가 있으면 전체 ERA는 미확정입니다. ER 확인 경기 ERA는 확인된 경기의 자책점·아웃만 사용합니다.",
          "이적 전후 분자·분모를 합산합니다. 구종·카운트·코스 조건은 적용하지 않습니다.",
        ],
      };
    },
  );
  app.get(
    "/api/v2/analysis/statistics/batting",
    {
      schema: {
        querystring: BattingStatisticsQuerySchema,
        response: {
          200: BattingStatisticsResponseSchema,
          400: ApiErrorSchema,
          500: ApiErrorSchema,
        },
      },
    },
    (request) => repository.batting(request.query),
  );
  app.get(
    "/api/v2/analysis/statistics/pitching",
    {
      schema: {
        querystring: PitchingStatisticsQuerySchema,
        response: {
          200: PitchingStatisticsResponseSchema,
          400: ApiErrorSchema,
          500: ApiErrorSchema,
        },
      },
    },
    (request) => repository.pitching(request.query),
  );
};
