import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { connect, init, lookup, publish } from "../src/store.ts";
import { loadSeed } from "../src/retrosheet.ts";
import { synthetic } from "./synthetic.ts";
test("isolated database, refusal, rollback, concurrent import, historical identity and immutability", async () => {
  const db = "bw_test_" + randomBytes(8).toString("hex"),
    admin = connect();
  await admin.query("create database " + db);
  const pool = connect(db);
  try {
    await pool.query("create schema simulated_private");
    await assert.rejects(init(pool), /전용 DB/);
    assert.equal(
      (await pool.query("select to_regnamespace('bw') as ns")).rows[0].ns,
      null,
    );
    await pool.query("drop schema simulated_private");
    await init(pool);
    await init(pool);
    const s = synthetic();
    const results = await Promise.all([publish(pool, s), publish(pool, s)]);
    assert.deepEqual(results.map((r) => r.reused).sort(), [false, true]);
    const { dataset, game } = s.header;
    const v = await lookup(pool, dataset, game, 1);
    assert.equal(v?.teams[0]?.runs, 1);
    await assert.rejects(pool.query("update bw.plays set runs=5"), /immutable/);
    await pool.query(
      "create function bw.fail() returns trigger language plpgsql as $$ begin raise exception 'stop before seal'; end $$;create trigger before_seal before update on bw.revision for each row execute function bw.fail()",
    );
    s.header.site = "other";
    await assert.rejects(publish(pool, s), /stop before seal/);
    assert.equal(
      (await pool.query("select count(*) n from bw.plays")).rows[0].n,
      "55",
    );
    await pool.query("drop trigger before_seal on bw.revision");
    assert.equal((await publish(pool, s)).rev, 2);
    assert.equal((await lookup(pool, dataset, game, 1))?.g.header.site, "test");
    assert.equal((await lookup(pool, dataset, game))?.g.header.site, "other");
    s.header.dataset = "another";
    assert.equal((await publish(pool, s)).rev, 1);
    assert.equal(await lookup(pool, "another", game, 2), null);
    const real = loadSeed();
    await publish(pool, real);
    const result = await lookup(pool, real.header.dataset, real.header.game, 1);
    assert.deepEqual(result?.g, real);
    assert.equal(result?.checks.length, 380);
  } finally {
    await pool.end();
    await admin.query("drop database " + db);
    await admin.end();
  }
});
