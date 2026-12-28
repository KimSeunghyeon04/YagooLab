import { importAudit } from "../src/audit-publish.ts";
import { readFileSync } from "node:fs";
import { Pool } from "pg";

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
  connectionTimeoutMillis: 10000,
  options: "-c search_path=pg_catalog,analysis_v1",
});
try {
  if (
    !path ||
    !expected ||
    extra.length ||
    (cmd !== "import" && cmd !== "verify")
  )
    throw Error(
      "import DIR REFERENCE_SNAPSHOT | verify DIR REFERENCE_SNAPSHOT",
    );
  console.log(await importAudit(pool, path, expected, cmd === "verify"));
} finally {
  await pool.end();
}
