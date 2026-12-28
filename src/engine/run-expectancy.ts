import { gameLossInterval, modelValidationSeasons, improvesBothSeasons } from "./validation.js";
import { reIndex, reState, RE_STATES, emptyTable, recordRuns, mean } from "./re24.js";
export type RunObservation = {
  gameId: string;
  revision: number;
  season: number;
  inning: number;
  outs: number;
  bases: number;
  remainingRuns: number;
};
type Method = "pooled" | "recent-shrink-20" | "recent-shrink-100";
function cells(rows: readonly RunObservation[], method: Method, through: number) {
  const sums = emptyTable(),
    recent = emptyTable();
  for (const r of rows) {
    if (r.season > through) continue;
    const index = reIndex(r.outs, r.bases);
    recordRuns(sums, index, r.remainingRuns);
    if (r.season === through) recordRuns(recent, index, r.remainingRuns);
  }
  return sums.map((cell, index) => {
    const pooled = mean(sums, index),
      current = recent[index];
    if (!current) throw new Error("Invalid RE state");
    const weight = method === "recent-shrink-20" ? 20 : 100;
    return {
      ...reState(index),
      samples: cell.count,
      mean:
        pooled === null || method === "pooled"
          ? pooled
          : (current.runs + weight * pooled) / (current.count + weight),
    };
  });
}
function evaluate(
  table: ReturnType<typeof cells>,
  rows: readonly RunObservation[],
  season: number,
) {
  const states = Array.from({ length: RE_STATES }, (_, i) => ({
    ...reState(i),
    samples: 0,
    sum: 0,
  }));
  let samples = 0,
    unsupported = 0,
    abs = 0,
    square = 0,
    error = 0;
  for (const r of rows) {
    if (r.season !== season) continue;
    const mean = table[reIndex(r.outs, r.bases)]?.mean;
    if (mean === null || mean === undefined) {
      unsupported++;
      continue;
    }
    const delta = mean - r.remainingRuns;
    samples++;
    abs += Math.abs(delta);
    square += delta * delta;
    error += delta;
    const state = states[reIndex(r.outs, r.bases)];
    if (state !== undefined) {
      state.samples++;
      state.sum += delta;
    }
  }
  return {
    season,
    samples,
    unsupported,
    mae: samples === 0 ? null : abs / samples,
    rmse: samples === 0 ? null : Math.sqrt(square / samples),
    bias: samples === 0 ? null : error / samples,
    states: states.map(({ sum, ...state }) => ({
      ...state,
      bias: state.samples === 0 ? null : sum / state.samples,
    })),
  };
}
export function trainRunExpectancy(
  input: readonly RunObservation[],
  sourceHash: string,
  through: number,
  firstSeason: number,
) {
  const rows = [...input]
    .filter((r) => r.season >= firstSeason && r.season <= through + 1)
    .sort((a, b) =>
      a.season === b.season
        ? a.gameId === b.gameId
          ? a.inning - b.inning
          : a.gameId < b.gameId
            ? -1
            : 1
        : a.season - b.season,
    );
  const methods = ["pooled", "recent-shrink-20", "recent-shrink-100"] as const;
  const validation = methods.map((method) => ({
    method,
    evaluations: modelValidationSeasons(through, firstSeason).map((season) =>
      evaluate(cells(rows, method, season - 1), rows, season),
    ),
    mseDifference95:
      method === "pooled" ? null : regressionDifference(rows, method, through, firstSeason),
  }));
  const baseline = validation[0];
  let method: Method = "pooled",
    best = Infinity;
  for (const candidate of validation) {
    if (
      candidate.method === "pooled" ||
      !improvesBothSeasons(
        candidate.evaluations,
        baseline?.evaluations,
        candidate.mseDifference95,
        (e) => (e.samples > 0 ? e.rmse : null),
      )
    )
      continue;
    const loss = candidate.evaluations.reduce((n, e) => n + (e.rmse ?? Infinity), 0);
    if (loss < best) {
      best = loss;
      method = candidate.method === "recent-shrink-20" ? "recent-shrink-20" : "recent-shrink-100";
    }
  }
  const training = rows.filter((r) => r.season <= through),
    table = cells(training, method, through),
    evaluation = evaluate(table, rows, through + 1);
  return {
    version: 1 as const,
    kind: "pa-start-re24" as const,
    sourceHash,
    trainedThrough: through,
    status: training.length === 0 ? ("insufficient_data" as const) : ("ready" as const),
    trainingSamples: training.length,
    trainingGames: new Set(training.map((r) => JSON.stringify([r.gameId, r.revision]))).size,
    policy: "regular-nine-innings-complete-halves-1-to-8" as const,
    method,
    cells: table,
    validation,
    evaluation: evaluation.samples + evaluation.unsupported === 0 ? null : evaluation,
  };
}
function regressionDifference(
  rows: readonly RunObservation[],
  method: Method,
  through: number,
  firstSeason: number,
) {
  const games = new Map<string, { sum: number; samples: number }>();
  for (const season of modelValidationSeasons(through, firstSeason)) {
    const base = cells(rows, "pooled", season - 1),
      candidate = cells(rows, method, season - 1);
    for (const r of rows) {
      if (r.season !== season) continue;
      const a = base[reIndex(r.outs, r.bases)]?.mean,
        b = candidate[reIndex(r.outs, r.bases)]?.mean;
      if (a == null || b == null) continue;
      const key = JSON.stringify([r.gameId, r.revision]),
        game = games.get(key) ?? { sum: 0, samples: 0 };
      game.sum += (b - r.remainingRuns) ** 2 - (a - r.remainingRuns) ** 2;
      game.samples++;
      games.set(key, game);
    }
  }
  return gameLossInterval([...games.values()]);
}
