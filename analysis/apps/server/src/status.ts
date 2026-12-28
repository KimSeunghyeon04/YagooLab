import { CommonSeasonRepository } from "@bw/persistence";
import type { loadAnalysisConfig } from "./config.js";
import { EXPECTED_POSTGRES_MAJOR_VERSION } from "./config.js";
import { constants as fsConstants } from "node:fs";
import { access, mkdir } from "node:fs/promises";
import type { SystemStatus, WorkspaceStatus } from "@bw/contracts";
import type { Pool } from "pg";

async function inspectWorkspace(path: string): Promise<WorkspaceStatus> {
  try {
    await mkdir(path, { recursive: true });
    await access(path, fsConstants.R_OK | fsConstants.W_OK);
    return {
      writable: true,
      path,
      message: "Workspace를 읽고 쓸 수 있습니다.",
    };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "알 수 없는 workspace 오류";
    return { writable: false, path, message };
  }
}

/** Short absolute TTL shares overlapping display polls without indefinitely extending freshness. */
export function createSystemStatusReader(
  load: () => Promise<SystemStatus>,
  now: () => number = Date.now,
  maxAgeMs = 500,
): () => Promise<SystemStatus> {
  let value: SystemStatus | undefined;
  let expiresAt = 0;
  let pending: Promise<SystemStatus> | undefined;
  return async () => {
    if (value !== undefined && now() < expiresAt) return structuredClone(value);
    pending ??= load()
      .then((next) => {
        value = next;
        expiresAt = now() + maxAgeMs;
        return next;
      })
      .finally(() => {
        pending = undefined;
      });
    return structuredClone(await pending);
  };
}

export async function buildAnalysisStatus(
  config: ReturnType<typeof loadAnalysisConfig>,
  source: { pool: Pool; datasetId: string },
): Promise<SystemStatus> {
  const workspace = await inspectWorkspace(config.workspacePath);
  let serverMajorVersion: number | null = null,
    healthy = false;
  try {
    const result = await source.pool.query(
      "SELECT current_setting('server_version_num')::int / 10000 AS major",
    );
    if (typeof result.rows[0]?.major === "number") serverMajorVersion = result.rows[0].major;
    await new CommonSeasonRepository(source).seasons();
    healthy = serverMajorVersion === EXPECTED_POSTGRES_MAJOR_VERSION;
  } catch {
    healthy = false;
  }
  return {
    apiVersion: config.apiVersion,
    status: workspace.writable && healthy ? "ready" : "degraded",
    workspace,
    recentFailures: [],
    browser: {
      installed: false,
      version: null,
      executablePath: null,
      message: "분석 전용 실행에는 수집 브라우저가 필요하지 않습니다.",
    },
    database: {
      reachable: serverMajorVersion !== null,
      healthy,
      serverMajorVersion,
      expectedServerMajorVersion: EXPECTED_POSTGRES_MAJOR_VERSION,
      migrationVersion: healthy ? "analysis_v1" : null,
      expectedMigrationVersion: "analysis_v1",
      message: healthy
        ? "공통 DB의 봉인된 분석 자료를 확인했습니다."
        : "공통 DB 연결과 발행 상태를 확인하세요.",
    },
  };
}
