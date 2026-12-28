import { pitchGrid, pitchRates, groupedPitchRates } from "@bw/engine/pitch-outcomes.js";
import type {
  PitchOutcomeQuery,
  PitchOutcomeRow,
  TerminalPaRow,
  PitchRateGroup,
  PitchLocationPoint,
  PitchLocationResponse,
  AnalysisScope,
} from "@bw/contracts";
import { observedPitchLocation } from "./pitch-location.js";
import { summarizePitchArsenal } from "@bw/engine/pitch-profile.js";
import { isHit } from "./rules.js";
import { summarizeBattingResults } from "./player-statistics.js";
export const pitchOutcomeKey = (r: { gameId: string; revision: number; pitchId: string }) =>
  JSON.stringify([r.gameId, r.revision, r.pitchId]);
const divide = (n: number, d: number) => (d === 0 ? null : n / d);
const inPlayResults = new Set([
  "single",
  "double",
  "triple",
  "home_run",
  "field_out",
  "sacrifice_bunt",
  "sacrifice_fly",
  "fielder_choice",
  "reached_on_error",
  "double_play",
  "triple_play",
]);
/** Associate only an observed terminal event compatible with the compiler's completed PA and count. */
export function hasTerminalPitch(
  pa: Pick<
    TerminalPaRow,
    "completed" | "pitchId" | "result" | "afterStrikes" | "afterBalls" | "pitchCall" | "inPlay"
  >,
): boolean {
  if (!pa.completed || pa.pitchId === null) return false;
  if (pa.result === "strikeout") return pa.afterStrikes === 3;
  if (pa.result === "walk") return pa.afterBalls === 4;
  if (pa.result === "hit_by_pitch") return pa.pitchCall === "hit_by_pitch";
  return pa.result !== null && inPlayResults.has(pa.result) && pa.inPlay === true;
}
export function matchesPitchOutcome(
  row: Pick<PitchOutcomeRow, "balls" | "strikes" | "pitchType" | "stance">,
  query: PitchOutcomeQuery,
) {
  return (
    (query.balls === undefined || query.balls === row.balls) &&
    (query.strikes === undefined || query.strikes === row.strikes) &&
    (query.pitchType === undefined ||
      (query.pitchType === "" ? null : query.pitchType) === row.pitchType) &&
    (query.stance === undefined || query.stance === row.stance)
  );
}
export function terminalPitchIndex(pas: readonly TerminalPaRow[]) {
  return new Map(
    pas.flatMap((pa) =>
      hasTerminalPitch(pa) && pa.terminalActual === true && pa.pitchId !== null
        ? [
            [
              pitchOutcomeKey({ gameId: pa.gameId, revision: pa.revision, pitchId: pa.pitchId }),
              pa,
            ] as const,
          ]
        : [],
    ),
  );
}
export function pitchOutcomeSummarizer(pas: readonly TerminalPaRow[]) {
  return summarizeWithTerminals(terminalPitchIndex(pas));
}
function summarizeWithTerminals(terminal: ReturnType<typeof terminalPitchIndex>) {
  return (groupKey: string, selected: readonly PitchOutcomeRow[]): PitchRateGroup => {
    return pitchRates(groupKey, selected, (row) => {
      const result = terminal.get(pitchOutcomeKey(row))?.result;
      if (result === "strikeout") return "strikeout";
      if (!result || !inPlayResults.has(result)) return null;
      return isHit(result) ? "in_play_hit" : "in_play_out";
    });
  };
}
export function analyzePitchLocation(
  query: PitchOutcomeQuery,
  pitcherId: string,
  scope: AnalysisScope,
  sourceHash: string,
  rows: readonly PitchOutcomeRow[],
  pas: readonly TerminalPaRow[],
): PitchLocationResponse {
  const { location, selected, cellRows, terminals } = summarizePitchLocations(
    query,
    pitcherId,
    scope,
    sourceHash,
    rows,
    pas,
  );
  const summarize = summarizeWithTerminals(terminals);
  const zone = (inside: boolean) => {
    const { swings, whiffs, whiffRate, twoStrikePitches, terminalStrikeouts, putAwayRate } =
      summarize(
        "zone",
        selected.filter((row) => row.inZone === inside),
      );
    return { swings, whiffs, whiffRate, twoStrikePitches, terminalStrikeouts, putAwayRate };
  };
  function allowed(pitches: readonly PitchOutcomeRow[]) {
    const { atBats, hits, totalBases, homeRuns, avg, slg } = summarizeBattingResults(
      pitches.flatMap((pitch) => {
        const pa = terminals.get(pitchOutcomeKey(pitch));
        return pa?.countsAsAb &&
          pa.countsAsBf &&
          pa.result !== null &&
          pa.pitcherId === pitch.pitcherId &&
          pa.terminalPitcherId === pitch.pitcherId
          ? [{ result: pa.result, countsAsAtBat: true }]
          : [];
      }),
    );
    return { atBats, hits, totalBases, homeRuns, avg, slg, homeRunRate: divide(homeRuns, atBats) };
  }
  return {
    ...location,
    course: {
      pitchTypes: [...new Set(rows.map((pitch) => pitch.pitchType))].sort(),
      sampleSeasons: [...new Set(rows.map((pitch) => pitch.season))].sort((a, b) => a - b),
      inside: zone(true),
      outside: zone(false),
      total: allowed(selected),
      cells: cellRows.map(allowed),
    },
  };
}

