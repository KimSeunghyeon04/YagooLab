import "./league-context.js";
import { parentPort, workerData } from "node:worker_threads";
import { PitchClusterInputSchema } from "@bw/contracts";
import { clusterPitchPositions } from "@bw/game-core";
import { Value } from "@sinclair/typebox/value";

const data: unknown = workerData;
const input = Value.Decode(PitchClusterInputSchema, data);
parentPort?.postMessage(clusterPitchPositions(input.points, input.componentCount));
parentPort?.close();
