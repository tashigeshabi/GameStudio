import type { ProjectPluginPackages } from "./project-plugin-index.js";
import { randomUUID } from "node:crypto";
import {
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import type { PluginManifestV2 } from "../../../shared/plugins/plugin-manifest.js";
import { isAppWidePlugin, pluginApiIssue } from "../../../shared/plugins/plugin-manifest.js";
import { appWidePluginSuits } from "../../../shared/project/project-runtime.js";
import {
  PROJECT_FILE_NAME,
  PROJECT_FILE_SCHEMA_URL,
  projectTypePlugin,
  validateProjectFile,
  type ProjectFile,
  type ProjectFileResult,
} from "../../../shared/project/project-file.js";
import { PROJECT_SETTINGS_FILE, PROJECT_SETTINGS_VERSION } from "../../../shared/project/project-layout.js";
import { realFolders } from "./project-layout.js";
import { localizeStoryAssets, type LegacyLibrary } from "./legacy-story-assets.js";
import { refreshStoryGuides } from "./story-guides.js";
import type {
  PluginIndex,
  PluginIndexEntry,
  PluginSkillSummary,
} from "../plugin/plugin-index.js";

// 哪些插件在项目中，哪些没有。
//
// 项目遵循已安装的版本。它的文件覆盖了个人的默认插件，而能力批准是安装的本地功能，并与实际运行的软件包核对。

// --- 项目文件 ------------------------------------------------------

async function writeAtomic(file: string, content: string, mode?: number) {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(
      temporary,
      content,
      mode === undefined ? undefined : { mode },
    );
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

type InspectedProjectFile = ProjectFileResult & { legacyStory?: true };

/** 读取和验证项目文件而不更改目录。 */
export async function readProjectFile(
  folder: string,
  acceptLegacyStory = false,
): Promise<InspectedProjectFile | undefined> {
  let text: string;
  try {
    text = await readFile(path.join(folder, PROJECT_FILE_NAME), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, issues: [`${PROJECT_FILE_NAME} is not JSON`] };
  }
  // compat：自β.5.12起，保存项目档案直到一个大版本。
  if (acceptLegacyStory && (value as { type?: unknown } | null)?.type === "interactive-story") {
    const checked = validateProjectFile({ ...(value as Record<string, unknown>), type: "general" });
    return { ...checked, legacyStory: true };
  }
  return validateProjectFile(value);
}

/**
 * compat：自β.5.12起，删除β.7和2026-12-27的本地Style迁移，档案独立选择，只有打开本地项目才能复制其图书馆素材。
 */
export async function migrateStoryProjectFile(folder: string, library?: LegacyLibrary): Promise<void> {
  const key = await projectFolderKey(folder);
  await withProjectFileWrite(key, async () => {
    const current = await readProjectFile(key, true);
    if (!current?.ok || current.file.type !== "general") throw new Error("The project file changed during Story migration");
    if (current.legacyStory) await migrateStoryFolder(key, current.file, library);
  });
}

/**
 * compat：自β.5.12起，从β.7和2026-12-27中移除。
 * 互动故事成为网页游戏， OhMyGame 不再拥有该类型。
 * 一个故事的 `ohmygame.json` 名称 `general`，就像一个网页游戏的一样，它的设置说它是网页游戏。
 * 指南 OhMyGame 写了停止描述Story编辑器，未完成的Library参考成为项目文件。
 */
async function migrateStoryFolder(folder: string, file: ProjectFile, library?: LegacyLibrary): Promise<void> {
  const settingsFile = path.join(folder, ...PROJECT_SETTINGS_FILE.split("/"));
  let settings: Record<string, unknown> | undefined;
  try {
    const value: unknown = JSON.parse(await readFile(settingsFile, "utf8"));
    if (value && typeof value === "object" && !Array.isArray(value) && (value as { version?: unknown }).version === PROJECT_SETTINGS_VERSION) settings = value as Record<string, unknown>;
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") settings = { version: PROJECT_SETTINGS_VERSION, name: path.basename(folder) };
  }
  await localizeStoryAssets(folder, library);
  await refreshStoryGuides(folder);
  if (settings && settings.kind === undefined && await realFolders(folder, path.dirname(PROJECT_SETTINGS_FILE))) {
    await writeAtomic(settingsFile, `${JSON.stringify({ ...settings, kind: "web-game" }, null, 2)}\n`);
  }
  await writeAtomic(path.join(folder, PROJECT_FILE_NAME), `${JSON.stringify(file, null, 2)}\n`);
}

const projectWrites = new Map<string, Promise<unknown>>();

/**
 * 写入 `ohmygame.json`，保存这个版本不知道的键。格式化为人们的，因为它与项目一起执行。写入同一个目录一次运行一次，所以两个更改不会互相掉落。
 */
export async function writeProjectFile(
  folder: string,
  update: (file: ProjectFile) => ProjectFile,
  initial?: ProjectFile,
): Promise<ProjectFile> {
  return writeProjectFileAt(await projectFolderKey(folder), update, initial);
}

/**
 * 和 `writeProjectFile` 一样，对于一个已经是真实路径的目录。使用 `index`，类型的插件会被写成已安装的版本。
 */
function writeProjectFileAt(
  folder: string,
  update: (file: ProjectFile) => ProjectFile,
  initial?: ProjectFile,
  index?: PluginIndex,
): Promise<ProjectFile> {
  return withProjectFileWrite(folder, () => updateProjectFile(folder, update, initial, index));
}

function withProjectFileWrite<T>(folder: string, action: () => Promise<T>): Promise<T> {
  const run = (projectWrites.get(folder) ?? Promise.resolve()).then(action);
  const settled = run.catch(() => {});
  projectWrites.set(folder, settled);
  void settled.then(() => {
    if (projectWrites.get(folder) === settled) projectWrites.delete(folder);
  });
  return run;
}

async function updateProjectFile(
  folder: string,
  update: (file: ProjectFile) => ProjectFile,
  initial?: ProjectFile,
  index?: PluginIndex,
): Promise<ProjectFile> {
  const current = await readProjectFile(folder);
  if (current && !current.ok)
    throw new Error(
      `${PROJECT_FILE_NAME} is invalid: ${current.issues.join("; ")}`,
    );
  const base = current?.file ?? initial;
  if (!base) throw new Error(`${PROJECT_FILE_NAME} does not exist`);
  const next = update({ ...base, plugins: { ...base.plugins } });
  if (next.plugins && !Object.keys(next.plugins).length) delete next.plugins;
  const checked = validateProjectFile(next);
  if (!checked.ok) throw new Error(checked.issues.join("; "));
  // compat：自β.5.12起，从β.7和2026-12-28中删除。释放至β.5.11的版本无法打开一个其类型插件不是准确版本的项目，所以它仍保留一个：安装的版本，否则就是文件的版本。
  const owner = projectTypePlugin(checked.file.type);
  if (owner && checked.file.plugins?.[owner]) {
    const previous = base.plugins?.[owner];
    checked.file.plugins[owner] = index?.get(owner)?.version
      ?? (typeof previous === "string" ? previous : true);
  }
  // URL 的图案是现在的，也超过一个更古老的 OhMyGame 写。
  const { $schema: _schema, ...rest } = checked.file;
  const ordered = { $schema: PROJECT_FILE_SCHEMA_URL, ...rest };
  await writeAtomic(
    path.join(folder, PROJECT_FILE_NAME),
    `${JSON.stringify(ordered, null, 2)}\n`,
  );
  return ordered;
}

// --- 能力 ----------------------------------------------------------

/** 一种表征能力作为普通赠款，例如 `network:api.example.com`。 */
export function capabilityGrants(
  manifest: Pick<PluginManifestV2, "capabilities" | "ui">,
): string[] {
  const capabilities = manifest.capabilities ?? {};
  const grants = new Set<string>();
  if (capabilities.native) grants.add("native");
  if (capabilities["project.selection"]) grants.add("project.selection");
  if (capabilities["project.files"])
    grants.add(`project.files:${capabilities["project.files"]}`);
  if (capabilities.composer) grants.add("composer");
  if (capabilities["project.history"]) grants.add("project.history");
  if (capabilities["project.usage"]) grants.add("project.usage");
  if (capabilities.agent) grants.add("agent");
  if (capabilities.game) grants.add("game");
  if (capabilities.sessions) grants.add("sessions");
  if (capabilities.models) grants.add("models");
  if (capabilities.media) grants.add("media");
  if (capabilities.library) grants.add("library");
  if (capabilities.secrets) grants.add("secrets");
  for (const host of capabilities.network ?? []) grants.add(`network:${host}`);
  for (const command of capabilities.processes ?? [])
    grants.add(`process:${command}`);
  // 它的页面运行代码来自项目这些目录，它或智能体可能写这些目录。
  if (capabilities["project.files"])
    for (const folder of manifest.ui?.projectModules ?? []) {
      const path = folder.replace(/^\.\//, "").replace(/\/+$/, "");
      if (path) grants.add(`modules:${path}`);
    }
  return [...grants].sort();
}

/** `allowed` 不涵盖的 `requested` 中拨款；写文件则涵盖阅读。 */
export function missingGrants(
  requested: readonly string[],
  allowed: readonly string[],
): string[] {
  const has = new Set(allowed);
  return requested.filter(
    (grant) =>
      !has.has(grant) &&
      !(grant === "project.files:read" && has.has("project.files:write")),
  );
}

/**
 * 安装的插件的新版本是否可以不询问而替换：它没有在app的沙盒外运行自己的代码（没有本地代码，也没有程序，包括它开始的 MCP 服务器），要求什么是个人不允许的，它的聊天模式提供者与安装的版本（`previous`）相同，因为供应商发送提示，其键不是能力，它提供智能体的工具也是一样。
 * 其他人等着这个人更新。
 */
export function updatesWithoutAsking(
  manifest: Pick<PluginManifestV2, "capabilities" | "entrypoints" | "contributes">,
  allowed: readonly string[],
  previous?: Pick<PluginManifestV2, "contributes">,
): boolean {
  return (
    !manifest.entrypoints?.native &&
    !manifest.capabilities?.native &&
    !manifest.capabilities?.processes?.length &&
    !missingGrants(capabilityGrants(manifest), allowed).length &&
    chatEndpoints(manifest) === chatEndpoints(previous) &&
    agentTools(manifest) === agentTools(previous)
  );
}

/**
 * 插件提供了智能体，面板的页面可以不带本地代码回答：智能体被告诉的内容和答案。修改它们时先问的更新，因为人们从未看到新代码。
 */
function agentTools(manifest: Pick<PluginManifestV2, "contributes"> | undefined): string {
  return JSON.stringify((manifest?.contributes?.tools ?? [])
    .map((tool) => [tool.name, tool.description, tool.input, tool.output ?? null, tool.panel ?? null])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
}

/**
 * 插件聊天模式提供者发送提示，以及使用哪一个关键：无法覆盖的提供者部分。网络授权覆盖的模型、 标题和媒体可以改变。
 */
function chatEndpoints(manifest: Pick<PluginManifestV2, "contributes"> | undefined): string {
  return JSON.stringify((manifest?.contributes?.providers ?? [])
    .filter((provider) => provider.baseUrl !== undefined)
    .map((provider) => [provider.id, provider.api ?? null, provider.baseUrl, provider.apiKey ?? null])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
}

// -- 这个人允许的 -----------------------------------------------

/** 人物对一个插件的决定。 */
export interface PluginGrant {
  /** 关闭，它无处运行，不管项目说什么；只有安全模式现在关闭它。 */
  enabled: boolean;
  /** 能力允许它。 */
  allowed: string[];
  /** 在每个项目中，它都适合；未设置，它的默认值（`onInEveryProject`）。 */
  everyProject?: boolean;
}

/**
 * 3：插件，一旦项目文件在添加时被当事人同意，则打开；每个目录都不允许任何内容。第二版将这些批准保留在 `projects` 中；第一版还保留了单独的同意和 `enabled: false`。
 */
const GRANTS_SCHEMA = 3;

interface GrantsFile {
  schema: number;
  plugins: Record<string, PluginGrant>;
}

/**
 * 人物的插件决定：安装同意和app开关。守护进程通过一个实例拥有文件；每个更改仍然从磁盘上的内容开始，所以第二个作者不能带回第一个被带走的决定。
 */
export class PluginGrants {
  #data: GrantsFile = { schema: GRANTS_SCHEMA, plugins: {} };
  #queue: Promise<unknown> = Promise.resolve();
  readonly #safeMode: boolean;

  /** 在安全模式下，每个插件都会读作关闭；保存的不会改变。 */
  constructor(private readonly file: string, options: { safeMode?: boolean } = {}) {
    this.#safeMode = options.safeMode ?? false;
  }

  /**
   * 读取决定。缺少的文件，或不再是 JSON 的文件，意味着暂时没有被允许；不能读取的文件是错误，所以改变永远不会保存到它看不到的决定上。
   */
  load(): Promise<void> {
    return this.#serial(async () => {
      this.#data = await this.#read();
    });
  }

  async #read(): Promise<GrantsFile> {
    let text: string | undefined;
    try {
      text = await readFile(this.file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    let value: Partial<GrantsFile> | undefined;
    try {
      value = text === undefined ? undefined : JSON.parse(text);
    } catch {
      value = undefined;
    }
    return {
      // 新的应用保存在这里的是什么被写回原样。
      ...value,
      // 保存版本前的文件是第1版；一个新的版本是当前版本。
      schema: typeof value?.schema === "number" ? value.schema : text === undefined ? GRANTS_SCHEMA : 1,
      plugins: value?.plugins ?? {},
    };
  }

  /**
   * 带给保存在最新时间的决定，一次。 `installed` 是每个安装的插件要求的，哪个版本1 等待同意。新的应用的文件将保留至今。
   */
  upgrade(installed: ReadonlyMap<string, readonly string[]>): Promise<void> {
    if (this.#data.schema >= GRANTS_SCHEMA) return Promise.resolve();
    return this.#change((data) => {
      if (data.schema >= GRANTS_SCHEMA) return;
      // compat：自β.5.6起，从β.7和2027-01-12中删除。版本1给予：单独同意，插件随处停止。
      if (data.schema < 2) {
        // 到处都停了，到处都停了，并且没有新的东西，所以一个项目可以打开它问。
        const stopped = new Set(Object.entries(data.plugins).flatMap(([id, grant]) => grant.enabled === false ? [id] : []));
        for (const id of stopped) Object.assign(data.plugins[id]!, { enabled: true, everyProject: false });
        for (const [id, asks] of installed) {
          if (stopped.has(id)) continue;
          const current = data.plugins[id] ?? { enabled: true, allowed: [] };
          data.plugins[id] = { ...current, allowed: [...new Set([...current.allowed, ...asks.filter((ask) => ask !== "sessions")])].sort() };
        }
      }
      // compat：自β.5.11起，从β.7和2026-12-30中删除。版本2的每层版本批准数已无存。
      delete (data as { projects?: unknown }).projects;
      data.schema = GRANTS_SCHEMA;
    });
  }

  plugin(id: string): PluginGrant | undefined {
    const grant = this.#data.plugins[id];
    return this.#safeMode ? { ...grant, allowed: grant?.allowed ?? [], enabled: false } : grant;
  }

  /** 记录对插件能力的同意；一个新的插件开始启动。 */
  consent(id: string, allowed: readonly string[]): Promise<void> {
    return this.#change((data) => {
      const current = data.plugins[id];
      data.plugins[id] = {
        ...current,
        enabled: current?.enabled ?? true,
        allowed: [...new Set([...(current?.allowed ?? []), ...allowed])].sort(),
      };
    });
  }

  /** 打开或关闭每个项目所需的插件。 */
  setEveryProject(id: string, on: boolean): Promise<void> {
    return this.#change((data) => {
      data.plugins[id] = { ...(data.plugins[id] ?? { enabled: true, allowed: [] }), everyProject: on };
    });
  }

  /** 将插件忘在任何地方，如未安装时一样。 */
  forget(id: string): Promise<void> {
    return this.#change((data) => {
      delete data.plugins[id];
    });
  }

  /** 对磁盘上的内容应用更改；它只显示保存后。 */
  #change(change: (data: GrantsFile) => void): Promise<void> {
    return this.#serial(async () => {
      const data = await this.#read();
      change(data);
      await writeAtomic(this.file, `${JSON.stringify(data)}\n`, 0o600);
      this.#data = data;
    });
  }

  #serial(task: () => Promise<void>): Promise<void> {
    const run = this.#queue.then(task);
    this.#queue = run.catch(() => {});
    return run;
  }
}

