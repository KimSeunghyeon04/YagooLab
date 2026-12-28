import { leagueRules } from "./league.js";
import type { BatterStrikeZone } from "@bw/contracts";

export function resolveBatterStrikeZone(
  season: number,
  batterHeightCm: number | null,
): BatterStrikeZone | null {
  if (
    batterHeightCm === null ||
    !Number.isInteger(batterHeightCm) ||
    batterHeightCm < 100 ||
    batterHeightCm > 250
  )
    return null;
  const rule = leagueRules().zones[season];
  if (rule === undefined) return null;
  return {
    ruleYear: rule.ruleYear,
    batterHeightCm,
    topFeet: (batterHeightCm * rule.top) / 30.48,
    bottomFeet: (batterHeightCm * rule.bottom) / 30.48,
    halfWidthFeet: rule.width,
  };
}
