import { PITCH_CLUSTER_PARAMETERS, type PitchClusterResult } from "@bw/contracts";
import { clusterPitchPositions as cluster } from "@bw/engine/pitch-clustering.js";
export function clusterPitchPositions(
  points: Parameters<typeof cluster>[0],
  componentCount: number,
  options: { readonly maxIterations?: number } = {},
): PitchClusterResult {
  return cluster(points, componentCount, {
    ...PITCH_CLUSTER_PARAMETERS,
    maxIterations: options.maxIterations ?? PITCH_CLUSTER_PARAMETERS.maxIterations,
  });
}
