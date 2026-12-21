import { PLUGIN_BROWSER_LIMIT, PLUGIN_BROWSER_WINDOW_MS } from "../../../shared/contracts/browser.js";
import { createHash } from "node:crypto";
import type { PluginSessionRequest } from "../../../shared/plugins/plugin-sessions.js";
import { isPluginSettingsCommand, pluginSettingsView, readPluginSettingsStatus } from "../../../shared/plugins/plugin-settings.js";
import { mkdir } from "node:fs/promises";
import type { PluginGameBridge } from "./plugin-game-bridge.js";
import type {
  ExtensionHostPlugin,
  PluginBuild,
  PluginConfigurationValues,
  PluginModelsHostRequest,
  ProjectTypeHook,
} from "../../../shared/contracts/extension-host-protocol.js";
import type { CanvasNodeDefinition } from "../../../shared/canvas/canvas-plugin-nodes.js";
import { projectTypePlugin } from "../../../shared/project/project-file.js";
import { manifestHooks } from "../../../shared/plugins/plugin-hooks.js";
import {
  ExtensionHostError,
  type ExtensionHosts,
  type ExtensionHostStatus,
} from "../../extension-hosts.js";
import { indexPluginPackage, type PluginIndex, type PluginIndexEntry } from "./plugin-index.js";
import {
  projectFolderKey,
  type ProjectPlugins,
  type ProjectPluginStatus,
} from "../project/project-plugins.js";

const seconds = (value: number | undefined) =>
  value === undefined ? undefined : value * 1000;

// 运行插件的本地代码用于项目。
// 每一次通话都会对照项目要求的以及个人在其目录中允许的，只有工具和命令可以运行的列表声明。
// 插件的代码只有在磁盘上其包仍然与索引匹配后才加载，所以安装后更改的包再次检查，再问是否想要更多。

export interface PluginCallOptions {
  /** 呼叫要的项目目录。 */
  folder: string;
  input?: unknown;
  signal?: AbortSignal;
  timeoutMs?: number;
  onProgress?: (message: string, url?: string) => void;
  /** 智能体转过电话是属于他的。 */
  turn?: string;
  /** 呼叫者所期望的版本；如果项目继续运行，则拒绝调用。 */
  version?: string;
  /** 网建立所求命令。 */
  build?: PluginBuild;
}

export interface NativePluginStatus {
  id: string;
  version: string;
  status: ProjectPluginStatus;
  quarantined: boolean;
  /** 其本地代码是否在项目主机中加载。 */
  loaded: boolean;
}

const unavailable = (message: string) =>
  new ExtensionHostError("unavailable", message);

/** `publisher/name:item` 拆分为插件和项目。 */
function qualified(value: string): [string, string] {
  const separator = value.lastIndexOf(":");
  if (separator < 1) throw unavailable(`${value} is not publisher/name:id`);
  return [value.slice(0, separator), value.slice(separator + 1)];
}

function hostPlugin(entry: PluginIndexEntry, dataFolder: string): ExtensionHostPlugin {
  const { manifest } = entry;
  return {
    id: entry.id,
    version: entry.version,
    root: entry.root,
    dataFolder,
    entry: manifest.entrypoints!.native!,
    // 一个面板回答的工具是页面的，而不是本地代码的。
    tools: (manifest.contributes?.tools ?? []).filter((tool) => !tool.panel).map((tool) => tool.name),
    // 一个画布节点的代码，一个素材来源的，也是命令处理器。
    commands: [...new Set([
      ...(manifest.contributes?.commands ?? []).flatMap((command) =>
        "native" in command.run ? [command.run.native] : [],
      ),
      ...(manifest.contributes?.canvasNodes ?? []).map((node) => node.run.native),
      ...(manifest.contributes?.assetSources ?? []).flatMap((source) => [source.search, source.fetch]),
    ])],
    projectTypes: (manifest.contributes?.projectTypes ?? []).map(
      (type) => type.id,
    ),
    game: manifest.capabilities?.game === true,
    models: manifest.capabilities?.models === true,
    panels: Boolean(manifest.contributes?.panels?.length),
    hooks: [...manifestHooks(manifest)],
  };
}

