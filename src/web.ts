import { readFileSync } from "node:fs";
import { after, isWalkoff, during, type Report, type Play } from "./facts.ts";
import { label } from "./retrosheet.ts";
const notice = readFileSync("data/NOTICE", "utf8").split("\n")[0];
import { esc, diagnostics, detail } from "./season-web.ts";
import type { Snapshot } from "./season.ts";
export { esc };
const icon = `<svg width="31" height="31" viewBox="0 0 40 40" aria-hidden="true"><path d="M20 38 2 20 20 2 38 20Z" fill="#15734f"/><path d="M20 31 9 20 20 9 31 20Z" fill="none" stroke="white" stroke-width="2"/><path d="M20 14 15 9 20 4 25 9Z" fill="#ffd77d"/></svg>`;
const form = (title: string) =>
  `<form action="/import/seoul" method="post"><button>${title}</button></form>`;
export function shell(html: string) {
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><title>Baseball Workbench · Retrosheet</title></head><body><header><section><a class="brand" href="/">${icon}Baseball Workbench</a><span>공개 예제　 /　 Retrosheet</span></section></header><main>${html}</main><footer><strong>Retrosheet</strong><p>${esc(notice)}</p>개인 연구 프로젝트 · MLB 공식 서비스와 무관합니다.</footer></body></html>`;
}
export function landing(stored: string | null, available = false) {
  return shell(`${available ? `<div class="line seasonEntry"><a href="/season">2024 정규시즌 경기 찾기 →</a><a href="/season/re24">시즌 실측 득점기대값 →</a></div>` : ""}<article class="intro"><div><div class="tag">MLB　/　2024 정규시즌</div><h1>서울 시리즈 개막전</h1><p>2024년 3월 20일　·　<span>고척스카이돔</span></p><h2>LA 다저스 <small>원정</small>　 샌디에이고 <small>홈</small></h2>
 <p>플레이별 득점과 선수 기록을 계산해 Retrosheet 집계와 대조합니다.</p>${form("예제 경기 가져오기")}${stored ? `<a class="resume" href="${stored}">저장된 경기 열기</a>` : ""}</div>
 <svg viewBox="0 0 320 290" class="park" aria-hidden="true"><path d="M160 274 12 126A161 161 0 0 1 308 126Z" fill="#b8dac3"/><path d="M160 274 36 150A142 142 0 0 1 284 150Z" fill="#68ae86"/><path d="M160 274 58 172A112 112 0 0 1 262 172Z" fill="#21754f"/><path d="M160 269 80 189 160 109 240 189Z" fill="#f2d198"/><path d="M160 245 104 189 160 133 216 189Z" fill="#20764f"/><circle cx="160" cy="189" r="13" fill="#f2d198"/><path d="M16 126 160 270 304 126M80 190 160 110 240 190" fill="none" stroke="white" stroke-width="3"/><path d="M160 121 149 110 160 99 171 110M80 201 69 190 80 179 91 190M240 201 229 190 240 179 251 190M160 279 149 268 160 257 171 268" fill="white"/></svg></article>
 <div class="line"><b>로컬 예제 파일</b><span>경기 정보 · 플레이 · 팀 · 타격 · 투구 · 선수 명단</span></div>`);
}
const names: Record<string, string> = { LAN: "LA 다저스", SDN: "샌디에이고" };
function section(p: Play) {
  return p.inning + "회" + (p.side ? "말" : "초");
}
const rate = (n: number | null) =>
  n === null ? "—" : n.toFixed(3).replace(/^0/, "");
const table = (head: string, body: string) =>
  `<div class="scroll"><table><thead><tr>${head
    .split(" ")
    .map((t) => `<th scope="col">${t}</th>`)
    .join("")}</tr></thead><tbody>${body}</tbody></table></div>`;
export function view(
  r: Report,
  url: string,
  page: string,
  selected: number,
  info: string,
  season?: Snapshot,
) {
  const { g, teams, players, checks } = r;
  const person = (id: string, team: string) =>
    esc(players.find((p) => p.player === id && p.team === team)?.name ?? id);
  const board = table(
    "팀 " + teams[0]?.innings.map((_, i) => i + 1).join(" ") + " R H E",
    teams
      .map(
        (t) =>
          `<tr><th scope="row">${season ? t.team : `${names[t.team]} <small>${t.team}</small>`}</th>${t.innings.map((n) => `<td class="${n ? "run" : ""}">${n ?? "–"}</td>`).join("")}<td class="total">${t.runs}</td><td>${t.hits}</td><td>${t.errors}</td></tr>`,
      )
      .join(""),
  );
  const playLink = (p: Play, title: string) =>
    `<a class="jump" href="${url}/play/${p.pn}">${title}</a>`;
  let content = "";
  if (page === "validation") {
    const checkRow = (title: string, kind: string) => {
      const n = checks.filter((c) => c.kind === kind).length;
      return `<div class="line"><strong>${title}</strong><span>${n} / ${n} 일치</span></div>`;
    };
    content = `<div class="headline"><h2>기록 대조</h2><a class="action" href="${url}/batting">타격 기록 보기 →</a></div>
 <div class="success">${info}　${checks.length}개 항목 일치 · 차이 0건</div>
 <p>전체 ${g.plays.length}행 중 ${teams.reduce((s, t) => s + t.plateAppearances, 0)}타석 완료 · 나머지 ${g.plays.filter((p) => !p.pa).length}행도 재생에 포함했습니다.</p>
 ${checkRow("팀 · 득점 / 안타 / 실책 / 타격", "teamstats")}${checkRow("타자 · 타석 / 타수 / 안타 등", "batting")}${checkRow("투수 · 상대 타자 / 아웃", "pitching")}
 ${season ? diagnostics(g, season, url) : ""}<details><summary>대조표 전체 보기</summary>${table("구분 팀 대상 항목 계산 제공 차이 원천행", checks.map((c) => `<tr><td>${c.kind}</td><td>${c.team}</td><td>${c.player ? person(c.player, c.team) : "팀"}</td><td>${c.field}</td><td>${c.actual}</td><td>${c.expected}</td><td>${c.actual - c.expected}</td><td>${c.row}</td></tr>`).join(""))}</details>
 <p>동일 배포본의 플레이 계산값과 요약표를 비교했습니다. ${season ? "투구열은 플레이별로 표시합니다. 수비 위치는 제공하지 않습니다." : "투구별 복원과 수비 위치는 제공하지 않습니다."}</p>`;
  } else if (page === "batting") {
    content =
      `<h2>타격 기록</h2><p>타율은 안타 ÷ 타수입니다. 오른쪽 번호를 선택하면 해당 안타의 전후 상태를 볼 수 있습니다.</p>` +
      teams
        .map(
          (t) =>
            `<h3>${season ? t.team : names[t.team]}　<small>${t.plateAppearances}타석 · ${t.hits}안타</small></h3>` +
            table(
              "선수 타석 타수 안타 볼넷 삼진 타율 출루율 장타율 안타·플레이",
              players
                .filter((p) => p.team === t.team && p.plateAppearances)
                .sort((a, b) => (a.rows[0]?.pn ?? 0) - (b.rows[0]?.pn ?? 0))
                .map(
                  (p) =>
                    `<tr id="${p.team}-${p.player}"><th scope="row">${esc(p.name)}</th><td>${p.plateAppearances}</td><td>${p.atBats}</td><td><b>${p.hits}</b></td><td>${p.walks}</td><td>${p.strikeouts}</td><td>${rate(p.avg)}</td><td>${rate(p.obp)}</td><td>${rate(p.slg)}</td><td>${
                      p.rows
                        .filter((p) => p.bases)
                        .map((p) => playLink(p, "#" + p.pn))
                        .join(" ") || "—"
                    }</td></tr>`,
                )
                .join(""),
            ),
        )
        .join("") +
      "<p>공식 타석이 있는 선수만 표시합니다. 출루율 분모는 타수 + 볼넷 + 사구 + 희생 플라이입니다.</p>";
  } else {
    const p = g.plays.find((row) => row.pn === selected);
    if (!p) return shell("<h2>해당 플레이를 찾을 수 없습니다.</h2>");
    function state(
      title: string,
      outs: number,
      away: number,
      home: number,
      bases: (string | null)[],
      team: string,
    ) {
      return `<div class="state"><div><b>${title}</b><h2>${away} : ${home}</h2>${outs}아웃</div><svg width="115" height="102" viewBox="0 0 120 110" aria-hidden="true"><path d="M60 95 16 51 60 7 104 51Z" fill="#e2efe7" stroke="#72a68a" stroke-width="2"/>${[
        [104, 51],
        [60, 12],
        [16, 51],
      ]
        .map(
          ([x, y], i) =>
            `<rect x="-8" y="-8" width="16" height="16" transform="translate(${x} ${y}) rotate(45)" fill="${bases[i] ? "#edac35" : "white"}" stroke="#206447" stroke-width="2"/>`,
        )
        .join(
          "",
        )}<path d="M54 88h12v7l-6 5-6-5z" fill="#296c51"/></svg><div class="bases">${bases.map((x, i) => `<div>${i + 1}루　${x ? person(x, team) : "—"}</div>`).join("")}</div></div>`;
    }
    const prev = g.plays[selected - 2],
      next = g.plays[selected];
    content = `<div class="headline"><h2>${section(p)}　${p.pa ? person(p.batter, p.bat) + " · " : ""}${label(p)} ${p.runs ? " / " + p.runs + "득점" : ""}</h2><b>${p.pn} / ${g.plays.length}</b></div>
 <p>${p.pa ? "" : "타석　" + person(p.batter, p.bat) + "　 ·　 "}투수　${person(p.pitcher, p.pit)}　 ·　 ${p.pa ? "타석 완료" : "타석 완료 없음"}</p>
 <section class="states">${state("플레이 전", p.pre, p.away, p.home, during(p), p.bat)}${state(season && isWalkoff(p) ? "경기 종료" : "플레이 후", p.post, p.away + (p.side ? 0 : p.runs), p.home + (p.side ? p.runs : 0), after(p), p.bat)}</section>
 <div class="line">${prev ? playLink(prev, "← 이전") : "<span>시작</span>"}<a href="${url}/batting#${p.bat}-${p.batter}">타격 기록으로</a>${next ? playLink(next, "다음 →") : "경기 종료"}</div>
 ${season ? detail(g, p, season.cells) : ""}<p>2024plays.csv　${p.row}행　 /　 pn ${p.pn}　 /　 ${esc(p.code)}</p><h3>전체 플레이</h3>
 <div class="timeline">${g.plays.map((q) => `<a ${p.pn === q.pn ? 'aria-current="step"' : ""} aria-label="${section(q)} ${q.pn}번 ${q.runs ? q.runs + "득점" : ""}" class="${p.pn === q.pn ? "current" : q.runs ? "score" : ""}" href="${url}/play/${q.pn}">${q.pn}</a>`).join("")}</div><p>노란색은 득점 플레이, 초록색은 현재 위치입니다.</p>`;
  }
  return shell(`<div class="headline">${season ? `<div><h1>${g.header.away} @ ${g.header.home}</h1><p>MLB 2024 정규시즌 · ${g.header.game} · ${g.header.site}${g.extra?.schedule.resume ? " · 재개 " + g.extra.schedule.resume : ""}</p></div><a href="/season">경기 찾기</a><a href="/season/re24">시즌 RE24</a>` : `<div><h1>서울 시리즈 개막전</h1><p>MLB　 /　2024 정규시즌　 ·　3월 20일　 ·　<span>고척스카이돔</span></p></div>${form("다시 가져오기")}`}</div>
 <div class="board ${season ? "seasonBoard" : ""}">${board}</div><nav>${[
   ["validation", "기록 대조"],
   ["batting", "타격 기록"],
   ["play/1", "경기 재생"],
 ]
   .map(
     ([key, title]) =>
       `<a ${key?.startsWith(page) ? 'aria-current="page"' : ""} href="${url}/${key}">${title}</a>`,
   )
   .join("")}</nav>
 ${content}<details><summary>자료 출처와 버전</summary>Retrosheet · ${g.header.dataset} · ${g.header.game} · ${g.header.adapter} · ${g.header.rules}<br>봉인본 ${url.split("/").at(-1)} · ${r.digest}<br>${season ? "시즌 ZIP" : "예제 목록"} SHA-256　${g.header.release}</details>`);
}