/** 一个项目目录以其真实路径而知名，因此一个链接或 `..` 并不使其成为两个。 */
export async function projectFolderKey(folder: string): Promise<string> {
  return realpath(path.resolve(folder));
}

// --- 解决项目 ---------------------------------------------------

export type ProjectPluginStatus =
  /** 这个项目上。 */
  | "active"
  /** 被问到，但没有安装。 */
  | "not-installed"
  /** 需要更新或更旧的 OhMyGame 插件 API。 */
  | "incompatible"
  /** 整个应用都关机了。 */
  | "disabled"
  /** 它的 `appliesTo` 将项目类型排除在外。 */
  | "not-applicable"
  /** 这个版本需要这个人不允许的能力。 */
  | "needs-consent"
  /** 项目所携带的插件，在 `ohmygame.json` 中关闭。 */
  | "off"
  /** 项目的 `.ohmygame/plugins/` 中一个不是应用可以使用的插件的目录；见 `issues`。 */
  | "invalid";

export interface ProjectPluginState {
  id: string;
  version: string;
  status: ProjectPluginStatus;
  /** 用于提供项目类型插件的 True。 */
  providesType: boolean;
  /** 因为这个人为每个项目打开了它，而不是因为项目命名它。 */
  everyProject: boolean;
  /** 打开，或请求是，因为目录有它的 `activation.files` 之一。 */
  detected?: true;
  entry?: PluginIndexEntry;
  /** 赠款仍然允许，用于 `needs-consent`。 */
  missing?: string[];
  /** 到底怎么了，对 `invalid` 来说。 */
  issues?: string[];
}

