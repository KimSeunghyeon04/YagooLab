import { groupRecords, statisticsIdentityKey } from "./engine/records.ts";
import { Schedule, Slot, Observation } from "./sequence.ts";
import { z } from "zod";
import { createHash } from "node:crypto";
import { canonicalStringify } from "./canonical-json.ts";
import { batting } from "./batting.ts";

export const sha = (s: string | Buffer) =>
  createHash("sha256").update(s).digest("hex");
export const fingerprint = (v: unknown) => sha(canonicalStringify(v));
export function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message);
}
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,40}$/),
  n = z.int().nonnegative(),
  bit = n.max(1),
  row = n.min(2),
  name = z.string().min(1).max(100);
export const Header = z.strictObject({
  dataset: id,
  game: id,
  league: z.literal("MLB"),
  season: z.literal(2024),
  competition: z.literal("regular"),
  source: z.enum(["retrosheet", "synthetic"]),
  policy: z.literal("shareable"),
  rules: z.enum(["regular-nine-v1", "regular-2024-v2"]),
  adapter: id,
  release: z.string().regex(/^[0-9a-f]{64}$/),
  day: z.string().regex(/^2024\d{4}$/),
  site: id,
  number: n,
  away: id,
  home: id,
  awayRuns: n,
  homeRuns: n,
  row,
});
export const Play = z.strictObject({
  pn: n.min(1),
  row,
  inning: n.min(1).max(99),
  side: bit,
  bat: id,
  pit: id,
  batter: id,
  pitcher: id,
  code: name,
  away: n,
  home: n,
  runs: n.max(4),
  pre: n.max(2),
  post: n.max(3),
  b1: id.nullable(),
  b2: id.nullable(),
  b3: id.nullable(),
  a1: id.nullable(),
  a2: id.nullable(),
  a3: id.nullable(),
  pa: bit,
  ab: bit,
  bases: n.max(4),
  walk: bit,
  k: bit,
  hbp: bit,
  sf: bit,
  errors: n,
});
export const Person = z.strictObject({ team: id, player: id, name, row });
export const Evidence = z.strictObject({
  kind: z.enum(["batting", "pitching", "teamstats"]),
  team: id,
  player: id.nullable(),
  field: id,
  expected: n,
  row,
});
export const Game = z.strictObject({
  header: Header,
  plays: z.array(Play).min(1),
  people: z.array(Person),
  references: z.array(Evidence),
  extra: z
    .strictObject({
      schedule: Schedule,
      slots: z.array(Slot),
      observations: z.array(Observation),
    })
    .optional(),
});
export type Game = z.infer<typeof Game>;
export type Play = z.infer<typeof Play>;
export const during = (p: Play) => [p.b1, p.b2, p.b3];
export function isWalkoff(p: Play) {
  return (
    p.inning >= 9 &&
    p.side === 1 &&
    p.home <= p.away &&
    p.home + p.runs > p.away
  );
}
export const after = (p: Play) => [p.a1, p.a2, p.a3];
export function validate(g: Game) {
  const { header: h } = g;
  check(
    h.away !== h.home && h.day.startsWith(String(h.season)),
    "경기 식별 오류",
  );
  const roster = new Set(g.people.map((p) => p.team + "/" + p.player));
  check(roster.size === g.people.length, "중복 출전");
  if (g.extra && (g.plays.at(-1)?.inning ?? 0) < 9)
    throw Error("단축 경기 · 종료 사유 미확인");
  const extended = h.rules === "regular-2024-v2";
  check(extended === Boolean(g.extra), "규칙과 관측 자료 불일치");
  if (g.extra) {
    check(g.extra.observations.length === g.plays.length, "관측 행 누락");
    check(
      new Set(g.extra.slots.map((s) => s.team + "/" + s.player)).size ===
        g.extra.slots.length,
      "중복 타순 근거",
    );
  }
  const slots = new Map(
    g.extra?.slots.map((x) => [x.team + "/" + x.player, x]),
  );
  let date = h.day;
  let a = 0,
    b = 0,
    half = 0,
    outs = 0,
    bases: (string | null)[] = [null, null, null],
    pn = 0;
  for (const p of g.plays) {
    const at = `플레이 ${p.pn} · 원천 행 ${p.row}`;
    const bat = p.side === 0 ? h.away : h.home,
      pit = p.side === 0 ? h.home : h.away;
    check(
      p.pn === ++pn &&
        (p.inning - 1) * 2 + p.side === half &&
        p.bat === bat &&
        p.pit === pit,
      at + " 순서 또는 공격 팀 오류",
    );
    check(
      roster.has(bat + "/" + p.batter) && roster.has(pit + "/" + p.pitcher),
      at + " 출전 선수 오류",
    );
    const obs = g.extra?.observations[pn - 1];
    if (g.extra) {
      const resume = g.extra.schedule.resume;
      check(
        obs &&
          obs.pn === pn &&
          obs.day >= date &&
          (obs.day === h.day || obs.day === resume) &&
          (obs.day !== h.day || obs.site === h.site),
        at + " 일자·구장 오류",
      );
      date = obs.day;
      const first = pn === 1 || g.plays[pn - 2]?.post === 3;
      if (first && p.inning >= 10) {
        check(
          (p.side === 1 || a === b) &&
            p.b2 &&
            roster.has(bat + "/" + p.b2) &&
            obs.responsible &&
            roster.has(pit + "/" + obs.responsible),
          at + " 연장 시작 주자 오류",
        );
        const lead = slots.get(bat + "/" + p.batter)?.slot;
        const runner = slots.get(bat + "/" + p.b2)?.slot;
        const previousPitcher = slots.get(
          bat + "/" + g.plays[pn - 2]?.pitcher,
        )?.slot;
        check(
          lead && runner && lead <= 9 && runner <= 9,
          at + " 연장 타순 누락",
        );
        const preceding = lead === 1 ? 9 : lead - 1;
        // A pitcher due to run may be bypassed in favor of the player before him.
        check(
          runner === preceding ||
            (previousPitcher === preceding &&
              runner === (preceding === 1 ? 9 : preceding - 1)),
          at + " 자동주자 타순 오류",
        );
        bases = [null, p.b2, null];
      }
      if (p.side && p.inning >= 9) check(b <= a, at + " 종료 후 플레이");
      if (!first) {
        const prev = g.plays[pn - 2];
        if (prev && !prev.pa && prev.batter !== p.batter) {
          const old = slots.get(bat + "/" + prev.batter);
          const next = slots.get(bat + "/" + p.batter);
          check(
            old && next && old.slot === next.slot && old.order < next.order,
            at + " 타석 중 교체 타순 오류",
          );
        }
        const input = during(p);
        bases = bases.map((from, j) => {
          const to = input[j];
          if (!from || !to || from === to) return from;
          const old = slots.get(bat + "/" + from);
          const sub = slots.get(bat + "/" + to);
          check(
            old &&
              sub?.runner &&
              old.slot === sub.slot &&
              old.order < sub.order,
            at + " 대주자 근거 불일치",
          );
          return to;
        });
      }
    } else check(p.inning <= 9, at + " 미지원 연장");
    check(
      p.away === a &&
        p.home === b &&
        p.pre === outs &&
        p.post >= outs &&
        during(p).every((r, i) => r === bases[i]),
      at + " 시작 상태 불일치",
    );
    check(
      p.bases <= 4 * p.ab &&
        p.ab + p.walk + p.hbp + p.sf <= p.pa &&
        p.k <= p.ab &&
        !(p.k && p.bases),
      at + " 타석 모순",
    );
    const now = after(p).filter((x) => x !== null);
    check(
      new Set(now).size === now.length &&
        now.every((x) => bases.includes(x) || (p.pa && x === p.batter)),
      at + " 주자 오류",
    );
    const left =
      bases.filter(Boolean).length + p.pa - p.runs - (p.post - p.pre);
    const finalHit =
      obs && p.pn === g.plays.length && isWalkoff(p) && p.post < 3;
    if (finalHit) {
      const stranded = [obs.left1, obs.left2, obs.left3].filter(
        (x) => x !== null,
      );
      check(
        stranded.length === left &&
          new Set(stranded).size === left &&
          stranded.every(
            (r) => bases.includes(r) || (p.pa && p.batter === r),
          ) &&
          !now.length,
        at + " 끝내기 잔루 오류",
      );
    } else
      check(
        p.post === 3
          ? now.length === 0 && left >= 0 && left <= 3
          : left === now.length,
        at + " 주자·아웃 보존 오류",
      );
    if (p.side === 0) a += p.runs;
    else b += p.runs;
    bases = after(p);
    outs = p.post;
    if (outs === 3) {
      half++;
      outs = 0;
    }
  }
  const last = g.plays.at(-1);
  check(
    last && date === (g.extra?.schedule.resume ?? h.day),
    "경기 완료일 불일치",
  );
  const full = last.inning >= 9 && last.side === 1 && last.post === 3 && a > b;
  const skipped =
    last.inning === 9 && last.side === 0 && last.post === 3 && b > a;
  const walkoff = extended && isWalkoff(last);
  check(
    (full || skipped || walkoff) && a === h.awayRuns && b === h.homeRuns,
    "종료 상태 또는 득점 불일치",
  );
}

