import { leagueRules, firstWinSeason } from "./league.js";
import type { AnalysisModelKind, AnalysisModelPeriod } from "@bw/contracts";
import { winInningLimit } from "./win-probability-rules.js";
import { modelValidationSeasons as validationSeasons } from "@bw/engine/validation.js";

export function modelValidationSeasons(through: number, firstTrainingSeason = leagueRules().first) {
  return validationSeasons(through, firstTrainingSeason);
}
export function modelTrainingPeriod(
  kind: AnalysisModelKind,
  applicationSeason: number,
): AnalysisModelPeriod {
  if (!Number.isInteger(applicationSeason) || applicationSeason < 1000 || applicationSeason > 2200)
    throw new Error("Model application season must be 1000–2200");
  const trainedThrough = applicationSeason - 1,
    trainingStartSeason = kind === "win" ? firstWinSeason() : leagueRules().first,
    validationSeasons = modelValidationSeasons(trainedThrough, trainingStartSeason);
  const rules = leagueRules();
  const needsTracking = kind === "quality" || kind === "matchup";
  const trackingReady =
    rules.baseline !== null &&
    rules.seasons
      .filter((year) => year <= applicationSeason)
      .every((year) => rules.parks[year] !== undefined && rules.zones[year] !== undefined);
  return {
    applicationSeason,
    trainedThrough,
    trainingStartSeason,
    validationSeasons,
    support:
      (kind === "win" && winInningLimit(applicationSeason) === null) ||
      (needsTracking && !trackingReady)
        ? "unsupported_rules"
        : validationSeasons.length < 2 ||
            !validationSeasons.every(
              (year) =>
                leagueRules().seasons.includes(year) &&
                (kind !== "win" || winInningLimit(year) !== null),
            )
          ? "insufficient_history"
          : "eligible",
  };
}

/** Validate a stored artifact's temporal evidence without changing its content hash. */
export function validModelEvaluationSeasons(
  through: number,
  evaluations: readonly { season: number }[],
  firstTrainingSeason = leagueRules().first,
): boolean {
  const expected = modelValidationSeasons(through, firstTrainingSeason);
  return (
    evaluations.length === expected.length &&
    evaluations.every((evaluation, index) => evaluation.season === expected[index])
  );
}