export type ProjectPlugins =
  | {
      ok: true;
      /** 未定义的目录没有 `ohmygame.json` 时。 */
      file?: ProjectFile;
      /** 类型插件是否活动；如果不活动，则项目会以占位符打开。 */
      typeReady: boolean;
      plugins: ProjectPluginState[];
    }
  | { ok: false; issues: string[] };

/** 匹配 `appliesTo` 的项目是什么：应用中的同类，对于插件类型来说，类型。 */
export type ProjectKind = { type: string; pluginType?: { id: string } | undefined };

/** 需要时要决定什么插件：已安装的插件和人物的决定。 */
export interface PluginScope {
  index: PluginIndex;
  grants: PluginGrants;
  /** 在每个项目中，比如捆绑的beta项目中，要求任何内容都不要启动的插件。 */
  startsOff?: ReadonlySet<string>;
  /** 目录中的项目（其真实路径） 是什么；未知，其 `ohmygame.json` 的类型。 */
  kind?: (folder: string) => ProjectKind | undefined | Promise<ProjectKind | undefined>;
  /** 一个目录（其真实路径）是否有插件的 `activation.files`。 */
  folderHas?: (folder: string, files: readonly string[]) => Promise<boolean>;
  /** 目录（其真实路径） 中的项目插件，一旦它可以运行它们。 */
  copies?: (folder: string) => Promise<ProjectPluginPackages>;
}

