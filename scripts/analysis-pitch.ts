import { importPitches } from "../src/pitch-publish.ts";
import { readFileSync } from "node:fs";
import { Pool } from "pg";
import { pitchManifest, stagePitchBundle } from "../src/pitch-stage.ts";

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
  if (!path || !cmd || extra.length) throw Error("stage DIR");
  if ((cmd === "import" || cmd === "verify") && expected)
    console.log(await importPitches(pool, path, expected, cmd === "verify"));
  else if (cmd === "stage" && !expected) {
    const m = pitchManifest(path);
    const parts = await stagePitchBundle(pool, path, m);
    console.log(parts.get("origin")?.length, "games");
  } else
    throw Error(
      "stage DIR | import DIR FLOW_SNAPSHOT | verify DIR FLOW_SNAPSHOT",
    );
} finally {
  await pool.end();
}
