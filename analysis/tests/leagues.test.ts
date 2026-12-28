import { AnalysisPreparationManager } from "../apps/server/dist/jobs/analysis-preparation-manager.js";
import { Pool } from "pg";
import { Value } from "@sinclair/typebox/value";
import { LeagueCatalogSchema } from "../packages/contracts/dist/index.js";
import { playerReportTabs } from "../apps/web/src/analysis/player-analysis-navigation";
import { createLeagueApp } from "../apps/server/dist/app.js";
import { it, expect, vi } from "vitest";
import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import {
  inLeague,
  validateLeague,
  type LeagueContext,
} from "../apps/server/dist/league-context.js";
import { leagueConfigs, loadAnalysisConfig } from "../apps/server/dist/config.js";
import {
  baselineType,
  modelTrainingPeriod,
  resolveBatterStrikeZone,
  winInningLimit,
} from "../packages/game-core/dist/index.js";
import {
  standardAnalysisVenueIds,
  calibrationAnchor,
} from "../packages/persistence/dist/analysis-venues.js";
const historical: LeagueContext = {
  key: "north",
  recordsOnly: false,
  snapshot: "a",
  rules: {
    first: 1975,
    latest: 1978,
    seasons: [1975, 1976, 1977, 1978],
    partial: [],
    limits: { 1975: 10, 1976: 10, 1977: 10, 1978: 10 },
    zones: { 1978: { ruleYear: 1977, top: 0.5, bottom: 0.25, width: 0.8 } },
    parks: { 1978: { anchor: "P", venues: ["P", "Q"] } },
    baseline: "FF",
  },
};
const other: LeagueContext = {
  key: "south",
  recordsOnly: true,
  snapshot: "b",
  rules: {
    ...historical.rules,
    first: 1977,
    seasons: [1977, 1978],
    limits: {},
    zones: {},
    parks: {},
    baseline: "S",
  },
};
it("keeps the same season separate across overlapping asynchronous requests", async () => {
  const read = (profile: LeagueContext, delay: number) =>
    inLeague(validateLeague(profile), async () => {
      await pause(delay);
      const period = modelTrainingPeriod("re24", 1978);
      return [
        period.trainingStartSeason,
        period.validationSeasons,
        period.support,
        winInningLimit(1978),
        baselineType(),
        standardAnalysisVenueIds(1978),
        resolveBatterStrikeZone(1978, 180),
      ];
    });
  const [north, south] = await Promise.all([read(historical, 12), read(other, 1)]);
  expect(north).toEqual([
    1975,
    [1976, 1977],
    "eligible",
    10,
    "FF",
    ["P", "Q"],
    {
      ruleYear: 1977,
      batterHeightCm: 180,
      topFeet: 90 / 30.48,
      bottomFeet: 45 / 30.48,
      halfWidthFeet: 0.8,
    },
  ]);
  expect(south).toEqual([1977, [], "insufficient_history", null, "S", [], null]);
  expect(() => baselineType()).toThrow();
});
it("requires two observed validation seasons and the applicable rule", () => {
  inLeague(historical, () => {
    expect(modelTrainingPeriod("win", 1978).support).toBe("eligible");
    expect(modelTrainingPeriod("quality", 1978).support).toBe("unsupported_rules");
    expect(calibrationAnchor(1978)).toBe("P");
    expect(resolveBatterStrikeZone(1979, 180)).toBeNull();
  });
  inLeague({ ...historical, rules: { ...historical.rules, seasons: [1975, 1977, 1978] } }, () => {
    expect(modelTrainingPeriod("re24", 1978).support).toBe("insufficient_history");
  });
  inLeague(other, () => expect(modelTrainingPeriod("win", 1978).support).toBe("unsupported_rules"));
});
it("isolates model storage by database and dataset, rejects ambiguous CLI targets", async () => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "bw-l-"));
  const file = join(dir.path, "key");
  await writeFile(file, "test");
  try {
    for (const [name, value] of Object.entries({
      BW_DATABASE: "one",
      BW_KEY: file,
      BW_PORT: "5432",
      BW_USER: "reader",
      BW_DATA_DIR: dir.path,
    }))
      vi.stubEnv(name, value);
    vi.stubEnv("BW_LEAGUE", undefined);
    vi.stubEnv("BW_DATASET", undefined);
    const entries = [
      { key: "north", dataset: "alpha" },
      { key: "south", database: "two", dataset: "alpha" },
    ];
    vi.stubEnv("BW_LEAGUES", JSON.stringify(entries));
    expect(() => loadAnalysisConfig()).toThrow();
    const a = loadAnalysisConfig("north"),
      b = loadAnalysisConfig("south");
    expect(a.workspacePath).not.toBe(b.workspacePath);
    expect(b.statisticsDatabase.database).toBe("two");
    vi.stubEnv("BW_LEAGUES", JSON.stringify([{ key: "north", dataset: "beta" }]));
    expect(loadAnalysisConfig().workspacePath).not.toBe(a.workspacePath);
    for (const invalid of [
      [entries[0], entries[0]],
      [{ key: "../bad", dataset: "alpha" }],
      [{ key: "a", dataset: "alpha", password: "x" }],
      [],
    ]) {
      vi.stubEnv("BW_LEAGUES", JSON.stringify(invalid));
      expect(leagueConfigs).toThrow();
    }
  } finally {
    vi.unstubAllEnvs();
  }
});

