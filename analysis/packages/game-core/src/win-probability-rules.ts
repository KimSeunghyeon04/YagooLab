import { leagueRules } from "./league.js";
export function winInningLimit(season: number) {
  return leagueRules().limits[season] ?? null;
}
