import { leagueRules } from "./league.js";
import { trainRunExpectancy as train } from "@bw/engine/run-expectancy.js";
import { occupiedBases, reIndex, runValue, conserved } from "@bw/engine/re24.js";
import type {
  AnalysisPlay,
  AnalysisState,
  RunTrainingGame,
  RunObservation,
  RunExpectancyModel,
  RunValueResponse,
} from "@bw/contracts";
export function baseMask(state: Pick<AnalysisState, "bases">) {
  return occupiedBases(state.bases);
}
const score = (state: AnalysisState, half: AnalysisPlay["half"]) =>
  half === "top" ? state.awayScore : state.homeScore;
export function groupAnalysisHalves(plays: readonly AnalysisPlay[]) {
  const map = new Map<string, AnalysisPlay[]>();
  for (const p of plays) {
    const key = JSON.stringify([p.gameId, p.revision, p.inning, p.half]),
      group = map.get(key) ?? [];
    group.push(p);
    map.set(key, group);
  }
  return [...map.values()]
    .map((rows) => rows.sort((a, b) => a.sequence - b.sequence))
    .sort((a, b) => {
      const left = a[0],
        right = b[0];
      if (left === undefined || right === undefined) return 0;
      return left.gameId < right.gameId
        ? -1
        : left.gameId > right.gameId
          ? 1
          : left.revision - right.revision || left.sequence - right.sequence;
    });
}
export function completeAnalysisHalf(plays: readonly AnalysisPlay[]) {
  const first = plays[0],
    applied = plays.filter((p) => p.applied),
    last = applied.at(-1);
  return (
    first !== undefined &&
    first.kind === "half_inning_start" &&
    first.applied &&
    first.after.outs === 0 &&
    first.after.bases.every((b) => b === null) &&
    last !== undefined &&
    last.after.inning === first.inning &&
    last.after.half === first.half &&
    last.after.outs === 3
  );
}
/** A batter-start supplies one label; pitch rows never multiply the RE24 training weight. */
export function collectRunObservations(
  game: RunTrainingGame,
  plays: readonly AnalysisPlay[],
): RunObservation[] {
  if (game.status !== "final" || game.scheduledInnings !== 9 || !game.normalEnd) return [];
  const result: RunObservation[] = [];
  for (const half of groupAnalysisHalves(plays)) {
    if (!completeAnalysisHalf(half)) continue;
    const first = half[0],
      last = half.filter((p) => p.applied).at(-1);
    if (first === undefined || last === undefined || first.inning > 8) continue;
    const finalScore = score(last.after, first.half);
    for (const p of half) {
      if (!p.applied || p.kind !== "batter_start" || p.after.outs > 2) continue;
      const remainingRuns = finalScore - score(p.after, first.half);
      if (remainingRuns < 0) throw new Error("Negative remaining runs in a sealed half");
      result.push({
        gameId: game.gameId,
        revision: game.revision,
        season: game.season,
        gameDate: game.gameDate,
        inning: first.inning,
        half: first.half,
        outs: p.after.outs,
        bases: baseMask(p.after),
        remainingRuns,
      });
    }
  }
  return result;
}
export function trainRunExpectancy(
  input: readonly RunObservation[],
  sourceHash: string,
  through: number,
): RunExpectancyModel {
  return train(input, sourceHash, through, leagueRules().first);
}
export function evaluateRunValues(
  game: RunTrainingGame,
  plays: readonly AnalysisPlay[],
  model: RunExpectancyModel | null,
  modelHash: string | null,
): RunValueResponse {
  const available = model?.status === "ready" && game.season === model.trainedThrough + 1;
  const value = (state: AnalysisState) =>
    state.outs === 3
      ? 0
      : available
        ? (model.cells[reIndex(state.outs, baseMask(state))]?.mean ?? null)
        : null;
  const details: RunValueResponse["plays"] = [],
    halves: RunValueResponse["halves"] = [];
  for (const half of groupAnalysisHalves(plays)) {
    const first = half[0],
      last = half.filter((p) => p.applied).at(-1);
    if (first === undefined || last === undefined) continue;
    const complete = completeAnalysisHalf(half),
      runs = score(last.after, first.half) - score(first.after, first.half),
      startRE = value(first.after);
    const rows = half.map((p): RunValueResponse["plays"][number] => {
      const boundary = p.kind === "half_inning_start",
        beforeRE = boundary ? null : value(p.before),
        afterRE = boundary ? null : value(p.after),
        delta = boundary ? 0 : score(p.after, p.half) - score(p.before, p.half);
      const status = !p.applied
        ? "not_applied"
        : boundary
          ? "boundary"
          : !complete
            ? "incomplete_half"
            : beforeRE === null || afterRE === null
              ? "unsupported_state"
              : "supported";
      return {
        playId: p.playId,
        sequence: p.sequence,
        inning: p.inning,
        half: p.half,
        kind: p.kind,
        action: classifyRunAction(p),
        runs: delta,
        beforeRE,
        afterRE,
        value: status === "supported" ? runValue(delta, beforeRE, afterRE) : null,
        status,
      };
    });
    const supported =
        complete &&
        startRE !== null &&
        rows.every(
          (r) => r.status === "supported" || r.status === "boundary" || r.status === "not_applied",
        ),
      valueSum = supported ? rows.reduce((sum, p) => sum + (p.value ?? 0), 0) : null;
    details.push(...rows);
    halves.push({
      inning: first.inning,
      half: first.half,
      complete,
      referenceOnly: first.inning > 8 || game.scheduledInnings !== 9,
      runs,
      startRE,
      valueSum,
      conserved: conserved(runs, startRE, valueSum),
    });
  }
  return {
    gameId: game.gameId,
    revision: game.revision,
    documentHash: game.documentHash,
    modelHash,
    modelTrainedThrough: model?.trainedThrough ?? null,
    model,
    status:
      model?.status !== "ready"
        ? "model_unavailable"
        : game.season !== model.trainedThrough + 1
          ? "outside_training_period"
          : "ready",
    halves,
    plays: details,
  };
}

/** An annotation of observed actions, never an allocation of personal credit. */
function classifyRunAction(play: AnalysisPlay): RunValueResponse["plays"][number]["action"] {
  if (play.isBunt === true) return "bunt";
  const explicit = play.movements.filter((m) => !m.derived);
  if (explicit.length === 0) return "other";
  if (
    play.kind !== "plate_result" &&
    new Set(explicit.map((m) => m.runnerId)).size === 1 &&
    explicit.every((m) => m.reason === "stolen_base" || m.reason === "caught_stealing")
  )
    return "steal_only";
  return "compound";
}