/**
 * 插件是否在每个项目中都安装了：是否按照人物设定，是否在它的最新版本要求什么（只添加技能） 而它不会启动。
 */
export function onInEveryProject(scope: Pick<PluginScope, "index" | "grants" | "startsOff">, id: string): boolean {
  const decided = scope.grants.plugin(id)?.everyProject;
  if (decided !== undefined) return decided;
  const newest = scope.index.get(id);
  // 插件上写着它在哪里，每个项目都在进行，直到人决定为止。
  return Boolean(newest && !newest.manifest.activation && isAppWidePlugin(newest.manifest) && !scope.startsOff?.has(id));
}

/** 插件是否适合项目：该类型自己的插件总是这样。 */
export function projectPluginSuits(entry: PluginIndexEntry, kind: ProjectKind, type: string | undefined): boolean {
  if (type && entry.id === projectTypePlugin(type))
    return Boolean(entry.manifest.contributes?.projectTypes?.some((item) => `${entry.id}:${item.id}` === type));
  return appWidePluginSuits(entry.manifest.appliesTo, kind);
}

/** 这个项目的种类，从应用当它知道目录，或从其文件。 */
async function kindOf(scope: PluginScope, key: string, file: ProjectFile | undefined): Promise<ProjectKind> {
  const known = await scope.kind?.(key);
  if (known) return known;
  const type = file?.type ?? "general";
  return projectTypePlugin(type) ? { type, pluginType: { id: type } } : { type };
}

