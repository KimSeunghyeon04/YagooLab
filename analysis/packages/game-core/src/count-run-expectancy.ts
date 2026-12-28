import { leagueRules } from "./league.js";
import { trainCountRunExpectancy as train } from "@bw/engine/count-run-expectancy.js";
import {
  type AnalysisPlay,
  type CountRunModel,
  type CountRunObservation,
  type RunObservation,
  type RunTrainingGame,
} from "@bw/contracts";
import { baseMask, completeAnalysisHalf, groupAnalysisHalves } from "./run-expectancy.js";
import { attackScore, countValueTransitions, validCountState } from "./count-run-value.js";
export function collectCountRunObservations(
  game: RunTrainingGame,
  plays: readonly AnalysisPlay[],
): CountRunObservation[] {
  if (!game.normalEnd || game.scheduledInnings !== 9 || game.status !== "final") return [];
  const rows: CountRunObservation[] = [];
  for (const half of groupAnalysisHalves(plays)) {
    const first = half[0],
      last = half.filter((p) => p.applied).at(-1);
    if (
      first === undefined ||
      last === undefined ||
      first.inning > 8 ||
      !completeAnalysisHalf(half)
    )
      continue;
    for (const t of countValueTransitions(half)) {
      const play = t.plays[0];
      if (
        play === undefined ||
        !play.applied ||
        t.unsupportedLink ||
        !validCountState(t.before) ||
        !["pitch", "runner_advance", "plate_result"].includes(play.kind) ||
        play.pitch?.call === "no_pitch"
      )
        continue;
      const remainingRuns = attackScore(last.after, first.half) - attackScore(t.before, first.half);
      if (remainingRuns < 0) throw new Error("Negative remaining runs");
      rows.push({
        gameId: game.gameId,
        revision: game.revision,
        gameDate: game.gameDate,
        season: game.season,
        inning: first.inning,
        half: first.half,
        outs: t.before.outs,
        bases: baseMask(t.before),
        balls: t.before.balls,
        strikes: t.before.strikes,
        remainingRuns,
      });
    }
  }
  return rows;
}
export function trainCountRunExpectancy(
  input: readonly CountRunObservation[],
  paRows: readonly RunObservation[],
  hash: string,
  through: number,
): CountRunModel {
  return train(input, paRows, hash, through, leagueRules().first);
}
