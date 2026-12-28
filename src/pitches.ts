import {
  summarizePitchProfile,
  summarizePitchArsenal,
  type PitchContext,
} from "./engine/pitch-profile.ts";
import {
  pitchRates,
  groupedPitchRates,
  pitchGrid,
  cellUsage,
  type PitchResponse,
} from "./engine/pitch-outcomes.ts";
import {
  disciplineCoverage,
  disciplineGroups,
  unitDisciplineSample,
} from "./engine/discipline.ts";
import {
  locatePitch,
  expectedCourse,
  alignPitchTrajectory,
  comparePitchTrajectory,
  averagePitchTrajectory,
  pitchApproachAngles,
  summarizeAngles,
  type PitchTrajectoryInput,
} from "./engine/pitch-trajectory.ts";
import {
  clusterPitchPositions,
  type GmmParameters,
} from "./engine/pitch-clustering.ts";
import {
  fitPitchReferenceDistribution,
  classifyPitchReference,
  summarizePitchExpectation,
} from "./engine/pitch-expectation.ts";
import { qualityByType } from "./engine/pitch-quality.ts";

// One normalized delivery. A valid swing or a known zone need not have a usable trajectory.
export type Delivery = PitchContext &
  PitchResponse & {
    gameDate: string;
    speedKph: number | null;
    eligible: boolean;
    terminal: "strikeout" | "in_play_hit" | "in_play_out" | null;
    tracking: (PitchTrajectoryInput & { crossPlateX: number | null }) | null;
    zone: { bottomFeet: number; topFeet: number; halfWidthFeet: number } | null;
  };
type Comparison = {
  planeYFeet: number;
  reference: readonly PitchTrajectoryInput[];
  minControls: number;
  clustering: { components: number; parameters: GmmParameters } | null;
};

// The caller selects disjoint target and control populations before aggregation.
export function analyzePitches(
  rows: readonly Delivery[],
  controls: readonly Delivery[],
  policy: Comparison,
) {
  const plane = policy.planeYFeet;
  const align = (p: PitchTrajectoryInput) =>
    alignPitchTrajectory({ ...p, crossPlateY: plane });
  const baseline = policy.reference.flatMap((p) => align(p) ?? []);
  const reference = averagePitchTrajectory(baseline);
  const distribution = fitPitchReferenceDistribution(
    baseline.flatMap((p) =>
      reference ? (comparePitchTrajectory(p, reference) ?? []) : [],
    ),
  );
  const shapes = rows.flatMap((row) => {
    if (!row.tracking || !reference) return [];
    const aligned = align(row.tracking);
    const shape = aligned && comparePitchTrajectory(aligned, reference);
    return shape
      ? [
          {
            ...shape,
            pitchType: row.pitchType,
            gameDate: row.gameDate,
            swing: row.swing,
            whiff: row.whiff,
            calibrationStatus: "insufficient_data" as const,
          },
        ]
      : [];
  });
  const fit = policy.clustering;
  const clusters =
    fit && shapes.length >= fit.components
      ? clusterPitchPositions(shapes, fit.components, fit.parameters)
      : null;
  const expectation = summarizePitchExpectation(
    shapes.map((p, i) => ({
      ...p,
      clusterId: clusters?.labels[i] ?? null,
      referenceBand: classifyPitchReference(p, distribution),
    })),
    distribution,
  );
  const angles = summarizeAngles(
    rows.flatMap((row) => {
      const point = row.tracking && pitchApproachAngles(row.tracking, plane);
      return point ? [{ ...point, pitchType: row.pitchType }] : [];
    }),
  );
  const locate = (row: Delivery) => {
    if (!row.tracking || !row.zone) return null;
    const observed = locatePitch(
      { ...row.tracking, inZone: row.inZone },
      row.zone,
    );
    if (!observed) return null;
    return {
      ...row,
      ...observed,
      ...expectedCourse(
        row.tracking,
        observed,
        reference,
        row.zone.halfWidthFeet,
      ),
    };
  };
  const { points, cellRows } = pitchGrid(rows, locate);
  const target = points.filter((p) => p.eligible);
  const others = controls.filter((p) => p.eligible);
  const league = others.flatMap((row) => locate(row) ?? []);
  const summarize = (key: string, subset: readonly Delivery[]) =>
    pitchRates(key, subset, (p) => p.terminal);
  return {
    profile: summarizePitchProfile(rows, shapes),
    arsenal: summarizePitchArsenal(rows),
    total: summarize("all", rows),
    ...groupedPitchRates(rows, summarize, {
      unknownType: "구종 미상",
      unknownStance: "미상",
    }),
    located: points.length,
    cells: cellUsage(
      cellRows.map((cell, i) => summarize(String(i), cell)),
      points.length,
    ),
    discipline: {
      coverage: disciplineCoverage(rows, target, league.length),
      ...disciplineGroups(
        rows,
        others.map(unitDisciplineSample),
        target,
        league.map(unitDisciplineSample),
        policy.minControls,
      ),
    },
    angles,
    referenceCount: baseline.length,
    distribution,
    clusters,
    expectation,
    quality: qualityByType(
      rows,
      rows.filter((row) => row.eligible).map((row) => ({ row })),
      { swing: null, whiff: null, calledStrike: null },
    ),
  };
}
