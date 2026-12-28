import { readFileSync } from "node:fs";
import { parse } from "csv-parse/sync";
import { z } from "zod";
import { Game, check, sha, type Play } from "./facts.ts";
export const approved =
  "54f8d7b11568fe3152cec96b3c94e63acdf3ad4514e4c25027ffb8024d3fa420";
export const dataset = "seoul-2024",
  game = "SDN202403200";
export function loadSeed() {
  const base = "examples/seoul/";
  const raw = readFileSync(base + "manifest.json");
  check(sha(raw) === approved, "예제 출처 해시 불일치");
  const manifest = z
    .object({
      gid: z.literal(game),
      files: z.record(
        z.string(),
        z.object({ sha256: z.string(), rows: z.number() }),
      ),
    })
    .parse(JSON.parse(raw.toString()));
  function read(role: string) {
    const meta = manifest.files[role],
      buf = readFileSync(base + role + ".csv");
    check(meta && sha(buf) === meta.sha256, role + " 파일 해시 불일치");
    const rows = z
      .array(z.record(z.string(), z.string()))
      .parse(parse(buf, { bom: true, columns: true, skip_empty_lines: true }));
    check(
      meta.rows === rows.length &&
        rows.every((r) => role === "allplayers" || r.gid === game),
      role + " 행 수 또는 경기 불일치",
    );
    return rows;
  }
  return mapRows(read);
}
export const seasonDataset = "mlb-regular-2024";
export const archive =
  "fd0a2b6bc16a2b8e54d45e854420467702bdefde92ef75a316be9364e2c2e832";
