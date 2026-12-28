import { useQuery } from "@tanstack/react-query";
import { Value } from "@sinclair/typebox/value";
import { PublishedLinesSchema } from "@bw/contracts";
import { useSearchParams } from "react-router-dom";
import { useState } from "react";
import { requestJson } from "../api/transport";
import { activeLeague } from "../league";
export function PublishedLines() {
  const [params] = useSearchParams();
  const year = Number(params.get("season"));
  const player = params.get("player") ?? "";
  const [season, setSeason] = useState(
    activeLeague.partial.includes(year) ? year : activeLeague.partial[0],
  );
  const [offset, setOffset] = useState(0),
    [search, setSearch] = useState("");
  const result = useQuery({
    queryKey: ["published-lines", season, offset, search, player],
    queryFn: async ({ signal }) =>
      Value.Decode(
        PublishedLinesSchema,
        await requestJson(
          "/api/v2/analysis/published-lines?" +
            new URLSearchParams({ season: String(season), offset: String(offset), search, player }),
          { signal },
        ),
      ),
  });
  return (
    <section className="panel page-stack">
      <h1>경기별 제공 기록</h1>
      {player && <p>선수 {player}</p>}
      <p>
        일부 항목이 없는 시즌입니다. 미제공 또는 해당 없는 항목은 —로 표시합니다. 투수의 안타와
        볼넷은 허용한 기록입니다.
      </p>
      <div className="analysis-primary-filters published-filters">
        <label>
          시즌
          <select
            value={season}
            onChange={(e) => {
              setOffset(0);
              setSeason(Number(e.target.value));
            }}
          >
            {activeLeague.partial.map((year) => (
              <option key={year}>{year}</option>
            ))}
          </select>
        </label>
        <label>
          선수 이름·ID 또는 팀
          <input
            type="search"
            maxLength={128}
            value={search}
            onChange={(e) => {
              setOffset(0);
              setSearch(e.target.value);
            }}
          />
        </label>
      </div>
      {result.isPending ? (
        <p role="status">기록을 불러오는 중입니다.</p>
      ) : result.isError ? (
        <p role="alert">기록을 불러오지 못했습니다.</p>
      ) : !result.data.length ? (
        <p>해당하는 기록이 없습니다.</p>
      ) : (
        <>
          <div className="table-scroll" tabIndex={0} role="region" aria-label="제공 기록">
            <table>
              <thead>
                <tr>
                  {[
                    "경기일",
                    "경기",
                    "대회",
                    "팀",
                    "선수",
                    "역할",
                    "타수",
                    "안타",
                    "볼넷",
                    "삼진",
                    "아웃",
                    "투구 수",
                  ].map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {result.data.slice(0, 200).map((row) => (
                  <tr key={JSON.stringify([row.game, row.team, row.player, row.role])}>
                    {[
                      row.date,
                      row.game,
                      row.competition,
                      row.team,
                      row.name ?? row.player,
                      row.role === "batting" ? "타자" : "투수",
                      row.atBats,
                      row.hits,
                      row.walks,
                      row.strikeouts,
                      row.outs,
                      row.pitches,
                    ].map((v, i) => (
                      <td key={i}>{v ?? "—"}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <div>
        <button disabled={!offset} onClick={() => setOffset(offset - 200)}>
          이전
        </button>{" "}
        {offset / 200 + 1}쪽{" "}
        <button disabled={result.data?.length !== 201} onClick={() => setOffset(offset + 200)}>
          다음
        </button>
      </div>
    </section>
  );
}
