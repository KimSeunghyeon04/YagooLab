import { gameLossInterval, modelValidationSeasons, improvesBothSeasons } from "./validation.js";
import { trainRunExpectancy, type RunObservation } from "./run-expectancy.js";
import {
  countRunCellAt,
  countRunCellIndex,
  COUNT_RUN_CELL_COUNT,
  type CountRunCellState,
} from "./count-run-state.js";
type CountRunObservation = RunObservation & CountRunCellState;
function fit(
  rows: readonly CountRunObservation[],
  prior: ReturnType<typeof trainRunExpectancy>["cells"],
  through: number,
  weight: 20 | 100,
) {
  const groups = Array.from({ length: COUNT_RUN_CELL_COUNT }, () => ({ samples: 0, sum: 0 }));
  for (const r of rows) {
    if (r.season > through) continue;
    const group = groups[countRunCellIndex(r)];
    if (group === undefined) throw new Error("Invalid count state");
    group.samples++;
    group.sum += r.remainingRuns;
  }
  return groups.map((g, i) => {
    const { re24Index, ...state } = countRunCellAt(i);
    const re = prior[re24Index]?.mean;
    return {
      ...state,
      samples: g.samples,
      mean:
        re == null
          ? g.samples === 0
            ? null
            : g.sum / g.samples
          : (g.sum + weight * re) / (g.samples + weight),
    };
  });
}
function evaluate(
  cells: ReturnType<typeof fit>,
  rows: readonly CountRunObservation[],
  season: number,
) {
  let samples = 0,
    unsupported = 0,
    abs = 0,
    square = 0,
    error = 0;
  for (const r of rows) {
    if (r.season !== season) continue;
    const estimate = cells[countRunCellIndex(r)]?.mean;
    if (estimate == null) {
      unsupported++;
      continue;
    }
    const delta = estimate - r.remainingRuns;
    samples++;
    abs += Math.abs(delta);
    square += delta ** 2;
    error += delta;
  }
  return {
    season,
    samples,
    unsupported,
    mae: samples === 0 ? null : abs / samples,
    rmse: samples === 0 ? null : Math.sqrt(square / samples),
    bias: samples === 0 ? null : error / samples,
  };
}
export function trainCountRunExpectancy(
  input: readonly CountRunObservation[],
  paRows: readonly RunObservation[],
  hash: string,
  through: number,
  firstSeason: number,
) {
  const rows = [...input]
      .filter((r) => r.season >= firstSeason && r.season <= through + 1)
      .sort((a, b) =>
        a.gameId < b.gameId
          ? -1
          : a.gameId > b.gameId
            ? 1
            : a.revision - b.revision ||
              a.inning - b.inning ||
              countRunCellIndex(a) - countRunCellIndex(b) ||
              a.remainingRuns - b.remainingRuns,
      ),
    years = modelValidationSeasons(through, firstSeason);
  // Both shrinkage candidates share the same 24-state prior in each temporal fold.
  const priors = new Map(
    [...new Set([...years.map((year) => year - 1), through])].map((end) => [
      end,
      trainRunExpectancy(
        paRows.filter((r) => r.season <= end),
        hash,
        end,
        firstSeason,
      ).cells,
    ]),
  );
  const fitAt = (end: number, weight: 20 | 100) => {
    const prior = priors.get(end);
    if (prior === undefined) throw new Error("Missing count reference period");
    return fit(rows, prior, end, weight);
  };
  const validation = ([20, 100] as const).map((shrinkage) => {
    const games = new Map<string, { sum: number; samples: number }>();
    const evaluations = years.map((season) => {
      const candidate = fitAt(season - 1, shrinkage),
        base = shrinkage === 100 ? candidate : fitAt(season - 1, 100);
      for (const r of rows) {
        if (r.season !== season) continue;
        const cellIndex = countRunCellIndex(r);
        const a = candidate[cellIndex]?.mean,
          b = base[cellIndex]?.mean;
        if (a == null || b == null) continue;
        const key = JSON.stringify([r.gameId, r.revision]),
          game = games.get(key) ?? { sum: 0, samples: 0 };
        game.sum += (a - r.remainingRuns) ** 2 - (b - r.remainingRuns) ** 2;
        game.samples++;
        games.set(key, game);
      }
      return evaluate(candidate, rows, season);
    });
    return {
      shrinkage,
      evaluations,
      mseDifference95: shrinkage === 100 ? null : gameLossInterval([...games.values()]),
    };
  });
  const candidate = validation[0],
    baseline = validation[1];
  const shrinkage: 20 | 100 =
    candidate &&
    improvesBothSeasons(
      candidate.evaluations,
      baseline?.evaluations,
      candidate.mseDifference95,
      (e) => e.rmse,
    )
      ? 20
      : 100;
  const training = rows.filter((r) => r.season <= through),
    cells = fitAt(through, shrinkage),
    evaluation = evaluate(cells, rows, through + 1);
  return {
    version: 1 as const,
    kind: "decision-count-re" as const,
    sourceHash: hash,
    trainedThrough: through,
    status: training.length === 0 ? ("insufficient_data" as const) : ("ready" as const),
    trainingSamples: training.length,
    trainingGames: new Set(training.map((r) => JSON.stringify([r.gameId, r.revision]))).size,
    shrinkage,
    cells,
    validation,
    evaluation: evaluation.samples + evaluation.unsupported === 0 ? null : evaluation,
  };
}
