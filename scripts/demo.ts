import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
const project = "baseball-seoul-demo";
const volume = project + "_storage";
const docker = (...args: string[]) =>
  execFileSync("docker", args, { encoding: "utf8", maxBuffer: 1000000 }).trim();
const old = docker("volume", "ls", "--format", "{{.Name}}")
  .split(/\r?\n/)
  .includes(volume);
if (
  old &&
  (docker(
    "volume",
    "inspect",
    volume,
    "--format",
    '{{index .Labels "org.baseball-workbench.owner"}}',
  ) !== "seoul-demo-v1" ||
    !existsSync(".runtime/key"))
)
  throw Error("Unrecognized volume or missing local key");
mkdirSync(".runtime", { recursive: true });
if (!existsSync(".runtime/key"))
  writeFileSync(".runtime/key", randomBytes(32).toString("hex"), {
    mode: 0o600,
    flag: "wx",
  });
process.env.BW_LOCAL_KEY = readFileSync(".runtime/key", "utf8");
const args = [
  "compose",
  "--env-file",
  ".runtime/empty",
  "-p",
  project,
  "-f",
  "compose.yaml",
];
writeFileSync(".runtime/empty", "");
const config = JSON.parse(docker(...args, "config", "--format", "json"));
const db = config.services.db;
if (
  config.volumes.storage.name !== volume ||
  db.volumes.length !== 1 ||
  db.volumes[0].source !== "storage" ||
  db.ports[0].host_ip !== "127.0.0.1" ||
  db.ports[0].published !== "54867" ||
  db.environment.POSTGRES_DB !== "bw_seoul"
)
  throw Error("Unexpected Compose target");
execFileSync("docker", [...args, "up", "-d", "--wait", "db"], {
  stdio: "inherit",
});
if (!process.argv.includes("--db-only")) await import("../src/server.ts");
