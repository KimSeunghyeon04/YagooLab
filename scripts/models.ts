import { exampleModels, through } from "../examples/models.js";
const { run, count, win, park, quality, matchup, calibration, sequence } =
  exampleModels();
console.log(
  JSON.stringify(
    {
      synthetic: true,
      trainedThrough: through,
      evaluationSeason: through + 1,
      run: { method: run.method, rmse: run.evaluation?.rmse },
      count: { shrinkage: count.shrinkage, rmse: count.evaluation?.rmse },
      win: { method: win.method, logLoss: win.evaluation?.logLoss },
      park: park.metrics.map(({ metric, adopted, evaluation }) => ({
        metric,
        adopted,
        rows: evaluation?.rows,
      })),
      quality: quality.targets.map(({ target, adopted, evaluation }) => ({
        target,
        adopted,
        samples: evaluation.samples,
        logLoss: evaluation.logLoss,
      })),
      matchup: matchup.targets.map(({ target, adopted, evaluation }) => ({
        target,
        adopted,
        samples: evaluation.samples,
        logLoss: evaluation.logLoss,
      })),
      calibration: calibration?.coefficients.map(
        ({ parkId, lateralBias, verticalBias }) => ({
          parkId,
          lateralBias,
          verticalBias,
        }),
      ),
      sequence: sequence.groups,
    },
    null,
    2,
  ),
);
