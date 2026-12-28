import type { QueryClient } from "@tanstack/react-query";
import { defaultAnalysisCompetition } from "@bw/contracts";
import {
  batterCatalogQueryOptions,
  pitcherCatalogQueryOptions,
} from "../api/analysis-catalog-query-options";
import {
  directMatchupOptions,
  gameRecordOptions,
  opponentOptions,
  pitchRecordOptions,
  reportFreshTime,
  seasonRecordOptions,
  splitRecordOptions,
} from "../api/player-report-queries";
import { leaguePitchUsageOptions } from "./league-pitch-order-boundary";
import {
  playerBasicPath,
  playerGamesPath,
  playerNavigationScope,
  playerRoleForPath,
  playerRolePath,
  playerSplitsPath,
} from "./player-analysis-navigation";

// Only primary tab destinations produced by the report navigation are eligible.
// A filtered deep link is loaded by its page, which owns the extra conditions.
export function preparePlayerReport(client: QueryClient, href: string) {
  const [path, search] = href.split("?");
  if (!path || !search) return;
  const params = new URLSearchParams(search);
  const player = params.get("player");
  const role = playerRoleForPath(path, params);
  const { season, options, sample, error } = playerNavigationScope(path, params);
  if (!player || !role || error !== null) return;
  if (path === playerBasicPath) {
    const dates = options.dateFrom !== undefined || options.dateTo !== undefined;
    if (dates && sample !== undefined) return;
    void client.prefetchQuery(
      seasonRecordOptions({ player, ...options, ...(dates ? { season } : {}) }),
    );
    return;
  }
  const scope = { season, ...options, ...(sample === undefined ? {} : { sample }) };
  const selection = { ...scope, player, role };
  if (path === playerGamesPath) {
    void client.prefetchQuery(gameRecordOptions(selection));
    return;
  }
  if (path === playerSplitsPath) {
    if (!params.has("split") && !params.has("countFor"))
      void client.prefetchQuery(splitRecordOptions({ ...selection, split: "hand" }));
    return;
  }

  const id = params.get(role);
  if (!id || (path !== playerRolePath[role] && path !== "/analysis/matchups")) return;
  const { season: year, ...filters } = scope;
  const pitchers = { ...pitcherCatalogQueryOptions(year, filters), staleTime: reportFreshTime };
  const batters = { ...batterCatalogQueryOptions(year, filters), staleTime: reportFreshTime };
  if (path === playerRolePath[role]) {
    if (
      [
        "outcomeView",
        "periodCompare",
        "pitchType",
        "pitcherHand",
        "balls",
        "strikes",
        "stance",
        "cohort",
        "courseAnalysis",
      ].some((key) => params.has(key))
    )
      return;
    void client.prefetchQuery(pitchRecordOptions(role, id, { ...scope, cohort: "all" }));
    if (role === "batter") void client.prefetchQuery(batters);
    else void client.prefetchQuery(pitchers);
  } else {
    void client.prefetchQuery(opponentOptions({ ...scope, role, playerId: id }));
    // The default opponent is known only after its catalog resolves. Re-read the
    // cache so an invalidated or cancelled catalog cannot select an opponent.
    const pitcherRead = client.prefetchQuery(pitchers);
    const batterRead = client.prefetchQuery(batters);
    void (role === "batter" ? pitcherRead : batterRead).then(() => {
      const state = client.getQueryState(role === "batter" ? pitchers.queryKey : batters.queryKey);
      if (!state || state.isInvalidated || state.status !== "success") return;
      const pitcherId =
        params.get("pitcher") ??
        client.getQueryData<Awaited<ReturnType<typeof pitchers.queryFn>>>(pitchers.queryKey)
          ?.pitchers[0]?.pitcherId;
      const batterId =
        params.get("batter") ??
        client.getQueryData<Awaited<ReturnType<typeof batters.queryFn>>>(batters.queryKey)
          ?.batters[0]?.batterId;
      if (pitcherId && batterId)
        void client.prefetchQuery(directMatchupOptions({ ...scope, pitcherId, batterId }));
    });
  }
  void client.prefetchQuery(
    leaguePitchUsageOptions({
      season,
      competition: options.competition ?? defaultAnalysisCompetition,
      ...(sample === undefined ? {} : { sample }),
    }),
  );
}