/** 项目中每个插件，或文件要求的插件，是否运行，如果不是，原因。 */
export async function resolveProjectPlugins({
  folder,
  ...scope
}: PluginScope & { folder: string }): Promise<ProjectPlugins> {
  const key = await projectFolderKey(folder);
  const read = await readProjectFile(key);
  if (read && !read.ok) return read;
  const file = read?.file;
  const kind = await kindOf(scope, key, file);
  const owner = file ? projectTypePlugin(file.type) : undefined;
  const { index, grants } = scope;
  const named = Object.entries(file?.plugins ?? {});
  const off = new Set(named.flatMap(([id, value]) => value === false ? [id] : []));
  // 项目携带的插件将安装的插件替换为其id，整体：除非文件在自己的版本中关闭，任何内容都不允许。
  const copies = await scope.copies?.(key) ?? { entries: [], problems: [] };
  const carried = new Set([...copies.entries, ...copies.problems].map((item) => item.id));
  const own = [
    ...copies.entries.map((entry): ProjectPluginState => {
      const base = { id: entry.id, version: entry.version, providesType: entry.id === owner, everyProject: false, entry };
      if (off.has(entry.id)) return { ...base, status: "off" };
      if (grants.plugin(entry.id)?.enabled === false) return { ...base, status: "disabled" };
      if (pluginApiIssue(entry.manifest)) return { ...base, status: "incompatible" };
      if (!projectPluginSuits(entry, kind, file?.type)) return { ...base, status: "not-applicable" };
      return { ...base, status: "active" };
    }),
    ...copies.problems.map(({ id, issues }): ProjectPluginState => ({
      id, version: "", providesType: id === owner, everyProject: false, status: "invalid",
      issues: issues.map((issue) => issue.path ? `${issue.path}: ${issue.message}` : issue.message),
    })),
  ];
  const asked = named.flatMap(([id, value]) => value === false || carried.has(id) ? [] : [id]);
  const askedIds = new Set([...asked, ...carried]);

  const listed = asked.map((id): ProjectPluginState => {
    const entry = index.get(id);
    const base = { id, version: entry?.version ?? "", providesType: id === owner, everyProject: false };
    if (!entry) return { ...base, status: "not-installed" };
    if (pluginApiIssue(entry.manifest))
      return { ...base, status: "incompatible", entry };
    if (!projectPluginSuits(entry, kind, file?.type))
      return { ...base, status: "not-applicable", entry };
    const plugin = grants.plugin(id);
    if (plugin?.enabled === false) return { ...base, status: "disabled", entry };
    // 只有技能才能运行的，所以它没有任何允许的。
    if (isAppWidePlugin(entry.manifest)) return { ...base, status: "active", entry };
    const requested = capabilityGrants(entry.manifest);
    const unconsented = missingGrants(requested, plugin?.allowed ?? []);
    // 同意了一次，在添加时；一个项目的文件打开它，就只要求什么。
    if (unconsented.length)
      return { ...base, status: "needs-consent", entry, missing: unconsented };
    return { ...base, status: "active", entry };
  });

  const everywhere = [...new Set(index.entries().map((entry) => entry.id))].flatMap((id): ProjectPluginState[] => {
    if (askedIds.has(id) || off.has(id) || !onInEveryProject(scope, id)) return [];
    const entry = index.get(id);
    const plugin = grants.plugin(id);
    if (!entry || pluginApiIssue(entry.manifest) || plugin?.enabled === false || !projectPluginSuits(entry, kind, file?.type)) return [];
    const base = { id, version: entry.version, providesType: id === owner, everyProject: true, entry };
    const unconsented = missingGrants(capabilityGrants(entry.manifest), plugin?.allowed ?? []);
    return [unconsented.length ? { ...base, status: "needs-consent", missing: unconsented } : { ...base, status: "active" }];
  });

  // 放在目录的外观上直到他关掉为止。
  const shown = new Set([...askedIds, ...everywhere.map((plugin) => plugin.id)]);
  const detected = (await Promise.all([...new Set(index.entries().map((entry) => entry.id))].map(async (id): Promise<ProjectPluginState | undefined> => {
    const entry = index.get(id);
    const activation = entry?.manifest.activation;
    if (!entry || shown.has(id) || off.has(id) || typeof activation !== "object" || grants.plugin(id)?.everyProject !== undefined) return undefined;
    if (pluginApiIssue(entry.manifest) || grants.plugin(id)?.enabled === false || !projectPluginSuits(entry, kind, file?.type)) return undefined;
    if (!(await scope.folderHas?.(key, activation.files))) return undefined;
    const base = { id, version: entry.version, providesType: id === owner, everyProject: false, detected: true as const, entry };
    const requested = capabilityGrants(entry.manifest);
    // 问什么，因为技能和迅速命令没有，它没有任何允许。
    if (isAppWidePlugin(entry.manifest) || !requested.length) return { ...base, status: "active" };
    const unconsented = missingGrants(requested, grants.plugin(id)?.allowed ?? []);
    return unconsented.length ? { ...base, status: "needs-consent", missing: unconsented } : { ...base, status: "active" };
  }))).filter((plugin) => plugin !== undefined);

  const plugins = [...own, ...listed, ...everywhere, ...detected].sort((a, b) =>
    a.id === owner ? -1 : b.id === owner ? 1 : a.id.localeCompare(b.id),
  );
  const typeReady =
    !owner ||
    plugins.some(
      (plugin) =>
        plugin.providesType &&
        plugin.status === "active" &&
        plugin.entry?.manifest.contributes?.projectTypes?.some(
          (type) => `${plugin.id}:${type.id}` === file!.type,
        ),
    );
  return { ok: true, ...(file ? { file } : {}), typeReady, plugins };
}