/** 属于无项目调用的主机范围，如插件设置。 */
const APP_SCOPE = "app";
/** 插件构建器草稿的主机范围， `draft:<workspace id>`；见 `callDraft`。 */
export const DRAFT_SCOPE_PREFIX = "draft:";

export class NativePlugins {
  readonly #browserOpens = new Map<string, number[]>();
  readonly #index: PluginIndex;
  readonly #resolve: (folder: string) => Promise<ProjectPlugins>;
  readonly #appPlugin: (id: string) => Promise<PluginIndexEntry | undefined>;
  readonly #settingsPlugin: (id: string) => Promise<PluginIndexEntry | undefined>;
  readonly #hosts: ExtensionHosts;

  readonly #configuration:
    | ((entry: PluginIndexEntry) => PluginConfigurationValues)
    | undefined;

  #persistentList: (() => Promise<PluginIndexEntry[]>) | undefined;
  #persistentTimer: ReturnType<typeof setTimeout> | undefined;
  #reconciling: Promise<void> = Promise.resolve();
  #disposed = false;
  readonly #persistent = new Map<string, { fingerprint: string; generation: number | undefined; release: () => void }>();
  readonly #retries = new Map<string, { count: number; after: number }>();
  /** 每个插件的应用激活的指纹是其设置上次运行时的指纹。 */
  readonly #settingsActivations = new Map<string, string>();

  readonly #dataFolder: (id: string) => string;
  readonly #configure?: (id: string, changes: Record<string, string | boolean | null>, expected: PluginConfigurationValues) => Promise<void>;

  constructor(options: {
    index: PluginIndex;
    /** 项目目录中哪些插件正在运行，以及每个插件是否运行。 */
    resolve: (folder: string) => Promise<ProjectPlugins>;
    /** 插件的版本，可能运行外部项目，如果有的话：打开，并允许它要求的。 */
    appPlugin?: (id: string) => Promise<PluginIndexEntry | undefined>;
    /** 设置状态和动作可能运行的版本：在任何项目中运行，并允许它要求的。 */
    settingsPlugin?: (id: string) => Promise<PluginIndexEntry | undefined>;
    hosts: ExtensionHosts;
    /** 调用所携带的插件的 `configuration` 值。 */
    configuration?: (entry: PluginIndexEntry) => PluginConfigurationValues;
    /** 插件的数据目录；每次通话前制作。 */
    dataFolder: (id: string) => string;
    configure?: (id: string, changes: Record<string, string | boolean | null>, expected: PluginConfigurationValues) => Promise<void>;
  }) {
    this.#index = options.index;
    this.#resolve = options.resolve;
    this.#appPlugin = options.appPlugin ?? (async () => undefined);
    this.#settingsPlugin = options.settingsPlugin ?? this.#appPlugin;
    this.#hosts = options.hosts;
    this.#configuration = options.configuration;
    this.#dataFolder = options.dataFolder;
    this.#configure = options.configure;
  }