it("offers only supported player reports, including when no observation feed exists", () => {
  const league = {
    key: "example",
    label: "Example",
    partial: [],
    first: 2024,
    zones: {},
    baseline: null,
  };
  const modes = Value.Decode(LeagueCatalogSchema, [
    { ...league, recordsOnly: true },
    { ...league, recordsOnly: true, observations: [{ season: 2024, games: 1 }] },
    { ...league, recordsOnly: false },
  ]);
  expect(modes.map((entry) => playerReportTabs(entry).map(({ tab }) => tab))).toEqual([
    ["basic", "games"],
    ["basic", "games"],
    ["basic", "games", "splits", "pitches", "matchup"],
  ]);
});

it.skipIf(process.env.BW_TEST_LEAGUES !== "1")(
  "serves concurrent league URLs from exactly the configured sealed snapshots",
  async () => {
    await using dir = await mkdtempDisposable(join(tmpdir(), "bw-multi-"));
    vi.stubEnv("BW_AUTO_REFRESH", "false");
    vi.stubEnv("BW_DATA_DIR", dir.path);
    try {
      const configs = leagueConfigs();
      expect(configs.length).toBeGreaterThan(1);
      const app = await createLeagueApp();
      try {
        await app.ready();
        const catalog = await app.inject("/api/v2/leagues");
        expect(catalog.statusCode).toBe(200);
        const entries = Value.Decode(LeagueCatalogSchema, catalog.json());
        expect(entries.map((entry) => entry.key)).toEqual(configs.map((c) => c.key));
        for (const field of [
          "password",
          "database",
          "user",
          "host",
          "keyFile",
          "port",
          "datasetId",
        ])
          expect(catalog.body).not.toContain('"' + field + '":');
        const seen = await Promise.all(
          configs.map(async (c) => {
            const { datasetId, ...connection } = c.statisticsDatabase;
            const pool = new Pool({
              ...connection,
              max: 1,
              options: "-c default_transaction_read_only=on",
            });
            try {
              const expected = await pool.query(
                `SELECT DISTINCT season,snapshot_hash FROM analysis_v1.current_snapshot
      JOIN analysis_v1.snapshot USING(dataset_id,snapshot_id)
      JOIN analysis_v1.snapshot_member USING(dataset_id,snapshot_id)
      JOIN analysis_v1.game USING(dataset_id,unit_id,revision)
      WHERE dataset_id=$1 AND sealed_at IS NOT NULL ORDER BY season DESC`,
                [datasetId],
              );
              // Independently check the actual plays, not the coverage metadata used at startup.
              const plays = await pool.query(
                `SELECT 1 FROM analysis_v1.current_snapshot
                 JOIN analysis_v1.snapshot_member USING(dataset_id,snapshot_id)
                 JOIN analysis_v1.play USING(dataset_id,unit_id,revision)
                 WHERE dataset_id=$1 LIMIT 1`,
                [datasetId],
              );
              const recordsOnly = plays.rows.length === 0;
              expect(entries.find((entry) => entry.key === c.key)?.recordsOnly).toBe(recordsOnly);
              const api = "/api/leagues/" + c.key + "/v2/analysis/";
              for (const path of [
                "batter-discipline",
                "batter-profile/test",
                "statistics/player-splits",
                "pitch-shape",
              ]) {
                // An invalid season distinguishes an installed route from an unsupported one without running a model.
                const result = await app.inject(api + path + "?season=invalid");
                expect(result.statusCode, c.key + "/" + path).toBe(recordsOnly ? 404 : 400);
              }
              const response = await app.inject(api + "seasons");
              expect(response.statusCode).toBe(200);
              const data = response.json();
              expect(data.seasons).toEqual(expected.rows.map((r) => r.season));
              expect(
                data.preparation.map((row: { snapshotHash: string }) => row.snapshotHash),
              ).toEqual(expected.rows.map((r) => r.snapshot_hash));
              return data.sourceHash;
            } finally {
              await pool.end();
            }
          }),
        );
        expect((await app.inject("/api/v2/analysis/seasons")).json().sourceHash).toBe(seen[0]);
        expect((await app.inject("/api/leagues/invalid_key/v2/analysis/seasons")).statusCode).toBe(
          404,
        );
      } finally {
        await app.close();
      }
    } finally {
      vi.unstubAllEnvs();
    }
  },
  60000,
);

it("keeps the owning league when route registration reschedules automatic preparation", async () => {
  vi.useFakeTimers();
  const reads: unknown[] = [];
  const models: unknown[] = [];
  const manager = inLeague(historical, () => {
    const job = new AnalysisPreparationManager(
      {
        seasons: async () =>
          [1975, 1976, 1977, 1978].map((season) => ({
            season,
            snapshotHash: "a".repeat(64),
            sourceHash: "b".repeat(64),
            competitionHash: "c".repeat(64),
            unclassified: 0,
          })),
      },
      { read: async () => null, write: async () => {} },
      {
        afterImport: async (year) => {
          models.push([year, baselineType()]);
        },
      },
    );
    job.start();
    return job;
  });
  try {
    manager.attachReadPreparation(async (year) => {
      reads.push([year, baselineType()]);
    });
    await inLeague(other, () => vi.advanceTimersByTimeAsync(10_001));
    expect(models).toEqual([[1978, "FF"]]);
    expect(reads).toEqual([
      [1978, "FF"],
      [1977, "FF"],
    ]);
    expect(() => baselineType()).toThrow();
  } finally {
    await manager.close();
    vi.useRealTimers();
  }
});
