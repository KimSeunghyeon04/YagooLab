import { after, during, isWalkoff, type Game, type Play } from "./facts.ts";
import {
  gamePath,
  expectedHalves,
  revision,
  type Member,
  type Snapshot,
} from "./season.ts";
import {
  mean,
  observe,
  emptyTable,
  playValue,
  verifyValues,
  halves,
  state,
  type Table,
} from "./expectancy.ts";
import { sequences } from "./sequence.ts";
import { seasonDataset } from "./retrosheet.ts";
export const esc = (x: unknown) =>
  String(x)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
const n = (x: number) => x.toLocaleString("en-US");
const value = (x: number | null, digits = 3) =>
  x === null ? "—" : x.toFixed(digits);
const day = (d: string) => [d.slice(0, 4), d.slice(4, 6), d.slice(6)].join(".");
const labels = [
  "주자 없음",
  "1루",
  "2루",
  "1·2루",
  "3루",
  "1·3루",
  "2·3루",
  "만루",
];
const filters: [string, string, (m: Member) => boolean][] = [
  ["extra", "연장", (m) => m.innings > 9],
  ["walkoff", "끝내기", (m) => m.walkoff],
  ["resume", "중단 후 재개", (m) => !!m.resume],
  ["change", "타석 중 교체", (m) => m.changes > 0],
  ["partial", "미완료 타석", (m) => m.partial > 0],
  ["unknown", "투구 수 미상", (m) => m.unknown > 0],
  ["excluded", "분석 제외", (m) => !!m.reason],
];
function intro(s: Snapshot, re = false) {
  const used = s.members.filter((m) => m.rev);
  return `<div class="tag">Retrosheet　/　MLB 정규시즌　·　공개 자료</div><h1>2024 ${re ? "시즌 실측 득점기대값" : "정규시즌 경기"}</h1>
 <p>전체 ${n(s.members.length)}경기　·　기록 대조 통과 ${n(used.length)}경기　·　<a class="excluded" href="/season?kind=excluded">분석 제외 ${s.members.length - used.length}경기</a></p>
 <nav><a href="/season" ${re ? "" : 'aria-current="page"'}>경기 찾기</a><a href="/season/re24" ${re ? 'aria-current="page"' : ""}>득점기대값 RE24</a></nav>`;
}
export function catalog(s: Snapshot, q: URLSearchParams) {
  const team = q.get("team") ?? "",
    kind = q.get("kind") ?? "",
    id = (q.get("id") ?? "").trim().toUpperCase();
  const teams = Array.from(
    new Set(s.members.flatMap((m) => [m.away, m.home])),
  ).sort();
  const filter = filters.find(([code]) => kind === code);
  const page = Number(q.get("page") ?? 1);
  if (
    !Number.isSafeInteger(page) ||
    page < 1 ||
    (kind && !filter) ||
    (team && !teams.includes(team)) ||
    !/^([A-Z0-9]{0,12})$/.test(id)
  )
    return null;
  const list = s.members
    .filter(
      (m) =>
        (!team || m.away === team || m.home === team) &&
        (!filter || filter[2](m)) &&
        m.game.includes(id),
    )
    .sort((a, b) => a.day.localeCompare(b.day));
  const limit = 25,
    pages = Math.max(1, Math.ceil(list.length / limit));
  if (page > pages) return null;
  const link = (p: number, title: string) =>
    p < 1 || p > pages
      ? "<span></span>"
      : `<a href="/season?${esc(new URLSearchParams({ team, kind, id, page: String(p) }))}">${title}</a>`;
  return (
    intro(s) +
    `<form class="filters" action="/season">
 <select name="team" aria-label="팀"><option value="">모든 팀</option>${teams.map((t) => `<option ${team === t ? "selected" : ""}>${t}</option>`).join("")}</select>
 <select name="kind" aria-label="경기 조건"><option value="">모든 경기</option>${filters.map(([k, l, test]) => `<option value="${k}" ${k === kind ? "selected" : ""}>${l} (${s.members.filter(test).length})</option>`).join("")}</select>
 <input aria-label="경기 ID" name="id" maxlength="12" pattern="[a-zA-Z0-9]*" value="${id}" placeholder="경기 ID 또는 날짜"><button>찾기</button><a href="/season">초기화</a></form>
 <div class="line"><b>${n(list.length)}경기</b><span>${page} / ${pages}쪽</span></div>
 <div class="scroll"><table><thead><tr><th>경기 ID</th><th>공식 일자</th><th>원정</th><th>점수</th><th>홈</th><th>이닝</th><th>확인 사항</th></tr></thead><tbody>${list
   .slice((page - 1) * limit, page * limit)
   .map(
     (m) =>
       `<tr><th scope="row">${m.rev ? `<a href="${gamePath(m)}/validation">${m.game}</a>` : m.game}</th><td>${day(m.day)}</td><td>${m.away}</td><td><b>${m.ar} : ${m.hr}</b></td><td>${m.home}</td><td>${m.innings}</td><td>${esc(
         m.reason ||
           filters
             .filter(([, , test]) => test(m))
             .map(([, l]) => l)
             .join(" · ") ||
           "대조 완료",
       )}</td></tr>`,
   )
   .join("")}</tbody></table></div>
 <div class="line">${link(page - 1, "← 이전 쪽")}<span>${list.length ? "경기 ID를 누르면 기록 대조로 이동합니다." : "조건에 맞는 경기가 없습니다."}</span>${link(page + 1, "다음 쪽 →")}</div>
 <p>제외 경기의 점수는 제공값입니다. 경기 조건은 중복될 수 있습니다.　${seasonDataset}</p>`
  );
}
export function matrix(s: Snapshot, paths: Map<number, string>) {
  const sample = s.cells.reduce((sum, c) => sum + c.count, 0);
  const example = s.members.find((m) => m.game === "SDN202403200" && m.rev);
  const { checked: complete, skipped: ends } = expectedHalves(s.members);
  return (
    intro(s, true) +
    `<h2>타석 시작부터 이닝이 끝날 때까지의 평균 득점</h2>
 <p>1~8회 중 무사 주자 없이 시작해 3아웃으로 끝난 반이닝에서 타석 시작 ${n(sample)}건을 셌습니다. 타석 도중 주자가 움직여도 한 번만 셉니다.</p>
 <div class="scroll"><table class="matrix"><thead><tr><th>주자</th><th>무사</th><th>1아웃</th><th>2아웃</th></tr></thead><tbody>
 ${[0, 1, 2, 4, 3, 5, 6, 7]
   .map(
     (i) =>
       `<tr><th scope="row">${labels[i]}</th>${[0, 8, 16]
         .map((offset) => {
           const k = i + offset,
             cell = s.cells[k],
             v = mean(s.cells, k);
           return `<td id="s${k}">${cell?.count ? `<a class="heat h${Math.min(5, Math.floor((v ?? 0) * 2))}" href="${paths.get(k)}" aria-label="${offset / 8}아웃 ${labels[i]} 근거 재생"><b>${value(v)}</b><small>${n(cell.runs)} / ${n(cell.count)}</small></a>` : "—"}</td>`;
         })
         .join("")}</tr>`,
   )
   .join("")}</tbody></table></div>
 <p>큰 숫자는 기대득점(점), 아래는 잔여 득점 합계 / 타석 시작 수입니다. 진할수록 기대득점이 높습니다. 빈 셀 ${s.cells.filter((c) => !c.count).length}개 · 각 값을 눌러 실제 타석을 확인하세요.</p>
 <h3>주자만 움직인 플레이의 가치</h3>
 ${example ? `<a class="jump" href="${gamePath(example)}/play/20">서울 개막전 · 3회 초 오타니의 2루 도루 →</a>` : ""}
 <p>발생 득점 + 이후 기대득점 − 이전 기대득점으로 계산합니다. 3아웃 뒤는 0점입니다. 끝내기에는 종료 후 기대득점을 부여하지 않습니다. 같은 시즌의 실측값을 사용하며 9회 이후는 참고값입니다.</p>
 <p>가치 합 검산 통과 ${n(complete)}개 반이닝 · 끝내기 ${n(ends)}개 제외</p><small>${seasonDataset} · ${revision} · 경기별 검산은 기록 대조에서 확인할 수 있습니다.</small>`
  );
}
function flags(g: Game, p: Play, seq: ReturnType<typeof sequences>[number]) {
  const prev = g.plays[p.pn - 2];
  const tags = [];
  if (seq.interrupted) tags.push("재개");
  if (seq.change)
    tags.push(
      prev?.pitcher === p.pitcher ? "타석 중 타자 교체" : "타석 중 투수 교체",
    );
  if (
    prev &&
    prev.post !== 3 &&
    during(p).some((x, i) => x && x !== after(prev)[i])
  )
    tags.push("대주자");
  if (prev?.post === 3 && p.inning >= 10) tags.push("2루 자동주자");
  if (seq.partial) tags.push("미완료 타석");
  if (seq.actual === null && !seq.marker) tags.push("투구 수 미상");
  if (isWalkoff(p)) tags.push("끝내기");
  return tags;
}
export function diagnostics(g: Game, s: Snapshot, url: string) {
  const result = verifyValues(halves(g), s.cells);
  const seq = sequences(g);
  const links = g.plays
    .map((p, i) => {
      const item = seq[i];
      const tags = item ? flags(g, p, item) : [];
      return tags.length
        ? `<a class="jump" href="${url}/play/${p.pn}">#${p.pn} ${tags.join(" · ")}</a>`
        : "";
    })
    .filter(Boolean);
  return `<h3>시즌 실측 RE24 · 반이닝 검산</h3><p>${result.checked}개 반이닝에서 플레이 가치 합 = 실제 득점 − 시작 기대득점이 성립합니다. 검산 제외 ${result.skipped}개(끝내기 또는 결측).</p>
 <p>확인한 투구 ${seq.reduce((a, x) => a + (x.actual?.length ?? 0), 0)}개 · 투구열 없는 NP ${seq.filter((x) => x.marker).length}행 · 투구 수 미상 ${seq.filter((x) => !x.marker && x.actual === null).length}행. 제공된 투수별 투구 수 합계가 없어 개인별 투구 수는 표시하지 않습니다.</p>
 <div class="timeline">${links.join(" ")}</div>`;
}
export function detail(g: Game, p: Play, cells: Table) {
  const i = p.pn - 1,
    o = g.extra?.observations[i],
    item = sequences(g)[i];
  if (!o || !item) return "";
  const { before, end, value: v } = playValue(p, cells);
  const key = state(p.pre, during(p));
  const note = flags(g, p, item);
  let started = false;
  observe(g, emptyTable(), (_, observed) => {
    if (observed.pn === p.pn) started = true;
  });
  return `<div class="success">시즌 실측 RE24${p.inning > 8 ? " (9회 이후 참고)" : ""}　${v === null ? "산출 제외 · " + (isWalkoff(p) ? "끝내기 이후 상태 없음" : "관측 부족") : `${p.runs} + ${value(end, 5)} − ${value(before, 5)} ≈ ${value(v)}점`}</div>
 <p><a href="/season/re24#s${key}">${p.pre}아웃 ${labels[key % 8]} · 기대득점 표로</a>　${started ? "타석 시작 표본" : "타석 시작 표본 제외"} · 반올림 전 값으로 계산합니다.</p>
 <b>${note.join(" · ")}</b>
 <p>발생일 ${day(o.day)} · ${esc(o.site)}　/　원문 투구열 ${esc(o.sequence || "공란")}　/　${item.marker ? "NP · 투구열 없음" : item.actual === null ? "새 투구 수 미상" : `새 투구 ${item.actual.length}개 ${esc(item.actual)}`}
 ${item.linked ? " · 앞선 행과 이어지는 타석" : ""}${item.partial ? " · 공식 PA·AB·BF 미포함" : ""}${item.change || item.interrupted ? " · 개인별 투구 귀속 보류" : ""}</p>`;
}
