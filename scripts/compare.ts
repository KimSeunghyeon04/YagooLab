import { parseComparison, compareSeason } from "../src/periods.ts";
import { openSeason } from "../src/season.ts";
import { check } from "../src/facts.ts";

const query = parseComparison(process.argv.slice(2));
const pool = await openSeason();
check(pool, "먼저 정규시즌을 적재하세요");
try {
  console.log(JSON.stringify(await compareSeason(pool, query), null, 2));
} finally {
  await pool.end();
}
