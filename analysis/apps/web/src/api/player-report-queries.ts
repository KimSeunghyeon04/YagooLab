import {
  BatterProfileQuerySchema,
  PitchOutcomeQuerySchema,
  PlayerGameRecordsQuerySchema,
  PlayerSeasonStatisticsQuerySchema,
  PlayerSplitQuerySchema,
  type MatchupOpponentsQuery,
  type MatchupQuery,
} from "@bw/contracts";
import { Value } from "@sinclair/typebox/value";
import { analysisQueryMeta } from "../analysis/analysis-query-meta";
import {
  getPlayerGameRecords,
  getPlayerSeasonStatistics,
  getPlayerSplits,
} from "./player-statistics-client";
import { getBatterProfile, getPitchLocation } from "./pitch-outcomes-client";
import { getDirectMatchup, getMatchupOpponents } from "./matchup-client";

// The season boundary invalidates these reads on a source/classification change.
export const reportFreshTime = 60_000;
type RequestContext = { signal: AbortSignal };

export function seasonRecordOptions(query: typeof PlayerSeasonStatisticsQuerySchema.static) {
  return {
    queryKey: ["player-season-statistics", query],
    staleTime: reportFreshTime,
    meta:
      query.season === undefined
        ? { analysis: { seasons: "all" as const, usesModels: false } }
        : analysisQueryMeta(query.season),
    queryFn: ({ signal }: RequestContext) =>
      getPlayerSeasonStatistics(Value.Decode(PlayerSeasonStatisticsQuerySchema, query), signal),
  };
}

export function gameRecordOptions(query: typeof PlayerGameRecordsQuerySchema.static | null) {
  return {
    queryKey: ["player-game-records", query],
    staleTime: reportFreshTime,
    meta: query ? analysisQueryMeta(query) : {},
    queryFn: ({ signal }: RequestContext) =>
      getPlayerGameRecords(Value.Decode(PlayerGameRecordsQuerySchema, query), signal),
  };
}

export function splitRecordOptions(query: typeof PlayerSplitQuerySchema.static | null) {
  return {
    queryKey: ["player-split-records", query],
    staleTime: reportFreshTime,
    meta: query ? analysisQueryMeta(query) : {},
    queryFn: ({ signal }: RequestContext) =>
      getPlayerSplits(Value.Decode(PlayerSplitQuerySchema, query), signal),
  };
}

export function pitchRecordOptions(
  role: "batter" | "pitcher",
  id: string,
  candidate: { season: number; sample?: string; cohort: string },
) {
  return {
    queryKey: ["pitch-outcomes", role, id, candidate],
    meta: analysisQueryMeta(candidate),
    staleTime: reportFreshTime,
    queryFn: async ({ signal }: RequestContext) =>
      role === "pitcher"
        ? getPitchLocation(Value.Decode(PitchOutcomeQuerySchema, candidate), id, signal)
        : getBatterProfile(Value.Decode(BatterProfileQuerySchema, candidate), id, signal),
  };
}

export function opponentOptions(query: MatchupOpponentsQuery) {
  return {
    queryKey: ["matchup-opponents", query],
    meta: analysisQueryMeta(query),
    staleTime: reportFreshTime,
    queryFn: ({ signal }: RequestContext) => getMatchupOpponents(query, signal),
  };
}

export function directMatchupOptions(query: MatchupQuery) {
  return {
    queryKey: ["direct-matchup", query],
    meta: analysisQueryMeta(query),
    staleTime: reportFreshTime,
    queryFn: ({ signal }: RequestContext) => getDirectMatchup(query, signal),
  };
}
