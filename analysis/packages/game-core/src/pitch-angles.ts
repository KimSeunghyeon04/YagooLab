import {
  PITCH_CALIBRATION_PARAMETERS,
  type AnalysisScope,
  type PitchAnglesResponse,
} from "@bw/contracts";
import {
  summarizeAngles,
  pitchApproachAngles,
  type PitchTrajectoryInput,
} from "@bw/engine/pitch-trajectory.js";
export type PitchAngleInput = PitchTrajectoryInput & {
  gameId: string;
  revision: number;
  pitchId: string;
  gameDate: string;
  pitcherId: string;
  stadium: string | null;
  pitchType: string | null;
  trackingId: string | null;
  supported: boolean;
};
type Point = PitchAnglesResponse["points"][number];
export function analyzePitchAngles(
  rows: readonly PitchAngleInput[],
  scope: AnalysisScope,
  pitcherId: string,
  sourceHash: string,
): PitchAnglesResponse {
  const points: Point[] = [],
    coverage = { actual: 0, missingTracking: 0, unsupported: 0, invalid: 0, used: 0 },
    games = new Map<
      string,
      {
        gameId: string;
        revision: number;
        gameDate: string;
        stadium: string | null;
        points: Point[];
      }
    >();
  for (const r of [...rows].sort((a, b) =>
    a.gameId < b.gameId
      ? -1
      : a.gameId > b.gameId
        ? 1
        : a.pitchId < b.pitchId
          ? -1
          : a.pitchId > b.pitchId
            ? 1
            : 0,
  )) {
    if (
      r.pitcherId !== pitcherId ||
      (scope.dateFrom !== null && r.gameDate < scope.dateFrom) ||
      (scope.dateTo !== null && r.gameDate > scope.dateTo)
    )
      continue;
    coverage.actual++;
    if (r.trackingId === null) {
      coverage.missingTracking++;
      continue;
    }
    if (!r.supported) {
      coverage.unsupported++;
      continue;
    }
    const angles = pitchApproachAngles(r, PITCH_CALIBRATION_PARAMETERS.plateYFeet);
    if (angles === null) {
      coverage.invalid++;
      continue;
    }
    coverage.used++;
    const point = {
      gameId: r.gameId,
      revision: r.revision,
      pitchId: r.pitchId,
      gameDate: r.gameDate,
      pitchType: r.pitchType,
      ...angles,
    };
    points.push(point);
    const key = JSON.stringify([r.gameId, r.revision]),
      game = games.get(key) ?? {
        gameId: r.gameId,
        revision: r.revision,
        gameDate: r.gameDate,
        stadium: r.stadium,
        points: [],
      };
    game.points.push(point);
    games.set(key, game);
  }
  return {
    version: 1,
    policy: "raw-trajectory-middle-plane-v1",
    planeYFeet: PITCH_CALIBRATION_PARAMETERS.plateYFeet,
    scope,
    pitcherId,
    sourceHash,
    coverage,
    groups: summarizeAngles(points),
    games: [...games.values()]
      .sort((a, b) =>
        a.gameDate < b.gameDate
          ? -1
          : a.gameDate > b.gameDate
            ? 1
            : a.gameId < b.gameId
              ? -1
              : a.gameId > b.gameId
                ? 1
                : 0,
      )
      .map(({ points: gamePoints, ...game }) => ({ ...game, groups: summarizeAngles(gamePoints) })),
    points,
  };
}