export function summarizePitchLocations(
  query: PitchOutcomeQuery,
  pitcherId: string,
  scope: AnalysisScope,
  sourceHash: string,
  rows: readonly PitchOutcomeRow[],
  pas: readonly TerminalPaRow[],
) {
  const filtered = rows.filter((r) => matchesPitchOutcome(r, query));
  const selected = filtered.filter((r) => query.cohort !== "discipline" || r.eligible);
  const terminals = terminalPitchIndex(pas);
  const { points, cellRows } = pitchGrid(selected, (row): PitchLocationPoint | null => {
    const location = observedPitchLocation(row);
    if (location === null) return null;
    return {
      gameId: row.gameId,
      revision: row.revision,
      pitchId: row.pitchId,
      gameDate: row.gameDate,
      pitchType: row.pitchType,
      speedKph: row.speedKph,
      balls: row.balls,
      strikes: row.strikes,
      stance: row.stance,
      swing: row.swing,
      whiff: row.whiff,
      cell: location.cell,
      xCm: location.xCm,
      zCm: location.zCm,
      normalizedX: location.normalizedX,
      normalizedZ: location.normalizedZ,
      inZone: location.inZone,
    };
  });
  const summarize = summarizeWithTerminals(terminals);
  const automaticStrikeouts = pas.filter(
    (pa) =>
      (query.cohort !== "discipline" || pa.eligible) &&
      hasTerminalPitch(pa) &&
      pa.terminalActual === false &&
      pa.result === "strikeout" &&
      pa.terminalPitcherId === pitcherId &&
      pa.beforeBalls !== null &&
      pa.beforeStrikes !== null &&
      matchesPitchOutcome(
        {
          balls: pa.beforeBalls,
          strikes: pa.beforeStrikes,
          pitchType: pa.pitchType,
          stance: pa.stance,
        },
        query,
      ),
  ).length;
  const location: Omit<PitchLocationResponse, "course"> = {
    query,
    pitcherId,
    scope,
    sourceHash,
    coverage: {
      scopePitches: rows.length,
      filteredPitches: filtered.length,
      excludedSituations: filtered.length - selected.length,
      locationPitches: points.length,
      missingLocation: selected.length - points.length,
      automaticStrikeouts,
    },
    total: summarize("all", selected),
    ...groupedPitchRates(selected, summarize, { unknownType: "구종 미상", unknownStance: "미상" }),
    arsenal: summarizePitchArsenal(selected),
    cells: cellRows.map((values, index) => summarize(String(index), values)),
    points,
  };
  return { location, selected, cellRows, terminals };
}
