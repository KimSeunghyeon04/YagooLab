import { firstWinSeason } from "./league.js";
import type { WinModel, WinObservation } from "@bw/contracts";
import { winInningLimit } from "./win-probability-rules.js";
import { trainWinProbability as train } from "@bw/engine/win-probability.js";
export { winPredictor } from "@bw/engine/win-probability.js";
export function trainWinProbability(
  input: readonly WinObservation[],
  sourceHash: string,
  through: number,
): WinModel {
  return train(
    input,
    sourceHash,
    through,
    firstWinSeason(),
    winInningLimit(through + 1),
    "published-shortened-limit-v1",
  );
}
