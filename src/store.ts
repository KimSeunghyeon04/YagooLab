import { Observation, Slot, Schedule } from "./sequence.ts";
import { readFileSync } from "node:fs";
import { Pool, type PoolClient } from "pg";
import { z } from "zod";
import {
  analyze,
  check,
  Header,
  Play,
  Evidence,
  Person,
  type Game,
} from "./facts.ts";

export const seasonDB = "bw_regular_2024";
export function connect(testId?: string) {
  if (testId && testId !== seasonDB)
    check(/^bw_test_[0-9a-f]{16}$/.test(testId), "Invalid test DB");
  return new Pool({
    host: "127.0.0.1",
    port: 54867,
    database: testId ?? "bw_seoul",
    user: "bw_seoul_owner",
    password: readFileSync(".runtime/key", "utf8"),
    connectionTimeoutMillis: 4000,
    options: "-c search_path=pg_catalog,bw",
  });
}
export async function transaction<T>(
  pool: Pool,
  fn: (c: PoolClient) => Promise<T>,
  read = false,
) {
  const c = await pool.connect();
  try {
    await c.query(
      read ? "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY" : "BEGIN",
    );
    const result = await fn(c);
    await c.query("COMMIT");
    return result;
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}
const schemas = {
  header: Header,
  plays: Play,
  people: Person,
  refs: Evidence,
  observations: Observation,
  slots: Slot,
  schedule: Schedule,
};
type Table = keyof typeof schemas;
const tables: Table[] = [
  "header",
  "plays",
  "people",
  "refs",
  "observations",
  "slots",
  "schedule",
];
function columns(t: Table) {
  return Object.entries(schemas[t].shape).map(([k, v]) => {
    const nullable = v instanceof z.ZodNullable;
    const type = nullable ? v.unwrap() : v;
    return {
      col: '"' + k + '"',
      sql:
        (type instanceof z.ZodNumber ||
        (type instanceof z.ZodLiteral && typeof type.value === "number")
          ? "integer"
          : "text") + (nullable ? "" : " not null"),
    };
  });
}
function lineage(db: string) {
  return db === seasonDB ? "season-facts-2" : "seoul-facts-1";
}
export async function verifyTarget(c: PoolClient) {
  const {
    rows: [r],
  } = await c.query(`select current_database() as dbname,current_user as role,
 exists(select 1 from pg_namespace where nspname not in ('public','pg_catalog','information_schema','bw') and nspname !~ '^pg_') as foreign_schema,
 exists(select 1 from pg_class where relnamespace='public'::regnamespace) as occupied,
 to_regnamespace('bw') is not null as installed`);
  check(
    (r.dbname === "bw_seoul" ||
      r.dbname === seasonDB ||
      /^bw_test_[0-9a-f]{16}$/.test(r.dbname)) &&
      r.role === "bw_seoul_owner" &&
      !r.foreign_schema &&
      !r.occupied,
    "전용 DB가 아닙니다.",
  );
  if (r.installed) {
    const v = await c.query("select version from bw.identity");
    check(
      v.rowCount === 1 && v.rows[0].version === lineage(r.dbname),
      "DB 계보 불일치",
    );
  }
  return Boolean(r.installed);
}
export async function init(pool: Pool) {
  await transaction(pool, async (c) => {
    await c.query("select pg_advisory_xact_lock(67428415)");
    if (await verifyTarget(c)) return;
    const db = (await c.query("select current_database() as name")).rows[0]
      .name;
    await c.query(`create schema bw;
 create table bw.identity(version text primary key);
 insert into bw.identity values ('${lineage(db)}');
 create table bw.revision (
 rid bigint generated always as identity primary key,dataset text not null,game text not null,
 rev integer not null check(rev>0),digest text not null, sealed boolean not null default false,
 unique(dataset,game,rev),unique(dataset,game,digest));
 create function bw.protect() returns trigger language plpgsql as $$
 begin
 if tg_table_name='revision' then
 if tg_op='UPDATE' and not old.sealed and new.sealed and
 (old.rid,old.dataset,old.game,old.rev,old.digest)=(new.rid,new.dataset,new.game,new.rev,new.digest)
 then return new; end if;
 elsif tg_op='INSERT' and exists(select 1 from bw.revision where rid=new.rid and not sealed) then return new;
 end if;
 raise exception 'immutable revision';
 end $$;
 create trigger immutable before update or delete on bw.revision for each row execute function bw.protect();`);
    for (const t of tables)
      await c.query(`create table bw.${t}(
 rid bigint not null references bw.revision,ord integer not null,
 ${columns(t)
   .map((x) => x.col + " " + x.sql)
   .join(",")},primary key(rid,ord));
 create trigger immutable before insert or update or delete on bw.${t} for each row execute function bw.protect();`);
  });
}
async function insert(
  c: PoolClient,
  rid: string,
  t: Table,
  rows: Record<string, unknown>[],
) {
  const cols = columns(t).map((x) => x.col);
  const args: unknown[] = [];
  const values = rows.map(
    (r, i) =>
      "(" +
      [rid, i, ...cols.map((col) => r[col.slice(1, -1)])]
        .map((v) => "$" + args.push(v))
        .join(",") +
      ")",
  );
  if (values.length)
    await c.query(
      `insert into bw.${t}(rid,ord,${cols}) values ${values}`,
      args,
    );
}
async function hydrate(c: PoolClient, rid: string, digest: string) {
  async function read(t: Table) {
    return (
      await c.query(
        `select ${columns(t).map((x) => x.col)} from bw.${t} where rid=$1 order by ord`,
        [rid],
      )
    ).rows;
  }
  const headers = await read("header");
  check(headers.length === 1, "경기 헤더 오류");
  const report = analyze({
    header: headers[0],
    plays: await read("plays"),
    people: await read("people"),
    references: await read("refs"),
    ...(headers[0].rules === "regular-2024-v2"
      ? {
          extra: {
            schedule: (await read("schedule"))[0],
            slots: await read("slots"),
            observations: await read("observations"),
          },
        }
      : {}),
  });
  check(report.digest === digest, "재조회 해시 불일치");
  return report;
}
export async function publish(pool: Pool, input: Game) {
  const { g, digest } = analyze(input);
  const keys = [g.header.dataset, g.header.game];
  const target = pool.options.database;
  if (target === seasonDB || target === "bw_seoul")
    check((target === seasonDB) === !!g.extra, "데이터셋과 DB 불일치");
  return transaction(pool, async (c) => {
    await c.query("select pg_advisory_xact_lock(hashtextextended($1,0))", [
      keys.join("/"),
    ]);
    const prior = await c.query(
      "select * from bw.revision where dataset=$1 and game=$2 and sealed order by rev desc",
      keys,
    );
    const same = prior.rows.find((r) => r.digest === digest);
    if (same) {
      const report = await hydrate(c, same.rid, digest);
      return { rev: z.int().parse(same.rev), reused: true, report };
    }
    const rev = (prior.rows[0]?.rev ?? 0) + 1;
    const {
      rows: [r],
    } = await c.query(
      "insert into bw.revision(dataset,game,rev,digest) values ($1,$2,$3,$4) returning rid",
      [...keys, rev, digest],
    );
    await insert(c, r.rid, "header", [g.header]);
    await insert(c, r.rid, "people", g.people);
    await insert(c, r.rid, "plays", g.plays);
    await insert(c, r.rid, "refs", g.references);
    if (g.extra) {
      await insert(c, r.rid, "schedule", [g.extra.schedule]);
      await insert(c, r.rid, "slots", g.extra.slots);
      await insert(c, r.rid, "observations", g.extra.observations);
    }
    const report = await hydrate(c, r.rid, digest);
    await c.query("update bw.revision set sealed=true where rid=$1", [r.rid]);
    return { rev, reused: false, report };
  });
}
export async function lookup(
  pool: Pool,
  dataset: string,
  game: string,
  rev?: number,
) {
  return transaction(
    pool,
    async (c) => {
      const {
        rows: [r],
      } = await c.query(
        "select * from bw.revision where dataset=$1 and game=$2 and sealed and ($3::integer is null or rev=$3) order by rev desc limit 1",
        [dataset, game, rev ?? null],
      );
      if (!r) return null;
      const report = await hydrate(c, r.rid, r.digest);
      check(
        report.g.header.dataset === dataset && report.g.header.game === game,
        "조회 범위 오류",
      );
      return { ...report, rev: z.int().positive().parse(r.rev) };
    },
    true,
  );
}
