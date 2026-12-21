import { lstat, mkdir, readdir, rename, rmdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  AGENT_ATTACHMENTS_DIRECTORY,
  ASSET_PREVIEWS_DIRECTORY,
  NODE_THUMBNAILS_DIRECTORY,
  PROJECT_DATA_DIRECTORY,
  PROJECT_DATA_GITIGNORE,
  PROJECT_LOCAL_DIRECTORY,
  STORY_RUNTIME_UPDATES_DIRECTORY,
} from "../../../shared/project/project-layout.js";
import { migrateLegacyAssetMetadata } from "./project-assets.js";

// compat：自β.5.5起，从β.7和2026-12-06。项目将 OhMyGame 的文档保存在 `.data/` 中，其缓存直接保存在 `.ohmygame/` 中。
const LEGACY_DATA_DIRECTORY = ".data";
const LEGACY_MOVES: ReadonlyArray<readonly [string, string]> = [
  [".data/asset-previews", ASSET_PREVIEWS_DIRECTORY],
  [".data/agent-attachments", AGENT_ATTACHMENTS_DIRECTORY],
  [".ohmygame/thumbnails", NODE_THUMBNAILS_DIRECTORY],
  [".ohmygame/story-runtime", STORY_RUNTIME_UPDATES_DIRECTORY],
];

/**
 * 将 OhMyGame 的文件放在项目目录中，由此版本保存它们，并给予 `.ohmygame/` 使此计算机的文件脱离项目仓库的 `.gitignore`。
 * 没有 OhMyGame 文件的目录是原样的。
 * 没有什么是被掩盖的，没有任何东西是通过象征性的联系来遵循的。
 * 安全运行在每一次载荷。
 */
export async function migrateProjectLayout(workspacePath: string): Promise<void> {
  const dataDirectory = path.join(workspacePath, PROJECT_DATA_DIRECTORY);
  const legacy = await exists(path.join(workspacePath, LEGACY_DATA_DIRECTORY))
    || await exists(path.join(dataDirectory, "thumbnails"))
    || await exists(path.join(dataDirectory, "story-runtime"));
  if (legacy) {
    if (!(await ensureRealDirectory(dataDirectory)) || !(await ensureRealDirectory(path.join(workspacePath, PROJECT_LOCAL_DIRECTORY)))) return;
    // 符号链接后面的 `.data/` 是别人的目录：里面没有东西被移动。
    const legacyData = await realFolders(workspacePath, LEGACY_DATA_DIRECTORY);
    for (const [from, to] of LEGACY_MOVES) {
      if (legacyData || !from.startsWith(`${LEGACY_DATA_DIRECTORY}/`)) await moveDirectory(path.join(workspacePath, from), path.join(workspacePath, to));
    }
    if (legacyData) {
      await migrateLegacyAssetMetadata(workspacePath);
      await rmdir(path.join(workspacePath, LEGACY_DATA_DIRECTORY)).catch(() => {});
    }
  }
  const data = await lstat(dataDirectory).catch(() => undefined);
  if (!data?.isDirectory()) return;
  await writeFile(path.join(dataDirectory, ".gitignore"), PROJECT_DATA_GITIGNORE, { flag: "wx" }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
  });
}

/**
 * 从工作区到 `relative` 的路上的每一个目录是否都有一个自己的目录而不是一个符号链接，所以删除或读取下面的东西会留在工作区。
 */
export async function realFolders(workspacePath: string, relative: string): Promise<boolean> {
  let folder = workspacePath;
  for (const segment of relative.split("/")) {
    folder = path.join(folder, segment);
    const stats = await lstat(folder).catch(() => undefined);
    if (!stats) return true;
    if (stats.isSymbolicLink() || !stats.isDirectory()) return false;
  }
  return true;
}

/** 移动目录，或者当目标已经存在时，每个条目还没有。 */
async function moveDirectory(from: string, to: string): Promise<void> {
  const source = await lstat(from).catch(() => undefined);
  if (!source?.isDirectory()) return;
  const destination = await lstat(to).catch(() => undefined);
  if (!destination) {
    await rename(from, to);
    return;
  }
  if (!destination.isDirectory()) return;
  for (const name of await readdir(from)) {
    if (await exists(path.join(to, name))) continue;
    await rename(path.join(from, name), path.join(to, name));
  }
  await rmdir(from).catch(() => {});
}

/** `directory` 是否是属于自己的目录，如果缺少它就制作； false 用于符号链接或文件。 */
async function ensureRealDirectory(directory: string): Promise<boolean> {
  await mkdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
  });
  const stats = await lstat(directory);
  return stats.isDirectory() && !stats.isSymbolicLink();
}

async function exists(target: string): Promise<boolean> {
  return lstat(target).then(() => true, () => false);
}
