import type { BatterProfileResponse } from "@bw/contracts";
import { outcomePercent } from "./pitch-outcome-presentation";
import {
  CourseChoices,
  CourseOverview,
  courseDecimal,
  courseMeasureCaption,
  type CourseMetric,
} from "./course-overview";

type CourseGroup = BatterProfileResponse["course"]["total"];
type Metric = CourseMetric<CourseGroup>;
const quantity = (n: number) => n.toLocaleString();

const metrics = {
  avg: {
    label: "타율",
    numeratorLabel: "안타",
    denominatorLabel: "타수",
    maximum: 0.5,
    format: courseDecimal,
    read: (g) => [g.avg, g.hits, g.ab],
  },
  babip: {
    label: "BABIP",
    numeratorLabel: "홈런 제외 안타",
    denominatorLabel: "인플레이",
    maximum: 0.5,
    format: courseDecimal,
    read: (g) => [g.babip, g.babipHits, g.babipBalls],
  },
  foul: {
    label: "파울률",
    numeratorLabel: "파울",
    denominatorLabel: "스윙",
    maximum: 0.6,
    format: outcomePercent,
    read: (g, p) => [g.foulRate, g.fouls, p.swings],
  },
  slg: {
    label: "장타율",
    numeratorLabel: "총루타",
    denominatorLabel: "타수",
    maximum: 1,
    format: courseDecimal,
    read: (g) => [g.slg, g.totalBases, g.ab],
  },
  iso: {
    label: "순장타율",
    numeratorLabel: "추가 루타",
    denominatorLabel: "타수",
    maximum: 0.5,
    format: courseDecimal,
    read: (g) => [g.iso, g.extraBases, g.ab],
  },
  homeRun: {
    label: "홈런율",
    numeratorLabel: "홈런",
    denominatorLabel: "타수",
    maximum: 0.15,
    format: outcomePercent,
    read: (g) => [g.homeRunRate, g.homeRuns, g.ab],
  },
  swing: {
    label: "스윙률",
    numeratorLabel: "스윙",
    denominatorLabel: "투구",
    maximum: 1,
    format: outcomePercent,
    read: (_, p) => [p.swingRate, p.swings, p.pitches],
  },
  contact: {
    label: "컨택률",
    numeratorLabel: "컨택",
    denominatorLabel: "스윙",
    maximum: 1,
    format: outcomePercent,
    read: (g, p) => [g.contactRate, g.contacts, p.swings],
  },
} satisfies Record<string, Metric>;
type MetricKey = keyof typeof metrics;

const sections = [
  { id: "batted", label: "타구", metrics: ["avg", "babip", "foul"] },
  { id: "power", label: "장타율", metrics: ["slg", "iso", "homeRun"] },
  { id: "swing", label: "스윙률", metrics: ["swing"] },
  { id: "contact", label: "컨택률", metrics: ["contact"] },
] as const satisfies readonly { id: string; label: string; metrics: readonly MetricKey[] }[];
type Section = (typeof sections)[number];

function summaryValues(section: Section, data: BatterProfileResponse) {
  const { course, total } = data;
  const card = (key: MetricKey) => {
    const m: Metric = metrics[key];
    const [value, numerator, denominator] = m.read(course.total, total);
    return {
      label: m.label,
      value: m.format(value),
      caption: courseMeasureCaption(m, numerator, denominator),
    };
  };
  const rate = (label: string, value: number | null, caption: string) => ({
    label,
    value: outcomePercent(value),
    caption,
  });
  const counts = (n: number, unit: string, d: number, denominator: string) =>
    `${quantity(n)}${unit} / ${quantity(d)}${denominator}`;
  switch (section.id) {
    case "batted":
      return [card("avg"), card("babip"), card("foul")];
    case "power":
      return [
        card("slg"),
        card("iso"),
        {
          label: "홈런 수",
          value: `${quantity(course.total.homeRuns)}개`,
          caption: `${card("homeRun").caption} · ${card("homeRun").value}`,
        },
      ];
    case "swing": {
      // Cell 12 is the center of the existing bottom-up 5 × 5 strike-zone grid.
      const middle = data.cells[12];
      return [
        rate(
          "존 안 스윙률",
          total.zoneSwingRate,
          counts(total.zoneSwings, "스윙", total.zonePitches, "구"),
        ),
        rate(
          "존 밖 스윙률",
          total.chaseRate,
          counts(total.outsideSwings, "스윙", total.outsidePitches, "구"),
        ),
        rate(
          "한가운데 스윙률",
          middle?.swingRate ?? null,
          counts(middle?.swings ?? 0, "스윙", middle?.pitches ?? 0, "구"),
        ),
      ];
    }
    case "contact":
      return [
        rate(
          "존 안 컨택률",
          course.zoneContactRate,
          counts(course.zoneContacts, "컨택", total.zoneSwings, "스윙"),
        ),
        rate(
          "존 밖 컨택률",
          course.outsideContactRate,
          counts(course.outsideContacts, "컨택", total.outsideSwings, "스윙"),
        ),
        rate(
          "CSW%",
          total.cswRate,
          `(루킹 ${quantity(total.calledStrikes)}구 + 헛스윙 ${quantity(total.whiffs)}구) / ${quantity(total.pitches)}구`,
        ),
      ];
  }
}

export function BatterCourseOverview({
  data,
  params,
  onChange,
  selectedCell,
  onSelectCell,
}: {
  data: BatterProfileResponse;
  params: URLSearchParams;
  onChange: (params: URLSearchParams) => void;
  selectedCell: number | null;
  onSelectCell: (cell: number | null) => void;
}) {
  const section = sections.find(({ id }) => id === params.get("courseAnalysis")) ?? sections[0];
  const metricKey =
    section.metrics.find((key) => key === params.get("courseMetric")) ?? section.metrics[0];
  const details = selectedCell === null ? undefined : data.course.cells[selectedCell];
  function selectMetric(item: Section, key: MetricKey) {
    const next = new URLSearchParams(params);
    next.set("courseAnalysis", item.id);
    next.set("courseMetric", key);
    onChange(next);
  }

  return (
    <div className="batter-course">
      <CourseChoices
        choices={sections}
        selected={section.id}
        label="분석 항목"
        onSelect={(id) => {
          const item = sections.find((option) => option.id === id);
          if (item) selectMetric(item, item.metrics[0]);
        }}
      />
      <CourseOverview
        total={data.total}
        coverage={data.coverage}
        summary={summaryValues(section, data)}
        sampleSeasons={data.sampleSeasons}
        pitchType={data.query.pitchType}
        metric={metrics[metricKey]}
        metricId={metricKey}
        metricChoices={section.metrics.map((id) => ({ id, label: metrics[id].label }))}
        onMetric={(id) => {
          const key = section.metrics.find((option) => option === id);
          if (key) selectMetric(section, key);
        }}
        pitchCells={data.cells}
        courseCells={data.course.cells}
        points={data.points}
        selectedCell={selectedCell}
        onSelectCell={onSelectCell}
        metricNote={metricKey === "contact" ? "파울 포함" : undefined}
        detail={
          section.id === "power" &&
          details && (
            <p>
              {quantity(details.doubles)} 2루타 · {quantity(details.triples)} 3루타 ·{" "}
              {quantity(details.homeRuns)} 홈런
            </p>
          )
        }
      />
    </div>
  );
}
