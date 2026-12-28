import { expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  replayGameUrl,
  replayEvidenceUrl,
  readReplayEvidenceTarget,
} from "../apps/web/src/replay/evidence-target";
import { openCommonDatabase } from "../apps/server/dist/analysis-database.js";
import { withCommonSnapshot } from "../packages/persistence/dist/statistics-source.js";

it("pins a revision and preserves the exact provider event id in replay links", () => {
  const game = "A&B",
    target = { kind: "event", id: "A/1?x=y&b=+" };
  expect(replayGameUrl(game, 3)).toBe("/replay?gameId=A%26B&revision=3&open=1");
  const { searchParams } = new URL(replayEvidenceUrl(game, 3, target), "http://localhost");
  expect(searchParams.get("gameId")).toBe(game);
  expect(searchParams.get("revision")).toBe("3");
  expect(readReplayEvidenceTarget(searchParams)).toEqual(target);
  searchParams.set("playId", "different");
  expect(readReplayEvidenceTarget(searchParams)).toBeNull();
});

it("rejects an unavailable publication instead of reading unsealed rows", async () => {
  const client = {
    async query() {
      return { rows: [] };
    },
    release() {},
  };
  const source = {
    datasetId: "demo",
    pool: {
      async connect() {
        return client;
      },
    },
  };
  await expect(withCommonSnapshot(source, async () => [])).rejects.toThrow();
});

it("excludes legacy imports and database schemas from the independent runtime", () => {
  for (const root of [
    "apps/server",
    "apps/web",
    "packages/contracts",
    "packages/game-core",
    "packages/persistence",
    "packages/replay",
  ]) {
    const dir = join(root, "src");
    for (const f of readdirSync(dir, { recursive: true, encoding: "utf8" })) {
      if (!/\.tsx?$/.test(f)) continue;
      const text = readFileSync(join(dir, f), "utf8");
      expect(text, f).not.toMatch(
        /["']@(?:kbo\/|bw\/(?:collection|correction))|\b(?:FROM|JOIN|UPDATE|INTO)\s+(?:workbench|baseball|registry|analytics|catalog|reference)\./i,
      );
    }
  }
});

it.skipIf(process.env.BW_TEST_LIVE !== "1")(
  "reads the published snapshot without database write access",
  async () => {
    const { loadAnalysisConfig } = await import("../apps/server/dist/config.js");
    const source = openCommonDatabase(loadAnalysisConfig());
    try {
      const values = await withCommonSnapshot(source, async (reader) => {
        const { rows } = await reader.raw.query(
          "SELECT current_setting('transaction_read_only') AS mode",
        );
        return { dataset: reader.snapshot.dataset, hash: reader.snapshot.hash, mode: rows[0].mode };
      });
      expect(values).toEqual({
        dataset: process.env.BW_DATASET,
        hash: expect.stringMatching(/^[a-f0-9]{64}$/),
        mode: "on",
      });
    } finally {
      await source.pool.end();
    }
  },
);
