import { LeagueCatalogSchema, type League } from "@bw/contracts";
import { Value } from "@sinclair/typebox/value";
export let leagues: League[] = [];
export let activeLeague: League;
export let basename = "/";
export async function selectLeague() {
  const reply = await fetch("/api/v2/leagues", { cache: "no-store" });
  if (!reply.ok) throw Error("리그 목록을 불러오지 못했습니다.");
  leagues = Value.Decode(LeagueCatalogSchema, await reply.json());
  const match = /^\/l\/([^/]+)(?:\/|$)/.exec(location.pathname);
  const selected = match ? leagues.find((l) => l.key === match[1]) : leagues[0];
  if (!selected) throw Error("등록되지 않은 리그입니다.");
  activeLeague = selected;
  if (match || leagues.length > 1) {
    basename = "/l/" + selected.key;
    if (!match)
      history.replaceState(
        null,
        "",
        basename + location.pathname + location.search + location.hash,
      );
  }
}
