import { leagueRules } from "@bw/game-core";
export function calibrationAnchor(season: number) {
  const ref = leagueRules().parks[season];
  if (!ref) throw Error("Missing calibration rule for " + season);
  return ref.anchor;
}
export function standardAnalysisVenueIds(season: number) {
  return leagueRules().parks[season]?.venues ?? [];
}