export function mapSeason(raw: unknown) {
  const files = z
    .record(z.string(), z.array(z.record(z.string(), z.string())))
    .parse(raw);
  return mapRows((role) => {
    const rows = files[role];
    check(rows, role + " 누락");
    return rows;
  }, true);
}
function mapRows(
  read: (role: string) => Record<string, string>[],
  season = false,
) {
  const [h] = read("gameinfo");
  if (season) {
    check(h && read("gameinfo").length === 1, "경기 정보 중복");
    for (const role of ["batting", "teamstats", "pitching", "plays"])
      check(
        read(role).every((r) => r.gid === h.gid),
        role + " 경기 키 불일치",
      );
  }
  check(
    h &&
      h.season === "2024" &&
      h.gametype === "regular" &&
      h.innings === "9" &&
      h.pbp === "y" &&
      (season || !h.suspend) &&
      !h.forfeit &&
      !h.htbf,
    "미지원 경기",
  );
  const num = (v: string | undefined) => {
    check(v !== undefined && /^\d+$/.test(v), "정수 필드 오류");
    return Number(v);
  };
  const header = {
    dataset: season ? seasonDataset : dataset,
    game: season ? h.gid : game,
    league: "MLB",
    season: 2024,
    competition: "regular",
    source: "retrosheet",
    policy: "shareable",
    adapter: season ? "retro-2" : "retro-1",
    rules: season ? "regular-2024-v2" : "regular-nine-v1",
    release: season ? archive : approved,
    day: h.date,
    site: h.site,
    number: num(h.number),
    away: h.visteam,
    home: h.hometeam,
    awayRuns: num(h.vruns),
    homeRuns: num(h.hruns),
    row: num(h.row),
  };
  const people = read("allplayers").map((r) => ({
    team: r.team,
    player: r.id,
    name: [r.first, r.last].join(" ").trim(),
    row: num(r.row),
  }));
  const plays = read("plays").map((r) => {
    const i = (k: string) => num(r[k]);
    check(
      r.vis_home === r.top_bot &&
        (season || (r.date === h.date && r.site === h.site)) &&
        r.pbp === "full",
      "미지원 플레이 " + r.pn,
    );
    const hit = ["single", "double", "triple", "hr"].map(i);
    check(hit.reduce((n, v) => n + v, 0) <= 1, "안타 유형 중복");
    return {
      pn: i("pn"),
      row: i("row"),
      inning: i("inning"),
      side: i("top_bot"),
      bat: r.batteam,
      pit: r.pitteam,
      batter: r.batter,
      pitcher: r.pitcher,
      code: r.event,
      away: i("score_v"),
      home: i("score_h"),
      runs: i("runs"),
      pre: i("outs_pre"),
      post: i("outs_post"),
      b1: r.br1_pre || null,
      b2: r.br2_pre || null,
      b3: r.br3_pre || null,
      a1: r.br1_post || null,
      a2: r.br2_post || null,
      a3: r.br3_post || null,
      pa: i("pa"),
      ab: i("ab"),
      bases: hit.reduce((n, v, j) => n + v * (j + 1), 0),
      walk: i("walk"),
      k: i("k"),
      hbp: i("hbp"),
      sf: i("sf"),
      errors: Array.from({ length: 9 }, (_, j) => i("e" + (j + 1))).reduce(
        (n, v) => n + v,
      ),
    };
  });
  const common = {
    b_pa: "plateAppearances",
    b_ab: "atBats",
    b_h: "hits",
    b_w: "walks",
    b_k: "strikeouts",
  };
  function refs(kind: string, cols: Record<string, string>) {
    return read(kind).flatMap((r) => {
      check(r.stattype === "value", "미지원 대조 기준");
      return Object.entries(cols).map(([c, field]) => ({
        kind,
        team: r.team,
        player: r.id ?? null,
        field,
        expected: num(r[c]),
        row: num(r.row),
      }));
    });
  }
  const references = [
    ...refs("teamstats", { ...common, b_r: "runs", d_e: "errors" }),
    ...refs("batting", {
      ...common,
      b_d: "doubles",
      b_t: "triples",
      b_hr: "homeRuns",
      b_sf: "sacrificeFlies",
      b_hbp: "hitByPitch",
    }),
    ...refs("pitching", { p_bfp: "bf", p_ipouts: "outs" }),
  ];
  const extra = season
    ? {
        schedule: { resume: h.suspend || null, automatic: num(h.tiebreaker) },
        slots: read("batting")
          .filter((r) => r.b_lp)
          .map((r) => ({
            team: r.team,
            player: r.id,
            slot: num(r.b_lp),
            order: num(r.b_seq),
            runner: num(r.pr || "0"),
            row: num(r.row),
          })),
        observations: read("plays").map((r) => ({
          pn: num(r.pn),
          day: r.date,
          site: r.site,
          sequence: r.pitches,
          left1: r.lob_id1 || null,
          left2: r.lob_id2 || null,
          left3: r.lob_id3 || null,
          nump: r.nump === "" ? null : num(r.nump),
          responsible: r.pr2_pre || null,
        })),
      }
    : null;
  return Game.parse({
    header,
    people,
    plays,
    references,
    ...(extra ? { extra } : {}),
  });
}
export function label(p: Play) {
  if (p.bases) return ["", "안타", "2루타", "3루타", "홈런"][p.bases];
  if (p.walk) return "볼넷";
  if (p.k) return p.code.includes("+SB") ? "삼진 · 도루" : "삼진";
  if (p.sf) return "희생 플라이";
  if (p.hbp) return "몸에 맞는 공";
  if (p.code === "NP") return "플레이 없음";
  if (p.code.startsWith("DI")) return "무관심 진루";
  if (p.code.startsWith("POCS")) return "견제 중 도루 시도";
  if (p.code.startsWith("WP")) return "폭투";
  if (p.code.startsWith("SB")) return "도루";
  if (p.code.includes("/DP")) return "병살";
  if (p.code.includes("GDP")) return "병살타";
  if (p.code.startsWith("FC") || p.code.includes("/FO")) return "야수 선택";
  if (p.code.startsWith("E")) return "실책 출루";
  return p.post > p.pre ? "아웃" : "기타";
}
