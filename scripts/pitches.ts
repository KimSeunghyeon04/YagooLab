import { analyzePitches } from "../src/pitches.ts";
import { syntheticPitches } from "../examples/pitches.ts";
const { rows, controls, policy } = syntheticPitches();
const report = analyzePitches(rows, controls, policy);
console.log(
  JSON.stringify(
    {
      source: "synthetic",
      actual: report.total.pitches,
      located: report.located,
      groups: report.profile.groups,
      arsenal: report.arsenal,
      cells: report.cells.filter((c) => c.pitches > 0),
      discipline: report.discipline.summary,
      paired: report.discipline.courseComparison.paired,
      angles: report.angles,
      clusters: report.clusters,
      quality: report.quality,
    },
    null,
    2,
  ),
);
