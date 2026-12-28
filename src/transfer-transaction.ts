import type { Pool, PoolClient } from "pg";
import { transaction } from "./store.ts";

// A dedicated bundle session replaces the usual transaction per stage. Drop
// its ON COMMIT DROP scratch tables before the next stage reuses their names.
export async function transferTransaction<T>(
  pool: Pool | PoolClient,
  run: (c: PoolClient) => Promise<T>,
) {
  if (!("release" in pool)) return transaction(pool, run);
  const result = await run(pool);
  await pool.query("DISCARD TEMP");
  return result;
}
