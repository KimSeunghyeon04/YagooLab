import { leagueRules } from "./league.js";
import type { ParkEnvironmentModel, ParkEnvironmentRow } from "@bw/contracts";
import { trainParkEnvironment as train } from "@bw/engine/park-model.js";
export function trainParkEnvironment(
  input: readonly ParkEnvironmentRow[],
  sourceHash: string,
  through: number,
): ParkEnvironmentModel {
  return train(input, sourceHash, through, leagueRules().first);
}