const total = (rows: Play[], f: (p: Play) => number) =>
  rows.reduce((v, p) => v + f(p), 0);
export function pitchingCounts(plays: readonly Play[]) {
  let battersFaced = 0,
    outsRecorded = 0,
    walks = 0,
    strikeouts = 0;
  for (const p of plays) {
    battersFaced += p.pa;
    outsRecorded += p.post - p.pre;
    walks += p.walk;
    strikeouts += p.k;
  }
  return { battersFaced, outsRecorded, walks, strikeouts };
}
export function analyze(input: unknown) {
  const g = Game.parse(input);
  validate(g);
  const offense = groupRecords(g.plays, (p) => p.bat);
  const fielding = groupRecords(g.plays, (p) => p.pit);
  const keyFor = (identity: string, teamId: string) =>
    statisticsIdentityKey({ identity, teamId });
  const hitters = groupRecords(
    g.plays.filter((p) => p.pa),
    (p) => keyFor(p.batter, p.bat),
  );
  const pitchers = groupRecords(g.plays, (p) => keyFor(p.pitcher, p.pit));
  const teams = [g.header.away, g.header.home].map((team) => {
    const rows = offense.get(team) ?? [];
    return {
      team,
      ...batting(rows),
      runs: total(rows, (p) => p.runs),
      errors: total(fielding.get(team) ?? [], (p) => p.errors),
      innings: Array.from(
        { length: Math.max(9, g.plays.at(-1)?.inning ?? 9) },
        (_, i) => {
          const half = rows.filter((p) => p.inning === i + 1);
          return half.length ? total(half, (p) => p.runs) : null;
        },
      ),
    };
  });
  const players = g.people.map((person) => {
    const affiliation = keyFor(person.player, person.team);
    const rows = hitters.get(affiliation) ?? [];
    const defense = pitchingCounts(pitchers.get(affiliation) ?? []);
    return {
      ...person,
      ...batting(rows),
      bf: defense.battersFaced,
      outs: defense.outsRecorded,
      rows,
    };
  });
  const expectedKeys = new Set<string>();
  const key = (kind: string, t: string, id: string | null, f: string) =>
    [kind, t, id, f].join("/");
  const required = (
    kind: string,
    t: string,
    id: string | null,
    fields: string,
  ) => {
    for (const f of fields.split(" ")) expectedKeys.add(key(kind, t, id, f));
  };
  for (const t of teams)
    required(
      "teamstats",
      t.team,
      null,
      "runs errors plateAppearances atBats hits walks strikeouts",
    );
  for (const p of players) {
    required(
      "batting",
      p.team,
      p.player,
      "plateAppearances atBats hits walks strikeouts doubles triples homeRuns sacrificeFlies hitByPitch",
    );
    if (
      p.bf ||
      p.outs ||
      g.references.some(
        (r) =>
          r.kind === "pitching" && r.team === p.team && r.player === p.player,
      )
    )
      required("pitching", p.team, p.player, "bf outs");
  }
  const checks = g.references.map((ref) => {
    const target =
      ref.kind === "teamstats"
        ? teams.find((t) => t.team === ref.team)
        : players.find((p) => p.team === ref.team && p.player === ref.player);
    const actual: unknown =
      target && Object.getOwnPropertyDescriptor(target, ref.field)?.value;
    const k = key(ref.kind, ref.team, ref.player, ref.field);
    check(
      expectedKeys.delete(k) && typeof actual === "number",
      k + " 비교 키 오류",
    );
    check(
      actual === ref.expected,
      `${k} ${ref.row}행 계산 ${actual} / 제공 ${ref.expected}`,
    );
    return { ...ref, actual };
  });
  check(!expectedKeys.size, "누락된 대조 기록 " + [...expectedKeys][0]);
  return { g, teams, players, checks, digest: fingerprint(g) };
}
export type Report = ReturnType<typeof analyze>;
