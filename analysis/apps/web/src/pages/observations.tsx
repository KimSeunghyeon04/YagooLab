import { useQuery } from "@tanstack/react-query";
import { Value } from "@sinclair/typebox/value";
import { ObservedExpectancySchema, ObservedGameSchema } from "@bw/contracts";
import { useSearchParams } from "react-router-dom";
import { requestJson } from "../api/transport";
import { activeLeague } from "../league";

export function Observations() {
  const [params, set] = useSearchParams();
  const game = params.get("game"),
    revision = params.get("revision");
  const seasons = activeLeague.observations?.map((x) => x.season) ?? [];
  const season = Number(params.get("season") ?? seasons[0]);
  const result = useQuery({
    queryKey: ["observed", season, game, revision],
    queryFn: async ({ signal }) => {
      if (game && revision)
        return {
          plays: Value.Decode(
            ObservedGameSchema,
            await requestJson(
              "/api/v2/analysis/observed-game?" + new URLSearchParams({ game, revision }),
              { signal },
            ),
          ),
        };
      return {
        cells: Value.Decode(
          ObservedExpectancySchema,
          await requestJson("/api/v2/analysis/observed-expectancy?season=" + season, { signal }),
        ),
      };
    },
  });
  const data = result.data;
  const n = (x: number) => x.toLocaleString("ko-KR");
  return (
    <section className="panel page-stack">
      <h1>{game ? game + " · 플레이 기록" : "주자·아웃별 기대득점"}</h1>
      {game ? (
        <p>
          점수는 플레이 직전의 원정·홈 순서입니다. 투구열은 원문 누적 표기이며 미제공 값은 —로
          표시합니다.
        </p>
      ) : (
        <>
          <label>
            정규시즌{" "}
            <select value={season} onChange={(e) => set({ season: e.target.value })}>
              {seasons.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </label>
          <p>
            1~8회 무사 주자 없이 시작해 3아웃으로 끝난 공수의 타석 시작 시점부터 이닝이 끝날 때까지
            기록한 평균 득점입니다. 주자 플레이로 끝난 미완료 타석도 포함합니다.
          </p>
        </>
      )}
      {result.isPending ? (
        <p role="status">기록을 불러오는 중입니다.</p>
      ) : result.isError ? (
        <p role="alert">기록을 불러오지 못했습니다.</p>
      ) : data?.cells ? (
        <>
          <strong>타석 시작 {n(data.cells.reduce((a, x) => a + x.count, 0))}건</strong>
          <div className="table-scroll" role="region" tabIndex={0} aria-label="기대득점">
            <table>
              <thead>
                <tr>
                  <th>주자</th>
                  {[0, 1, 2].map((o) => (
                    <th key={o}>{o}아웃 · 기대득점 (표본)</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {["없음", "1루", "2루", "1·2루", "3루", "1·3루", "2·3루", "만루"].map(
                  (label, b) => (
                    <tr key={b}>
                      <th scope="row">{label}</th>
                      {[0, 1, 2].map((o) => {
                        const c = data.cells.find((x) => x.state === o * 8 + b);
                        return (
                          <td key={o}>
                            {c?.count
                              ? (c.runs / c.count).toFixed(3) + " (" + n(c.count) + ")"
                              : "—"}
                          </td>
                        );
                      })}
                    </tr>
                  ),
                )}
              </tbody>
            </table>
          </div>
        </>
      ) : data?.plays.length ? (
        <div className="table-scroll" role="region" tabIndex={0} aria-label="플레이">
          <table>
            <thead>
              <tr>
                {[
                  "순번",
                  "회",
                  "점수",
                  "아웃 전→후",
                  "1루",
                  "2루",
                  "3루",
                  "타자",
                  "투수",
                  "투구열",
                  "사건",
                  "득점",
                ].map((x) => (
                  <th key={x}>{x}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.plays.map((p) => (
                <tr key={p.number}>
                  {[
                    p.number,
                    p.inning + (p.bottom ? "말" : "초"),
                    p.away + "–" + p.home,
                    p.outs + "→" + p.after,
                    p.first,
                    p.second,
                    p.third,
                    p.batter,
                    p.pitcher,
                    p.sequence,
                    p.event,
                    p.runs,
                  ].map((v, i) => (
                    <td key={i}>{v ?? "—"}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p>현재 발행본에 해당 경기 판본이 없습니다.</p>
      )}
    </section>
  );
}
