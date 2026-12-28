import { mkdtempDisposable, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { AnalysisWorkspace } from "../packages/persistence/dist/index.js";
import { AnalysisPreparationManager } from "../apps/server/dist/jobs/analysis-preparation-manager.js";
import { createAnalysisApp } from "../apps/server/dist/app.js";
import { createAnalysisRuntime } from "../apps/server/dist/runtime.js";
import { loadAnalysisConfig } from "../apps/server/dist/config.js";

it("uses published competitions and invalidates unchanged games on a new publication, including after restart", async () => {
  await using temp = await mkdtempDisposable(path.join(tmpdir(), "bw-published-"));
  let snapshotHash = "a".repeat(64);
  const base = { sourceHash: "b".repeat(64), competitionHash: "c".repeat(64), unclassified: 1 };
  const repository = {
    seasons: async () =>
      [2019, 2020, 2021, 2024, 2025].map((season) => ({ ...base, season, snapshotHash })),
  };
  const trained: number[] = [];
  const models = {
    afterImport: async (season: number) => {
      trained.push(season);
    },
  };
  const manual = new AnalysisPreparationManager(
    repository,
    { read: async () => null, write: async () => {} },
    models,
    undefined,
    undefined,
    false,
  );
  expect((await manual.status()).preparation[0]?.state).toBe("manual");
  await manual.check();
  await manual.close();
  expect(trained).toEqual([]);
  async function open() {
    const ws = await AnalysisWorkspace.open(temp.path);
    const manager = new AnalysisPreparationManager(repository, ws.analysisPreparation, models);
    return {
      manager,
      async [Symbol.asyncDispose]() {
        await manager.close();
        await ws.close();
      },
    };
  }
  {
    await using test = await open();
    expect((await test.manager.status()).seasons).toEqual([2025, 2024, 2021, 2020, 2019]);
    await test.manager.check();
    expect(trained).toEqual([2024, 2025]);
    expect((await test.manager.status()).preparation[0]).toMatchObject({
      ...base,
      snapshotHash,
      season: 2019,
      state: "ready",
    });
    await expect(AnalysisWorkspace.open(temp.path)).rejects.toThrow();
  }
  const files = await readdir(temp.path);
  expect(files).toContain("analysis");
  for (const name of ["current", "active", "source", "original", ".writer.lock"])
    expect(files).not.toContain(name);
  await using second = await open();
  await second.manager.check();
  expect(trained).toEqual([2024, 2025]);
  snapshotHash = "d".repeat(64);
  expect((await second.manager.status()).preparation.map((s) => s.state)).toEqual([
    "pending",
    "pending",
    "pending",
    "pending",
    "pending",
  ]);
  await second.manager.check();
  await second.manager.check();
  expect(trained).toEqual([2024, 2025, 2024, 2025]);
  expect((await second.manager.status()).preparation.map((s) => s.snapshotHash)).toEqual([
    snapshotHash,
    snapshotHash,
    snapshotHash,
    snapshotHash,
    snapshotHash,
  ]);
});

it("refuses analysis-only startup without common database settings", () => {
  try {
    for (const k of ["BW_HOST", "BW_PORT", "BW_DATABASE", "BW_USER", "BW_DATASET", "BW_KEY"])
      vi.stubEnv(k, undefined);
    expect(loadAnalysisConfig).toThrow("BW_");
  } finally {
    vi.unstubAllEnvs();
  }
});

it("registers analysis and replay without exposing collection or database administration", async () => {
  await using temp = await mkdtempDisposable(path.join(tmpdir(), "bw-routes-"));
  const config = {
    apiVersion: "1.0.0",
    host: "127.0.0.1",
    port: 3000,
    analysisAutoRefresh: false,
    workspacePath: temp.path,
    statisticsDatabase: {
      host: "127.0.0.1",
      port: 1,
      database: "example",
      user: "example",
      password: "unused",
      datasetId: "demo",
    },
  };
  const app = createAnalysisApp(config, await createAnalysisRuntime(config));
  try {
    await app.ready();
    for (const url of [
      "/health/ready",
      "/api/v2/analysis/seasons",
      "/api/v2/analysis/players",
      "/api/v2/analysis/models",
      "/api/v2/replay/games",
      "/api/v2/games/:gameId/revisions",
      "/api/v2/games/:gameId/revisions/:revision/replay-frames",
    ])
      expect(app.hasRoute({ method: "GET", url }), url).toBe(true);
    for (const url of ["/api/v2/database/games", "/api/v2/database/games/:gameId/revisions"]) {
      expect(app.hasRoute({ method: "GET", url }), url).toBe(false);
    }
    expect(
      app.hasRoute({
        method: "POST",
        url: "/api/v2/games/:gameId/revisions/:revision/correction-drafts",
      }),
    ).toBe(false);
  } finally {
    await app.close();
  }
  expect(await readdir(temp.path)).not.toContain(".writer.lock");
});
