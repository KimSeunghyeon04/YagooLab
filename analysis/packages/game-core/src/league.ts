export interface LeagueRules {
  first: number;
  partial: number[];
  latest: number;
  seasons: number[];
  limits: Record<number, number>;
  zones: Record<number, { ruleYear: number; top: number; bottom: number; width: number }>;
  parks: Record<number, { anchor: string; venues: string[] }>;
  baseline: string | null;
}
// The server supplies a request-local accessor. Worker threads receive their own
// immutable copy. The calculation package never reads environment variables.
let current: () => LeagueRules = () => {
  throw Error("Missing analysis league scope");
};
export function setLeagueResolver(resolve: () => LeagueRules) {
  current = resolve;
}
export function leagueRules() {
  return current();
}
export function baselineType() {
  return leagueRules().baseline;
}
export function firstWinSeason() {
  const rules = leagueRules();
  return Math.min(...Object.keys(rules.limits).map(Number), rules.latest);
}
