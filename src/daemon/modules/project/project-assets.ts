import { storageSaved } from "../../storage/storage-events.js";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { Check, Errors } from "typebox/value";
import type { LibraryAssetOrigin, LibraryAssetPurpose } from "../../../shared/contracts/contracts.js";
import { ASSET_METADATA_FILE, ASSET_PREVIEWS_DIRECTORY } from "../../../shared/project/project-layout.js";
import { PROJECT_ASSETS_SCHEMA, type ProjectAsset, type ProjectAssets } from "../../../shared/project/project-assets.js";
import { CanvasError, canvasPath, readCanvasFile } from "../canvas/canvas-files.js";

// `.ohmygame/assets.json` 是项目媒体的单项记录：每个文件都叫什么，是如何制作的，画布上的id也用它来称呼。

const REGISTRY_FILE = path.join(...ASSET_METADATA_FILE.split("/"));
const locks = new Map<string, Promise<unknown>>();

function withAssetsLock<T>(workspace: string, operation: () => Promise<T>): Promise<T> {
  const result = (locks.get(workspace) ?? Promise.resolve()).catch(() => {}).then(operation);
  locks.set(workspace, result);
  void result.finally(() => { if (locks.get(workspace) === result) locks.delete(workspace); }).catch(() => {});
  return result;
}

type Loaded = { registry: ProjectAssets } | { problem: string };

/** 项目的素材记录；一个这个版本不能读取的文件被报告，从未被替换。 */
export async function readProjectAssets(workspace: string, inspectOnly = false): Promise<ProjectAssets> {
  const loaded = await withAssetsLock(workspace, () => load(workspace, inspectOnly));
  if ("problem" in loaded) throw new CanvasError(loaded.problem, 409);
  return loaded.registry;
}

/**
 * 更改记录，当有变化时保存它们。当文件无法读取时，任何文件都无法写，并且解决 undefined，所以工作只能记录沿途的某事。
 */
export async function updateProjectAssets<T>(workspace: string, change: (assets: Record<string, ProjectAsset>) => T): Promise<T | undefined> {
  return changeProjectAssets(workspace, change, false);
}

async function changeProjectAssets<T>(workspace: string, change: (assets: Record<string, ProjectAsset>) => T, required: boolean): Promise<T | undefined> {
  return withAssetsLock(workspace, async () => {
    const loaded = await load(workspace);
    if ("problem" in loaded) {
      if (required) throw new CanvasError(loaded.problem, 409);
      return undefined;
    }
    const before = JSON.stringify(loaded.registry);
    const result = change(loaded.registry.assets);
    if (JSON.stringify(loaded.registry) === before) return result;
    // 无法回读的改变，例如一个太多的素材，被拒绝，而不是保存。
    if (!Check(PROJECT_ASSETS_SCHEMA, loaded.registry)) throw new CanvasError(`${ASSET_METADATA_FILE} can't take this change, so it isn't saved: ${[...Errors(PROJECT_ASSETS_SCHEMA, loaded.registry)][0]?.message ?? "invalid"}`, 409);
    await save(workspace, loaded.registry);
    return result;
  });
}

/**
 * 记录一个文件，返回其编号。已经记录的文件保留其编号和名称；所给出的替换了所记录的。当无法读取记录时，除非 `optional` 解决 undefined，否则它的工作将继续下去。
 */
export async function registerProjectAsset(workspace: string, asset: ProjectAsset): Promise<{ id: string; asset: ProjectAsset }>;
export async function registerProjectAsset(workspace: string, asset: ProjectAsset, optional: true): Promise<{ id: string; asset: ProjectAsset } | undefined>;
export async function registerProjectAsset(workspace: string, asset: ProjectAsset, optional = false): Promise<{ id: string; asset: ProjectAsset } | undefined> {
  asset = { ...asset, name: fittedName(asset.name) };
  return changeProjectAssets(workspace, (assets) => {
    const existing = projectAssetAt(assets, asset.path);
    if (!existing) {
      const id = randomUUID();
      assets[id] = asset;
      return { id, asset };
    }
    const [id, recorded] = existing;
    assets[id] = { ...recorded, ...asset, name: recorded.name };
    return { id, asset: assets[id] };
  }, !optional);
}

