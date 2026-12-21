import { previewSettings, validPreviewSettings } from "../../../shared/preview/preview-settings.js";
import { randomUUID } from "node:crypto";
import { lstat, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { isPreviewViewport, MEDIA_MODEL_USAGES } from "../../../shared/contracts/contracts.js";
import { parseProjectAppearance } from "../../../shared/project/project-appearance.js";
import type { MediaModelDefaults, MediaModelUsage, ProjectAppearance, ProjectOrigin, ProjectState, ProjectType, PublicationState } from "../../../shared/contracts/contracts.js";
import { isProjectType, PLUGIN_PROJECT_KINDS } from "../../../shared/project/project-runtime.js";
import { type LegacyLibrary } from "./legacy-story-assets.js";
import { isProjectPackageManager } from "../../services/package-manager.js";
import { PROJECT_SETTING_KEYS, PROJECT_SETTING_KINDS, projectSettingKind, projectSettings, projectSettingsFileText, type ProjectSettingKind, type ProjectSettings } from "../../../shared/project/project-archive.js";
import { projectTypePlugin } from "../../../shared/project/project-file.js";
import { readProjectFile, migrateStoryProjectFile, writeProjectFile } from "./project-plugins.js";
import { PROJECT_SETTINGS_FILE, PROJECT_SETTINGS_VERSION } from "../../../shared/project/project-layout.js";
import { type ProjectMetadata, type SettingsSource, type MetadataChanges, type LoadedMetadata, ProjectWorkspaceError, settingsUnknown } from "./project.types.js";
import { isValidStartupDirectory, normalizeStartupScript, normalizePreviewPath, normalizeStartupDirectory, isDirectory, ensureDirectory } from "./project.workspace.js";


/** `project.json`：此计算机保存的项目。它的目录里有什么旅行。 */
interface ProjectRecord {
  version: 2;
  id: string;
  nameSource?: ProjectState["nameSource"];
  updatedAt: string;
  workspacePath?: string;
  publication?: PublicationState;
  /**
   * 应用上一个知道的类型，以及它的插件如何预览它。目录的 `ohmygame.json` 和设置决定；这是用于一个没有它们的目录，或者一个不在那里的目录。
   */
  type?: ProjectType;
  pluginType?: ProjectState["pluginType"];
  /** 设置，仅在目录无法接收时。 */
  settings?: ProjectSettings;
  origin?: ProjectOrigin;
  engagedAt?: string;
}

export async function readProject(projectDirectory: string, id: string, fallbackUpdatedAt: string, library?: LegacyLibrary): Promise<{ metadata: ProjectMetadata; settings: SettingsSource; rewrite: boolean }> {
  let parsed: { version?: unknown; [key: string]: unknown };
  try {
    parsed = JSON.parse(await readFile(path.join(projectDirectory, "project.json"), "utf8")) as { version?: unknown; [key: string]: unknown };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    parsed = { version: 2, id, updatedAt: fallbackUpdatedAt };
  }
  // compat：自β.5.5起，从β.7和2026-12-06。 project.json 也拥有类型，名称和设置。
  if (parsed?.version === 1) {
    const { metadata } = parseMetadata(storyAsWebGame(parsed), id, fallbackUpdatedAt);
    const named = await readFolderType(metadata.workspacePath ?? path.join(projectDirectory, "workspace"), library);
    const typed = typeof named === "object" ? typeFromFile(named.type, projectSettingKind(metadata), metadata) : metadata;
    return { metadata: withType(metadata, typed), settings: "pending", rewrite: true };
  }
  const record = storyAsWebGame(parsed) as Partial<ProjectRecord>;
  if (record?.version !== 2 || record.id !== id || (record.workspacePath !== undefined && (typeof record.workspacePath !== "string" || !path.isAbsolute(record.workspacePath))) ||
    (record.type !== undefined && !isProjectType(record.type)) || (record.pluginType !== undefined && !validPluginType(record.pluginType)))
    throw new Error("Invalid project metadata");
  const workspacePath = record.workspacePath ?? path.join(projectDirectory, "workspace");
  // 首先读：读取将一个旧的交互式故事目录移到其它目录，包括设置。
  const named = await readFolderType(workspacePath, library);
  const found = record.settings ?? await readFolderSettings(workspacePath);
  // 没有设置的目录从默认开始；由目录的名称来命名。
  const settings: SettingsSource = record.settings ? "pending" : typeof found === "object" ? "folder" : found === "missing" ? "pending" : "unknown";
  const defaults = { name: record.workspacePath ? path.basename(record.workspacePath) : "Untitled project" };
  // 记录中不说由设置的类型。
  const known = { type: record.type ?? (typeof found === "object" ? found.kind : undefined) ?? "web-game", ...(record.pluginType ? { pluginType: record.pluginType } : {}) };
  // 无法读取的设置保留应用最后知道的那种。
  const { kind = typeof found === "object" ? undefined : projectSettingKind(known), ...carried } = typeof found === "object" ? found : defaults as ProjectSettings;
  const typed = typeof named === "object" ? typeFromFile(named.type, kind, known) : known;
  const { metadata, missing } = parseMetadata({
    ...carried,
    ...typed,
    version: 1,
    id,
    ...(record.nameSource ? { nameSource: record.nameSource } : {}),
    updatedAt: record.updatedAt,
    ...(record.workspacePath ? { workspacePath: record.workspacePath } : {}),
    ...(record.publication ? { publication: record.publication } : {}),
    // 一个来自较新版本的起源仍然来自别处； `writeProject` 保留它所说的。
    ...(isProjectOrigin(record.origin) ? { origin: record.origin } : record.origin !== undefined ? { origin: "opened" as const } : {}),
    ...(validTime(record.engagedAt) ? { engagedAt: record.engagedAt } : {}),
  }, id, fallbackUpdatedAt);
  // 记录会学习目录名称的类型，以及一个没有名字的目录。
  const retyped = parsed.type !== metadata.type || record.pluginType?.id !== metadata.pluginType?.id;
  const unnamed = named === "missing" && settings === "folder" && fileTypeOf(metadata) !== undefined;
  return { metadata, settings, rewrite: (missing && settings !== "unknown") || retyped || unnamed };
}

/**
 * compat：自β.5.12起，从β.7和2026-12-27中删除。Interactive Stories成为网页游戏；一个记录是网页游戏的，在加载时重写为一（`readProjectFile` 移动目录过）。
 */
function storyAsWebGame<T>(record: T): T {
  return (record as { type?: unknown } | undefined)?.type === "interactive-story" ? { ...record, type: "web-game" } : record;
}

function isProjectOrigin(value: unknown): value is ProjectOrigin {
  return value === "opened" || value === "imported";
}

function validTime(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function validPluginType(value: unknown): value is NonNullable<ProjectState["pluginType"]> {
  const type = value as Partial<NonNullable<ProjectState["pluginType"]>> | undefined;
  return typeof type?.id === "string" && typeof type.plugin === "string" && type.id.startsWith(`${type.plugin}:`) && ["web", "web-build", "native"].includes(type.preview as string);
}

/** 带有目录名称的元数据。 */
function withType(metadata: ProjectMetadata, typed: Pick<ProjectMetadata, "type" | "pluginType">): ProjectMetadata {
  const { pluginType: _pluginType, ...rest } = metadata;
  return { ...rest, ...typed };
}

export function withAppearance(appearance: ProjectAppearance): MetadataChanges {
  return { appearance: Object.keys(appearance).length ? appearance : undefined, updatedAt: new Date().toISOString() };
}

/** 验证和规范化持续进行，或输入元数据，不带磁盘 I/O. */
export function parseMetadata(value: unknown, id: string, fallbackUpdatedAt: string): LoadedMetadata {
  const parsed = value as Partial<ProjectMetadata>;
  if (
    validPreviewSettings(parsed) && parsed.version === 1 && parsed.id === id && typeof parsed.name === "string" && parsed.name.trim() &&
    (parsed.nameSource === undefined || ["default", "ai", "manual"].includes(parsed.nameSource)) &&
    (parsed.type === undefined || isProjectType(parsed.type)) &&
    (parsed.pluginType === undefined || validPluginType(parsed.pluginType)) &&
    (parsed.webPreviewEnabled === undefined || typeof parsed.webPreviewEnabled === "boolean") &&
    (parsed.startupDirectory === undefined || isValidStartupDirectory(parsed.startupDirectory)) &&
    (parsed.startupScript === undefined || normalizeStartupScript(parsed.startupScript) !== undefined) &&
    (parsed.packageManager === undefined || isProjectPackageManager(parsed.packageManager)) &&
    (parsed.previewPath === undefined || normalizePreviewPath(parsed.previewPath) !== undefined) &&
    (parsed.previewViewport === undefined || isPreviewViewport(parsed.previewViewport)) &&
    (parsed.workspacePath === undefined || (typeof parsed.workspacePath === "string" && path.isAbsolute(parsed.workspacePath))) &&
    (parsed.mediaModelDefaults === undefined || validMediaModelDefaults(parsed.mediaModelDefaults)) &&
    (parsed.mediaGenerationOff === undefined || validMediaGenerationOff(parsed.mediaGenerationOff)) &&
    (parsed.publication === undefined || validPublication(parsed.publication)) &&
    (parsed.appearance === undefined || parseProjectAppearance(parsed.appearance) !== undefined) &&
    (parsed.origin === undefined || isProjectOrigin(parsed.origin)) &&
    (parsed.engagedAt === undefined || validTime(parsed.engagedAt))
  ) {
    const updatedAt = typeof parsed.updatedAt === "string" && Number.isFinite(Date.parse(parsed.updatedAt))
      ? parsed.updatedAt
      : fallbackUpdatedAt;
    const type = parsed.type ?? "web-game";
    const startupDirectory = normalizeStartupDirectory(parsed.startupDirectory);
    const startupScript = normalizeStartupScript(parsed.startupScript);
    const packageManager = parsed.packageManager;
    const previewPath = normalizePreviewPath(parsed.previewPath);
    const previewViewport = parsed.previewViewport;
    const workspacePath = parsed.workspacePath;
    const appearance = parseProjectAppearance(parsed.appearance);
    return {
      metadata: {
        ...previewSettings(parsed),
        version: 1,
        id,
        name: parsed.name.trim(),
        ...(parsed.nameSource ? { nameSource: parsed.nameSource } : {}),
        type,
        ...(parsed.pluginType ? { pluginType: { id: parsed.pluginType.id, plugin: parsed.pluginType.plugin, preview: parsed.pluginType.preview } } : {}),
        ...(type === "general" ? { webPreviewEnabled: parsed.webPreviewEnabled ?? false } : {}),
        updatedAt,
        ...(startupDirectory ? { startupDirectory } : {}),
        ...(startupScript && startupScript !== "dev" ? { startupScript } : {}),
        ...(packageManager ? { packageManager } : {}),
        ...(previewPath && previewPath !== "/" ? { previewPath } : {}),
        ...(previewViewport && previewViewport !== "fit" ? { previewViewport } : {}),
        ...(workspacePath ? { workspacePath } : {}),
        ...(parsed.publication ? { publication: parsed.publication } : {}),
        ...(parsed.mediaModelDefaults ? { mediaModelDefaults: parsed.mediaModelDefaults } : {}),
        ...(parsed.mediaGenerationOff?.length ? { mediaGenerationOff: parsed.mediaGenerationOff } : {}),
        ...(appearance && Object.keys(appearance).length ? { appearance } : {}),
        ...(parsed.origin ? { origin: parsed.origin } : {}),
        ...(parsed.engagedAt ? { engagedAt: parsed.engagedAt } : {}),
      },
      missing: parsed.updatedAt !== updatedAt || parsed.type !== type || parsed.startupDirectory !== startupDirectory ||
        parsed.startupScript !== startupScript || parsed.packageManager !== packageManager ||
        parsed.previewPath !== previewPath || parsed.previewViewport !== previewViewport || parsed.workspacePath !== workspacePath,
    };
  }
  throw new Error("Invalid project metadata");
}

export function metadataFor(project: ProjectState): ProjectMetadata {
  return {
    ...previewSettings(project),
    version: 1,
    id: project.id,
    name: project.name,
    ...(project.nameSource ? { nameSource: project.nameSource } : {}),
    type: project.type,
    ...(project.pluginType ? { pluginType: project.pluginType } : {}),
    ...(project.type === "general" ? { webPreviewEnabled: project.webPreviewEnabled ?? false } : {}),
    updatedAt: project.updatedAt,
    ...(project.startupDirectory ? { startupDirectory: project.startupDirectory } : {}),
    ...(project.startupScript ? { startupScript: project.startupScript } : {}),
    ...(project.packageManager ? { packageManager: project.packageManager } : {}),
    ...(project.previewPath ? { previewPath: project.previewPath } : {}),
    ...(project.previewViewport ? { previewViewport: project.previewViewport } : {}),
    ...(project.mediaModelDefaults ? { mediaModelDefaults: project.mediaModelDefaults } : {}),
    ...(project.mediaGenerationOff ? { mediaGenerationOff: project.mediaGenerationOff } : {}),
    ...(project.workspaceLocation === "external" ? { workspacePath: project.workspacePath } : {}),
    ...(project.publication ? { publication: project.publication } : {}),
    ...(project.appearance ? { appearance: project.appearance } : {}),
    ...(project.origin ? { origin: project.origin } : {}),
    ...(project.engagedAt ? { engagedAt: project.engagedAt } : {}),
  };
}

/**
 * 保存一个项目：其设置到目录，除非未知或 `folder` 是 false，以及此计算机保存到 `project.json` 的设置，以及目录没有带时的设置。说明设置现在哪里。
 */
export async function writeProject(projectDirectory: string, workspacePath: string, metadata: ProjectMetadata, settings: SettingsSource, folder = true): Promise<SettingsSource> {
  const original = await writableProjectRecord(projectDirectory, metadata.id);
  const pending = settings === "pending" && original.value.version === 2 ? original.value.settings : undefined;
  const portable = { ...unknownSettings(pending), ...projectSettings(metadata) };
  let next: SettingsSource = settings;
  if (settings !== "unknown" && folder) {
    const written = await writeFolderSettings(workspacePath, portable);
    // 无法读取的文件是记录仍然：设置未知，除非有副本等待。
    next = written === "written" ? "folder" : written === "unreadable" && settings === "folder" ? "unknown" : "pending";
  }
  // 一个丢失文件的目录，至于一个旧的快照，把它拿回来。
  if (next === "folder") await nameFolderType(workspacePath, metadata);
  await writeRecord(projectDirectory, {
    version: 2,
    id: metadata.id,
    ...(metadata.nameSource ? { nameSource: metadata.nameSource } : {}),
    updatedAt: metadata.updatedAt,
    ...(metadata.workspacePath ? { workspacePath: metadata.workspacePath } : {}),
    ...(metadata.publication ? { publication: metadata.publication } : {}),
    type: metadata.type,
    ...(metadata.pluginType ? { pluginType: metadata.pluginType } : {}),
    ...(next === "pending" ? { settings: portable } : {}),
    // 如果一个项目来自永不变，那么这个版本的读数不能保持原样，第一次运行时，它不能读到，直到被人们再次运行。
    ...(metadata.origin ? { origin: original.value.origin !== undefined ? original.value.origin as ProjectOrigin : metadata.origin } : {}),
    ...(metadata.engagedAt ? { engagedAt: metadata.engagedAt } : original.value.engagedAt !== undefined ? { engagedAt: original.value.engagedAt as string } : {}),
  }, original);
  return next;
}

/**
 * 项目的 `ohmygame.json` 类型名称： `general` 用于应用的类别，即一般项目，设置所保存的类型。未定义无法命名的类型、插件的工作区和较旧的 Godot 项目。
 */
export function fileTypeOf(project: Pick<ProjectMetadata, "type" | "pluginType">): string | undefined {
  if (project.pluginType) return project.pluginType.id;
  return project.type === "general" || project.type === "web-game" || project.type === "asset-canvas" ? "general" : undefined;
}

/**
 * 该应用的类型用于一个 `ohmygame.json` 名称 `fileType` 的目录。一个插件的类型保持了 `known` 如何说它的插件预览，直到该应用读取了插件自己的（app.ts 中的 `syncPluginType`）；没有这个类型，它同时运行在 OhMyGame 之外。
 */
export function typeFromFile(fileType: string, kind: ProjectSettingKind | undefined, known?: Pick<ProjectMetadata, "type" | "pluginType">): Pick<ProjectMetadata, "type" | "pluginType"> {
  const plugin = projectTypePlugin(fileType);
  if (!plugin) return { type: kind ?? "general" };
  const alias = Object.entries(PLUGIN_PROJECT_KINDS).find(([, id]) => id === fileType)?.[0] as ProjectType | undefined;
  return {
    type: alias ?? "general",
    pluginType: known?.pluginType?.id === fileType ? known.pluginType : { id: fileType, plugin, preview: "native" },
  };
}

/**
 * 此目录中的通用项目是否应该从网页预览开始。它会这样做，除非引擎插件承认目录为它的项目（Unity， Unreal， Cocos），而且它的根部没有网页项目，因此游戏面板不会报告缺少的 dev 脚本。
 */
export async function mayPreviewOnWeb(workspacePath: string, recognizesEngine?: (folder: string) => Promise<boolean>): Promise<boolean> {
  const names = await readdir(workspacePath).catch(() => [] as string[]);
  if (names.includes("package.json") || names.includes("index.html")) return true;
  return !(await recognizesEngine?.(workspacePath).catch(() => false));
}

/** 类型为目录的 `ohmygame.json` 名称，或者为什么没有。 */
export async function readFolderType(workspacePath: string, library?: LegacyLibrary, expected?: string): Promise<{ type: string } | "missing" | "unreadable"> {
  const read = await readProjectFile(workspacePath, true).catch(() => null);
  if (read === undefined) return "missing";
  if (!read?.ok) {
    if (read?.legacyStory) throw new ProjectWorkspaceError(`Invalid Story project file: ${read.issues.join("; ")}`);
    return "unreadable";
  }
  const type = read.file.type;
  if (expected && type !== expected) throw new ProjectWorkspaceError(`The folder's ohmygame.json says it is ${type}`);
  // compat：自β.5.12起，从β.7和2026-12-27。 ZIP 导入有其自身的寿命。
  if (read.legacyStory) {
    try {
      await migrateStoryProjectFile(workspacePath, library);
    } catch (cause) {
      throw new ProjectWorkspaceError(`Cannot migrate Story project: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }
  return { type };
}

/**
 * 选择打开的目录类型，如新项目对话框名称类型： undefined 当目录不表示时，如一个没有 `ohmygame.json`，或者来自设置前的通用项目，命名为它的类型。
 */
export async function projectFolderType(workspacePath: string): Promise<string | undefined> {
  // compat：自β.5.12起，从β.7和2026-12-27中删除。互动故事作为网页游戏打开；外观写作无。
  const read = await readProjectFile(workspacePath, true).catch(() => undefined);
  if (!read?.ok) return undefined;
  if (read.legacyStory) return "web-game";
  const type = read.file.type;
  const alias = Object.entries(PLUGIN_PROJECT_KINDS).find(([, id]) => id === type)?.[0];
  if (alias) return alias;
  if (type !== "general") return type;
  const found = await readFolderSettings(workspacePath);
  if (typeof found !== "object") return undefined;
  return found.kind === undefined ? "general" : found.kind === "web-game" || found.kind === "asset-canvas" ? found.kind : undefined;
}

/**
 * 当目录无时，将 `ohmygame.json` 与项目类型一起写入。其中一个是目录的自有，因此它在这里永远不会被重写。
 */
export async function nameFolderType(workspacePath: string, metadata: ProjectMetadata): Promise<void> {
  const type = fileTypeOf(metadata);
  if (!type || await readProjectFile(workspacePath).catch(() => null) !== undefined) return;
  // 另一位作者可能同时完成；更新保留了它所写的。
  await writeProjectFile(workspacePath, (file) => file, { type }).catch(() => {});
}

function unknownSettings(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== "version" && key !== "kind" && !(PROJECT_SETTING_KEYS as readonly string[]).includes(key)));
}

async function writableProjectRecord(directory: string, id: string): Promise<{ text?: string; value: Record<string, unknown> }> {
  const file = path.join(directory, "project.json");
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) throw settingsUnknown();
    const text = await readFile(file, "utf8"), value = JSON.parse(text);
    if (!value || typeof value !== "object" || Array.isArray(value) || ![1, 2].includes(value.version) || value.id !== id) throw settingsUnknown();
    if (value.settings !== undefined && (value.version !== 2 || !value.settings || typeof value.settings !== "object" || Array.isArray(value.settings) || value.settings.version !== undefined || parseFolderSettings(JSON.stringify({ ...value.settings, version: PROJECT_SETTINGS_VERSION })) === "unreadable")) throw settingsUnknown();
    return { text, value };
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return { value: {} };
    throw settingsUnknown();
  }
}

async function writeRecord(projectDirectory: string, record: ProjectRecord, original: { text?: string; value: Record<string, unknown> }): Promise<void> {
  const destination = path.join(projectDirectory, "project.json");
  const known = ["version", "id", "nameSource", "updatedAt", "workspacePath", "publication", "type", "pluginType", "settings", "origin", "engagedAt", ...PROJECT_SETTING_KEYS];
  const retained = Object.fromEntries(Object.entries(original.value).filter(([key]) => !known.includes(key)));
  const current = await readFile(destination, "utf8").catch((cause: NodeJS.ErrnoException) => { if (cause.code === "ENOENT") return undefined; throw cause; });
  if (current !== original.text) throw settingsUnknown();
  const temporary = `${destination}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify({ ...retained, ...record }, null, 2)}\n`, "utf8");
    await rename(temporary, destination);
  } finally {
    await rm(temporary, { force: true });
  }
}

/**
 * 写 `.ohmygame/settings.json`，项目名称和设置的记录，无论目录去向在何处，当目录不在那里或无法写（"失败"）时，它都不写，或者持有无法读取的文件（"无法读取"），该文件留给个人修复。
 */
async function writeFolderSettings(workspacePath: string, settings: ProjectSettings): Promise<"written" | "unreadable" | "failed"> {
  const destination = path.join(workspacePath, ...PROJECT_SETTINGS_FILE.split("/"));
  try {
    if (!(await isDirectory(workspacePath))) return "failed";
    const before = await readFolderSettingsFile(workspacePath);
    if (before !== undefined && typeof parseFolderSettings(before) !== "object") return "unreadable";
    const text = projectSettingsFileText({ ...unknownSettings(before === undefined ? undefined : JSON.parse(before)), ...settings });
    if (before === text) return "written";
    await ensureDirectory(path.dirname(destination), true);
    const temporary = `${destination}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, text, { encoding: "utf8", flag: "wx" });
      if (await readFolderSettingsFile(workspacePath) !== before) return "unreadable";
      await rename(temporary, destination);
    } finally {
      await rm(temporary, { force: true });
    }
    return "written";
  } catch {
    return "failed";
  }
}

/** 目录中的名称和设置，如保存的一样检查，或者为什么没有。 */
export async function readFolderSettings(workspacePath: string): Promise<ProjectSettings | "missing" | "unreadable"> {
  if (!(await isDirectory(workspacePath))) return "unreadable";
  try {
    const text = await readFolderSettingsFile(workspacePath);
    return text === undefined ? "missing" : parseFolderSettings(text);
  } catch (cause) {
    return (cause as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "unreadable";
  }
}

async function readFolderSettingsFile(workspacePath: string): Promise<string | undefined> {
  const file = path.join(workspacePath, ...PROJECT_SETTINGS_FILE.split("/"));
  try {
    const parent = await lstat(path.dirname(file));
    if (!parent.isDirectory() || parent.isSymbolicLink()) throw settingsUnknown();
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) throw settingsUnknown();
    return await readFile(file, "utf8");
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw cause;
  }
}

function parseFolderSettings(text: string): ProjectSettings | "unreadable" {
  try {
    const value = JSON.parse(text) as Record<string, unknown>;
    if (value?.version !== PROJECT_SETTINGS_VERSION) return "unreadable";
    if (value.kind !== undefined && !(PROJECT_SETTING_KINDS as readonly unknown[]).includes(value.kind)) return "unreadable";
    const candidate = Object.fromEntries(PROJECT_SETTING_KEYS.filter((key) => value[key] !== undefined).map((key) => [key, value[key]]));
    const updatedAt = new Date(0).toISOString();
    // 被检查为通用项目，其设置拥有全部的类型。
    const { webPreviewEnabled, ...settings } = projectSettings(parseMetadata({ ...candidate, type: "general", version: 1, id: "folder", updatedAt }, "folder", updatedAt).metadata);
    return {
      ...settings,
      ...(value.webPreviewEnabled !== undefined ? { webPreviewEnabled } : {}),
      ...(value.kind ? { kind: value.kind as ProjectSettingKind } : {}),
    };
  } catch {
    return "unreadable";
  }
}

function validPublication(value: unknown): value is PublicationState {
  if (!value || typeof value !== "object") return false;
  const publication = value as Partial<PublicationState>;
  return typeof publication.gameId === "string" && typeof publication.deploymentId === "string" &&
    typeof publication.playUrl === "string" && typeof publication.publishedAt === "string" &&
    (publication.title === undefined || typeof publication.title === "string") &&
    (publication.description === undefined || typeof publication.description === "string") &&
    (publication.name === undefined || typeof publication.name === "string") &&
    (publication.pageUrl === undefined || typeof publication.pageUrl === "string");
}

export function validMediaGenerationOff(value: unknown): value is MediaModelUsage[] {
  return Array.isArray(value) && new Set(value).size === value.length && value.every((usage) => (MEDIA_MODEL_USAGES as readonly unknown[]).includes(usage));
}

export function validMediaModelDefaults(value: unknown): value is MediaModelDefaults {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.entries(value).every(([usage, ref]) => (MEDIA_MODEL_USAGES as readonly string[]).includes(usage)
    && ref && typeof ref === "object" && !Array.isArray(ref)
    && Object.keys(ref).every((key) => key === "provider" || key === "id")
    && typeof ref.provider === "string" && ref.provider.trim().length > 0 && ref.provider.length <= 100
    && typeof ref.id === "string" && ref.id.trim().length > 0 && ref.id.length <= 200);
}