  /** 在项目中调用一个名为 `publisher/name:tool` 的工具。 */
  async callTool(tool: string, options: PluginCallOptions): Promise<unknown> {
    const [id, name] = qualified(tool);
    const { key, entry } = await this.#ready(options.folder, id);
    if (options.version && options.version !== entry.version)
      throw unavailable(
        `${id} is now ${entry.version}; this tool was for ${options.version}. Try again in a new turn.`,
      );
    const declared = entry.manifest.contributes?.tools?.find((item) => item.name === name);
    if (!declared) throw unavailable(`${id} does not declare a tool named ${name}`);
    return this.#hosts.invoke({
      ...(await this.#call(key, entry, { ...options, timeoutMs: options.timeoutMs ?? seconds(declared.timeoutSeconds) })),
      tool: name,
    });
  }

  /** 运行一个名为 `publisher/name:command` 的命令，其 `run` 是本地的。 */
  async runCommand(
    command: string,
    options: PluginCallOptions,
  ): Promise<unknown> {
    const [id, commandId] = qualified(command);
    const { key, entry } = await this.#ready(options.folder, id);
    if (isPluginSettingsCommand(entry.manifest, commandId))
      throw unavailable("Connection settings commands run only from the plugin's settings");
    if (options.version && options.version !== entry.version)
      throw unavailable(
        `${id} is now ${entry.version}; this command was for ${options.version}. Try again.`,
      );
    const run = entry.manifest.contributes?.commands?.find(
      (item) => item.id === commandId,
    )?.run;
    if (!run || !("native" in run))
      throw unavailable(`${id} has no native command named ${commandId}`);
    return this.#hosts.invoke({
      ...(await this.#call(key, entry, { ...options, timeoutMs: options.timeoutMs ?? seconds(run.timeoutSeconds) })),
      command: run.native,
    });
  }

  /** 仅在本地宣布的设置动作运行于此，在持续应用激活中。 */
  async runSettingsCommand(id: string, command: string, locale: string) {
    const { key, entry } = await this.#ready(APP_SCOPE, id, true);
    const fingerprint = this.#fingerprint(entry);
    const initialConfiguration = this.#configuration?.(entry) ?? {};
    const view = pluginSettingsView(entry.manifest);
    if (!view || !isPluginSettingsCommand(entry.manifest, command))
      throw unavailable(`${id} does not declare that settings action`);
    const run = entry.manifest.contributes?.commands?.find((item) => item.id === command)?.run;
    if (!run || !("native" in run) || run.build || run.changesFiles !== false)
      throw unavailable("Settings actions must be native commands without project file changes or builds");
    // 运行中的激活开始于其他设置或赠款再次启动。
    const previous = this.#settingsActivations.get(id);
    if (previous !== undefined && previous !== fingerprint && !entry.manifest.capabilities?.sessions) await this.#hosts.deactivate(APP_SCOPE, id);
    this.#settingsActivations.set(id, fingerprint);
    const value = await this.#hosts.invoke({
      ...(await this.#call(key, entry, { folder: APP_SCOPE, input: { locale: locale === "zh-CN" ? "zh-CN" : "en" }, timeoutMs: 10_000 }, true)),
      command: run.native,
    });
    // 在同步命令完成后，还要重新检查 grants/configuration。
    const current = await this.#active(APP_SCOPE, id, true);
    if (this.#fingerprint(current) !== fingerprint) throw unavailable("Plugin settings changed during the request");
    const status = readPluginSettingsStatus(value, view);
    const patch = (value as { configuration?: unknown }).configuration;
    if (patch === undefined) return status;
    // 只有明确的局部动作才能保存其可见的，已声明的字段。状态读取时无法写入。
    if (command === "settings-status" || !this.#configure || !patch || typeof patch !== "object" || Array.isArray(patch)) throw unavailable("Configuration changes require an explicit settings action");
    const changes = Object.entries(patch);
    if (!changes.length || changes.length > 100 || changes.some(([name, value]) => !view.fields.includes(name) || (entry.manifest.configuration?.[name]?.type === "secret" && !entry.manifest.capabilities?.secrets) || !(value === null || typeof value === "boolean" || (typeof value === "string" && value.length <= 4096)))) throw unavailable("Invalid settings configuration changes");
    await this.#configure(id, Object.fromEntries(changes) as Record<string, string | boolean | null>, initialConfiguration);
    return { ...status, configurationChanged: true };
  }

  /**
   * 运行一个画布节点， `publisher/name:node`，在项目使用的版本中： `prepare` 对照该节点的定义检查呼叫，并返回其代码得到的。
   */
  async runCanvasNode<T>(
    node: string,
    options: Omit<PluginCallOptions, "input"> & {
      prepare: (definition: CanvasNodeDefinition, entry: PluginIndexEntry) => Promise<unknown>;
      result: (value: unknown, definition: CanvasNodeDefinition) => Promise<T>;
    },
  ): Promise<T> {
    const [id, nodeId] = qualified(node);
    const { key, entry } = await this.#ready(options.folder, id);
    const definition = entry.manifest.contributes?.canvasNodes?.find(
      (item) => item.id === nodeId,
    );
    if (!definition) throw unavailable(`${id} ${entry.version} has no canvas node ${nodeId}`);
    const input = await options.prepare(definition, entry);
    const value = await this.#hosts.invoke({
      ...(await this.#call(key, entry, { ...options, input, timeoutMs: options.timeoutMs ?? seconds(definition.run.timeoutSeconds) })),
      command: definition.run.native,
    });
    return options.result(value, definition);
  }

  /**
   * 在 `folder` 的项目中运行一个素材源的 `search` 或 `fetch`， `publisher/name:source`，在项目使用的版本。
   */
  async runAssetSource(
    folder: string,
    source: string,
    handler: "search" | "fetch",
    options: Omit<PluginCallOptions, "folder" | "version">,
  ): Promise<unknown> {
    const [id, sourceId] = qualified(source);
    const { key, entry } = await this.#ready(folder, id);
    const definition = entry.manifest.contributes?.assetSources?.find((item) => item.id === sourceId);
    if (!definition) throw unavailable(`${id} ${entry.version} has no asset source ${sourceId}`);
    return this.#hosts.invoke({
      ...(await this.#call(key, entry, { ...options, folder, timeoutMs: options.timeoutMs ?? seconds(definition.timeoutSeconds) })),
      command: definition[handler],
    });
  }

  /**
   * 一个项目的画布节点的软件包，所以一个发行的输出不为另一个发行的，发行的输入则宣布。
   */
  async canvasNodePackage(folder: string, node: string): Promise<{ package: string; inputs: string[] }> {
    const [id, nodeId] = qualified(node);
    const entry = await this.#active(await projectFolderKey(folder), id);
    const definition = entry.manifest.contributes?.canvasNodes?.find((item) => item.id === nodeId);
    return { package: `${entry.version}:${entry.digest}`, inputs: definition?.inputs?.map((input) => input.id) ?? [] };
  }

  /** 运行项目类型 `publisher/name:type` 的钩子，由项目插件贡献。 */
  async projectTypeHook(
    type: string,
    hook: ProjectTypeHook,
    options: PluginCallOptions,
  ): Promise<unknown> {
    const id = projectTypePlugin(type);
    if (!id) throw unavailable(`${type} is one of the app's own types`);
    const typeId = type.slice(id.length + 1);
    const { key, entry } = await this.#ready(options.folder, id);
    if (
      !entry.manifest.contributes?.projectTypes?.some(
        (item) => item.id === typeId,
      )
    )
      throw unavailable(`${id} ${entry.version} has no project type ${typeId}`);
    return this.#hosts.invoke({
      ...(await this.#call(key, entry, options)),
      projectType: `${typeId}:${hook}`,
    });
  }

  /** 运行一个事件的插件处理器，其清单的 `contributes.hooks` 列表。 */
  async hook(id: string, event: string, options: PluginCallOptions): Promise<unknown> {
    const { key, entry } = await this.#ready(options.folder, id);
    if (options.version && options.version !== entry.version)
      throw unavailable(`${id} is now ${entry.version}; this hook was for ${options.version}`);
    if (!(manifestHooks(entry.manifest) as readonly string[]).includes(event))
      throw unavailable(`${id} ${entry.version} doesn't hear ${event}`);
    return this.#hosts.invoke({
      ...(await this.#call(key, entry, options)),
      hook: event,
    });
  }

  /**
   * 卸载一个项目不再允许的：插件它停止了请求，移动到另一个版本，或者被关闭或取消。在 `ohmygame.json` 或被更改后拨打。
   */
  async refreshProject(folder: string): Promise<void> {
    const key = await projectFolderKey(folder).catch(() => folder);
    const loaded = this.#hosts.active(key);
    if (!Object.keys(loaded).length) return;
    const resolved = await this.#resolve(key).catch(() => undefined);
    const allowed = new Map(
      resolved?.ok
        ? resolved.plugins
            .filter((plugin) => plugin.status === "active")
            .map((plugin) => [plugin.id, plugin.version])
        : [],
    );
    await Promise.all(
      Object.entries(loaded)
        .filter(([id, plugin]) => allowed.get(id) !== plugin.version)
        .map(([id]) => this.#hosts.deactivate(key, id)),
    );
  }

  /** `refreshProject` 用于每个有运行中主机的项目，以及应用的自有项目。 */
  async refresh(): Promise<void> {
    await Promise.all(
      this.#hosts
        .scopes()
        // 插件构建器草稿主机对它的工作区的答案，它会随着草稿的更改而重新启动它。
        .filter((scope) => !scope.startsWith(DRAFT_SCOPE_PREFIX))
        .map((scope) => scope === APP_SCOPE ? this.#refreshApp() : this.refreshProject(scope)),
    );
    await this.#reconcile();
  }

  /** 卸载应用插件关闭，不再允许，或移动到另一个版本。 */
  async #refreshApp(): Promise<void> {
    await Promise.all(Object.entries(this.#hosts.active(APP_SCOPE)).map(async ([id, plugin]) => {
      const app = await this.#appPlugin(id).catch(() => undefined);
      // 每个项目的插件运行在这里，用于它的设置，并保留它从不相关的更改中开始的动作；它自己的新版本，设置或授予再次启动它。
      const settings = app ? undefined : await this.#settingsPlugin(id).catch(() => undefined);
      const kept = app ?? (settings && this.#fingerprint(settings) === this.#settingsActivations.get(id) ? settings : undefined);
      if (kept?.version !== plugin.version) {
        this.#settingsActivations.delete(id);
        await this.#hosts.deactivate(APP_SCOPE, id);
      }
    }));
  }

  /**
   * 在项目插件外的某个主机中运行插件构建器草稿的工具，命令或钩子：草稿由 `options.id` 操作，以 `folder` 作为其项目，并将数据保存在 `dataFolder` 中。呼叫者检查是否允许使用，并且调用是草稿所宣布的。
   */
  async callDraft(entry: PluginIndexEntry, options: {
    id: string;
    scope: string;
    folder: string;
    dataFolder: string;
    input?: unknown;
    signal?: AbortSignal;
    timeoutMs?: number;
    onProgress?: (message: string, url?: string) => void;
  } & ({ tool: string } | { command: string } | { hook: string })): Promise<unknown> {
    if (!entry.manifest.entrypoints?.native) throw unavailable(`${options.id} has no native code`);
    await mkdir(options.dataFolder, { recursive: true, mode: 0o700 });
    const plugin = { ...hostPlugin({ ...entry, id: options.id }, options.dataFolder), sessions: false, configuration: {} };
    const base = {
      scope: options.scope,
      project: options.folder,
      plugin,
      input: options.input,
      signal: options.signal,
      timeoutMs: options.timeoutMs,
      onProgress: options.onProgress,
      configuration: {},
    };
    if ("tool" in options) {
      const declared = entry.manifest.contributes?.tools?.find((item) => item.name === options.tool);
      return this.#hosts.invoke({ ...base, timeoutMs: options.timeoutMs ?? seconds(declared?.timeoutSeconds), tool: options.tool });
    }
    if ("command" in options) {
      const declared = entry.manifest.contributes?.commands?.find((item) => "native" in item.run && item.run.native === options.command)?.run;
      return this.#hosts.invoke({ ...base, timeoutMs: options.timeoutMs ?? seconds(declared && "native" in declared ? declared.timeoutSeconds : undefined), command: options.command });
    }
    return this.#hosts.invoke({ ...base, hook: options.hook });
  }

  /** 停止一个瞄准镜的主机，所以它的下一个呼叫开始一个再次导入插件代码的调用。 */
  async stopScope(scope: string): Promise<void> {
    await this.#hosts.stop(scope);
  }

  /**
   * 重新激活导入插件的主机，如其软件包在开发中在同一版本下更改时：主机保留它导入的模块，即使关闭插件，所以只有一个新的主机运行新代码。每个主机在下次调用时再次启动。
   */
  async reload(id: string): Promise<void> {
    await Promise.all(
      this.#hosts.importers(id).map((scope) => this.#hosts.stop(scope)),
    );
  }

  /** 项目运行的哪个开始是这个主机； undefined 当没有运行时。 */
  async hostGeneration(folder: string): Promise<number | undefined> {
    return this.#hosts.generation(await projectFolderKey(folder).catch(() => folder));
  }

  /** 使项目运行的主机在闲置时不停止；参见 `ExtensionHosts.hold`。 */
  async holdHost(folder: string): Promise<(() => void) | undefined> {
    return this.#hosts.hold(await projectFolderKey(folder).catch(() => folder));
  }

  /**
   * 回答项目插件的 `context.game`：仅在项目中一个请求 `game` 的插件，在每个请求中检查。
   */
  serveGame(bridge: Pick<PluginGameBridge, "handle" | "release">): void {
    this.#hosts.serveGame({
      handle: async ({ scope, project, generation, plugin }, request, signal) => {
        if (scope === "app" || !project) throw unavailable("Only a project's plugins can play its game");
        const entry = await this.#active(scope, plugin);
        if (entry.manifest.capabilities?.game !== true)
          throw unavailable(`${plugin} doesn't ask to play the game`);
        return bridge.handle({ folder: scope, plugin, generation }, request, signal);
      },
      release: ({ scope, generation, plugin }) => {
        if (scope !== "app") bridge.release({ folder: scope, generation, ...(plugin ? { plugin } : {}) });
      },
    });
  }

  /** 一个安装的插件的面板及其原生调用跨项目配额。 */
  async authorizeBrowserOpen(folder: string, plugin: string, signal?: AbortSignal): Promise<void> {
    await this.#active(folder, plugin);
    signal?.throwIfAborted();
    this.#takeOpen(plugin, "pages");
  }

  /**
   * 插件可以显示一个自己的面板，只要它在那里，就有一个面板，并且不会打开太多的页和面板。
   */
  async authorizePanelOpen(folder: string, plugin: string, panel: string, signal?: AbortSignal): Promise<void> {
    const entry = await this.#active(folder, plugin);
    signal?.throwIfAborted();
    if (!entry.manifest.contributes?.panels?.some((item) => item.id === panel)) throw unavailable(`${plugin} has no panel named ${panel}`);
    this.#takeOpen(plugin, "panels");
  }

  /** 计数一个插件打开的页面或面板，其页面和本地代码是在一起的，或者拒绝它。 */
  #takeOpen(plugin: string, what: "pages" | "panels"): void {
    const now = performance.now();
    const cutoff = now - PLUGIN_BROWSER_WINDOW_MS;
    for (const [id, times] of this.#browserOpens) {
      if (times.at(-1)! <= cutoff) this.#browserOpens.delete(id);
    }
    const recent = (this.#browserOpens.get(plugin) ?? []).filter((time) => time > cutoff);
    if (recent.length >= PLUGIN_BROWSER_LIMIT) throw unavailable(`This plugin is opening too many ${what}`);
    this.#browserOpens.set(plugin, [...recent, now]);
  }

  /** 停止项目主机，如项目关闭时。 */
  async closeProject(folder: string): Promise<void> {
    await this.#hosts.stop(await projectFolderKey(folder).catch(() => folder));
  }

  quarantined(id: string): boolean {
    return this.#hosts.quarantined(id);
  }

  /** 让隔离插件再次运行，就像当人打开它时一样。 */
  release(id: string) {
    this.#hosts.release(id);
  }

  /** 每个插件都要求项目，是否隔离或加载。 */
  async projectStatus(
    folder: string,
  ): Promise<NativePluginStatus[] | undefined> {
    const key = await projectFolderKey(folder);
    const resolved = await this.#resolve(key);
    if (!resolved.ok) return undefined;
    const loaded = this.#hosts.active(key);
    return resolved.plugins.map((plugin) => ({
      id: plugin.id,
      version: plugin.version,
      status: plugin.status,
      quarantined: this.#hosts.quarantined(plugin.id),
      loaded: loaded[plugin.id]?.version === plugin.version,
    }));
  }

  /** The running hosts, for 诊断. */
  hosts(): Promise<ExtensionHostStatus[]> {
    return this.#hosts.status();
  }

  async stopPersistent(): Promise<void> {
    this.#disposed = true;
    clearTimeout(this.#persistentTimer);
    await this.#reconciling;
    for (const item of this.#persistent.values()) item.release();
    this.#persistent.clear();
    await this.#hosts.stop(APP_SCOPE);
  }

  async dispose(): Promise<void> {
    await this.stopPersistent();
    await this.#hosts.dispose();
  }

  /** 应用商店和会话处理器准备好后启动。 */
  async startPersistent(list: () => Promise<PluginIndexEntry[]>): Promise<void> {
    if (this.#disposed || this.#persistentList) return;
    this.#persistentList = list;
    // 损坏的插件商店不得阻止应用打开；稍后重试。
    await this.#reconcile().catch(() => {});
    const poll = () => {
      if (this.#disposed) return;
      this.#persistentTimer = setTimeout(() => {
        void this.#reconcile().catch(() => {}).finally(poll);
      }, 2_000);
      this.#persistentTimer.unref();
    };
    poll();
  }

  #reconcile(): Promise<void> {
    const run = this.#reconciling.catch(() => {}).then(async () => {
      if (!this.#persistentList || this.#disposed) return;
      const desired = (await this.#persistentList()).filter((entry) => entry.manifest.capabilities?.sessions);
      for (const [id, item] of this.#persistent) {
        const entry = desired.find((entry) => entry.id === id);
        if (entry && item.fingerprint === this.#fingerprint(entry) && item.generation === this.#hosts.generation(APP_SCOPE)) continue;
        item.release();
        this.#persistent.delete(id);
        await this.#hosts.deactivate(APP_SCOPE, id);
      }
      for (const entry of desired) {
        if (this.#disposed || this.#persistent.has(entry.id) || this.#hosts.quarantined(entry.id)) continue;
        const retry = this.#retries.get(entry.id);
        if (retry && retry.after > Date.now()) continue;
        try {
          const { key, entry: ready } = await this.#ready(APP_SCOPE, entry.id);
          const fingerprint = this.#fingerprint(ready);
          const call = await this.#call(key, ready, { folder: APP_SCOPE });
          const release = await this.#hosts.activate(call);
          if (this.#disposed) { release(); break; }
          this.#persistent.set(entry.id, { fingerprint, generation: this.#hosts.generation(APP_SCOPE), release });
          this.#retries.delete(entry.id);
        } catch {
          const count = (retry?.count ?? 0) + 1;
          this.#retries.set(entry.id, { count, after: Date.now() + Math.min(30_000, 2_000 * 2 ** Math.min(count, 4)) });
        }
      }
      for (const id of this.#retries.keys()) if (!desired.some((entry) => entry.id === id)) this.#retries.delete(id);
    });
    this.#reconciling = run;
    return run;
  }

  #fingerprint(entry: PluginIndexEntry): string {
    return createHash("sha256").update(JSON.stringify([entry.version, entry.root, entry.digest, this.#configuration?.(entry) ?? {}])).digest("hex");
  }

  /** 答覆插件的 `context.models`，一旦插件运行为要求 `models` 的插件。 */
  serveModels(service: (plugin: string, folder: string | undefined, request: PluginModelsHostRequest, signal: AbortSignal) => Promise<unknown>): void {
    this.#hosts.serveModels({ handle: async (caller, request, signal) => {
      if (this.#disposed) throw unavailable("Plugins are stopping");
      const entry = await this.#active(caller.scope, caller.plugin);
      signal.throwIfAborted();
      if (!entry.manifest.capabilities?.models) throw unavailable(`${caller.plugin} doesn't ask for the models capability`);
      return service(caller.plugin, caller.project, request, signal);
    } });
  }

  serveSessions(service: { handle(plugin: string, request: PluginSessionRequest, signal: AbortSignal, authorize: () => Promise<void>): Promise<unknown> }): void {
    this.#hosts.serveSessions({ handle: async (caller, request, signal) => {
      const authorize = async () => {
        signal.throwIfAborted();
        if (this.#disposed) throw unavailable("App plugins are stopping");
        if (caller.scope !== APP_SCOPE || caller.project || caller.generation !== this.#hosts.generation(APP_SCOPE)) throw unavailable("Session access requires the app host");
        const entry = await this.#active(APP_SCOPE, caller.plugin);
        signal.throwIfAborted();
        if (!entry.manifest.capabilities?.sessions) throw unavailable("Session access is not granted");
      };
      await authorize();
      const result = await service.handle(caller.plugin, request, signal, authorize);
      await authorize();
      return result;
    } });
  }

  async #call(key: string, entry: PluginIndexEntry, options: PluginCallOptions, settings = false) {
    const fingerprint = this.#fingerprint(entry);
    const dataFolder = this.#dataFolder(entry.id);
    await mkdir(dataFolder, { recursive: true, mode: 0o700 });
    return {
      scope: key,
      ...(key === APP_SCOPE ? {} : { project: key }),
      plugin: { ...hostPlugin(entry, dataFolder), sessions: key === APP_SCOPE && entry.manifest.capabilities?.sessions === true, configuration: this.#configuration?.(entry) ?? {} },
      input: options.input,
      signal: options.signal,
      timeoutMs: options.timeoutMs,
      onProgress: options.onProgress,
      turn: options.turn,
      build: options.build,
      configuration: this.#configuration?.(entry) ?? {},
      // 激活可能要花一段时间；该人可能已经撤销了插件或项目同时移动。
      check: async () => {
        const now = await this.#active(key, entry.id, settings);
        if (now.version !== entry.version || now.root !== entry.root || (key === APP_SCOPE && this.#fingerprint(now) !== fingerprint))
          throw unavailable(`${entry.id} changed while the call waited`);
      },
    };
  }

  /** 当插件在项目中运行时，插件的索引条目。 */
  async #ready(
    folder: string,
    id: string,
    settings = false,
  ): Promise<{ key: string; entry: PluginIndexEntry }> {
    const key = folder === APP_SCOPE ? APP_SCOPE : await projectFolderKey(folder);
    // 在加载其代码之前，软件包必须仍然是索引的；更改的软件包必须再次索引并检查。项目运行时可能会移动到另一个版本，因此检查会重复到检查的版本是项目使用的版本。
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const entry = await this.#active(key, id, settings);
      if (!entry.manifest.entrypoints?.native)
        throw unavailable(`${id} has no native code`);
      // 已经加载，或加载，从这个包中：已经检查过。
      const running = this.#hosts.active(key)[id];
      if (running?.version === entry.version && running.root === entry.root)
        return { key, entry };
      // 一个项目的自带副本不在索引中：它又被读了一遍，必须匹配。
      const same = entry.source === "project"
        ? await indexPluginPackage(entry.root, { project: true }).then((result) => result.ok && result.entry.digest === entry.digest)
        : await this.#index.verify(id, entry.version);
      if (!same)
        throw unavailable(
          `${id} ${entry.version} changed on disk and is no longer a valid package`,
        );
      const checked = await this.#active(key, id, settings);
      if (checked.version === entry.version && checked.root === entry.root) {
        if (!checked.manifest.entrypoints?.native)
          throw unavailable(`${id} has no native code`);
        return { key, entry: checked };
      }
    }
    throw unavailable(`${id} kept changing while it was checked`);
  }

  /** `settings` 显示，每个项目打开的插件也可能运行其设置命令到项目外。 */
  async #active(key: string, id: string, settings = false): Promise<PluginIndexEntry> {
    if (key === APP_SCOPE) {
      const entry = await (settings ? this.#settingsPlugin : this.#appPlugin)(id);
      if (!entry) throw unavailable(`${id} is off, or not allowed what it asks for`);
      return entry;
    }
    const resolved = await this.#resolve(key);
    if (!resolved.ok)
      throw unavailable(
        `ohmygame.json is invalid: ${resolved.issues.join("; ")}`,
      );
    const plugin = resolved.plugins.find((item) => item.id === id);
    if (!plugin) throw unavailable(`The project doesn't use ${id}`);
    if (plugin.status !== "active" || !plugin.entry)
      throw unavailable(`${id} is not on in this project (${plugin.status})`);
    return plugin.entry;
  }
}
