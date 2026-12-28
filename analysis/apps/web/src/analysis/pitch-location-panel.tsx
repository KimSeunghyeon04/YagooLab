import type { PitchLocationPoint } from "@bw/contracts";
import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { AnalysisEvidenceLink, readAnalysisKey } from "./analysis-evidence-link";
import { replayEvidenceUrl } from "../replay/evidence-target";

const pageSize = 20;
const pitchUrl = (p: PitchLocationPoint) =>
  replayEvidenceUrl(p.gameId, p.revision, { kind: "event", id: p.pitchId });

// Keep UI positions separate from replay URLs. Back returns to the original
// history entry, whereas the explicit return link creates a new entry.
type Position = { target: string; top: number; open: boolean; shortcut: boolean };
const positions = new Map<string, Position>();

export function PitchLocationEvidence({
  points: selected,
  cell,
}: {
  points: readonly PitchLocationPoint[];
  cell: number | null;
}) {
  const { key, state } = useLocation();
  const panel = useRef<HTMLDivElement>(null);
  const details = useRef<HTMLDetailsElement>(null);
  const [initial] = useState(() => {
    const position = positions.get(key) ?? positions.get(readAnalysisKey(state) ?? "");
    if (!position) return;
    const index = selected.findIndex((p) => pitchUrl(p) === position.target);
    if (index >= 0) return { ...position, page: Math.floor(index / pageSize) };
  });
  const [pagination, setPagination] = useState({ cell, page: initial?.page ?? 0 });
  if (pagination.cell !== cell) setPagination({ cell, page: 0 });
  const page = pagination.cell === cell ? pagination.page : 0;
  const setPage = (page: number) => setPagination({ cell, page });
  useEffect(() => {
    if (!initial || !details.current) return;
    details.current.open = initial.open;
    const frame = requestAnimationFrame(() => {
      const links = panel.current?.querySelectorAll(initial.shortcut ? ":scope > a" : "tbody a");
      const link = Array.from(links ?? []).find((a) => a.getAttribute("href") === initial.target);
      if (!(link instanceof HTMLAnchorElement)) return;
      link.focus({ preventScroll: true });
      window.scrollBy({ top: link.getBoundingClientRect().top - initial.top, behavior: "instant" });
    });
    return () => cancelAnimationFrame(frame);
  }, [initial]);

  function replay(p: PitchLocationPoint, shortcut = false) {
    const target = pitchUrl(p);
    return (
      <AnalysisEvidenceLink
        to={target}
        onClick={(event) => {
          if (
            event.button !== 0 ||
            event.metaKey ||
            event.ctrlKey ||
            event.shiftKey ||
            event.altKey
          )
            return;
          positions.set(key, {
            target,
            top: event.currentTarget.getBoundingClientRect().top,
            open: details.current?.open ?? false,
            shortcut,
          });
          const oldest = positions.keys().next();
          if (positions.size > 32 && !oldest.done) positions.delete(oldest.value);
        }}
      >
        {shortcut ? "이 투구 바로 재생" : "투구 장면"} r{p.revision}
      </AnalysisEvidenceLink>
    );
  }

  return (
    <div className="course-evidence" ref={panel}>
      {cell !== null && selected.length === 1 && selected[0] && replay(selected[0], true)}
      <details ref={details} className="analysis-evidence">
        <summary>투구 기록 보기 · {selected.length.toLocaleString()}구</summary>
        <div className="table-scroll" tabIndex={0}>
          <table aria-label="코스 투구 근거">
            <thead>
              <tr>
                {["날짜", "구종", "카운트", "km/h", "x / z cm", "결과", "기록", "투구 ID"].map(
                  (s) => (
                    <th scope="col" key={s}>
                      {s}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {selected.slice(page * pageSize, (page + 1) * pageSize).map((p) => (
                <tr key={JSON.stringify([p.gameId, p.revision, p.pitchId])}>
                  <td>{p.gameDate}</td>
                  <td>{p.pitchType ?? "미상"}</td>
                  <td>
                    {p.balls}-{p.strikes}
                  </td>
                  <td>
                    <span className="course-field">km/h </span>
                    {p.speedKph?.toFixed(1) ?? "—"}
                  </td>
                  <td>
                    <span className="course-field">x / z cm </span>
                    {p.xCm.toFixed(1)} / {p.zCm.toFixed(1)}
                  </td>
                  <td>{p.whiff ? "헛스윙" : p.swing ? "컨택" : "지켜봄"}</td>
                  <td>{replay(p)}</td>
                  <td>
                    <details className="outcome-pitch-id">
                      <summary>ID</summary>
                      <code>{p.pitchId}</code>
                    </details>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {selected.length === 0 && (
          <p className="analysis-caption">이 코스에 해당하는 투구가 없습니다.</p>
        )}
        <div className="analysis-pagination">
          <button
            className="analysis-button"
            disabled={page === 0}
            onClick={() => setPage(page - 1)}
          >
            이전
          </button>
          <span>
            {page + 1} / {Math.max(1, Math.ceil(selected.length / pageSize))}
          </span>
          <button
            className="analysis-button"
            disabled={(page + 1) * pageSize >= selected.length}
            onClick={() => setPage(page + 1)}
          >
            다음
          </button>
        </div>
      </details>
    </div>
  );
}