/** 一个名字最多能容纳200个字符；一个更长的名字可以保持它的开始和扩展。 */
function fittedName(name: string): string {
  const characters = [...name];
  if (characters.length <= 200) return name;
  const extension = [...path.extname(name)].slice(0, 20).join("");
  return characters.slice(0, 200 - [...extension].length).join("") + extension;
}

export function projectAssetAt(assets: Record<string, ProjectAsset>, assetPath: string): [string, ProjectAsset] | undefined {
  return Object.entries(assets).find(([, asset]) => asset.path === assetPath);
}

const within = (entry: string, folder: string) => entry === folder || entry.startsWith(`${folder}/`);

/**
 * 跟踪从 `from` 更名为 `to` 的文件或目录；文件本身的名称也随之出现。丢弃了以前从 `to` 上移的文件记录。确定是否有任何记录被移动。
 */
export async function renameProjectAssets(workspace: string, from: string, to: string): Promise<boolean> {
  return await updateProjectAssets(workspace, (assets) => {
    const moved = Object.values(assets).filter((asset) => within(asset.path, from));
    if (!moved.length) return false;
    for (const [id, asset] of Object.entries(assets)) if (within(asset.path, to)) delete assets[id];
    for (const asset of moved) {
      if (asset.path === from && asset.name === path.posix.basename(from)) asset.name = fittedName(path.posix.basename(to));
      asset.path = `${to}${asset.path.slice(from.length)}`;
    }
    return true;
  }) ?? false;
}

/** 忘记 `assetPath` 或下的文件，返回其ID和要删除的预览。 */
export async function removeProjectAssets(workspace: string, assetPath: string): Promise<{ ids: string[]; previews: string[] }> {
  return await updateProjectAssets(workspace, (assets) => {
    const removed = Object.entries(assets).filter(([, asset]) => within(asset.path, assetPath));
    for (const [id] of removed) delete assets[id];
    return { ids: removed.map(([id]) => id), previews: removed.flatMap(([, asset]) => asset.preview ? [asset.preview] : []) };
  }) ?? { ids: [], previews: [] };
}

async function load(workspace: string, inspectOnly = false): Promise<Loaded> {
  let text: string | undefined;
  try { text = await readFile(path.join(workspace, REGISTRY_FILE), "utf8"); }
  catch (cause) { if ((cause as NodeJS.ErrnoException).code !== "ENOENT") return { problem: `${ASSET_METADATA_FILE} can't be read: ${(cause as Error).message}` }; }
  let value: unknown;
  if (text !== undefined) {
    try { value = JSON.parse(text); } catch { return { problem: `${ASSET_METADATA_FILE}: invalid JSON` }; }
  }
  if (value && typeof value === "object" && (value as { version?: unknown }).version === 2) {
    if (Check(PROJECT_ASSETS_SCHEMA, value)) return { registry: { version: 2, assets: Object.assign(Object.create(null), (value as ProjectAssets).assets) } };
    const issues = [...Errors(PROJECT_ASSETS_SCHEMA, value)].slice(0, 8).map((issue) => `${issue.instancePath || "/"}: ${issue.message}`);
    return { problem: `${ASSET_METADATA_FILE}: ${issues.join("; ")}` };
  }
  const records = value === undefined ? emptyRecords() : parseRecords(value);
  if (!records) return { problem: `${ASSET_METADATA_FILE} is from another version of OhMyGame or damaged, so it is left as it is.` };
  return migrate(workspace, records, value !== undefined, inspectOnly);
}

