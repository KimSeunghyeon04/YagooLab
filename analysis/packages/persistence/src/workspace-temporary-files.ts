import { lstat, mkdir, open } from "node:fs/promises";
import path from "node:path";
import { WorkspacePersistenceBlockedError } from "./workspace-errors.js";

export async function prepareWorkspaceTemporaryDirectory(root: string): Promise<string> {
  const directory = path.resolve(root, ".temporary");
  await mkdir(directory, { recursive: true });
  if (!(await lstat(directory)).isDirectory()) {
    throw new WorkspacePersistenceBlockedError(
      "workspace 임시 디렉터리는 실제 디렉터리여야 합니다.",
    );
  }
  return directory;
}

export async function syncDirectory(directory: string): Promise<void> {
  try {
    const handle = await open(directory, "r");
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch {
    // Windows and some filesystems do not support directory fsync.
  }
}
