import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import {
  getReplayCatalogCalendar,
  getReplayCatalogPage,
  getRevisionCatalog,
} from "./replay-client";
import type { ReplayCatalogQuery } from "@bw/contracts";

export const queryKeys = {
  catalog: ["catalog", "games"] as const,
  revisions: (gameId: string) => ["games", gameId, "revisions"] as const,
} as const;
export const replayCatalogPageQueryOptions = (query: ReplayCatalogQuery) =>
  queryOptions({
    queryKey: [...queryKeys.catalog, "replay", "page", query],
    queryFn: ({ signal }) => getReplayCatalogPage(query, signal),
    placeholderData: keepPreviousData,
  });
export const replayCatalogCalendarQueryOptions = () =>
  queryOptions({
    queryKey: [...queryKeys.catalog, "replay", "calendar"],
    queryFn: ({ signal }) => getReplayCatalogCalendar(signal),
  });
export const revisionCatalogQueryOptions = (gameId: string) =>
  queryOptions({
    queryKey: [...queryKeys.revisions(gameId), "replay"],
    queryFn: () => getRevisionCatalog(gameId),
  });
