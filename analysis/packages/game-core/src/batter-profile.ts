import { batterCourseRates } from "@bw/engine/pitch-outcomes.js";
import { addBatting, battingStatistics, emptyBattingTotals } from "@bw/engine/rates.js";
import { plateResultCounts } from "./player-statistics.js";
import type {
  AnalysisScope,
  BatterProfileQuery,
  PitchOutcomeRow,
  TerminalPaRow,
  TerminalBattingGroup,
  BatterProfileResponse,
  PitcherHand,
} from "@bw/contracts";
import {
  summarizePitchLocations,
  hasTerminalPitch,
  pitchOutcomeKey,
  pitchOutcomeSummarizer,
  terminalPitchIndex,
} from "./pitch-outcomes.js";
import { isFoulPitchCall } from "./rules.js";

const divide = (numerator: number, denominator: number) =>
  denominator === 0 ? null : numerator / denominator;

function battingCounts(rows: readonly TerminalPaRow[]) {
  const totals = emptyBattingTotals();
  for (const row of rows) {
    if (row.result === null) {
      totals.plateAppearances++;
      totals.atBats += Number(row.countsAsAb);
      continue;
    }
    addBatting(totals, {
      plateAppearances: 1,
      atBats: Number(row.countsAsAb),
      ...plateResultCounts(row.result),
    });
  }
  const {
    atBats: ab,
    hits,
    totalBases,
    walks,
    strikeouts,
    hitByPitch,
    homeRuns,
    doubles,
    triples,
    sacrificeFlies,
    avg,
    slg,
  } = battingStatistics(totals);
  return {
    ab,
    hits,
    totalBases,
    walks,
    strikeouts,
    hitByPitch,
    homeRuns,
    doubles,
    triples,
    sacrificeFlies,
    avg,
    slg,
  };
}

function batting(key: string, rows: readonly TerminalPaRow[]): TerminalBattingGroup {
  const { doubles, triples, sacrificeFlies, ...counts } = battingCounts(rows);
  void doubles;
  void triples;
  void sacrificeFlies;
  return { key, pa: rows.length, ...counts };
}

type Course = BatterProfileResponse["course"];
type CourseSample = { pitches: PitchOutcomeRow[]; appearances: TerminalPaRow[] };

function summarizeCourse({ pitches, appearances }: CourseSample): Course["total"] {
  return batterCourseRates(pitches, battingCounts(appearances), (pitch) =>
    isFoulPitchCall(pitch.pitchCall),
  );
}

function batterCourse(
  selected: PitchOutcomeRow[],
  complete: readonly TerminalPaRow[],
  pitchTypes: Course["pitchTypes"],
  location: Pick<BatterProfileResponse, "points" | "total">,
  batterIds: ReadonlySet<string>,
): Course {
  const terminals = terminalPitchIndex(
    complete.filter((pa) => pa.terminalBatterId !== null && batterIds.has(pa.terminalBatterId)),
  );
  const locations = new Map(location.points.map((point) => [pitchOutcomeKey(point), point.cell]));
  const cells = Array.from({ length: 25 }, (): CourseSample => ({ pitches: [], appearances: [] }));
  const appearances: TerminalPaRow[] = [];
  let zoneContacts = 0,
    outsideContacts = 0;
  for (const pitch of selected) {
    const key = pitchOutcomeKey(pitch);
    const pa = terminals.get(key);
    const cell = cells[locations.get(key) ?? -1];
    cell?.pitches.push(pitch);
    if (pa) {
      appearances.push(pa);
      cell?.appearances.push(pa);
    }
    if (pitch.swing && !pitch.whiff) {
      if (pitch.inZone === true) zoneContacts++;
      if (pitch.inZone === false) outsideContacts++;
    }
  }
  return {
    pitchTypes,
    total: summarizeCourse({ pitches: selected, appearances }),
    cells: cells.map(summarizeCourse),
    zoneContacts,
    outsideContacts,
    zoneContactRate: divide(zoneContacts, location.total.zoneSwings),
    outsideContactRate: divide(outsideContacts, location.total.outsideSwings),
  };
}
export function analyzeBatterProfile(
  query: BatterProfileQuery,
  batterId: string,
  scope: AnalysisScope,
  sourceHash: string,
  rows: readonly (PitchOutcomeRow & { pitcherHand?: PitcherHand | null })[],
  pas: readonly (TerminalPaRow & { pitcherHand?: PitcherHand | null })[],
  sourceIds: readonly string[] = [batterId],
): BatterProfileResponse {
  const { pitcherHand, ...pitchQuery } = query;
  const pitches =
    pitcherHand === undefined ? rows : rows.filter((row) => row.pitcherHand === pitcherHand);
  const appearances =
    pitcherHand === undefined ? pas : pas.filter((row) => row.pitcherHand === pitcherHand);
  const {
    selected,
    location: { pitcherId, arsenal, ...location },
  } = summarizePitchLocations(pitchQuery, "", scope, sourceHash, pitches, appearances);
  void pitcherId;
  void arsenal;
  const batterIds = new Set(sourceIds);
  const own = appearances.filter((p) => batterIds.has(p.batterId)),
    complete = own.filter((p) => p.completed && p.countsAsPa);
  // Official attribution follows the compiler's PA owner. A replacement batter's final pitch does not transfer its type.
  const details = complete.map(({ pitcherHand: observed, ...pa }) => {
    void observed;
    return {
      ...pa,
      terminalType:
        hasTerminalPitch(pa) &&
        pa.terminalActual === true &&
        pa.terminalBatterId !== null &&
        batterIds.has(pa.terminalBatterId)
          ? (pa.pitchType ?? "구종 미상")
          : "미귀속",
    };
  });
  const types = new Map<string, TerminalPaRow[]>();
  for (const pa of details) {
    const group = types.get(pa.terminalType) ?? [];
    group.push(pa);
    types.set(pa.terminalType, group);
  }
  const speed = new Map<string, PitchOutcomeRow[]>();
  for (const row of selected) {
    const key =
      row.speedKph === null
        ? "구속 미상"
        : `${Math.floor(row.speedKph / 5) * 5}–${Math.floor(row.speedKph / 5) * 5 + 5} km/h`;
    const group = speed.get(key) ?? [];
    group.push(row);
    speed.set(key, group);
  }
  const summarize = pitchOutcomeSummarizer(appearances);
  return {
    ...location,
    query,
    batterId,
    ...(scope.sample === undefined
      ? {}
      : {
          sourceIds: [...batterIds],
          sampleSeasons: [...new Set(rows.map((row) => row.season))].sort((a, b) => a - b),
        }),
    coverage: {
      ...location.coverage,
      scopePitches: rows.length,
      automaticStrikeouts: own.filter(
        (p) => hasTerminalPitch(p) && p.terminalActual === false && p.result === "strikeout",
      ).length,
    },
    bySpeed: [...speed]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, group]) => summarize(key, group)),
    course: batterCourse(
      selected,
      complete,
      [...new Set(pitches.map((pitch) => pitch.pitchType))].sort(),
      location,
      batterIds,
    ),
    plateAppearances: {
      total: batting("all", complete),
      partial: own.filter((p) => !p.completed).length,
      unattributed: details.filter((p) => p.terminalType === "미귀속").length,
      byTerminalType: [...types]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, group]) => batting(key, group)),
      rows: details,
    },
  };
}
