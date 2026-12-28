import { readFileSync } from "node:fs";
import { Pool } from "pg";
import { transaction } from "../src/store.ts";
import { loadBase } from "../src/analysis-load.ts";

const [cmd, path, expected, ...extra] = process.argv.slice(2);
const { BW_PORT, BW_DATABASE, BW_KEY } = process.env;
if (
  !BW_DATABASE ||
  !/^bw_(analysis|test)_[a-z0-9_]+$/.test(BW_DATABASE) ||
  !BW_PORT ||
  !/^\d{1,5}$/.test(BW_PORT) ||
  !BW_KEY
)
  throw Error("Set BW_DATABASE, BW_PORT and BW_KEY");
const pool = new Pool({
  host: "127.0.0.1",
  port: Number(BW_PORT),
  database: BW_DATABASE,
  user: "bw_owner",
  password: readFileSync(BW_KEY, "utf8").trim(),
  connectionTimeoutMillis: 5000,
  options: "-c search_path=pg_catalog,analysis_v1",
});
try {
  if (cmd === "head" && path && !expected && !extra.length) {
    const { publishedHead } = await import("../src/bundle-publish.ts");
    console.log(
      JSON.stringify(
        await transaction(pool, (c) => publishedHead(c, path), true),
      ),
    );
  } else if (cmd === "publish" && path && expected && !extra.length) {
    const { publishBundle } = await import("../src/bundle-publish.ts");
    console.log(await publishBundle(pool, path, expected));
  } else if (cmd === "init" && !path) {
    await transaction(pool, async (c) => {
      const userObjects = await c.query(
        "SELECT 1 FROM pg_namespace WHERE nspname NOT LIKE 'pg_%' AND nspname NOT IN ('public','information_schema') UNION ALL SELECT 1 FROM pg_class WHERE relnamespace='public'::regnamespace",
      );
      if (userObjects.rowCount) throw Error("Expected an empty database");
      await c.query(
        readFileSync(
          new URL("../database/analysis-v1.sql", import.meta.url),
          "utf8",
        ),
      );
    });
    console.log("Installed analysis_v1");
  } else if (cmd === "init-observations" && !path) {
    await transaction(pool, async (c) => {
      await c.query(
        readFileSync(
          new URL("../database/analysis-observed.sql", import.meta.url),
          "utf8",
        ),
      );
    });
    console.log("Installed observed_play");
  } else if (
    (cmd === "import" || cmd === "validate" || cmd === "verify") &&
    path &&
    !extra.length
  ) {
    console.log(await loadBase(pool, path, cmd, expected ?? "empty"));
  } else
    throw Error(
      "head DATASET | publish ROOT PREVIOUS | init | init-observations | validate DIR | import DIR [previous_snapshot_id] | verify DIR",
    );
} finally {
  await pool.end();
}
