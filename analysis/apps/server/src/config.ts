import { join } from "node:path";
import { createHash } from "node:crypto";
import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { leagueContext } from "./league-context.js";
import { readFileSync } from "node:fs";

export const EXPECTED_POSTGRES_MAJOR_VERSION = 16;

export type AppConfig = ReturnType<typeof loadAnalysisConfig>;
function requiredEnvironment(name: string): string {
  const value = process.env[name]?.trim();
  if (value === undefined || value.length === 0) {
    throw new Error(`필수 환경 변수가 없습니다: ${name}`);
  }
  return value;
}

function parsePort(value: string | undefined): number {
  const parsed = Number(value ?? "3000");
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65_535) {
    throw new Error(`유효하지 않은 PORT입니다: ${value ?? ""}`);
  }
  return parsed;
}

function booleanEnvironment(name: string, fallback: boolean): boolean {
  const raw = process.env[name]?.trim().toLowerCase();
  if (raw === undefined || raw.length === 0) return fallback;
  if (raw === "true" || raw === "1") return true;
  if (raw === "false" || raw === "0") return false;
  throw new Error(`${name}은 true 또는 false여야 합니다.`);
}

function statisticsPassword() {
  const password = readFileSync(requiredEnvironment("BW_KEY"), "utf8").trim();
  if (!password) throw Error("BW_KEY 파일에 비밀번호가 없습니다.");
  return password;
}

function rootPackageVersion(): string {
  const value = JSON.parse(
    readFileSync(new URL("../../../package.json", import.meta.url), "utf8"),
  ) as unknown;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("루트 package.json 형식이 올바르지 않습니다.");
  }
  const version = Reflect.get(value, "version");
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error("루트 package.json version이 올바르지 않습니다.");
  }
  return version;
}

function analysisOptions() {
  const shared = ["BW_HOST", "BW_PORT", "BW_DATABASE", "BW_USER", "BW_KEY", "BW_DATASET"].some(
    (name) => process.env[name] !== undefined,
  );
  return {
    ...(shared
      ? {
          statisticsDatabase: {
            host: process.env.BW_HOST?.trim() || "127.0.0.1",
            port: parsePort(requiredEnvironment("BW_PORT")),
            database: requiredEnvironment("BW_DATABASE"),
            user: requiredEnvironment("BW_USER"),
            password: statisticsPassword(),
            datasetId: process.env.BW_LEAGUES?.trim() ? "" : requiredEnvironment("BW_DATASET"),
          },
        }
      : {}),
    analysisAutoRefresh: booleanEnvironment("BW_AUTO_REFRESH", true),
    apiVersion: rootPackageVersion(),
  };
}
function baseConfig() {
  const options = analysisOptions();
  if (!options.statisticsDatabase)
    throw Error("분석 전용 서버에는 BW_* 공통 DB 설정이 필요합니다.");
  return {
    ...options,
    statisticsDatabase: options.statisticsDatabase,
    host: process.env.HOST?.trim() || "127.0.0.1",
    port: parsePort(process.env.PORT),
    workspacePath: process.env.BW_DATA_DIR?.trim() || ".bw-analysis",
  };
}

const text = Type.String({ minLength: 1, maxLength: 256 });
const entries = Type.Array(
  Type.Object(
    {
      key: Type.String({ pattern: "^[a-z][a-z0-9-]{0,39}$" }),
      dataset: text,
      label: Type.Optional(text),
      database: Type.Optional(text),
      host: Type.Optional(text),
      port: Type.Optional(Type.Integer({ minimum: 1, maximum: 65535 })),
      user: Type.Optional(text),
      keyFile: Type.Optional(text),
    },
    { additionalProperties: false },
  ),
  { minItems: 1, maxItems: 24 },
);
export function leagueConfigs() {
  const config = baseConfig(),
    db = config.statisticsDatabase;
  const json = process.env.BW_LEAGUES?.trim();
  if (!json) return [{ ...config, key: "default", label: "" }];
  const seen = new Set<string>();
  return Value.Decode(entries, JSON.parse(json)).map((entry) => {
    if (seen.has(entry.key)) throw Error("Duplicate league key: " + entry.key);
    seen.add(entry.key);
    const connection = {
      ...db,
      datasetId: entry.dataset,
      database: entry.database ?? db.database,
      host: entry.host ?? db.host,
      port: entry.port ?? db.port,
      user: entry.user ?? db.user,
      password: entry.keyFile ? readFileSync(entry.keyFile, "utf8").trim() : db.password,
    };
    if (!connection.password) throw Error("Empty password file");
    const namespace = createHash("sha256")
      .update(
        JSON.stringify([connection.host, connection.port, connection.database, entry.dataset]),
      )
      .digest("hex");
    return {
      ...config,
      key: entry.key,
      label: entry.label ?? "",
      statisticsDatabase: connection,
      workspacePath: join(config.workspacePath, "leagues", entry.key, namespace),
    };
  });
}
export function loadAnalysisConfig(key = process.env.BW_LEAGUE) {
  const configs = leagueConfigs();
  const config =
    key === undefined && configs.length === 1 ? configs[0] : configs.find((c) => c.key === key);
  if (!config) throw Error("Select a configured BW_LEAGUE");
  return config;
}
export function loadTrainingConfig() {
  return loadAnalysisConfig(leagueContext().key);
}