/** 技能智能体进入一个项目：其活动插件的智能体，按解决顺序排列。 */
export function projectSkills(
  resolved: Extract<ProjectPlugins, { ok: true }>,
): Array<PluginSkillSummary & { plugin: string; root: string }> {
  return resolved.plugins.flatMap((plugin) =>
    plugin.status === "active" && plugin.entry
      ? plugin.entry.skills.map((skill) => ({
          ...skill,
          plugin: plugin.id,
          root: plugin.entry!.root,
        }))
      : [],
  );
}

/**
 * 启动项目的插件文件。人物在创建时选择了类型和插件，并且同意它们的要求。
 */
export async function createProjectPlugins({
  folder,
  type,
  plugins,
  index,
  grants,
}: {
  folder: string;
  type: string;
  plugins: Record<string, string>;
  index: PluginIndex;
  grants: PluginGrants;
}): Promise<ProjectFile> {
  const selected = Object.entries(plugins).map(([id, version]) => {
    const entry = index.get(id, version);
    if (!entry) throw new Error(`${id}@${version} is not installed`);
    return entry;
  });
  await mkdir(folder, { recursive: true });
  const key = await projectFolderKey(folder);
  const enabled = Object.fromEntries(Object.keys(plugins).map((id) => [id, true]));
  const file = await writeProjectFileAt(
    key,
    (current) => ({ ...current, type, plugins: enabled }),
    { type, plugins: enabled },
    index,
  );
  // 选择一个插件正在打开，它允许它想要的东西。
  for (const entry of selected) await grants.consent(entry.id, capabilityGrants(entry.manifest));
  return file;
}

