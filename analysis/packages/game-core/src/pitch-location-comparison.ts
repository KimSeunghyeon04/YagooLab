import { cellUsage, compareCells } from "@bw/engine/pitch-outcomes.js";
import type {
  PitchLocationResponse,
  PitchLocationComparisonQuery,
  PitchLocationComparisonResponse,
} from "@bw/contracts";
import { comparePitchRatePeriods } from "./analysis-period-comparison.js";

export function comparePitchLocations(
  query: PitchLocationComparisonQuery,
  pitcherId: string,
  first: PitchLocationResponse,
  second: PitchLocationResponse,
): PitchLocationComparisonResponse {
  const period = (data: PitchLocationResponse) => ({
    query: data.query,
    scope: data.scope,
    sourceHash: data.sourceHash,
    coverage: data.coverage,
    total: data.total,
    cells: cellUsage(data.cells, data.coverage.locationPitches),
  });
  const a = period(first),
    b = period(second);
  return {
    query,
    pitcherId,
    first: a,
    second: b,
    metrics: comparePitchRatePeriods("전체", first.total, second.total),
    differences: compareCells(a.cells, b.cells),
  };
}
