import path from "node:path";
import { createHash } from "node:crypto";
import { lstat, readFile, writeFile, rename } from "node:fs/promises";
import type { ProjectState } from "../../../../shared/contracts/contracts.js";
import { sceneIds } from "../../../../shared/contracts/scene-flow.js";
import { checkSceneSnapshot } from "./scene-backup.js";
export interface Progress {
  completed: number;
  blocked: boolean;
  fingerprint: string;
  files: string[];
}
function location(project: ProjectState, id: string) {
  if (!project.storagePath || !/^[a-f0-9-]{36}$/.test(id))
    throw Error("Invalid scene storage");
  return path.join(project.storagePath, "scene-" + id + ".json");
}
export async function readProgress(
  project: ProjectState,
  id: string,
): Promise<Progress | undefined> {
  try {
    const value = JSON.parse(await readFile(location(project, id), "utf8"));
    if (
      Number.isInteger(value.completed) &&
      value.completed >= 0 &&
      value.completed <= sceneIds.length &&
      Array.isArray(value.files)
    )
      return value;
  } catch {
    return;
  }
}
export async function saveProgress(
  project: ProjectState,
  id: string,
  p: Progress,
) {
  const file = location(project, id);
  await writeFile(file + ".tmp", JSON.stringify(p));
  await rename(file + ".tmp", file);
}
export function digest(data: string | Buffer) {
  return createHash("sha256").update(data).digest("hex");
}
export async function hashes(files: string[]) {
  const result: string[] = [];
  for (const file of files) {
    if (!(await lstat(file)).isFile()) throw Error("Invalid scene output");
    result.push(digest(await readFile(file)));
  }
  return result;
}
export async function validateProgress(
  project: ProjectState,
  id: string,
  p: Progress,
  signature: string,
  files: string[],
) {
  if (
    p.blocked ||
    signature !== p.fingerprint ||
    JSON.stringify(await hashes(files)) !== JSON.stringify(p.files)
  )
    throw Error("SCENE_CHANGED");
  if (p.completed >= 3) await checkSceneSnapshot(project, id);
}