/**
 * 在项目中打开或关闭插件，只写与个人对每个项目的选择不同，或者与目录文件打开的内容（`activation`）不同：关闭它的位置无论如何是 `false`，关闭它的位置不是 `true`，其他的都是没有条目的。
 * 转而谈同意它要求的。
 */
export async function setProjectPlugin({
  folder,
  id,
  on,
  initialType,
  ...scope
}: PluginScope & {
  folder: string;
  id: string;
  on: boolean;
  /** 当目录还没有 `ohmygame.json` 时要写入的类型。 */
  initialType?: string;
}): Promise<ProjectFile | undefined> {
  const key = await projectFolderKey(folder);
  const everywhere = onInEveryProject(scope, id);
  const exists = Boolean(await readProjectFile(key));
  const initial = initialType ? { type: initialType } : undefined;
  // 项目所携带的插件，除非其文件写着 `false`，并且它不允许任何内容。
  const copies = await scope.copies?.(key);
  if ([...copies?.entries ?? [], ...copies?.problems ?? []].some((item) => item.id === id)) {
    return writeProjectFileAt(key, (current) => {
      if (!on && projectTypePlugin(current.type) === id)
        throw new Error(`${id} provides the project's type and can't be turned off`);
      const { [id]: _previous, ...rest } = current.plugins ?? {};
      return { ...current, plugins: on && projectTypePlugin(current.type) !== id ? rest : { ...rest, [id]: on } };
    }, initial, scope.index);
  }
  // 自己在这里，随着 `resolveProjectPlugins` 检测到它，直到文件说 `false`。
  const current = scope.index.get(id);
  const activation = current?.manifest.activation;
  const detected = !everywhere && typeof activation === "object" && scope.grants.plugin(id)?.everyProject === undefined
    && !pluginApiIssue(current!.manifest) && scope.grants.plugin(id)?.enabled !== false
    && Boolean(await scope.folderHas?.(key, activation.files));
  if (!on) {
    if (!everywhere && !detected && !exists) return undefined;
    const file = await writeProjectFileAt(key, (current) => {
      if (projectTypePlugin(current.type) === id)
        throw new Error(`${id} provides the project's type and can't be turned off`);
      const { [id]: _removed, ...rest } = current.plugins ?? {};
      return { ...current, plugins: everywhere || detected ? { ...rest, [id]: false } : rest };
    }, initial, scope.index);
    return file;
  }
  const read = await readProjectFile(key);
  const file = read?.ok ? read.file : undefined;
  const kind = await kindOf(scope, key, file);
  const entry = scope.index.get(id);
  if (!entry) throw new Error(`${id} is not installed`);
  const apiIssue = pluginApiIssue(entry.manifest);
  if (apiIssue) throw new Error(apiIssue.message);
  if (!projectPluginSuits(entry, kind, file?.type))
    throw new Error(`${id} doesn't work in ${kind.pluginType?.id ?? kind.type} projects`);
  await scope.grants.consent(id, capabilityGrants(entry.manifest));
  // 提供项目类型的插件总是明显的依赖性。
  const follows = (everywhere || detected) && projectTypePlugin(file?.type ?? "") !== id;
  if (follows && !exists) return undefined;
  if (follows && file && !Object.hasOwn(file.plugins ?? {}, id)) return file;
  return writeProjectFileAt(key, (current) => {
    const { [id]: _previous, ...rest } = current.plugins ?? {};
    return { ...current, plugins: follows ? rest : { ...rest, [id]: true } };
  }, initial, scope.index);
}