async function save(workspace: string, registry: ProjectAssets): Promise<void> {
  const destination = path.join(workspace, REGISTRY_FILE);
  const directory = path.dirname(destination);
  try { await mkdir(directory); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  const stats = await lstat(directory);
  if (stats.isSymbolicLink() || !stats.isDirectory()) throw new Error(`Unsafe asset metadata path: ${directory}`);
  const temporary = `${destination}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(registry, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
    await rename(temporary, destination);
    storageSaved(workspace, { assets: registry.assets });
  } finally {
    await rm(temporary, { force: true });
  }
}

// compat：自β.5.13起，从β.7和2027-01-05中删除。1版本通过路径保存 `.ohmygame/assets.json` 的记录，画布将其介质命名为 `canvas/assets.json`；两者都成为了2版本。

interface Records {
  prompts: Record<string, string>;
  previews: Record<string, string>;
  origins: Record<string, LibraryAssetOrigin>;
  purposes: Record<string, LibraryAssetPurpose>;
  sources: Record<string, string>;
  axes: Record<string, "+X" | "+Z">;
}
interface CanvasManifest { version: 1; assets: Record<string, Omit<ProjectAsset, "origin" | "purpose" | "preview" | "source"> & { libraryAssetId?: string }> }

async function migrate(workspace: string, records: Records, hadRecords: boolean, inspectOnly: boolean): Promise<Loaded> {
  let manifest: CanvasManifest | undefined;
  try {
    const text = await readCanvasFile(workspace, "assets.json");
    if (text !== undefined) {
      const parsed = JSON.parse(text) as CanvasManifest;
      if (!isRecord(parsed) || parsed.version !== 1 || Object.keys(parsed).some((key) => key !== "version" && key !== "assets")
        || !isRecord(parsed.assets) || !Object.values(parsed.assets).every(isRecord)) throw new Error("unknown version");
      manifest = parsed;
    }
  } catch (cause) {
    return { problem: `canvas/assets.json can't be moved into ${ASSET_METADATA_FILE}: ${(cause as Error).message}. Both files are left as they are.` };
  }
  const registry: ProjectAssets = { version: 2, assets: Object.create(null) };
  for (const [id, { libraryAssetId: _, ...asset }] of Object.entries(manifest?.assets ?? {})) registry.assets[id] = { ...asset };
  const paths = new Set([records.prompts, records.previews, records.origins, records.purposes, records.sources, records.axes].flatMap(Object.keys));
  for (const assetPath of paths) {
    const recorded = Object.values(registry.assets).filter((asset) => asset.path === assetPath);
    if (!recorded.length) {
      const asset: ProjectAsset = { name: path.posix.basename(assetPath) || assetPath, path: assetPath };
      registry.assets[randomUUID()] = asset;
      recorded.push(asset);
    }
    for (const asset of recorded) {
      if (!asset.prompt && records.prompts[assetPath]) asset.prompt = records.prompts[assetPath];
      if (records.previews[assetPath]) asset.preview = records.previews[assetPath];
      if (records.origins[assetPath]) asset.origin = records.origins[assetPath];
      if (records.purposes[assetPath]) asset.purpose = records.purposes[assetPath];
      if (records.sources[assetPath]) asset.source = records.sources[assetPath];
      if (records.axes[assetPath]) asset.model3d = { ...asset.model3d, forwardAxis: asset.model3d?.forwardAxis ?? records.axes[assetPath] };
    }
  }
  for (const asset of Object.values(registry.assets)) if ([...asset.name].length > 200) asset.name = [...asset.name].slice(0, 200).join("");
  if (!Check(PROJECT_ASSETS_SCHEMA, registry)) return { problem: `canvas/assets.json can't be moved into ${ASSET_METADATA_FILE}. Both files are left as they are.` };
  if (!inspectOnly && (manifest || hadRecords)) {
    await save(workspace, registry);
    if (manifest) {
      await rm(await canvasPath(workspace, "assets.json"), { force: true });
      await canvasPath(workspace, "schemas/assets.schema.json").then((schema) => rm(schema, { force: true }), () => {});
      await noteMovedManifest(workspace);
    }
  }
  return { registry };
}

