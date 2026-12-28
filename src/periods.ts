import type { Pool } from "pg";
import { check, pitchingCounts, type Report } from "./facts.ts";
import { gamePath, getSnapshot, seasonGame, type Member } from "./season.ts";
import {
  aggregateBatting,
  aggregatePitching,
  compareBattingLines,
  comparePitchingLines,
  type BattingRateInputs,
  type PitchingLine,
} from "./engine/rates.ts";
import { groupRecords } from "./engine/records.ts";

type Period = { from: string; to: string };
function period(from: string, to: string): Period {
  for (const day of [from, to]) {
    check(/^2024\d{4}$/.test(day), "날짜는 2024년 YYYYMMDD 형식입니다");
    const iso = day.slice(0, 4) + "-" + day.slice(4, 6) + "-" + day.slice(6);
    const time = Date.parse(iso);
    check(
      Number.isFinite(time) &&
        new Date(time).toISOString().slice(0, 10) === iso,
      "잘못된 날짜",
    );
  }
  check(from <= to, "시작일이 종료일보다 늦습니다");
  return { from, to };
}
export function parseComparison(args: string[]) {
  const [role, id, a, b, c, d] = args;
  check(
    args.length === 6 &&
      (role === "team" ||
        role === "staff" ||
        role === "batter" ||
        role === "pitcher") &&
      id &&
      /^[a-zA-Z0-9_-]{1,40}$/.test(id) &&
      a &&
      b &&
      c &&
      d,
    "compare <team|staff|batter|pitcher> ID A시작 A종료 B시작 B종료",
  );
  return { role, id, first: period(a, b), second: period(c, d) } as const;
}
type Query = ReturnType<typeof parseComparison>;
const includes = ({ from, to }: Period, day: string) =>
  day >= from && day <= to;
type Sample<T> = { member: Member; team: string; line: T };

function throwing(
  r: Report,
  team: string,
  pitcher?: string,
): PitchingLine | null {
  const plays = r.g.plays.filter(
    (p) => p.pit === team && (!pitcher || p.pitcher === pitcher),
  );
  if (!plays.length) return null;
  return {
    games: 1,
    knownErGames: 0,
    knownErOuts: 0,
    knownEarnedRuns: 0,
    pitches: null,
    ...pitchingCounts(plays),
  };
}
function summarize<T, R, C>(
  samples: Sample<T>[],
  query: Query,
  scope: Member[],
  aggregate: (rows: T[]) => R,
  compare: (a: T[], b: T[]) => C,
) {
  const select = (p: Period) =>
    samples.filter((s) => includes(p, s.member.day));
  const a = select(query.first),
    b = select(query.second);
  const lines = (rows: Sample<T>[]) => rows.map((s) => s.line);
  const side = (period: Period, rows: Sample<T>[]) => ({
    ...period,
    excluded: scope
      .filter((m) => !m.rev && includes(period, m.day))
      .map(({ game, reason }) => ({ game, reason })),
    games: new Set(rows.map((s) => s.member.game)).size,
    totals: rows.length ? aggregate(lines(rows)) : null,
    teams: Array.from(
      groupRecords(rows, (s) => s.team),
      ([team, subset]) => ({
        team,
        totals: aggregate(lines(subset)),
        evidence: subset.map(({ member: m }) => ({
          day: m.day,
          game: m.game,
          rev: m.rev,
          path: gamePath(m),
        })),
      }),
    ),
  });
  return {
    role: query.role,
    id: query.id,
    first: side(query.first, a),
    second: side(query.second, b),
    metrics: a.length && b.length ? compare(lines(a), lines(b)) : null,
  };
}
export async function compareSeason(pool: Pool, query: Query) {
  const snapshot = await getSnapshot(pool);
  check(snapshot, "먼저 정규시즌을 적재하세요");
  const { role, id } = query;
  const scope = snapshot.members.filter(
    (m) =>
      (includes(query.first, m.day) || includes(query.second, m.day)) &&
      (role === "batter" ||
        role === "pitcher" ||
        m.home === id ||
        m.away === id),
  );
  const games = scope.filter((m) => m.rev > 0);
  const offense: Sample<BattingRateInputs>[] = [];
  const defense: Sample<PitchingLine>[] = [];
  for (let i = 0; i < games.length; i += 4) {
    const batch = await Promise.all(
      games
        .slice(i, i + 4)
        .map(async (member) => ({ member, r: await seasonGame(pool, member) })),
    );
    for (const { member, r } of batch) {
      if (role === "team" || role === "batter") {
        const rows =
          role === "team"
            ? r.teams.filter((t) => t.team === id)
            : r.players.filter((p) => p.player === id && p.plateAppearances);
        for (const row of rows)
          offense.push({
            member,
            team: row.team,
            line: aggregateBatting([row]),
          });
      } else {
        for (const { team } of r.teams) {
          if (role === "staff" && team !== id) continue;
          const line = throwing(r, team, role === "pitcher" ? id : undefined);
          if (line) defense.push({ member, team, line });
        }
      }
    }
  }
  return role === "team" || role === "batter"
    ? summarize(offense, query, scope, aggregateBatting, compareBattingLines)
    : summarize(defense, query, scope, aggregatePitching, comparePitchingLines);
}
