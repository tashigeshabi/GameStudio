// compat：自β.5.12起，从β.7和2026-12-27中删除。在故事有网络运行时间之前，他们的图表可以直接参考这个计算机的库。
import { createHash, randomUUID } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { copyFile, lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { isRecord } from "@ohmygame/game-sdk/protocol";
import { realFolders } from "./project-layout.js";

/** 图书馆保存在 `<data>/library/` 中的文件， OhMyGame 不再写；只有这种迁移读取。 */
export interface LegacyLibrary {
  content(id: string): Promise<{ asset: { name: string }; absolutePath: string }>;
}

export function legacyLibrary(dataDirectory: string): LegacyLibrary {
  const directory = path.join(dataDirectory, "library");
  let assets: Promise<unknown[]> | undefined;
  return {
    async content(id) {
      assets ??= readFile(path.join(directory, "assets.json"), "utf8").then((text) => {
        const stored: unknown = JSON.parse(text);
        return isRecord(stored) && Array.isArray(stored.assets) ? stored.assets : [];
      }, () => []);
      const asset = (await assets).find((candidate) => isRecord(candidate) && candidate.id === id);
      if (!isRecord(asset) || typeof asset.name !== "string") throw new Error(`Library asset not found: ${id}`);
      return { asset: { name: asset.name }, absolutePath: path.join(directory, "files", `${id}${path.extname(asset.name).toLowerCase()}`) };
    },
  };
}

/** 仅在每个引用素材都有完整的项目副本后提交图表。 */
export async function localizeStoryAssets(folder: string, library?: LegacyLibrary): Promise<void> {
  const file = path.join(folder, "graph.json");
  const entry = await lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!entry) return;
  if (!entry.isFile()) throw new Error("graph.json is not a regular file");
  const original = await readFile(file, "utf8");
  const graph: unknown = JSON.parse(original);
  if (!isRecord(graph) || (graph.version !== undefined && graph.version !== 1) ||
      (graph.assets !== undefined && !isRecord(graph.assets))) throw new Error("Unrecognized graph.json");
  const copies = new Map<string, string>();
  for (const asset of Object.values(graph.assets ?? {})) {
    if (!isRecord(asset) || !isRecord(asset.source) || asset.source.kind !== "library") continue;
    const id = asset.source.assetId;
    if (!library || typeof id !== "string") throw new Error("Cannot resolve a Library reference");
    let relative = copies.get(id);
    if (!relative) {
      const { asset: stored, absolutePath } = await library.content(id);
      relative = await copyStoryAsset(folder, absolutePath, path.extname(stored.name));
      copies.set(id, relative);
    }
    const { assetId: _oldId, ...source } = asset.source;
    asset.source = { ...source, kind: "workspace", path: relative };
  }
  if (!copies.size) return;
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(graph, null, 2)}\n`, { flag: "wx" });
    if (await readFile(file, "utf8") !== original) throw new Error("graph.json changed during migration");
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function copyStoryAsset(folder: string, source: string, extension: string): Promise<string> {
  const directory = "assets/library";
  if (!await realFolders(folder, directory)) throw new Error(`${directory} is not a project directory`);
  await mkdir(path.join(folder, directory), { recursive: true });
  const digest = await assetDigest(source);
  const ext = /^\.[a-z0-9]+$/i.test(extension) ? extension.toLowerCase() : "";
  // 重试时重复使用完整的副本。即使一个先前存在的，编辑过的文件也从未被替换。
  for (let i = 0; ; i++) {
    const relative = `${directory}/${digest}${i ? `-${i}` : ""}${ext}`;
    const destination = path.join(folder, relative);
    try {
      await copyFile(source, destination, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
      return relative;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if ((await lstat(destination)).isFile() && await assetDigest(destination) === digest) return relative;
    }
  }
}

async function assetDigest(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}