/** 画布的 AGENTS.md，可能已经更改，仍然名 canvas/assets.json；它得到一个注释而不是被替换。 */
async function noteMovedManifest(workspace: string): Promise<void> {
  const file = await canvasPath(workspace, "AGENTS.md").catch(() => undefined);
  const current = file && await readFile(file, "utf8").catch(() => undefined);
  if (!file || current === undefined || current.includes(ASSET_METADATA_FILE)) return;
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${current.trimEnd()}\n\n## Asset records\n\ncanvas/assets.json is no longer read. Asset IDs, names and workspace-relative paths are recorded in ${ASSET_METADATA_FILE} as \`{ "version": 2, "assets": { "<id>": { "name", "path", ... } } }\`; where this file says assets.json, use that file.\n`, { flag: "wx" });
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

function emptyRecords(): Records {
  return { prompts: {}, previews: {}, origins: {}, purposes: {}, sources: {}, axes: {} };
}

function parseRecords(value: unknown): Records | undefined {
  if (!value || typeof value !== "object" || (value as { version?: unknown }).version !== 1) return undefined;
  const record = value as Partial<Record<keyof Records, unknown>>;
  // 可能缺少一个字段，但并非以其他方式空出。
  const optional = (value: unknown) => value === undefined ? {} : value;
  const prompts = record.prompts, previews = optional(record.previews);
  const origins = optional(record.origins), purposes = optional(record.purposes), sources = optional(record.sources), axes = optional(record.axes);
  if (!validEntries(origins, ["generated", "uploaded", "workspace", "builtin", "unknown"]) || !validEntries(purposes, ["asset", "reference"]) || !validEntries(axes, ["+X", "+Z"])) return undefined;
  if (!validEntries(sources) || !validEntries(prompts, undefined, (prompt) => Boolean(prompt.trim()))) return undefined;
  if (!validEntries(previews, undefined, (preview) => /^\.ohmygame\/asset-previews\/[a-zA-Z0-9][a-zA-Z0-9._-]*\.(png|jpg)$/.test(preview))) return undefined;
  return { prompts, previews, origins, purposes, sources, axes } as Records;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function validEntries(value: unknown, allowed?: string[], valid?: (item: string) => boolean): boolean {
  return Boolean(value && typeof value === "object" && !Array.isArray(value) && Object.entries(value).every(([entry, item]) =>
    entry && typeof item === "string" && item && (!allowed || allowed.includes(item)) && (!valid || valid(item))));
}

// compat：自β.5.5起，从β.7和2026-12-06。项目将其素材记录保存在 `.data/` 中。
const LEGACY_ASSET_METADATA_FILE = path.join(".data", "assets.json");
const LEGACY_PREVIEWS = ".data/asset-previews/";

/**
 * 将保存在 `.data/assets.json` 的旧 OhMyGame 记录移动到 `.ohmygame/assets.json`。已经保存同一素材的记录，和已经保存的预览一样。无法读取的文件将留在原处。
 */
export async function migrateLegacyAssetMetadata(workspacePath: string): Promise<void> {
  const legacyPath = path.join(workspacePath, LEGACY_ASSET_METADATA_FILE);
  let legacy: Records | undefined;
  try {
    const parsed = JSON.parse(await readFile(legacyPath, "utf8")) as { previews?: unknown };
    if (parsed && typeof parsed === "object" && parsed.previews && typeof parsed.previews === "object") {
      parsed.previews = Object.fromEntries(Object.entries(parsed.previews).map(([assetPath, preview]) => [
        assetPath,
        typeof preview === "string" && preview.startsWith(LEGACY_PREVIEWS) ? `${ASSET_PREVIEWS_DIRECTORY}/${preview.slice(LEGACY_PREVIEWS.length)}` : preview,
      ]));
    }
    legacy = parseRecords(parsed);
  } catch {
    return;
  }
  if (!legacy) return;
  const migrated = await updateProjectAssets(workspacePath, (assets) => {
    for (const [assetPath, prompt] of Object.entries(legacy.prompts)) recordAt(assets, assetPath).prompt ??= prompt;
    for (const [assetPath, preview] of Object.entries(legacy.previews)) recordAt(assets, assetPath).preview ??= preview;
    for (const [assetPath, origin] of Object.entries(legacy.origins)) recordAt(assets, assetPath).origin ??= origin;
    for (const [assetPath, purpose] of Object.entries(legacy.purposes)) recordAt(assets, assetPath).purpose ??= purpose;
    return true;
  });
  if (migrated) await rm(legacyPath, { force: true });
}

function recordAt(assets: Record<string, ProjectAsset>, assetPath: string): ProjectAsset {
  const existing = projectAssetAt(assets, assetPath)?.[1];
  if (existing) return existing;
  const asset: ProjectAsset = { name: path.posix.basename(assetPath) || assetPath, path: assetPath };
  assets[randomUUID()] = asset;
  return asset;
}
