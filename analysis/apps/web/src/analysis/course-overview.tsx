import { useMemo, type ReactNode } from "react";
import type { PitchLocationPoint, PitchLocationResponse, PitchRateGroup } from "@bw/contracts";
import { PitchLocationDensity } from "./pitch-location-density";
import { pitchLocationCellPosition, PitchLocationGrid } from "./pitch-location-grid";
import { PitchLocationEvidence } from "./pitch-location-panel";
import { SMALL_RATE_DENOMINATOR } from "./sample-rate";
import "../styles/batter-course.css";

export type CourseMetric<Group> = {
  label: string;
  numeratorLabel: string;
  denominatorLabel: string;
  maximum: number;
  read: (
    course: Group,
    pitch: PitchRateGroup,
  ) => readonly [value: number | null, numerator: number, denominator: number];
  format: (value: number | null) => string;
};

export type CourseSummaryValue = { label: string; value: string; caption: string };
export const courseDecimal = (value: number | null) =>
  value === null ? "—" : value.toFixed(3).replace(/^0\./, ".");

export function courseMeasureCaption(
  metric: Pick<CourseMetric<unknown>, "numeratorLabel" | "denominatorLabel">,
  numerator: number,
  denominator: number,
) {
  return `${numerator.toLocaleString()}${metric.numeratorLabel} / ${denominator.toLocaleString()}${metric.denominatorLabel}`;
}

type Choice = { id: string; label: string };
export function CourseChoices({
  choices,
  selected,
  onSelect,
  label,
}: {
  choices: readonly Choice[];
  selected: string;
  onSelect: (id: string) => void;
  label: "분석 항목" | "지도 세부 지표";
}) {
  return (
    <div className="batter-course-choices" role="group" aria-label={label}>
      {label === "분석 항목" && <span aria-hidden="true">{label}</span>}
      {choices.map(({ id, label: name }) => (
        <button
          type="button"
          className="analysis-button"
          key={id}
          aria-pressed={selected === id}
          onClick={() => onSelect(id)}
        >
          {name}
        </button>
      ))}
    </div>
  );
}

export function CourseOverview<Group>({
  summary,
  total,
  coverage,
  sampleSeasons,
  pitchType,
  metric,
  metricId,
  metricChoices,
  onMetric,
  pitchCells,
  courseCells,
  points,
  selectedCell,
  onSelectCell,
  detail,
  metricNote,
  zoneNote,
}: {
  summary: readonly CourseSummaryValue[];
  total: PitchRateGroup;
  coverage: PitchLocationResponse["coverage"];
  sampleSeasons?: readonly number[] | undefined;
  pitchType: string | undefined;
  metric: CourseMetric<Group>;
  metricId: string;
  metricChoices: readonly Choice[];
  onMetric: (id: string) => void;
  pitchCells: readonly PitchRateGroup[];
  courseCells: readonly Group[];
  points: readonly PitchLocationPoint[];
  selectedCell: number | null;
  onSelectCell: (cell: number | null) => void;
  detail?: ReactNode;
  metricNote?: string | undefined;
  zoneNote?: ReactNode;
}) {
  const pitch = pitchType === undefined ? "" : `${pitchType || "구종 미상"} `;
  const evidence = useMemo(
    () => (selectedCell === null ? points : points.filter((point) => point.cell === selectedCell)),
    [points, selectedCell],
  );
  const cells = pitchCells.map((group, index) => {
    const course = courseCells[index];
    if (course === undefined) throw new Error("코스 지표의 표본이 없습니다.");
    const [value, numerator, denominator] = metric.read(course, group);
    return { value, numerator, denominator, pitches: group.pitches, unit: metric.denominatorLabel };
  });
  const selected = selectedCell === null ? undefined : cells[selectedCell];
  return (
    <div className="batter-course">
      <section className="batter-course-summary" aria-label="요약">
        <h2>요약</h2>
        <dl>
          {summary.map(({ label, value, caption }) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>
                {value}
                <small>{caption}</small>
              </dd>
            </div>
          ))}
        </dl>
        <p className="analysis-caption">
          {sampleSeasons !== undefined && sampleSeasons.length > 0 && (
            <>수집 표본 {sampleSeasons.join(" · ")} 시즌 · </>
          )}
          전체 {total.pitches.toLocaleString()}구 · 지도 {coverage.locationPitches.toLocaleString()}
          구
          {coverage.missingLocation > 0 && (
            <> · 위치 또는 존 판정 불가 {coverage.missingLocation.toLocaleString()}구 제외</>
          )}
        </p>
      </section>
      <div className="batter-course-charts">
        <section className="panel batter-course-chart">
          <div className="analysis-panel-heading batter-course-heading">
            <h2>
              {pitch}코스별 {metric.label}
            </h2>
            {metricChoices.length > 1 && (
              <CourseChoices
                choices={metricChoices}
                selected={metricId}
                onSelect={onMetric}
                label="지도 세부 지표"
              />
            )}
          </div>
          <figure className="outcome-zone-figure batter-course-figure">
            <figcaption className="batter-course-viewpoint">포수 시점</figcaption>
            <PitchLocationGrid
              label="실제 코스 지도"
              metric={metric}
              cells={cells}
              selected={selectedCell}
              onSelect={onSelectCell}
              maximum={metric.maximum}
              formatValue={metric.format}
              showCounts
              colorScale="heat"
            />
            <div className="outcome-home-plate" aria-hidden="true" />
            <div className="outcome-zone-legend" aria-label={`${metric.label} 색상 범례`}>
              <span>{metric.format(0)}</span>
              <i aria-hidden="true" />
              <span>
                {metric.format(metric.maximum)}
                {metric.maximum < 1 || metric.format === courseDecimal ? "+" : ""}
              </span>
            </div>
            <p className="analysis-caption">
              {metric.numeratorLabel} ÷ {metric.denominatorLabel}
              {metricNote ? ` · ${metricNote}` : ""} · 회색은 분모 {SMALL_RATE_DENOMINATOR} 미만
              <br />
              가장자리 칸은 존 밖 전체
            </p>
          </figure>
          {selected && selectedCell !== null && (
            <div className="batter-course-selection" aria-label="선택 코스 요약">
              <div>
                <h3>{pitchLocationCellPosition(selectedCell)}</h3>
                <p>
                  <strong>{metric.format(selected.value)}</strong> ·{" "}
                  {courseMeasureCaption(metric, selected.numerator, selected.denominator)}
                </p>
                {detail}
                <p className="analysis-caption">선택 근거 {evidence.length.toLocaleString()}구</p>
              </div>
              <button className="analysis-button" type="button" onClick={() => onSelectCell(null)}>
                모든 코스
              </button>
            </div>
          )}
          <PitchLocationEvidence points={evidence} cell={selectedCell} />
          {zoneNote}
        </section>
        <PitchLocationDensity points={points} pitch={pitch} />
      </div>
    </div>
  );
}
