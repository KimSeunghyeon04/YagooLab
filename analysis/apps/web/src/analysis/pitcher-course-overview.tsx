import type { PitchLocationResponse } from "@bw/contracts";
import {
  CourseOverview,
  courseDecimal,
  courseMeasureCaption,
  type CourseMetric,
} from "./course-overview";
import { outcomePercent } from "./pitch-outcome-presentation";

type CourseGroup = PitchLocationResponse["course"]["total"];
type Metric = CourseMetric<CourseGroup>;

const metrics = {
  whiff: {
    label: "헛스윙률",
    numeratorLabel: "헛스윙",
    denominatorLabel: "스윙",
    maximum: 0.5,
    format: outcomePercent,
    read: (_, p) => [p.whiffRate, p.whiffs, p.swings],
  },
  called: {
    label: "루킹 스트라이크율",
    numeratorLabel: "루킹 스트라이크",
    denominatorLabel: "구",
    maximum: 0.5,
    format: outcomePercent,
    read: (_, p) => [p.calledStrikeRate, p.calledStrikes, p.pitches],
  },
  csw: {
    label: "CSW%",
    numeratorLabel: "루킹·헛스윙",
    denominatorLabel: "구",
    maximum: 0.5,
    format: outcomePercent,
    read: (_, p) => [p.cswRate, p.csw, p.pitches],
  },
  swing: {
    label: "스윙률",
    numeratorLabel: "스윙",
    denominatorLabel: "구",
    maximum: 1,
    format: outcomePercent,
    read: (_, p) => [p.swingRate, p.swings, p.pitches],
  },
  putAway: {
    label: "결정구율",
    numeratorLabel: "삼진",
    denominatorLabel: "투구",
    maximum: 0.5,
    format: outcomePercent,
    read: (_, p) => [p.putAwayRate, p.terminalStrikeouts, p.twoStrikePitches],
  },
  avg: {
    label: "피타율",
    numeratorLabel: "피안타",
    denominatorLabel: "타수",
    maximum: 0.5,
    format: courseDecimal,
    read: (g) => [g.avg, g.hits, g.atBats],
  },
  slg: {
    label: "피장타율",
    numeratorLabel: "피루타",
    denominatorLabel: "타수",
    maximum: 1,
    format: courseDecimal,
    read: (g) => [g.slg, g.totalBases, g.atBats],
  },
  homeRun: {
    label: "피홈런율",
    numeratorLabel: "피홈런",
    denominatorLabel: "타수",
    maximum: 0.15,
    format: outcomePercent,
    read: (g) => [g.homeRunRate, g.homeRuns, g.atBats],
  },
} satisfies Record<string, Metric>;
type MetricKey = keyof typeof metrics;

export const pitcherCourseSections = [
  { id: "strikes", label: "헛스윙·루킹", metrics: ["whiff", "called", "csw"] },
  { id: "induce-swing", label: "스윙 유도", metrics: ["swing"] },
  { id: "put-away", label: "결정구", metrics: ["putAway"] },
  { id: "allowed", label: "피타격", metrics: ["avg", "slg", "homeRun"] },
] as const satisfies readonly { id: string; label: string; metrics: readonly MetricKey[] }[];
type Section = (typeof pitcherCourseSections)[number];

export function pitcherCourseSection(id: string | null) {
  return pitcherCourseSections.find((section) => section.id === id) ?? pitcherCourseSections[0];
}

function summaryValues(section: Section, { course, total }: PitchLocationResponse) {
  const { inside, outside } = course;
  const card = (
    key: MetricKey,
    label = metrics[key].label,
    [value, numerator, denominator] = metrics[key].read(course.total, total),
  ) => ({
    label,
    value: metrics[key].format(value),
    caption: courseMeasureCaption(metrics[key], numerator, denominator),
  });
  switch (section.id) {
    case "strikes":
      return [
        card("whiff", "존 안 헛스윙률", [inside.whiffRate, inside.whiffs, inside.swings]),
        card("whiff", "존 밖 헛스윙률", [outside.whiffRate, outside.whiffs, outside.swings]),
        card("csw"),
      ];
    case "induce-swing":
      return [
        card("swing", "존 안 스윙률", [total.zoneSwingRate, total.zoneSwings, total.zonePitches]),
        card("swing", "존 밖 스윙률", [total.chaseRate, total.outsideSwings, total.outsidePitches]),
        {
          label: "존 안 투구율",
          value: outcomePercent(total.zoneRate),
          caption: `${total.zonePitches.toLocaleString()}구 / 존 확인 ${total.zoneKnown.toLocaleString()}구`,
        },
      ];
    case "put-away":
      return [
        card("putAway", "전체 결정구율"),
        card("putAway", "존 안 결정구율", [
          inside.putAwayRate,
          inside.terminalStrikeouts,
          inside.twoStrikePitches,
        ]),
        card("putAway", "존 밖 결정구율", [
          outside.putAwayRate,
          outside.terminalStrikeouts,
          outside.twoStrikePitches,
        ]),
      ];
    case "allowed":
      return [
        card("avg"),
        card("slg"),
        { ...card("homeRun", "피홈런 수"), value: `${course.total.homeRuns.toLocaleString()}개` },
      ];
  }
}

export function PitcherCourseOverview({
  data,
  section,
  metricId,
  onMetric,
  selectedCell,
  onSelectCell,
}: {
  data: PitchLocationResponse;
  section: Section;
  metricId: string | null;
  onMetric: (id: string) => void;
  selectedCell: number | null;
  onSelectCell: (cell: number | null) => void;
}) {
  const key = section.metrics.find((id) => id === metricId) ?? section.metrics[0];
  return (
    <CourseOverview
      total={data.total}
      coverage={data.coverage}
      summary={summaryValues(section, data)}
      sampleSeasons={data.scope.sample === undefined ? undefined : data.course.sampleSeasons}
      pitchType={data.query.pitchType}
      metric={metrics[key]}
      metricId={key}
      metricChoices={section.metrics.map((id) => ({ id, label: metrics[id].label }))}
      onMetric={onMetric}
      pitchCells={data.cells}
      courseCells={data.course.cells}
      points={data.points}
      selectedCell={selectedCell}
      onSelectCell={onSelectCell}
      metricNote={
        section.id === "allowed"
          ? "책임 투수의 실제 종결 투구"
          : section.id === "put-away"
            ? "2스트라이크 실제 투구"
            : undefined
      }
      zoneNote={
        <p className="analysis-caption">
          원천 도착면의 코스와 타자 신장 기준 분석용 존을 사용합니다. 시즌이 바뀌면 적용하는 존
          규칙도 달라질 수 있습니다.
        </p>
      }
    />
  );
}
