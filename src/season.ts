import { z } from "zod";
import type { Pool } from "pg";
import {
  connect,
  seasonDB,
  lookup,
  transaction,
  verifyTarget,
} from "./store.ts";
import { check, fingerprint } from "./facts.ts";
import { archive, seasonDataset } from "./retrosheet.ts";
import { observe, emptyTable, type Table } from "./expectancy.ts";

export async function openSeason(create = false) {
  const admin = connect();
  try {
    const exists = await transaction(
      admin,
      async (c) => {
        check(await verifyTarget(c), "기본 DB를 먼저 준비하세요");
        return (
          (
            await c.query("select 1 from pg_database where datname=$1", [
              seasonDB,
            ])
          ).rowCount === 1
        );
      },
      true,
    );
    if (!exists) {
      if (!create) return null;
      await admin.query("create database " + seasonDB);
    }
    return connect(seasonDB);
  } finally {
    await admin.end();
  }
}
export const Member = z.strictObject({
  game: z.string(),
  day: z.string(),
  away: z.string(),
  home: z.string(),
  rev: z.int(),
  digest: z.string(),
  reason: z.string(),
  innings: z.int(),
  rows: z.int(),
  pa: z.int(),
  pitches: z.int(),
  unknown: z.int(),
  markers: z.int(),
  changes: z.int(),
  partial: z.int(),
  resume: z.string(),
  walkoff: z.boolean(),
  ar: z.int(),
  hr: z.int(),
  checks: z.int(),
});
export type Member = z.infer<typeof Member>;
export type Snapshot = { members: Member[]; cells: Table };
export const revision = "re24-2024-v1";
// The pinned rules end each game with an away win, an unplayed bottom half or a walk-off.
export function expectedHalves(members: Member[]) {
  return {
    checked: members
      .filter((m) => m.rev)
      .reduce((acc, m) => acc + 2 * m.innings - Number(m.hr > m.ar), 0),
    skipped: members.filter((m) => m.walkoff).length,
  };
}
const fields = Object.keys(Member.shape);
export async function saveSnapshot(pool: Pool, s: Snapshot) {
  check(
    s.members.length === 2429 &&
      s.cells.length === 24 &&
      s.members.every((m) => m.rev > 0 || m.reason),
    "시즌 처리 누락",
  );
  s.members.sort((a, b) => (a.game < b.game ? -1 : a.game > b.game ? 1 : 0));
  const hash = fingerprint(s);
  await transaction(pool, async (c) => {
    await c.query("select pg_advisory_xact_lock(74672024)");
    if (
      (await c.query("select to_regclass('bw.snapshot') as ready")).rows[0]
        .ready
    ) {
      const prev = await c.query(
        "select digest from bw.snapshot where version=$1",
        [revision],
      );
      check(
        prev.rows[0]?.digest === hash,
        "기존 확정본과 결과가 다릅니다. 새 버전이 필요합니다.",
      );
      return;
    }
    await c.query(`create table bw.snapshot(version text primary key,source text not null,dataset text not null,digest text not null);
 create table bw.member(game text primary key,day text not null,away text not null,home text not null,rev int not null,digest text not null,reason text not null,innings int not null,rows int not null,pa int not null,pitches int not null,unknown int not null,markers int not null,changes int not null,partial int not null,resume text not null,walkoff boolean not null,ar int not null,hr int not null,checks int not null);
 create table bw.cell(state int primary key,n int not null,runs int not null);`);
    for (let i = 0; i < s.members.length; i += 200) {
      const args: unknown[] = [];
      const values = s.members
        .slice(i, i + 200)
        .map(
          (m) =>
            "(" +
            fields.map((k) => "$" + args.push(Reflect.get(m, k))).join(",") +
            ")",
        );
      await c.query(`insert into bw.member(${fields}) values ${values}`, args);
    }
    for (const [i, v] of s.cells.entries())
      await c.query("insert into bw.cell values ($1,$2,$3)", [
        i,
        v.count,
        v.runs,
      ]);
    const rows = await c.query(
      "select m.game from bw.member m left join bw.revision r on r.dataset=$1 and r.game=m.game and r.rev=m.rev and r.sealed and r.digest=m.digest where m.rev>0 and r.rid is null",
      [seasonDataset],
    );
    check(!rows.rowCount, "경기 버전 연결 오류");
    await c.query("insert into bw.snapshot values($1,$2,$3,$4)", [
      revision,
      archive,
      seasonDataset,
      hash,
    ]);
    await c.query(
      "create function bw.frozen() returns trigger language plpgsql as $$ begin raise exception 'sealed season'; end $$",
    );
    for (const table of ["member", "snapshot", "cell"])
      await c.query(
        `create trigger frozen before insert or update or delete or truncate on bw.${table} for each statement execute function bw.frozen()`,
      );
  });
}
export function getSnapshot(pool: Pool) {
  return transaction(
    pool,
    async (c) => {
      if (
        !(await verifyTarget(c)) ||
        !(await c.query("select to_regclass('bw.snapshot') as ready")).rows[0]
          .ready
      )
        return null;
      const header = await c.query(
        "select digest from bw.snapshot where version=$1 and source=$2 and dataset=$3",
        [revision, archive, seasonDataset],
      );
      const members = z
        .array(Member)
        .parse(
          (await c.query('select * from bw.member order by game collate "C"'))
            .rows,
        );
      const cells = z
        .array(z.strictObject({ count: z.int(), runs: z.int() }))
        .parse(
          (await c.query("select n as count,runs from bw.cell order by state"))
            .rows,
        );
      check(
        header.rows[0]?.digest === fingerprint({ members, cells }),
        "시즌 지문 오류",
      );
      return { members, cells };
    },
    true,
  );
}

export async function seasonGame(pool: Pool, m: Member) {
  check(m.rev > 0, "미지원 경기");
  const r = await lookup(pool, seasonDataset, m.game, m.rev);
  check(
    r &&
      r.digest === m.digest &&
      r.g.header.release === archive &&
      r.g.header.source === "retrosheet" &&
      r.g.extra,
    "경기 근거 불일치",
  );
  return r;
}
export const gamePath = (m: Member) =>
  `/games/${seasonDataset}/${m.game}/${m.rev}`;
export async function examples(pool: Pool, s: Snapshot) {
  const paths = new Map<number, string>();
  const wanted = s.cells.filter((c) => c.count).length;
  const counts = emptyTable();
  for (const m of s.members) {
    if (paths.size === wanted) break;
    if (!m.rev) continue;
    const r = await seasonGame(pool, m);
    observe(r.g, counts, (key, p) => {
      if (!paths.has(key)) paths.set(key, gamePath(m) + "/play/" + p.pn);
    });
  }
  check(paths.size === wanted, "상태별 근거 누락");
  return paths;
}
