import type {
  BattingStatisticsTotals,
  BattingStatisticsRow,
  PitchingStatisticsTotals,
  PitchingStatisticsRow,
  PlateResult,
  PlayerSplitBucket,
  PlayerSplitResponse,
} from "@bw/contracts";
import { isHit } from "./rules.js";
import {
  emptyBattingTotals,
  addBatting,
  battingStatistics as calculateBatting,
  pitchingStatistics as calculatePitching,
} from "@bw/engine/rates.js";
import { groupRecords } from "@bw/engine/records.js";
type StatisticsIdentity = "identity" | "playerId" | "name" | "teamId" | "teamName";
type BattingRateInputs = Pick<
  BattingStatisticsTotals,
  | "hits"
  | "doubles"
  | "triples"
  | "homeRuns"
  | "atBats"
  | "walks"
  | "hitByPitch"
  | "sacrificeFlies"
  | "plateAppearances"
  | "strikeouts"
>;
export function battingStatistics<T extends BattingRateInputs>(
  row: T,
): T & Omit<BattingStatisticsRow, keyof BattingStatisticsTotals> {
  return calculateBatting(row);
}

export function plateResultCounts(result: PlateResult) {
  return {
    hits: Number(isHit(result)),
    doubles: Number(result === "double"),
    triples: Number(result === "triple"),
    homeRuns: Number(result === "home_run"),
    walks: Number(result === "walk" || result === "intentional_walk"),
    intentionalWalks: Number(result === "intentional_walk"),
    hitByPitch: Number(result === "hit_by_pitch"),
    strikeouts: Number(result === "strikeout"),
    sacrificeBunts: Number(result === "sacrifice_bunt"),
    sacrificeFlies: Number(result === "sacrifice_fly"),
  };
}

export function summarizeBattingResults(
  appearances: readonly { result: PlateResult; countsAsAtBat: boolean }[],
) {
  const totals = { ...emptyBattingTotals(), intentionalWalks: 0, sacrificeBunts: 0 };
  for (const appearance of appearances) {
    const counts = plateResultCounts(appearance.result);
    addBatting(totals, {
      plateAppearances: 1,
      atBats: Number(appearance.countsAsAtBat),
      ...counts,
    });
    totals.intentionalWalks += counts.intentionalWalks;
    totals.sacrificeBunts += counts.sacrificeBunts;
  }
  return battingStatistics(totals);
}
export function summarizePlayerSplits(
  buckets: readonly PlayerSplitBucket[],
  appearances: readonly {
    bucket: PlayerSplitBucket;
    result: PlateResult;
    countsAsAtBat: boolean;
  }[],
): PlayerSplitResponse["rows"] {
  const groups = groupRecords(appearances, (row) => row.bucket);
  return buckets.map((bucket) => ({
    bucket,
    ...summarizeBattingResults(groups.get(bucket) ?? []),
  }));
}
export function pitchingStatistics<T extends Omit<PitchingStatisticsTotals, StatisticsIdentity>>(
  row: T,
): T & Omit<PitchingStatisticsRow, keyof PitchingStatisticsTotals> {
  return calculatePitching(row);
}
