import { useLeaguePitchOrder } from "./league-pitch-order";
import {
  pitchSituationConditions,
  pitchSituationKeys as conditionKeys,
  type PitchSituationKey as ConditionKey,
} from "./pitch-situation-params";

export function PitchOutcomeQuickFilters({
  params,
  onChange,
  batterCourse,
  pitcherCourse,
}: {
  params: URLSearchParams;
  onChange: (next: URLSearchParams) => void;
  batterCourse?: { pitchTypes: readonly (string | null)[]; switchHitter: boolean };
  pitcherCourse?: { pitchTypes: readonly (string | null)[]; twoStrikes: boolean };
}) {
  const stance = params.get("stance");
  const hand = params.get("pitcherHand");
  const balls = params.get("balls");
  const strikes = params.get("strikes");
  const pitchType = params.get("pitchType");
  const order = useLeaguePitchOrder();
  const pitchTypes = batterCourse?.pitchTypes ?? pitcherCourse?.pitchTypes;
  const compact = pitchTypes !== undefined;
  const twoStrikes = pitcherCourse?.twoStrikes === true;
  const showsStance = batterCourse === undefined || batterCourse.switchHitter;
  const presetCount = (balls === "0" && strikes === "0") || (balls === null && strikes === "2");
  const active = pitchSituationConditions(params).filter(
    ({ key }) =>
      !compact ||
      (key !== "pitchType" &&
        key !== "pitcherHand" &&
        !(key === "stance" && showsStance && (stance === "L" || stance === "R")) &&
        !((presetCount || twoStrikes) && (key === "balls" || key === "strikes"))),
  );
  const options =
    pitchTypes === undefined
      ? undefined
      : order.sort(
          [
            ...new Set([
              ...pitchTypes.map((type) => type ?? ""),
              ...(pitchType === null ? [] : [pitchType]),
            ]),
          ],
          (type) => type,
        );

  const change = (updates: readonly (readonly [ConditionKey, string | null])[]) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of updates) {
      if (value === null) next.delete(key);
      else next.set(key, value);
    }
    if (pitcherCourse !== undefined) next.delete("locationCell");
    onChange(next);
  };
  const resetKeys = twoStrikes
    ? conditionKeys.filter((key) => key !== "balls" && key !== "strikes")
    : conditionKeys;

  return (
    <section
      className={!compact ? "outcome-quick-filters" : "outcome-quick-filters batter-course-filters"}
      aria-label="빠른 상황 조건"
    >
      {batterCourse !== undefined && (
        <div className="outcome-filter-presets" role="group" aria-label="상대 투수 바로 선택">
          <span>상대 투수</span>
          <button
            type="button"
            aria-pressed={hand === null}
            onClick={() => change([["pitcherHand", null]])}
          >
            전체 상대
          </button>
          <button
            type="button"
            aria-pressed={hand === "L"}
            onClick={() => change([["pitcherHand", "L"]])}
          >
            좌완 상대
          </button>
          <button
            type="button"
            aria-pressed={hand === "R"}
            onClick={() => change([["pitcherHand", "R"]])}
          >
            우완 상대
          </button>
        </div>
      )}
      {showsStance && (
        <div
          className="outcome-filter-presets"
          role="group"
          aria-label={pitcherCourse ? "상대 타자 바로 선택" : "타석 바로 선택"}
        >
          <span>{pitcherCourse ? "상대 타자" : "타석 좌우"}</span>
          <button
            type="button"
            aria-pressed={stance === null}
            onClick={() => change([["stance", null]])}
          >
            {pitcherCourse ? "전체 상대" : "전체 타석"}
          </button>
          <button
            type="button"
            aria-pressed={stance === "L"}
            onClick={() => change([["stance", "L"]])}
          >
            {pitcherCourse ? "좌타자 상대" : batterCourse === undefined ? "좌타자" : "좌타석"}
          </button>
          <button
            type="button"
            aria-pressed={stance === "R"}
            onClick={() => change([["stance", "R"]])}
          >
            {pitcherCourse ? "우타자 상대" : batterCourse === undefined ? "우타자" : "우타석"}
          </button>
        </div>
      )}
      {twoStrikes ? (
        <div className="outcome-filter-presets" role="group" aria-label="적용 카운트">
          <span>카운트</span>
          <strong>2스트라이크</strong>
        </div>
      ) : (
        <div className="outcome-filter-presets" role="group" aria-label="카운트 바로 선택">
          <span>카운트 바로 선택</span>
          <button
            type="button"
            aria-pressed={balls === null && strikes === null}
            onClick={() =>
              change([
                ["balls", null],
                ["strikes", null],
              ])
            }
          >
            전체 카운트
          </button>
          <button
            type="button"
            aria-pressed={balls === "0" && strikes === "0"}
            onClick={() =>
              change([
                ["balls", "0"],
                ["strikes", "0"],
              ])
            }
          >
            초구
          </button>
          <button
            type="button"
            aria-pressed={balls === null && strikes === "2"}
            onClick={() =>
              change([
                ["balls", null],
                ["strikes", "2"],
              ])
            }
          >
            2스트라이크
          </button>
        </div>
      )}
      {options !== undefined && (
        <label className="batter-course-pitch-select">
          구종
          <select
            value={JSON.stringify(pitchType)}
            onChange={(event) => {
              const option = options.find((type) => JSON.stringify(type) === event.target.value);
              change([["pitchType", option ?? null]]);
            }}
          >
            <option value="null">전체 구종</option>
            {options.map((type) => (
              <option key={type} value={JSON.stringify(type)}>
                {type || "구종 미상"}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="outcome-active-filters" role="group" aria-label="적용된 상황 조건">
        {active.length === 0 && !compact ? (
          <span>모든 상황</span>
        ) : (
          active.map(({ key, label }) => (
            <button
              key={key}
              type="button"
              className="outcome-filter-chip"
              aria-label={`${label} 조건 해제`}
              onClick={() => change([[key, null]])}
            >
              {label} <span aria-hidden="true">×</span>
            </button>
          ))
        )}
        <button
          type="button"
          className="outcome-filter-reset"
          disabled={!resetKeys.some((key) => params.has(key))}
          onClick={() => change(resetKeys.map((key) => [key, null]))}
        >
          상황 조건 초기화
        </button>
      </div>
    </section>
  );
}
