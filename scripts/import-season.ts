import { createInterface } from "node:readline";
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import {
  openSeason,
  expectedHalves,
  saveSnapshot,
  getSnapshot,
  type Member,
} from "../src/season.ts";
import { mapSeason } from "../src/retrosheet.ts";
import { init, publish } from "../src/store.ts";
import { check, isWalkoff, type Play } from "../src/facts.ts";
import { sequences } from "../src/sequence.ts";
import {
  emptyTable,
  observe,
  halves,
  verifyValues,
} from "../src/expectancy.ts";
const file = process.argv[2];
check(file, "2024csvs.zip 경로가 필요합니다.");
const start = performance.now();
const target = await openSeason(true);
check(target, "전용 시즌 DB 오류");
const pool = target;
const cells = emptyTable(),
  members: Member[] = [],
  groups: Play[][] = [];
const reusedGames = new Set<string>();
async function processGame(line: string) {
  const g = mapSeason(JSON.parse(line));
  const h = g.header;
  const last = g.plays.at(-1);
  check(last && g.extra, "필수 행 누락");
  const base = {
    game: h.game,
    day: h.day,
    away: h.away,
    home: h.home,
    ar: h.awayRuns,
    hr: h.homeRuns,
    rows: g.plays.length,
    innings: last.inning,
    resume: g.extra.schedule.resume ?? "",
  };
  if (last.inning < 9) {
    members.push({
      ...base,
      rev: 0,
      digest: "",
      reason: "단축 경기 · 종료 사유 미확인",
      pa: 0,
      checks: 0,
      pitches: 0,
      unknown: 0,
      markers: 0,
      changes: 0,
      partial: 0,
      walkoff: false,
    });
    return;
  }
  const result = await publish(pool, g);
  if (result.reused) reusedGames.add(h.game);
  const { report, rev } = result;
  observe(report.g, cells);
  groups.push(...halves(report.g));
  const seq = sequences(report.g);
  members.push({
    ...base,
    rev,
    digest: report.digest,
    reason: "",
    pa: report.g.plays.filter((p) => p.pa).length,
    checks: report.checks.length,
    pitches: seq.reduce((n, x) => n + (x.actual?.length ?? 0), 0),
    unknown: seq.filter((x) => !x.marker && x.actual === null).length,
    markers: seq.filter((x) => x.marker).length,
    changes: seq.filter((x) => x.change).length,
    partial: seq.filter((x) => x.partial).length,
    walkoff: isWalkoff(last),
  });
}
try {
  await init(pool);
  const child = spawn(
    process.platform === "win32" ? "python" : "python3",
    ["-B", "scripts/season.py", file],
    { stdio: ["ignore", "pipe", "inherit"], windowsHide: true },
  );
  const exit = new Promise<number | null>((resolve) => {
    child.on("error", () => resolve(-1));
    child.on("close", resolve);
  });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  try {
    let batch: string[] = [];
    for await (const line of lines) {
      batch.push(line);
      if (batch.length === 4) {
        await Promise.all(batch.map(processGame));
        batch = [];
        if (members.length % 100 === 0)
          console.log(
            members.length,
            Math.round((performance.now() - start) / 1000),
            "s",
          );
      }
    }
    await Promise.all(batch.map(processGame));
    check((await exit) === 0, "ZIP 파일 읽기 실패");
  } finally {
    lines.close();
    if (child.exitCode === null) child.kill();
  }
  check(members.reduce((n, m) => n + m.rows, 0) === 189536, "입력 행 수 오류");
  const verification = verifyValues(groups, cells);
  const expected = expectedHalves(members);
  check(
    verification.checked === expected.checked &&
      verification.skipped === expected.skipped,
    "반이닝 검산 누락",
  );
  await saveSnapshot(pool, { members, cells });
  const result = await getSnapshot(pool);
  check(result, "확정본 확인 실패");
  const summary = {
    elapsedMs: Math.round(performance.now() - start),
    reused: reusedGames.size,
    unsupported: members.filter((m) => m.reason).length,
    quarantined: 0,
    unprocessed: 2429 - members.length,
    plays: members.reduce((sum, m) => sum + m.rows, 0),
    matched: members.reduce((sum, m) => sum + m.checks, 0),
    games: members.length,
    verified: members.filter((m) => m.rev).length,
    verification,
    cells,
  };
  console.log(JSON.stringify(summary));
  writeFileSync(
    ".runtime/season-summary.json",
    JSON.stringify(
      {
        ...summary,
        members: members.map((m) => ({
          ...m,
          status: m.reason
            ? "unsupported"
            : reusedGames.has(m.game)
              ? "reused"
              : "new",
        })),
      },
      null,
      2,
    ),
  );
} finally {
  await pool.end();
}
