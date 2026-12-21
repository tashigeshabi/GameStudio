import type { SettingsWrites } from "../../storage/settings-writes.js";
import type { PluginConfigurationValues } from "../../../shared/contracts/extension-host-protocol.js";
import { isPluginSettingsCommand } from "../../../shared/plugins/plugin-settings.js";
import { createHash, randomUUID } from "node:crypto";
import { pluginParamViews } from "../../../shared/canvas/canvas-plugin-nodes.js";
import { watch, type FSWatcher } from "node:fs";
import { cp, lstat, mkdir, readdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import type {
  AgentToolResult,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { TSchema } from "typebox";
import { Check, Errors } from "typebox/value";
import { agentToolName, configReferences, fillConfigReferences, isPluginId, mcpServerSyntaxIssue, PERSONAL_PUBLISHER, mcpUrlIssue, OHMYGAME_PUBLISHER, RESERVED_PUBLISHERS, PLUGIN_DATA_ENV, pluginApiIssue, type PluginManifestV2 } from "../../../shared/plugins/plugin-manifest.js";
import { isPluginVersion, isOfficialRepository, type McpServerDefinition, type PluginLogView, type PluginOrigin, type PluginUninstallPreview, type ProjectPluginCanvas, type ProjectPluginPreview, type PluginMcpResult, type ProjectPreviewDevice, type StorePlugin } from "../../../shared/plugins/plugins.js";
import { compileInputMap } from "../../../shared/preview/preview-input.js";
import type { PluginUiCapabilities } from "../../../shared/plugins/plugin-ui-protocol.js";
import type { LibrarySource } from "../../../shared/contracts/contracts.js";
import type { PluginBrowserShortcut } from "../../../shared/contracts/browser.js";
import { PROJECT_FILE_NAME, projectTypePlugin } from "../../../shared/project/project-file.js";
import { PROJECT_PLUGINS_DIRECTORY } from "../../../shared/project/project-layout.js";
import { readProjectPlugins, type ProjectPluginPackages } from "../project/project-plugin-index.js";
import { appWidePluginSuits } from "../../../shared/project/project-runtime.js";
import {
  ExtensionHosts,
  type ExtensionHostOptions,
} from "../../extension-hosts.js";
import { NativePlugins, type PluginCallOptions } from "./native-plugins.js";
import {
  indexPluginPackage,
  localizePluginString,
  pluginAppOnly,
  PluginIndex,
  type PluginIndexEntry,
  type PluginLocale,
  type PluginPackageResult,
} from "./plugin-index.js";
import { PluginValues } from "./plugin-values.js";
import { PluginLogs, redactCredentials } from "./plugin-logs.js";
import { manifestHooks } from "../../../shared/plugins/plugin-hooks.js";
import {
  capabilityGrants,
  missingGrants,
  onInEveryProject,
  PluginGrants,
  projectFolderKey,
  projectSkills,
  resolveProjectPlugins,
  setProjectPlugin,
  type PluginScope,
  type ProjectKind,
  type ProjectPlugins,
} from "../project/project-plugins.js";
import type { PluginSkillRegistration } from "./plugin-runtime.js";
import { libraryEmbedHosts } from "../../../shared/utils/library-embeds.js";

// 插件服务守护进程控件：已安装软件包的索引、 人物的决定以及运行本地代码的主机。它们首先加载，所以应用开始时没有安装插件。
//
// 插件工具在此注册一次，作为 Pi 工具定义。 OhMyGame 的智能体直接使用它们；编码智能体通过 `ToolBridge` 获得相同定义，并且应用外的智能体通过外部 MCP。一个 schema，一个权限检查（`NativePlugins`），一个结果形状。

/** 模式化文本通过此长度会被剪切； `structuredContent` 保存整个结果。 */
const TOOL_TEXT_MAX_CHARS = 100_000;

/** 工具的输入或结果与它的表列名称的图案不符。 */
export class PluginToolSchemaError extends Error {
  /** 坏输入是调用者要修复的；一个坏的结果是插件的。 */
  readonly statusCode: 400 | 502;
  constructor(id: string, side: "input" | "output", schema: TSchema, value: unknown) {
    const problems = [...Errors(schema, value)]
      .slice(0, 3)
      .map((error) => `${error.instancePath || "/"} ${error.message}`)
      .join("; ");
    super(
      side === "input"
        ? `${id} was given input that doesn't match its input schema: ${problems}`
        : `${id} returned a result that doesn't match its output schema: ${problems}`,
    );
    this.statusCode = side === "input" ? 400 : 502;
  }
}

/** 命令被请求以无法的方式运行。 */
/** 项目类型 `ready` 命令在提示开始前可能要花多长时间。 */
const READY_TIMEOUT_MS = 20_000;

export class PluginCommandInputError extends Error {
  readonly statusCode = 400;
}

type Contributions = NonNullable<PluginIndexEntry["manifest"]["contributes"]>;
type PluginCommand = NonNullable<Contributions["commands"]>[number];

export interface ProjectCommand {
  /** `publisher/name:command`. */
  id: string;
  plugin: string;
  title: string;
  slash?: string;
  slots: NonNullable<NonNullable<Contributions["commands"]>[number]["slots"]>;
  run: NonNullable<Contributions["commands"]>[number]["run"];
}

/** 插件构建器草稿运行的是什么：工具，由它的ID命令，或者与编造事件勾结。 */
export type DraftRunTarget = { tool: string } | { command: string } | { hook: string };

export interface ProjectPanel {
  id: string;
  plugin: string;
  version: string;
  /** 软件包的文摘，它只有在开发中的插件在同一版本下发生变化时才会改变。 */
  revision: string;
  title: string;
  area: "left" | "center" | "right" | "bottom";
  when?: string;
  /** 专门小组只有在接到要求时才开放，而不是第一次开放。 */
  opens?: "onRequest";
  capabilities: PluginUiCapabilities;
  /** 插件的命令ID，是其页面唯一可以运行的。 */
  commands: string[];
  /** 插件的品牌颜色，应用在使用前会检查其颜色。 */
  accent?: string | { light?: string; dark?: string };
}

/**
 * 一个软件包的命令作为项目列出它们，而不用打开其连接设置的指令。 `plugin` 是它们所经过的ID，如同 `entryPanels` 一样。
 */
export function entryCommands(entry: PluginIndexEntry, locale: PluginLocale, plugin = entry.id): ProjectCommand[] {
  return (entry.manifest.contributes?.commands ?? []).flatMap((command) => isPluginSettingsCommand(entry.manifest, command.id) ? [] : [{
    id: `${plugin}:${command.id}`,
    plugin,
    title: localizePluginString(entry, command.title, locale),
    ...(command.slash ? { slash: command.slash } : {}),
    slots: command.slots ?? [],
    run: command.run,
  }]);
}

/**
 * 包的面板，其页面可能要求主机。 `plugin` 是他们通过的身份，除非它像草稿一样运行在工作区中，否则是自己的。
 */
export function entryPanels(entry: PluginIndexEntry, locale: PluginLocale, plugin = entry.id): ProjectPanel[] {
  const capabilities = entry.manifest.capabilities ?? {};
  return (entry.manifest.contributes?.panels ?? []).map((panel) => ({
    id: panel.id,
    plugin,
    version: entry.version,
    revision: entry.digest,
    title: localizePluginString(entry, panel.title, locale),
    area: panel.area,
    ...(panel.when ? { when: panel.when } : {}),
    ...(panel.opens ? { opens: panel.opens } : {}),
    capabilities: {
      ...(capabilities["project.selection"] ? { "project.selection": true } : {}),
      ...(capabilities.composer ? { composer: true } : {}),
      ...(capabilities["project.files"] ? { "project.files": capabilities["project.files"] } : {}),
      ...(capabilities["project.history"] ? { "project.history": true } : {}),
      ...(capabilities["project.usage"] ? { "project.usage": true } : {}),
      ...(capabilities.models ? { models: true } : {}),
      ...(capabilities.media ? { media: true } : {}),
      ...(capabilities.library ? { library: true } : {}),
      ...(capabilities.network?.length ? { net: [...capabilities.network] } : {}),
    },
    commands: (entry.manifest.contributes?.commands ?? []).map((command) => command.id),
    ...(entry.manifest.ui?.accent ? { accent: entry.manifest.ui.accent } : {}),
  }));
}

/**
 * 引擎文件 OhMyGame 自己的引擎插件会识别，用于其从 `activation` 之前的版本。app pin 用于声明它的版本，但运行代码（Godot） 的安装副本只有在被申请人更新时更新。
 * compat：自β.5.9起，从β.7和2027-01-12中删除，一旦此类副本有更新的发布（#968）。
 */
const ENGINE_FILES_BEFORE_ACTIVATION: Readonly<Record<string, readonly string[]>> = {
  "ohmygame/unity": ["ProjectSettings/ProjectVersion.txt"],
  "ohmygame/unreal-engine": ["*.uproject"],
  "ohmygame/cocos-creator": ["settings/v2/packages/project.json", "settings/v2/packages/engine.json"],
  "ohmygame/godot": ["project.godot"],
};

/** 目录是否有插件的 `activation.files` 保存多久。 */
const FOLDER_MATCH_MS = 5_000;

/**
 * 启动的捆绑插件：仍然在β中用于该人可能无法使用的平台。其封装版本宣布 `activation`，由它决定，但从它停留到更新之前的安装副本。
 * compat：自β.5.8起，从β.7和2027-01-12中删除，一旦此类副本有更新的发布（#968）。
 */
export const BUNDLED_PLUGINS_OFF: readonly string[] = [
  "ohmygame/taptap-maker",
  "ohmygame/aseprite",
  "ohmygame/cocos-creator",
  "ohmygame/douyin-minigame",
  "ohmygame/tiled",
  "ohmygame/unity",
  "ohmygame/unreal-engine",
  "ohmygame/wechat-minigame",
];

/** 为项目目录运行一个工具，即面板的页面答案。 */
export type PageToolRunner = (
  entry: PluginIndexEntry,
  tool: { name: string; panel: string; timeoutSeconds?: number },
  options: Omit<PluginCallOptions, "version">,
) => Promise<unknown>;

export interface PluginServicesOptions {
  /** 共享所有者用于应用设置的加载和写入。 */
  settingsWrites?: SettingsWrites;
  /** 索引和决定的目录，位于应用的数据目录内。 */
  directory: string;
  hosts?: ExtensionHostOptions;
  /** 应用的外掛程序，在任何设备被服务之前由 `ready()` 索引。 */
  bundled?: string;
  /** IDs 移动到预设的包保留状态，但不再从捆绑的目录中加载。 */
  bundledReplacements?: () => Promise<ReadonlySet<string>>;
  /** 告诉了捆绑的插件不能被索引；其他的都还在加载。 */
  onBundledError?: (error: unknown) => void;
  /** 在每个项目中启动的包件插件，例如一个在β，直到被人打开。 */
  bundledOff?: readonly string[];
  /** 目录中的项目（其真实路径） 是匹配插件的 `appliesTo`。 */
  projectKind?: PluginScope["kind"];
  /** 运行无插件：每一个读取为关闭，而选择的则保留为正常的开始。 */
  safeMode?: boolean;
  /**
   * 目录中的项目（其真实路径） 是否可以运行它所携带的插件：它是在这里制造的，或者是那个人启动的。没有它，每个人可以。
   */
  projectEngaged?: (folder: string) => Promise<boolean>;
}

/** 插件的 Skill 用作智能体会话加载。插件没有市场；其出版商。 */
/** 智能体会话如何命名插件的 MCP 服务器：插件和服务器独有，且短。 */
export function pluginMcpServerName(id: string, server: string): string {
  return `plugin-${createHash("sha256").update(id).digest("hex").slice(0, 12)}-v2-${server}`;
}

/** 目录下的文件的字节，不跟随链接；0 当它不存在时。 */
async function folderBytes(folder: string): Promise<number> {
  const entries = await readdir(folder, { withFileTypes: true, recursive: true }).catch(() => []);
  let bytes = 0;
  for (const entry of entries)
    if (entry.isFile()) bytes += (await lstat(path.join(entry.parentPath, entry.name)).catch(() => undefined))?.size ?? 0;
  return bytes;
}

function skillRegistration(entry: PluginIndexEntry, file: string): PluginSkillRegistration {
  return {
    path: file,
    pluginDisplayName: localizePluginString(entry, entry.manifest.displayName, "en"),
    marketplaceDisplayName: entry.id.split("/")[0]!,
  };
}

/**
 * 出版商，其名称只能是应用和插件构建器可以给出。
 * OhMyGame 的自有也来自市场，其签名索引只取 `ohmygame` 的 WhiteTowerAI 发行，并且从个人开发的目录中获取。
 * 从 GitHub 分支，文件或普通目录中永远不要：任何软件包都可以声称。
 */
export function assertAddablePlugin(id: string, origin?: PluginOrigin): void {
  const publisher = id.slice(0, id.indexOf("/"));
  if (publisher === OHMYGAME_PUBLISHER && (origin?.type === "development" || (origin?.type === "github" && origin.release !== undefined && isOfficialRepository(origin.repository)))) return;
  if (RESERVED_PUBLISHERS.has(publisher))
    throw new Error(`Plugins added from outside the app can't use the publisher "${publisher}"${publisher === OHMYGAME_PUBLISHER ? " unless they come from the plugin market" : ""}: ${id}`);
}

/** 项目目录里装的是什么，被读或被读，和再次读它的人。 */
type CarriedCopies = { read: Promise<ProjectPluginPackages>; watcher?: FSWatcher; timer?: ReturnType<typeof setTimeout> };

export class PluginServices {
  readonly index: PluginIndex;
  readonly grants: PluginGrants;
  readonly hosts: ExtensionHosts;
  readonly native: NativePlugins;
  /** 插件的 `configuration` 字段的人物值。 */
  readonly values: PluginValues;
  /** 开始于安全模式，因此没有插件运行。 */
  readonly safeMode: boolean;
  /** 每个插件打印什么，以及它失败的是什么，自从应用启动以来。 */
  readonly logs = new PluginLogs((plugin) => this.values.secrets(plugin));
  /** 签名的释放文件被解开；取消列表删除其目录。 */
  readonly packagesDirectory: string;
  #packageChanges: Promise<unknown> = Promise.resolve();
  readonly #bundledOff: ReadonlySet<string>;
  readonly #folderMatches = new Map<string, { at: number; has: boolean }>();
  readonly #projectKind: PluginScope["kind"];
  readonly #projectEngaged: ((folder: string) => Promise<boolean>) | undefined;
  /**
   * 插件会带每个项目目录（其真实路径），而它有 `.ohmygame/plugins/`，每个目录上有一个监视器，重新读取它们。只有这样的目录会被监视： macOS 上的每个监视器会重新启动其它所有依赖的文件事件，如预览。
   */
  readonly #copies = new Map<string, CarriedCopies>();
  /** 持有每个插件的数据目录 `<publisher>/<name>`。 */
  readonly dataDirectory: string;
  readonly #bundled: Pick<PluginServicesOptions, "bundled" | "onBundledError" | "bundledReplacements">;
  #files: Promise<void> | undefined;
  #loaded: Promise<void> | undefined;
  readonly #listeners = new Set<(folder?: string) => void>();
  /**
   * `ohmygame.json` 被监视的项目目录，用于 OhMyGame 以外做的编辑，每个目录都有它正在等待发送的报告和它最后发送的报告。
   */
  readonly #watchers = new Map<
    string,
    {
      watcher: FSWatcher;
      timer?: ReturnType<typeof setTimeout>;
      report?: Promise<void>;
    }
  >();

  constructor(options: PluginServicesOptions) {
    this.index = new PluginIndex(path.join(options.directory, "index.json"));
    this.safeMode = options.safeMode ?? false;
    this.grants = new PluginGrants(path.join(options.directory, "grants.json"), { safeMode: this.safeMode });
    this.hosts = new ExtensionHosts({ ...options.hosts, onLog: (plugin, entry) => this.logs.add(plugin, entry) });
    this.values = new PluginValues(
      path.join(options.directory, "configuration.json"),
      options.settingsWrites,
    );
    this.packagesDirectory = path.join(options.directory, "packages");
    this.#bundledOff = new Set(options.bundledOff);
    this.#projectKind = options.projectKind;
    this.#projectEngaged = options.projectEngaged;
    this.dataDirectory = path.join(options.directory, "data");
    this.#bundled = options;
    this.native = new NativePlugins({
      index: this.index,
      resolve: (folder) => this.resolve(folder),
      appPlugin: (id) => this.appPlugin(id),
      settingsPlugin: (id) => this.settingsPlugin(id),
      hosts: this.hosts,
      configuration: (entry) => this.values.forNative(entry),
      configure: (id, changes, expected) => this.configure(id, changes, expected),
      dataFolder: (id) => this.dataFolder(id),
    });
  }

  /**
   * 加载索引和决定，然后索引捆绑的插件，一次；以后调用相同的载荷，所以在新开始时没有调用者错过捆绑的插件。
   */
  ready(): Promise<void> {
    const { bundled, onBundledError } = this.#bundled;
    this.#loaded ??= this.#load().then(async () => {
      if (bundled) await this.addBundled(bundled).catch((error: unknown) => onBundledError?.(error));
      await this.#consolidateManagedVersions();
    });
    this.#loaded.catch(() => (this.#loaded = undefined));
    return this.#loaded;
  }

  #load(): Promise<void> {
    this.#files ??= Promise.all([
      this.index.load(),
      this.grants.load(),
      this.values.load(),
    ]).then(() => {
      // 需要安装的插件，哪些是旧的 IP。智能体自己的安装（`personal/`） 仍然等待到被打开。
      const installed = new Map<string, string[]>();
      for (const entry of this.index.entries())
        if (!entry.id.startsWith(`${PERSONAL_PUBLISHER}/`))
          installed.set(entry.id, [...installed.get(entry.id) ?? [], ...capabilityGrants(entry.manifest)]);
      return this.grants.upgrade(installed);
    });
    this.#files.catch(() => (this.#files = undefined));
    return this.#files;
  }

  /**
   * 项目活动插件的工具，由它们本地代码或面板的页面运行，作为智能体工具，命名为 `publisher__name__tool`。当目录没有 `ohmygame.json` 时空。
   */
  async agentTools(
    folder: string,
    options: { turn?: () => string | undefined } = {},
  ): Promise<ToolDefinition[]> {
    await this.ready();
    this.#watch(folder);
    const resolved = await this.resolve(folder).catch(() => undefined);
    if (!resolved?.ok) return [];
    const tools: ToolDefinition[] = [];
    for (const plugin of resolved.plugins) {
      if (plugin.status === "active" && plugin.entry)
        tools.push(...this.entryTools(plugin.entry, folder, options));
    }
    return tools;
  }

  /** 构建一个已解决的插件的工具。它自己的助手使用其显示的名称。 */
  entryTools(entry: PluginIndexEntry, folder: string, options: { turn?: () => string | undefined; localNames?: boolean } = {}): ToolDefinition[] {
    const native = Boolean(entry.manifest.entrypoints?.native);
    const tools: ToolDefinition[] = [];
    for (const tool of entry.manifest.contributes?.tools ?? []) {
      if (!native && !tool.panel) continue;
      const name = options.localNames ? tool.name : agentToolName(entry.id, tool.name);
      try {
        tools.push(this.#tool(entry, tool, name, folder, options.turn));
      } catch (error) {
        tools.push(this.#broken(entry, tool.name, name, error));
      }
    }
    return tools;
  }

  /** 决定项目需要哪个插件。 */
  get scope(): PluginScope {
    return {
      index: this.index, grants: this.grants, startsOff: this.#bundledOff, kind: this.#projectKind,
      folderHas: (folder, files) => this.#folderHas(folder, files),
      copies: (folder) => this.#carried(folder),
    };
  }

  /**
   * 插件在目录（其真实路径） 中包含项目。其它项目在启动前不包含任何，安全模式也不运行。
   */
  async #carried(folder: string): Promise<ProjectPluginPackages> {
    if (this.safeMode || await this.#projectEngaged?.(folder) === false) return { entries: [], problems: [] };
    const cached = this.#copies.get(folder);
    if (cached) return cached.read;
    const directory = path.join(folder, ...PROJECT_PLUGINS_DIRECTORY.split("/"));
    // 等待一切，所以，呼吁者将同时分享一个读数和一个观察者。
    const copies: CarriedCopies = {
      read: lstat(directory).then((stats) => stats.isDirectory(), () => false).then(async (has) => {
        if (!has) {
          this.#forgetCopies(folder, copies);
          return { entries: [], problems: [] };
        }
        this.#watchCopies(folder, directory, copies);
        const read = await readProjectPlugins(folder);
        // 加入应用本身的只是来自已安装的插件。
        for (const entry of read.entries) {
          const { providers, agents } = entry.manifest.contributes ?? {};
          if (providers?.length || agents?.length || entry.manifest.capabilities?.sessions)
            this.logs.add(entry.id, { level: "warn", source: "host", text: `The copy in ${folder} adds model providers, agents or app sessions, which only an installed plugin can; they are left out.` });
        }
        return read;
      }),
    };
    this.#copies.set(folder, copies);
    copies.read.catch(() => this.#forgetCopies(folder, copies));
    return copies.read;
  }

  /** 包括目录要离开在内的更改，会再次读取目录的副本，并重新启动其本地代码。 */
  #watchCopies(folder: string, directory: string, copies: CarriedCopies) {
    if (this.#copies.get(folder) !== copies) return;
    try {
      copies.watcher = watch(directory, { persistent: false, recursive: true }, () => {
        clearTimeout(copies.timer);
        copies.timer = setTimeout(() => {
          if (!this.#forgetCopies(folder, copies)) return;
          void this.native.closeProject(folder).then(() => this.changed(folder)).catch(() => {});
        }, 300);
      }).on("error", () => this.#forgetCopies(folder, copies));
    } catch {
      // 未观察，读一次；重新启动后编辑显示。
    }
  }

  /**
   * 智能体转机后：一个刚刚有 `.ohmygame/plugins/` 更改的项目，因为没有被监视。里面的编辑被监视。
   */
  async copiesMayHaveAppeared(folder: string): Promise<void> {
    const key = await projectFolderKey(folder).catch(() => undefined);
    if (!key || this.#copies.has(key)) return;
    if ((await lstat(path.join(key, ...PROJECT_PLUGINS_DIRECTORY.split("/"))).catch(() => undefined))?.isDirectory())
      await this.changed(folder);
  }

  /** 停止观看目录所携带的内容，所以它会被再次读取； false 当它已经读取时。 */
  #forgetCopies(folder: string, copies = this.#copies.get(folder)): boolean {
    if (!copies || this.#copies.get(folder) !== copies) return false;
    clearTimeout(copies.timer);
    copies.watcher?.close();
    this.#copies.delete(folder);
    return true;
  }

  /** 目录中项目所携带的插件副本，它用来代替安装的插件。 */
  async carried(folder: string, id: string): Promise<PluginIndexEntry | undefined> {
    const key = await projectFolderKey(folder).catch(() => undefined);
    return key ? (await this.#carried(key)).entries.find((entry) => entry.id === id) : undefined;
  }

  /**
   * 在 `.ohmygame/plugins/<publisher>/<name>/` 目录中复制一个已安装的插件，替换一个已经安装的版本。项目随后运行了该副本，仅此即可更改。之后没有任何设备会跟踪已安装的插件。
   */
  async forkPlugin(folder: string, id: string): Promise<{ path: string; version: string }> {
    await this.ready();
    if (!isPluginId(id)) throw new Error(`Not a plugin id: ${id}`);
    const entry = this.index.get(id);
    if (!entry) throw new Error(`${id} is not installed`);
    if (pluginAppOnly(entry.manifest))
      throw new Error(`${id} only adds model providers, agents or templates to the app, which a project's copy can't`);
    // 撤销和检查站离开 node_modules 和.git 出任何地方，所以他们不能带回副本。
    if ((await readdir(entry.root, { recursive: true })).some((file) => file.split(path.sep).some((part) => part === "node_modules" || part === ".git")))
      throw new Error(`${id} bundles npm packages, which a project's copy can't keep`);
    const relative = `${PROJECT_PLUGINS_DIRECTORY}/${id}`;
    const target = await copyFolder(folder, id);
    await rm(target, { recursive: true, force: true });
    await mkdir(path.dirname(target), { recursive: true });
    await cp(entry.root, target, { recursive: true, verbatimSymlinks: true });
    await this.#copiesChanged(folder);
    return { path: relative, version: entry.version };
  }

  /** 删除项目的插件副本，从而返回安装的插件。 */
  async deleteCopy(folder: string, id: string): Promise<void> {
    await this.ready();
    if (!isPluginId(id)) throw new Error(`Not a plugin id: ${id}`);
    const target = await copyFolder(folder, id);
    if (!(await lstat(target).catch(() => undefined))) throw new Error(`The project has no copy of ${id}`);
    await rm(target, { recursive: true, force: true });
    await this.#copiesChanged(folder);
  }

  /** 现在再读目录的副本，而不是当它的监视者注意到的时候。 */
  async #copiesChanged(folder: string): Promise<void> {
    this.#forgetCopies(await projectFolderKey(folder).catch(() => folder));
    await this.native.closeProject(folder);
    await this.changed(folder);
  }

  /** 目录中所有项目上的插件，或文件要求的插件，以及每个插件是否运行。 */
  async resolve(folder: string): Promise<ProjectPlugins> {
    await this.ready();
    return resolveProjectPlugins({ folder, ...this.scope });
  }

  /** 是否在每个项目中设置插件。 */
  onInEveryProject(id: string): boolean {
    return onInEveryProject(this.scope, id);
  }

  /**
   * 每个项目中，每个新版本的插件，都运行时没有任何允许的；只有适合它的项目。一个新项目从这些开始。
   */
  async everyProject(kind?: ProjectKind): Promise<PluginIndexEntry[]> {
    await this.ready();
    return [...new Set(this.index.entries().map((entry) => entry.id))].sort().flatMap((id) => {
      const entry = this.index.get(id);
      if (!entry || !this.#mayRun(entry) || !this.onInEveryProject(id)) return [];
      return !kind || appWidePluginSuits(entry.manifest.appliesTo, kind) ? [entry] : [];
    });
  }

  /**
   * 已安装的插件是否通过文件确认一个目录的 `activation` 名称，如 Unity 项目的 `ProjectSettings/ProjectVersion.txt`。
   */
  async recognizesFolder(folder: string): Promise<boolean> {
    await this.ready();
    const key = await projectFolderKey(folder).catch(() => undefined);
    if (!key) return false;
    for (const id of new Set(this.index.entries().map((entry) => entry.id))) {
      const entry = this.index.get(id);
      if (!entry || pluginApiIssue(entry.manifest) || this.grants.plugin(id)?.enabled === false) continue;
      const activation = entry.manifest.activation;
      const files = typeof activation === "object" ? activation.files : activation ? undefined : ENGINE_FILES_BEFORE_ACTIVATION[id];
      if (files && await this.#folderHas(key, files)) return true;
    }
    return false;
  }

  /**
   * 每个安装的插件的最新版本，此应用可以运行，并且开着开关。插件在应用本身中添加的什么，如模型提供者和智能体，都来自这些，无论项目打开什么。
   */
  async installed(): Promise<PluginIndexEntry[]> {
    await this.ready();
    return [...new Set(this.index.entries().map((entry) => entry.id))].sort().flatMap((id) => {
      const entry = this.index.get(id);
      return entry && !pluginApiIssue(entry.manifest) && this.grants.plugin(id)?.enabled !== false && this.onInEveryProject(id) ? [entry] : [];
    });
  }

  /**
   * 最新版本的插件，其代码可能运行在项目之外，如关于素材来源：一个应用可以运行，而不是关闭，并且允许它所要求在添加时的一切。
   */
  async appPlugin(id: string): Promise<PluginIndexEntry | undefined> {
    return (await this.everyProject()).find((entry) => entry.id === id);
  }

  /**
   * 项目目录是否有这些文件：root 路径，或 root 的文件的 `*.ext`。答案保存了几秒钟，因为决定项目插件的每次回合和命令都发生。
   */
  async #folderHas(folder: string, files: readonly string[]): Promise<boolean> {
    const key = `${folder}\0${files.join("\0")}`;
    const cached = this.#folderMatches.get(key);
    if (cached && Date.now() - cached.at < FOLDER_MATCH_MS) return cached.has;
    let names: string[] | undefined;
    let has = false;
    for (const file of files) {
      if (file.startsWith("*.")) {
        // 仅文件，如路径，而且无论如何，因为 Windows 工具可以命名为 `Game.UPROJECT`。
        names ??= (await readdir(folder, { withFileTypes: true }).catch(() => [])).flatMap((item) => item.isFile() ? [item.name.toLowerCase()] : []);
        const extension = file.slice(1).toLowerCase();
        has = names.some((name) => name.endsWith(extension) && name.length > extension.length);
      } else has = Boolean((await lstat(path.join(folder, file)).catch(() => undefined))?.isFile());
      if (has) break;
    }
    if (this.#folderMatches.size > 500) this.#folderMatches.clear();
    this.#folderMatches.set(key, { at: Date.now(), has });
    return has;
  }

  /**
   * 最新的版本的插件，其设置状态和行动可能运行：运行，并允许它所要求的一切。连接插件在应用激活中保持配对，仅在每个项目运行时才运行；其他任何可能只是一些项目运行。
   */
  async settingsPlugin(id: string): Promise<PluginIndexEntry | undefined> {
    await this.ready();
    const entry = this.index.get(id);
    if (!entry || !this.#mayRun(entry)) return undefined;
    return entry.manifest.capabilities?.sessions && !this.onInEveryProject(id) ? undefined : entry;
  }

  /** `settingsPlugin` 的插件是其最新版本，用于同时列出全部的插件。 */
  async settingsPlugins(): Promise<Set<string>> {
    await this.ready();
    const ids = new Set<string>();
    for (const id of new Set(this.index.entries().map((entry) => entry.id)))
      if (await this.settingsPlugin(id)) ids.add(id);
    return ids;
  }

  /** 此应用能否运行一个版本，插件并未关闭，而个人允许它所要求的所有内容。 */
  #mayRun(entry: PluginIndexEntry): boolean {
    const grant = this.grants.plugin(entry.id);
    return !pluginApiIssue(entry.manifest) && grant?.enabled !== false && !missingGrants(capabilityGrants(entry.manifest), grant?.allowed ?? []).length;
  }

  /**
   * Home的启动方式（`home.starters`）：插件的快速命令，一个新项目的起始，在 `locale` 中，它只填充提示框；而那些插件，用于启动器 `when` 中的 `project.plugin()`。
   */
  async starters(locale: PluginLocale = "en"): Promise<{ plugins: string[]; commands: ProjectCommand[] }> {
    const commands: ProjectCommand[] = [];
    const entries = await this.everyProject();
    for (const entry of entries)
      for (const command of entry.manifest.contributes?.commands ?? []) {
        const slots = (command.slots ?? []).filter((slot) => slot.slot === "home.starters");
        if (!slots.length || !("prompt" in command.run)) continue;
        commands.push({ id: `${entry.id}:${command.id}`, plugin: entry.id, title: localizePluginString(entry, command.title, locale), slots, run: command.run });
      }
    return { plugins: entries.map((entry) => entry.id), commands };
  }

  /** `folder` 中项目中插件的素材源， `locale` 中。 */
  async assetSources(folder: string, locale: PluginLocale = "en"): Promise<LibrarySource[]> {
    const resolved = await this.resolve(folder);
    if (!resolved.ok) return [];
    const sources: LibrarySource[] = [];
    for (const { entry } of resolved.plugins.filter((plugin) => plugin.status === "active")) {
      if (!entry) continue;
      const text = (value: string) => localizePluginString(entry, value, locale);
      const embedHosts = libraryEmbedHosts(entry.manifest.capabilities?.network);
      for (const source of entry.manifest.contributes?.assetSources ?? [])
        sources.push({
          id: `${entry.id}:${source.id}`,
          plugin: entry.id,
          pluginName: text(entry.manifest.displayName),
          title: text(source.title),
          ...(source.description ? { description: text(source.description) } : {}),
          media: [...source.media],
          ...(source.cacheSeconds !== undefined ? { cacheSeconds: source.cacheSeconds } : {}),
          ...(source.collections ? { collections: source.collections.map((collection) => ({ id: collection.id, title: text(collection.title) })) } : {}),
          ...(embedHosts.length ? { embedHosts } : {}),
        });
    }
    return sources;
  }

  /** 运行一个素材源的 `search` 或 `fetch`；从它所说的错误中获取秘密。 */
  runAssetSource(folder: string, source: string, handler: "search" | "fetch", options: Omit<PluginCallOptions, "folder" | "version">): Promise<unknown> {
    const plugin = source.slice(0, Math.max(0, source.lastIndexOf(":")));
    return this.#redacting(plugin, this.native.runAssetSource(folder, source, handler, options));
  }

  /** `everyProject` 的技能，作为一个新项目的智能体将加载它们。 */
  async everyProjectSkills(kind?: ProjectKind): Promise<PluginSkillRegistration[]> {
    return (await this.everyProject(kind)).flatMap((entry) => entry.skills.map((skill) => skillRegistration(entry, path.join(entry.root, skill.path))));
  }

  /**
   * 项目活动插件的技巧，用于智能体会话加载。
   */
  /** 静态的表态文本，完全如审查的那样；从未评估或本地化。 */
  async instructions(folder: string): Promise<Array<{ plugin: string; text: string }>> {
    const resolved = await this.resolve(folder);
    if (!resolved.ok) throw new Error("Cannot read the project's plugin instructions");
    return resolved.plugins.flatMap((plugin) => {
      const text = plugin.status === "active" ? plugin.entry?.manifest.contributes?.instructions : undefined;
      return text ? [{ plugin: plugin.id, text }] : [];
    });
  }

  async skills(folder: string): Promise<PluginSkillRegistration[]> {
    await this.ready();
    this.#watch(folder);
    const resolved = await this.resolve(folder).catch(() => undefined);
    if (!resolved?.ok) return [];
    const entries = new Map(resolved.plugins.flatMap((plugin) => plugin.entry ? [[plugin.id, plugin.entry] as const] : []));
    return projectSkills(resolved).map((skill) => skillRegistration(entries.get(skill.plugin)!, path.join(skill.root, skill.path)));
  }

  /** 一个插件的数据目录；ids是 `publisher/name`，所以它停留在 `dataDirectory` 下。 */
  dataFolder(id: string): string {
    // IDs也来自路由；只有真实的ID名称是商店内部的目录。
    if (!isPluginId(id)) throw new Error(`Not a plugin id: ${id}`);
    return path.join(this.dataDirectory, ...id.split("/"));
  }

  /**
   * 一个项目的活跃插件的 MCP 服务器，用于启动智能体会话，以插件和服务器独有的名称键入。服务器被忽略，直到它命名的设置被填充为止，并且 URL 位于 `capabilities.network` 之外时，还有一个 HTTP 服务器。
   */
  async mcpServers(folder: string): Promise<Record<string, McpServerDefinition>> {
    await this.ready();
    this.#watch(folder);
    const resolved = await this.resolve(folder).catch(() => undefined);
    if (!resolved?.ok) return {};
    const servers: Record<string, McpServerDefinition> = {};
    for (const plugin of resolved.plugins) {
      const entry = plugin.entry;
      if (plugin.status !== "active" || !entry) continue;
      for (const server of entry.manifest.contributes?.mcpServers ?? []) {
        const definition = await this.#mcpDefinition(entry, server);
        if (definition) servers[pluginMcpServerName(entry.id, server.id)] = definition;
      }
    }
    return servers;
  }

  /** 已安装的插件，一个会话的 MCP 服务器名属于它。 */
  mcpServerPlugin(name: string): string | undefined {
    const prefix = /^plugin-[0-9a-f]{12}-v2-/.exec(name)?.[0];
    if (!prefix) return undefined;
    return this.index.entries().find((entry) => pluginMcpServerName(entry.id, "") === prefix)?.id;
  }

  /** 如何启动插件的 MCP 服务器之一，除非缺少一个设置或一个值打破规则。 */
  async #mcpDefinition(
    entry: PluginIndexEntry,
    server: NonNullable<NonNullable<PluginManifestV2["contributes"]>["mcpServers"]>[number],
    values: ReturnType<PluginValues["forNative"]> = this.values.forNative(entry),
  ): Promise<McpServerDefinition | undefined> {
    const made = await this.#mcpLaunch(entry, server, values);
    return "definition" in made ? made.definition : undefined;
  }

  /** 如何启动插件的 MCP 服务器之一，或者为什么它不能启动。 */
  async #mcpLaunch(
    entry: PluginIndexEntry,
    { setup: _setup, docs: _docs, ...server }: NonNullable<NonNullable<PluginManifestV2["contributes"]>["mcpServers"]>[number],
    values: ReturnType<PluginValues["forNative"]> = this.values.forNative(entry),
  ): Promise<{ definition: McpServerDefinition } | { problem: string; missing?: string[] }> {
    const unset = configReferences(server).filter((name) => values[name] === undefined);
    if (unset.length) return { problem: `Fill in ${unset.map((name) => localizePluginString(entry, entry.manifest.configuration?.[name]?.title ?? name, "en")).join(", ")} in the plugin's settings`, missing: unset };
    const filled = fillConfigReferences(server, values);
    const timeout = filled.timeoutSeconds ? { requestTimeoutMs: filled.timeoutSeconds * 1000 } : {};
    if ("url" in filled) {
      // 设定可以移动终点，但不能越过个人允许的。
      const issue = mcpUrlIssue(filled.url, entry.manifest.capabilities?.network);
      if (issue) return { problem: `${filled.url}: ${issue}` };
      return { definition: {
        url: filled.url,
        ...(filled.headers ? { headers: filled.headers } : {}),
        // 适配器将每个请求都保留在这个来源上，使用 URL 和头像写，并关闭 OAuth 和方向调整。
        allowedOrigins: [new URL(filled.url).origin],
        includeTools: filled.tools,
        ...timeout,
        disabled: false,
      } };
    }
    const { id: _id, title: _title, tools, cwd, timeoutSeconds: _timeout, ...launch } = filled;
    const definition = { ...launch, cwd: path.resolve(entry.root, cwd ?? ".") };
    // 设置的值被检查为显示的值。
    const issue = mcpServerSyntaxIssue(definition);
    if (issue) return { problem: issue };
    const dataFolder = this.dataFolder(entry.id);
    await mkdir(dataFolder, { recursive: true, mode: 0o700 });
    return { definition: {
      ...definition,
      env: { ...definition.env, [PLUGIN_DATA_ENV]: dataFolder },
      literalEnv: true,
      includeTools: tools,
      ...timeout,
      disabled: false,
    } };
  }

  /** 一个插件的 MCP 服务器用于它的设置：一个 HTTP 服务器的 URL 带有保存的设置（从不是什么秘密），以及如何让每个服务器运行。 */
  mcpServerViews(entry: PluginIndexEntry, text: (value: string) => string): NonNullable<StorePlugin["mcpServers"]> {
    const values = this.values.forNative(entry);
    return (entry.manifest.contributes?.mcpServers ?? []).map((server) => ({
      id: server.id,
      title: text(server.title),
      ...("url" in server && configReferences({ url: server.url }).every((name) => values[name] !== undefined) ? { url: fillConfigReferences({ url: server.url }, values).url } : {}),
      ...(server.setup ? { setup: text(server.setup) } : {}),
      ...(server.docs ? { docs: server.docs } : {}),
    }));
  }

  /**
   * 测试一个已安装的插件的 MCP 服务器之一，并带有保存的设置，因为会话会启动它，通过 `probe`。
   * 只有该人允许插件要求的（`settingsPlugin`）时：测试一个进程服务器运行它。
   * 结果以标题（和 URL） 命名服务器，而不是会话名称；不能开始列出要填写的设置（`missingSettings`，在 `locale` 中）；插件的秘密被重编，也因为失败。
   */
  async testMcpServer(id: string, serverId: string, locale: PluginLocale, probe: (name: string, definition: McpServerDefinition) => Promise<PluginMcpResult>): Promise<PluginMcpResult> {
    if (this.safeMode) throw new Error("Plugins stay off in safe mode. Restart OhMyGame normally to test this.");
    const entry = await this.settingsPlugin(id);
    if (!entry) throw new Error("Turn this plugin on in a project and allow what it asks for, then test it");
    const server = entry.manifest.contributes?.mcpServers?.find((item) => item.id === serverId);
    if (!server) throw new Error("This plugin has no such MCP server");
    const made = await this.#mcpLaunch(entry, server);
    if ("problem" in made) return {
      status: "failed", toolCount: 0, message: made.problem,
      ...(made.missing ? { missingSettings: made.missing.map((name) => localizePluginString(entry, entry.manifest.configuration?.[name]?.title ?? name, locale)) } : {}),
    };
    // 它自己的名字，所以测试从来不代表一个会话服务器。
    const name = `${pluginMcpServerName(id, serverId)}-test`;
    const shown = `"${localizePluginString(entry, server.title, locale)}"${"url" in made.definition ? ` (${made.definition.url})` : ""}`;
    const clean = (text: string) => redactCredentials(text.split(`${name}_`).join("").split(`"${name}"`).join(shown).split(name).join(shown), this.values.secrets(id));
    try {
      const result = await probe(name, made.definition);
      return result.message ? { ...result, message: clean(result.message) } : result;
    } catch (cause) {
      throw new Error(clean(cause instanceof Error ? cause.message : String(cause)));
    }
  }

  /**
   * 一个 MCP 草稿服务器，用于尝试。保存的设置，包括秘密，仅针对 `withSaved`：被安装的软件包，并经过审查。任何其他草稿都可以命名一个已安装的插件，以发送到其它地方，这样它就可以得到清单的默认值。
   */
  async draftMcpServer(root: string, serverId: string, { withSaved }: { withSaved: boolean }): Promise<{ definition?: McpServerDefinition; problem?: string; secrets: string[] }> {
    await this.ready();
    // 尝试启动服务器的命令，而安全模式不会运行。
    if (this.safeMode) throw new Error("Plugins stay off in safe mode. Restart OhMyGame normally to test this.");
    const checked = await indexPluginPackage(root);
    if (!checked.ok) throw new Error("Prepare a valid draft before testing");
    const server = checked.entry.manifest.contributes?.mcpServers?.find((item) => item.id === serverId);
    if (!server) throw new Error("MCP server not found in this draft");
    const fields = Object.entries(checked.entry.manifest.configuration ?? {});
    const values = withSaved
      ? this.values.forNative(checked.entry)
      : Object.fromEntries(fields.flatMap(([name, field]) => field.default === undefined ? [] : [[name, field.default]]));
    const secrets = fields.flatMap(([name, field]) => field.type === "secret" && typeof values[name] === "string" ? [values[name] as string] : []);
    const made = await this.#mcpLaunch(checked.entry, server, values);
    return { ...("definition" in made ? { definition: made.definition } : { problem: made.problem }), secrets };
  }

  /**
   * 一个项目的活跃插件的命令，供主机在它们的槽和 `/` 中放置。每个插件都说它是如何运行的：app 运行 protes， URLs，面板和设置本身；工具和本地调用会通过守护进程的命令路径。
   */
  async commands(
    folder: string,
    locale: PluginLocale = "en",
  ): Promise<ProjectCommand[]> {
    await this.ready();
    const resolved = await this.resolve(folder).catch(() => undefined);
    if (!resolved?.ok) return [];
    return resolved.plugins.flatMap((plugin) =>
      plugin.status === "active" && plugin.entry ? entryCommands(plugin.entry, locale) : []);
  }

  /** 一个项目的活跃插件会给它的预览添加什么。 */
  async preview(
    folder: string,
    locale: PluginLocale = "en",
  ): Promise<ProjectPluginPreview> {
    await this.ready();
    const resolved = await this.resolve(folder).catch(() => undefined);
    const preview: ProjectPluginPreview = { devices: [], filters: [], inputMaps: [] };
    if (!resolved?.ok) return preview;
    for (const plugin of resolved.plugins) {
      const entry = plugin.entry;
      if (plugin.status !== "active" || !entry) continue;
      for (const device of entry.manifest.contributes?.previewDevices ?? [])
        preview.devices.push({
          id: `${entry.id}:${device.id}` as ProjectPreviewDevice["id"],
          plugin: entry.id,
          title: localizePluginString(entry, device.title, locale),
          width: device.width,
          height: device.height,
        });
      for (const filter of entry.manifest.contributes?.previewFilters ?? [])
        preview.filters.push({
          id: `${entry.id}:${filter.id}`,
          plugin: entry.id,
          title: localizePluginString(entry, filter.title, locale),
          source: localizePluginString(entry, filter.source, locale),
          colorSpace: filter.colorSpace,
          matrix: filter.matrix,
          ...(filter.offset ? { offset: filter.offset } : {}),
        });
      for (const map of entry.manifest.contributes?.inputMaps ?? [])
        preview.inputMaps.push({
          id: `${entry.id}:${map.id}`,
          plugin: entry.id,
          title: localizePluginString(entry, map.title, locale),
          map: compileInputMap(map),
        });
    }
    return preview;
  }

  /** 将项目中的活动插件放在浏览器面板的新tab页面，在 `locale` 中。 */
  async browserShortcuts(
    folder: string,
    locale: PluginLocale = "en",
  ): Promise<PluginBrowserShortcut[]> {
    await this.ready();
    const resolved = await this.resolve(folder).catch(() => undefined);
    if (!resolved?.ok) return [];
    const shortcuts: PluginBrowserShortcut[] = [];
    for (const plugin of resolved.plugins) {
      const entry = plugin.entry;
      if (plugin.status !== "active" || !entry) continue;
      const pluginTitle = localizePluginString(entry, entry.manifest.displayName, locale);
      for (const shortcut of entry.manifest.contributes?.browserShortcuts ?? [])
        shortcuts.push({ plugin: entry.id, pluginTitle, title: localizePluginString(entry, shortcut.title, locale), url: shortcut.url });
    }
    return shortcuts;
  }

  /** 一个项目的活动插件在 Asset Canvas 中添加什么，在 `locale` 中。 */
  async canvas(
    folder: string,
    locale: PluginLocale = "en",
  ): Promise<ProjectPluginCanvas> {
    await this.ready();
    const resolved = await this.resolve(folder).catch(() => undefined);
    const canvas: ProjectPluginCanvas = { nodes: [] };
    if (!resolved?.ok) return canvas;
    for (const plugin of resolved.plugins) {
      const entry = plugin.entry;
      if (plugin.status !== "active" || !entry) continue;
      const text = (value: string) => localizePluginString(entry, value, locale);
      const pluginName = text(entry.manifest.displayName);
      for (const node of entry.manifest.contributes?.canvasNodes ?? [])
        canvas.nodes.push({
          id: `${entry.id}:${node.id}`,
          plugin: entry.id,
          pluginName,
          title: text(node.title),
          ...(node.description ? { description: text(node.description) } : {}),
          inputs: (node.inputs ?? []).map((input) => ({ ...input, title: text(input.title) })),
          params: pluginParamViews(node.params, text),
          output: node.output,
        });
    }
    return canvas;
  }

  /** 项目活动插件的面板，带有其页面可能要求主机的。 */
  async panels(
    folder: string,
    locale: PluginLocale = "en",
  ): Promise<ProjectPanel[]> {
    await this.ready();
    const resolved = await this.resolve(folder).catch(() => undefined);
    if (!resolved?.ok) return [];
    return resolved.plugins.flatMap((plugin) =>
      plugin.status === "active" && plugin.entry ? entryPanels(plugin.entry, locale) : []);
  }

  /** 插件的激活条目，在项目使用的版本中。 */
  async projectPlugin(folder: string, id: string): Promise<PluginIndexEntry | undefined> {
    const resolved = await this.resolve(folder);
    const plugin = resolved.ok ? resolved.plugins.find((item) => item.id === id) : undefined;
    return plugin?.status === "active" ? plugin.entry : undefined;
  }

  /** 一个项目的主动插件的命令，在项目使用的版本上。 */
  async projectCommand(folder: string, id: string) {
    const at = id.lastIndexOf(":");
    const entry = await this.projectPlugin(folder, id.slice(0, at));
    const command = entry?.manifest.contributes?.commands?.find((item) => item.id === id.slice(at + 1));
    return entry && command ? { entry, command } : undefined;
  }

  /**
   * 插件类型的项目是否可从该类型中的 `ready` 命令中取出一个提示。只有 `{ ready: false }` 的答案会拖住提示：插件关闭、 丢失或失败后永远不会锁定项目。
   */
  async projectReady(
    folder: string,
    type: string,
    locale: PluginLocale = "en",
  ): Promise<{ ready: true } | { ready: false; message?: string; panel: string }> {
    const owner = projectTypePlugin(type);
    if (!owner) return { ready: true };
    await this.ready();
    const resolved = await this.resolve(folder).catch(() => undefined);
    const plugin = resolved?.ok ? resolved.plugins.find((item) => item.id === owner) : undefined;
    const entry = plugin?.status === "active" ? plugin.entry : undefined;
    const check = entry?.manifest.contributes?.projectTypes?.find((item) => `${owner}:${item.id}` === type)?.ready;
    if (!entry || !check) return { ready: true };
    let answer: unknown;
    try {
      answer = await this.native.runCommand(`${owner}:${check.command}`, {
        folder,
        version: entry.version,
        timeoutMs: READY_TIMEOUT_MS,
      });
    } catch {
      return { ready: true };
    }
    if (!answer || typeof answer !== "object" || (answer as { ready?: unknown }).ready !== false) return { ready: true };
    const message = (answer as { message?: unknown }).message;
    return {
      ready: false,
      // `%key%` 信息来自插件的语境文件，以人物语言写成。
      ...(typeof message === "string" && message.trim() ? { message: localizePluginString(entry, message, locale).slice(0, 500) } : {}),
      panel: `${owner}:${check.panel}`,
    };
  }

  /** 设置插件的一些配置；其本地代码的下一个调用会看到它们。 */
  async configure(
    id: string,
    changes: Record<string, string | boolean | null>,
    expected?: PluginConfigurationValues,
  ): Promise<void> {
    await this.ready();
    const entry = this.index.get(id);
    if (!entry) throw new Error(`${id} is not installed`);
    await this.values.update(entry, changes, expected);
    await this.changed();
  }

  /**
   * 当项目插件可能已经改变时运行：安装后，决定，或更改为 `ohmygame.json`。会话会听以重建其工具；每条项目可能受到影响时， `folder` 是 undefined。
   */
  onChange(listener: (folder?: string) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /**
   * 卸载项目中不允许的，并告诉听众。索引的每次修改，决定或项目文件都经过这里，或者通过下面的方法调用它。
   */
  async changed(folder?: string): Promise<void> {
    await this.ready();
    await this.#notify(folder);
  }

  async #notify(folder?: string): Promise<void> {
    await (folder ? this.native.refreshProject(folder) : this.native.refresh());
    for (const listener of this.#listeners) {
      try {
        listener(folder);
      } catch {
        // 收听失败不能阻止其他人。
      }
    }
  }

  async install(root: string) {
    await this.ready();
    const result = await this.index.add(root);
    if (result.ok) await this.changed();
    return result;
  }

  /**
   * 索引应用软件的外掛程序。它们属于 OhMyGame 的，所以安装时可以要求它；启动时，直至启动时仍然关闭。
   */
  async addBundled(directory: string): Promise<PluginPackageResult[]> {
    // `ready()` 运行此功能，因此它只等待文件。
    await this.#load();
    const folders = await readdir(directory, { withFileTypes: true }).catch(
      () => [],
    );
    const replaced = await this.#bundled.bundledReplacements?.();
    const results: PluginPackageResult[] = [];
    for (const folder of folders) {
      if (!folder.isDirectory()) continue;
      const root = path.join(directory, folder.name);
      if (replaced?.size) {
        const checked = await indexPluginPackage(root);
        if (checked.ok && replaced.has(checked.entry.id)) continue;
      }
      const result = await this.index.add(root);
      results.push(result);
      if (!result.ok || !result.entry.id.startsWith("ohmygame/")) continue;
      // 用于持有此目录的版本，或者应用已没有的目录，将启动；安装在分开的版本。
      for (const other of this.index.versions(result.entry.id))
        if (other.version !== result.entry.version) await this.index.verify(other.id, other.version);
      await this.grants.consent(
        result.entry.id,
        // 跨项目会话访问总是需要一个人的明确同意，即使是捆绑的更新。
        capabilityGrants(result.entry.manifest).filter((grant) => grant !== "sessions"),
      );
    }
    // 应用不再带的插件也随之消失，不仅它所带的旧版本，也不管该应用在哪个地方保存。在商店之外，只有应用发布 ohmygame/：在商店里安装了 OhMyGame 的 npm 范围。
    const current = new Set(results.flatMap((result) => result.ok ? [`${result.entry.id}@${result.entry.version}`] : []));
    const store = path.resolve(this.packagesDirectory) + path.sep;
    for (const entry of this.index.entries())
      if (entry.id.startsWith("ohmygame/") && !entry.root.startsWith(store) && !current.has(`${entry.id}@${entry.version}`))
        await this.index.verify(entry.id, entry.version);
    await this.#notify();
    return results;
  }

  /**
   * 提交一个软件包作为当前安装，保留此插件的设置和交换。呼叫者为源代码提供担保。
   */
  installManaged(source: string, { consent = true, before, enableEverywhere = false }: {
    consent?: boolean;
    before?: () => Promise<void>;
    enableEverywhere?: boolean;
  } = {}): Promise<PluginIndexEntry> {
    return this.#onePackageChangeAtATime(async () => {
      await this.ready();
      await before?.();
      return this.#installManaged(source, consent, enableEverywhere);
    });
  }

  async #installManaged(source: string, consent: boolean, enableEverywhere: boolean): Promise<PluginIndexEntry> {
    const checked = await indexPluginPackage(source);
    if (!checked.ok) throw new Error(`Not a valid plugin: ${checked.issues.slice(0, 3).map((issue) => `${issue.path} ${issue.message}`).join("; ")}`);
    const { id, version } = checked.entry;
    const target = path.join(this.packagesDirectory, ...id.split("/"), version);
    const staging = path.join(this.packagesDirectory, `.staging-${randomUUID()}`);
    const previous = path.join(this.packagesDirectory, `.replaced-${randomUUID()}`);
    await mkdir(this.packagesDirectory, { recursive: true });
    let movedAside = false;
    let placed = false;
    let entry: PluginIndexEntry;
    try {
      await cp(source, staging, { recursive: true, verbatimSymlinks: true });
      await mkdir(path.dirname(target), { recursive: true });
      movedAside = await rename(target, previous).then(() => true, (cause: NodeJS.ErrnoException) => {
        if (cause.code === "ENOENT") return false;
        throw cause;
      });
      await rename(staging, target);
      placed = true;
      const result = await this.index.add(target, { replace: true });
      if (!result.ok) throw new Error(`Not a valid plugin: ${result.issues.slice(0, 3).map((issue) => `${issue.path} ${issue.message}`).join("; ")}`);
      entry = result.entry;
    } catch (cause) {
      // 原换的复制品仍在使用中，所以可以追溯。
      if (placed) await rm(target, { recursive: true, force: true });
      if (movedAside) await rename(previous, target);
      throw cause;
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
    if (movedAside) await rm(previous, { recursive: true, force: true });
    if (consent) await this.grants.consent(id, capabilityGrants(entry.manifest));
    if (enableEverywhere && !entry.manifest.activation && this.grants.plugin(id)?.everyProject === undefined)
      await this.grants.setEveryProject(id, true);
    // 在删除文件之前，让主机释放已替换的软件包。
    await this.changed();
    await this.#removeUnindexedPackages(entry);
    return entry;
  }

  /**
   * 安装一个软件包，这些都是 `personal/<name>`，所以不能替换应用或出版商的船。
   */
  async installPersonal(source: string, options: { consent: boolean }): Promise<PluginIndexEntry> {
    const checked = await indexPluginPackage(source);
    if (checked.ok && !checked.entry.id.startsWith(`${PERSONAL_PUBLISHER}/`))
      throw new Error(`The plugin's id must be ${PERSONAL_PUBLISHER}/<name>, not ${checked.entry.id}`);
    return this.installManaged(source, options);
  }

  /**
   * 安装一个从 npm， GitHub 或文件添加的软件包，检查后列出其要求的内容，因此添加它允许并打开它所要的每个项目，除非此人之前关闭它。
   * 它不能取应用或插件构建器使用的名称，除非 `origin` 为它提供担保（`assertAddablePlugin`）。 `before` 先运行，没有其它软件包更改，以取消安装。
   */
  async installAdded(source: string, before?: () => Promise<void>, origin?: PluginOrigin): Promise<PluginIndexEntry> {
    const checked = await indexPluginPackage(source);
    if (checked.ok) assertAddablePlugin(checked.entry.id, origin);
    return this.installManaged(source, { consent: true, before, enableEverywhere: true });
  }

  /** 合并现有的多版本存储，保留最新有效的管理版本。 */
  async #consolidateManagedVersions(): Promise<void> {
    const packages = new Map<string, PluginIndexEntry[]>();
    for (const entry of this.index.entries()) {
      if (entry.root !== path.resolve(this.packagesDirectory, ...entry.id.split("/"), entry.version)) continue;
      const versions = packages.get(entry.id) ?? [];
      versions.push(entry);
      packages.set(entry.id, versions);
    }
    // compat：一旦不支持附带版本的存储，便放弃此密码。
    for (const [id, versions] of packages) {
      if (versions.length < 2) continue;
      try {
        for (const entry of versions) {
          if (!(await this.index.verify(id, entry.version))) continue;
          await this.index.removeVersions(versions.filter((other) => other !== entry));
          await this.#removeUnindexedPackages(entry);
          break;
        }
      } catch (error) {
        this.logs.add(id, { level: "warn", source: "host", text: `Could not consolidate installed plugin versions: ${String(error)}` });
      }
    }
  }

  /** 替换后清理此插件的管理目录。 */
  async #removeUnindexedPackages(entry: PluginIndexEntry): Promise<void> {
    const parent = path.dirname(entry.root);
    try {
      for (const version of await readdir(parent, { withFileTypes: true })) {
        if (version.isDirectory() && isPluginVersion(version.name) && !this.index.get(entry.id, version.name))
          await rm(path.join(parent, version.name), { recursive: true, force: true, maxRetries: 3 });
      }
    } catch (error) {
      this.logs.add(entry.id, { level: "warn", source: "host", text: `Could not remove an older plugin package: ${String(error)}` });
    }
  }

  /**
   * 解禁一个版本，或者每个版本。最后一个版本将插件的授予权随它而去，除非 `keepData`，其设置和数据目录；保存，后一个安装会再次找到它们。
   */
  uninstall(id: string, version?: string, options: { keepData?: boolean; beforeLast?: () => Promise<void> } = {}): Promise<void> {
    return this.#onePackageChangeAtATime(async () => {
      await this.ready();
      const versions = this.index.versions(id);
      if (versions.length && (version === undefined || (versions.length === 1 && versions[0]!.version === version))) await options.beforeLast?.();
      await this.#uninstall(id, version, options.keepData ?? false);
    });
  }

  /** 插件的日志，它保存的秘密和任何形状像证书编辑。 */
  log(id: string): PluginLogView {
    return { entries: this.logs.read(id), quarantined: this.native.quarantined(id) };
  }

  /** 什么样的不包含一个版本，或每个版本，去掉和离开。 */
  async uninstallPreview(id: string, version?: string): Promise<Omit<PluginUninstallPreview, "projects">> {
    await this.ready();
    const removed = version
      ? [this.index.get(id, version)].filter((entry) => entry !== undefined)
      : this.index.versions(id);
    const last = removed.length > 0 && removed.length === this.index.versions(id).length;
    return {
      last,
      settings: last ? this.values.count(id) : 0,
      dataBytes: last ? await folderBytes(this.dataFolder(id)) : 0,
      projectFiles: [...new Set(removed.flatMap((entry) => entry.manifest.projectFiles ?? []))].sort(),
    };
  }

  /** 安装和取消设置共享目录，所以不能删除另一个刚刚放的。 */
  #onePackageChangeAtATime<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#packageChanges.then(work);
    this.#packageChanges = run.catch(() => undefined);
    return run;
  }

  async #uninstall(id: string, version: string | undefined, keepData: boolean): Promise<void> {
    await this.ready();
    const removed = version
      ? [this.index.get(id, version)].filter((entry) => entry !== undefined)
      : this.index.versions(id);
    if (!removed.length) return;
    await this.index.remove(id, version);
    const last = !this.index.versions(id).length;
    if (last) {
      await this.grants.forget(id);
      if (!keepData) await this.values.forget(id);
    }
    // 主机在文件走之前就放走了已删除的版本。
    await this.changed();
    for (const entry of removed) {
      const inside = path.relative(this.packagesDirectory, entry.root);
      if (inside && !inside.startsWith("..") && !path.isAbsolute(inside))
        await rm(entry.root, { recursive: true, force: true });
    }
    if (last && !keepData) {
      await rm(this.dataFolder(id), { recursive: true, force: true });
      this.logs.forget(id);
    }
  }

  /** 丢弃上次版本未安装时保存的内容，以免来自别处的软件包拿走ID。 */
  async forgetKeptData(id: string): Promise<void> {
    await this.ready();
    if (this.index.versions(id).length) return;
    await this.values.forget(id);
    await rm(this.dataFolder(id), { recursive: true, force: true });
    this.logs.forget(id);
  }

  /** 记录安装时允许的状态；一个新的插件开始。 */
  async consent(id: string, allowed: readonly string[]): Promise<void> {
    await this.ready();
    // 允许的属于一个已安装的插件，所以一个后来在其id问世下添加的包再次出现。
    if (!this.index.get(id)) throw new Error(`${id} is not installed`);
    await this.grants.consent(id, allowed);
    await this.changed();
  }

  /**
   * 打开或关闭每个项目中的插件；设置它的项目本身保留它。打开它就可以满足它的要求。
   */
  async setEveryProject(id: string, on: boolean): Promise<void> {
    await this.ready();
    const entry = this.index.get(id);
    if (!entry) throw new Error(`${id} is not installed`);
    if (on) await this.grants.consent(id, capabilityGrants(entry.manifest));
    await this.grants.setEveryProject(id, on);
    await this.changed();
  }

  /** 停止崩溃后再次启动插件。 */
  async restart(id: string): Promise<void> {
    await this.ready();
    if (this.safeMode) throw new Error("Plugins stay off in safe mode. Restart OhMyGame normally to turn one on.");
    this.native.release(id);
    await this.changed();
  }

  /** 打开或关闭项目中安装的插件。 */
  async setProjectPlugin(
    folder: string,
    id: string,
    on: boolean,
    options: { initialType?: string } = {},
  ): Promise<void> {
    await this.ready();
    await setProjectPlugin({ folder, id, on, ...options, ...this.scope });
    await this.changed(folder);
  }

  async close(): Promise<void> {
    await Promise.all(
      [...this.#watchers.keys()].map((folder) => this.#unwatch(folder)),
    );
    for (const folder of [...this.#copies.keys()]) this.#forgetCopies(folder);
    await this.native.dispose();
  }

  /**
   * 停止观看一个项目及其主机，如删除时一样。正在等待发送的监视器报告被删除；一个已经在路上完成。
   */
  async closeProject(folder: string): Promise<void> {
    await this.#unwatch(folder);
    this.#forgetCopies(await projectFolderKey(folder).catch(() => folder));
    await this.native.closeProject(folder);
  }

  /**
   * 监视目录，而不是文件：原子保存替换文件。修改为 `ohmygame.json` 时，由手动、 git 或智能体计算为项目插件的更改。
   */
  #watch(folder: string) {
    if (this.#watchers.has(folder)) return;
    try {
      const watcher = watch(folder, { persistent: false }, (_event, name) => {
        if (name !== null && String(name) !== PROJECT_FILE_NAME) return;
        const watched = this.#watchers.get(folder);
        if (watched?.watcher !== watcher) return;
        clearTimeout(watched.timer);
        watched.timer = setTimeout(() => {
          watched.timer = undefined;
          watched.report = this.changed(folder).catch(() => {});
        }, 200);
      });
      // 一个失败的监视器仍然发送它所看到的；下一个给 `#watch` 的呼叫开始一个新的。
      watcher.on("error", () => {
        watcher.close();
        if (this.#watchers.get(folder)?.watcher === watcher)
          this.#watchers.delete(folder);
      });
      this.#watchers.set(folder, { watcher });
    } catch {
      // 一个无法被观看的目录仍然有效；编辑显示下个会话。
    }
  }

  /**
   * 停止查看目录：放弃它仍然欠下的报告，等待它已经发送的。
   */
  async #unwatch(folder: string): Promise<void> {
    const watched = this.#watchers.get(folder);
    if (!watched) return;
    clearTimeout(watched.timer);
    watched.watcher.close();
    this.#watchers.delete(folder);
    await watched.report;
  }

  #tool(
    entry: PluginIndexEntry,
    tool: NonNullable<
      NonNullable<PluginIndexEntry["manifest"]["contributes"]>["tools"]
    >[number],
    name: string,
    folder: string,
    turn: (() => string | undefined) | undefined,
  ): ToolDefinition {
    const parameters = this.#schema(entry, tool.input);
    const output = tool.output ? this.#schema(entry, tool.output) : undefined;
    return {
      name,
      label: `${localizePluginString(entry, entry.manifest.displayName, "en")}: ${tool.name}`,
      description: localizePluginString(entry, tool.description, "en"),
      parameters,
      ...(output ? { outputSchema: output } : {}),
      namespace: { name: entry.id.replace("/", "__") },
      execute: async (
        toolCallId,
        input,
        signal,
        onUpdate,
      ): Promise<AgentToolResult<unknown>> => {
        const value = await this.callTool(entry, tool.name, {
          folder,
          input,
          signal,
          onProgress: (message, url) =>
            onUpdate?.({
              content: [{ type: "text", text: url ? `${message}\n${url}` : message }],
              details: { plugin: entry.id, tool: tool.name, progress: message, ...(url ? { url } : {}) },
            }),
          turn: turn?.() ?? toolCallId,
        });
        const text =
          typeof value === "string"
            ? value
            : (JSON.stringify(value ?? null, null, 2) ?? "null");
        return {
          content: [
            {
              type: "text",
              text:
                text.length > TOOL_TEXT_MAX_CHARS
                  ? `${text.slice(0, TOOL_TEXT_MAX_CHARS)}\n… (cut at ${TOOL_TEXT_MAX_CHARS} characters)`
                  : text,
            },
          ],
          details: { plugin: entry.id, tool: tool.name },
          ...(output ? { structuredContent: value as never } : {}),
        };
      },
    };
  }

  /**
   * 运行一个插件工具，并使用其输入，其结果会对照其显示名称的图案进行检查。智能体和命令通过这里同时调用工具。
   */
  async callTool(
    entry: PluginIndexEntry,
    name: string,
    options: Omit<PluginCallOptions, "version">,
  ): Promise<unknown> {
    // 在版本更改之前所做的一个会话，不能用这个版本的策略运行新代码。
    return this.#checkedTool(entry, entry.id, name, options.input, (tool, input) => {
      const declared = entry.manifest.contributes?.tools?.find((item) => item.name === tool);
      if (declared?.panel) {
        if (!this.#pageTools) return Promise.reject(new Error(`${entry.id}'s ${tool} runs in its panel, which only the app's window can show`));
        return this.#pageTools(entry, { name: tool, panel: declared.panel, ...(declared.timeoutSeconds ? { timeoutSeconds: declared.timeoutSeconds } : {}) }, { ...options, input });
      }
      return this.#redacting(entry.id, this.native.callTool(`${entry.id}:${tool}`, { ...options, input, version: entry.version }));
    });
  }

  #pageTools: PageToolRunner | undefined;

  /** 面板解答工具如何到达其页面：通过项目的打开窗口。 */
  servePageTools(run: PageToolRunner): void {
    this.#pageTools = run;
  }

  /**
   * 运行一个运行插件代码的命令。一个工具命令的 `input`，从页面或清单中，由工具检查；一个本地命令只有在它宣布一个计划时才接受输入。
   */
  async runCommand(
    entry: PluginIndexEntry,
    command: PluginCommand,
    options: Pick<PluginCallOptions, "folder" | "input" | "onProgress" | "build">,
  ): Promise<unknown> {
    const id = `${entry.id}:${command.id}`;
    return this.#checkedCommand(entry, entry.id, command, options.input, {
      tool: (tool, input) => this.callTool(entry, tool, { ...options, input }),
      native: (input) => this.#redacting(entry.id, this.native.runCommand(id, { ...options, version: entry.version, ...(input === undefined ? {} : { input }) })),
    });
  }

  /**
   * 运行插件构建器草稿的工具，命令或钩子之一，检查为 `callTool` 和 `runCommand` 检查一个已安装的插件，但在其草稿 id 下，在它自己的主机范围（`NativePlugins.callDraft`） 中。
   */
  async runDraft(entry: PluginIndexEntry, target: DraftRunTarget, options: {
    id: string;
    scope: string;
    folder: string;
    dataFolder: string;
    input?: unknown;
    signal?: AbortSignal;
  }): Promise<unknown> {
    const tool = (name: string, given: unknown) => this.#checkedTool(entry, options.id, name, given, (name, input) =>
      entry.manifest.contributes?.tools?.find((item) => item.name === name)?.panel
        ? Promise.reject(new PluginCommandInputError(`${name} is answered by the draft's panel, not its native code; try it from the panel's preview`))
        : this.native.callDraft(entry, { ...options, input, tool: name }));
    if ("tool" in target) return tool(target.tool, options.input);
    if ("command" in target) {
      const command = entry.manifest.contributes?.commands?.find((item) => item.id === target.command);
      if (!command) throw new PluginCommandInputError(`${options.id} does not declare a command named ${target.command}`);
      return this.#checkedCommand(entry, options.id, command, options.input, {
        tool,
        native: (input) => this.native.callDraft(entry, { ...options, input, command: (command.run as { native: string }).native }),
      });
    }
    if (!(manifestHooks(entry.manifest) as readonly string[]).includes(target.hook))
      throw new PluginCommandInputError(`${options.id} doesn't hear ${target.hook}`);
    return this.native.callDraft(entry, { ...options, input: options.input ?? {}, hook: target.hook });
  }

  /** 工具的输入和结果与它的 `call` 周围的图案核对； `plugin` 错误地命名它。 */
  async #checkedTool(entry: PluginIndexEntry, plugin: string, name: string, given: unknown,
    call: (tool: string, input: unknown) => Promise<unknown>): Promise<unknown> {
    const tool = entry.manifest.contributes?.tools?.find((item) => item.name === name);
    if (!tool) throw new Error(`${plugin} does not declare a tool named ${name}`);
    const id = `${plugin}:${name}`;
    const input = this.#schema(entry, tool.input);
    if (!Check(input, given ?? {})) throw new PluginToolSchemaError(id, "input", input, given ?? {});
    const value = await call(tool.name, given ?? {});
    const output = tool.output ? this.#schema(entry, tool.output) : undefined;
    if (output && !Check(output, value)) throw new PluginToolSchemaError(id, "output", output, value);
    return value;
  }

  /** 命令的输入按其 `run` 的表示进行检查，然后将其给它运行的工具或本地代码。 */
  async #checkedCommand(entry: PluginIndexEntry, plugin: string, command: PluginCommand, given: unknown, run: {
    tool: (tool: string, input: unknown) => Promise<unknown>;
    native: (input: unknown) => Promise<unknown>;
  }): Promise<unknown> {
    const id = `${plugin}:${command.id}`;
    if ("tool" in command.run) return run.tool(command.run.tool, given ?? command.run.input ?? {});
    if (!("native" in command.run)) throw new PluginCommandInputError(`${id} runs in the app`);
    if (!command.run.input) {
      if (given !== undefined) throw new PluginCommandInputError(`${id} takes no input`);
      return run.native(undefined);
    }
    const schema = this.#schema(entry, command.run.input);
    const input = given ?? {};
    if (!Check(schema, input)) throw new PluginToolSchemaError(id, "input", schema, input);
    return run.native(input);
  }

  /** 插件的错误如其日志一样到达一个土司、一个页面或一个智能体，并取出其秘密。 */
  async #redacting<T>(plugin: string, call: Promise<T>): Promise<T> {
    try {
      return await call;
    } catch (cause) {
      if (cause instanceof Error) cause.message = redactCredentials(cause.message, this.values.secrets(plugin));
      throw cause;
    }
  }

  /** 一种其图谋无法读取的工具仍然显示，并说为什么它不能运行。 */
  #broken(
    entry: PluginIndexEntry,
    tool: string,
    name: string,
    error: unknown,
  ): ToolDefinition {
    const message = error instanceof Error ? error.message : String(error);
    return {
      name,
      label: `${entry.id}: ${tool}`,
      description: `Unavailable: ${message}`,
      parameters: { type: "object", properties: {} } as unknown as TSchema,
      execute: () => {
        throw new Error(`${entry.id} can't run ${tool}: ${message}`);
      },
    };
  }

  /** 索引的图案检查并保存了数据包的字节。 */
  #schema(entry: PluginIndexEntry, file: string): TSchema {
    const schema = entry.toolSchemas?.[file];
    if (!schema) throw new Error(`${file} was not indexed`);
    return structuredClone(schema) as unknown as TSchema;
  }
}

/** 如果项目保留了插件的副本，当途中的目录是链接时会拒绝，这样会引出项目。 */
async function copyFolder(folder: string, id: string): Promise<string> {
  let current = folder;
  for (const part of [...PROJECT_PLUGINS_DIRECTORY.split("/"), id.split("/")[0]!]) {
    current = path.join(current, part);
    const info = await lstat(current).catch(() => undefined);
    if (!info) break;
    if (!info.isDirectory()) throw new Error(`${path.relative(folder, current).split(path.sep).join("/")} isn't a folder in the project`);
  }
  return path.join(folder, ...PROJECT_PLUGINS_DIRECTORY.split("/"), ...id.split("/"));
}
