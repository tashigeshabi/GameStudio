import type { PluginSessionRequest } from "../shared/plugins/plugin-sessions.js";
import { fork, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  EXTENSION_HOST_PROTOCOL_VERSION,
  HOST_MESSAGE_MAX_CHARS,
  HOST_RESULT_MAX_BYTES,
  isHostMessage,
  type ExtensionHostPlugin,
  type HostMessage,
  type HostRequest,
  type HostStats,
  type PluginBuild,
  type PluginConfigurationValues,
  type PluginGameRequest,
  type PluginBrowserRequest,
  type PluginModelsHostRequest,
} from "../shared/contracts/extension-host-protocol.js";
import type { PluginLogEntry } from "../shared/plugins/plugins.js";
import {
  registerProjectProcess,
  terminateProjectProcess,
} from "./utils/process-lifecycle.js";
import { NativeEngineSessions } from "./modules/preview/native-engine-sessions.js";
import { projectProcessEnvironment } from "./modules/project/project-process.js";

// 插件本地代码运行于此：在扩展主机程序中，守护进程从第一需要开始，一个用于应用级插件，一个用于每个项目，绝不在守护进程本身中。
// 撞车或吊车的宿主只用自己的电话与之同台；下一个呼叫开始一个新鲜的。
// 不断崩溃主机的插件会被隔离，直到发布。
//
// 原生代码拥有人物的完全信任，因此这些限制使得错误（绞刑，漏刑，巨大结果）不会扩散；它们并不包含一个意味着伤害的插件。

export type ExtensionHostFailure =
  | "cancelled"
  | "timeout"
  | "crashed"
  | "quarantined"
  | "failed"
  /** 插件没有在它被叫的地方，或者没有宣布它被叫什么。 */
  | "unavailable";

export class ExtensionHostError extends Error {
  constructor(
    readonly code: ExtensionHostFailure,
    message: string,
  ) {
    super(message);
    this.name = "ExtensionHostError";
  }
}

export interface ExtensionHostOptions {
  /** 这么长时间后，没有航班的宿主就停止了。 */
  idleMs?: number;
  callTimeoutMs?: number;
  activationTimeoutMs?: number;
  /**
   * 取消的电话需要多长时间才能解决，或者停止的宿主需要清理，然后才能停止处理。
   */
  cancelGraceMs?: number;
  /** `crashWindowMs` 内部发生崩溃或挂起，隔离插件。 */
  crashLimit?: number;
  crashWindowMs?: number;
  /** 一个主机的 JavaScript 堆积限制；运行中崩溃主机，这算作崩溃。 */
  maxHeapMb?: number;
  /** 主机进程条目；测试可能指向自己的。 */
  hostEntry?: string;
  /** 听到每个插件打印的，失败的，当主机停止时，用于日志。 */
  onLog?: (plugin: string, entry: Omit<PluginLogEntry, "at">) => void;
}

export type InvokeOptions = {
  /** "app"，或者这个呼吁是用于项目的键。 */
  scope: string;
  /** 项目范围服务目录；插件将其视为 `context.project`。 */
  project?: string;
  plugin: ExtensionHostPlugin;
  input?: unknown;
  signal?: AbortSignal;
  timeoutMs?: number;
  onProgress?: (message: string, url?: string) => void;
  /** 智能体转过电话是属于他的。 */
  turn?: string;
  /** 插件的配置值，随调用而发送，所以更改适用于下一个更改。 */
  configuration?: PluginConfigurationValues;
  /** 网建立所求命令。 */
  build?: PluginBuild;
  /**
   * 一旦插件激活，即启动，即发送调用前运行；扔出拒绝调用。让调用者检查该插件是否在等待激活后仍被允许。
   */
  check?: () => void | Promise<void>;
} & (
  | { tool: string; command?: never; projectType?: never; hook?: never }
  | { command: string; tool?: never; projectType?: never; hook?: never }
  /** 项目型钩子 `<type>:<hook>`。 */
  | { projectType: string; tool?: never; command?: never; hook?: never }
  /** 事件钩子来自 `contributes.hooks`。 */
  | { hook: string; tool?: never; command?: never; projectType?: never }
);

/** 主持人的 `game` 请求来自谁。 */
export interface HostGameCaller {
  scope: string;
  /** 主机所服务的目录。 */
  project: string | undefined;
  generation: number;
  plugin: string;
}

/** 什么样的答案插件的 `context.game`；参见 `ExtensionHosts.serveGame`。 */
export interface HostGameService {
  handle(caller: HostGameCaller, request: PluginGameRequest, signal: AbortSignal): Promise<unknown>;
  /** 一个主机停止，或卸下 `plugin`：它们打开的会话结束。 */
  release(released: { scope: string; generation: number; plugin?: string }): void;
}

type HostBrowserService = (folder: string, plugin: string, request: PluginBrowserRequest, signal: AbortSignal) => Promise<void>;

export interface HostSessionService {
  handle(caller: HostGameCaller, request: PluginSessionRequest, signal: AbortSignal): Promise<unknown>;
}

/** 什么样的答案插件的 `context.models`；参见 `ExtensionHosts.serveModels`。 */
export interface HostModelService {
  handle(caller: HostGameCaller, request: PluginModelsHostRequest, signal: AbortSignal): Promise<unknown>;
}

export interface ActivePlugin {
  version: string;
  tools: string[];
  commands: string[];
  activationMs: number;
}

/** 显示范围主机已加载或正在加载的插件。 */
export interface ScopePlugin {
  version: string;
  /** 版本的软件包目录来自此。 */
  root: string;
  loaded: boolean;
}

export interface ExtensionHostStatus {
  scope: string;
  pid: number | undefined;
  startMs: number | undefined;
  pending: number;
  plugins: Record<string, ActivePlugin>;
  stats?: HostStats;
}

type WithoutId<T> = T extends unknown ? Omit<T, "id"> : never;

/** 除了 `error` 以外，每项请求都希望得到答复。 */
const REPLIES: Record<HostRequest["type"], HostMessage["type"] | undefined> = {
  activate: "activated",
  invoke: "result",
  deactivate: "result",
  stats: "stats",
  cancel: undefined,
  shutdown: undefined,
  "engine-reply": undefined,
  "game-reply": undefined,
  "sessions-reply": undefined,
  "browser-reply": undefined,
  "models-reply": undefined,
};

interface Pending {
  type: HostRequest["type"];
  plugin?: string;
  /** 诊断请求不计用途，所以不会让宿主存活。 */
  activity: boolean;
  settle(message: HostMessage | ExtensionHostError): void;
  /** 放弃呼号：取消，如不解决则停止主持人。 */
  giveUp(error: ExtensionHostError): void;
  onProgress?: (message: string, url?: string) => void;
}

interface Activation {
  version: string;
  root: string;
  done: Promise<void>;
}

const DEFAULTS = {
  idleMs: 5 * 60_000,
  callTimeoutMs: 60_000,
  activationTimeoutMs: 15_000,
  cancelGraceMs: 2_000,
  crashLimit: 3,
  crashWindowMs: 5 * 60_000,
  maxHeapMb: 1024,
} satisfies Omit<Required<ExtensionHostOptions>, "hostEntry" | "onLog">;

/** 建成的主机是双胞胎 `.js`；从源（tsx， Bun，测试）是 `.ts`。 */
function defaultHostEntry(): string {
  const built = fileURLToPath(
    new URL("./extension-host-process.js", import.meta.url),
  );
  return existsSync(built) ? built : built.replace(/\.js$/, ".ts");
}

/** `--import tsx` 等装船旗的上船旗结转；看，督察和堆船旗不办理。 */
function hostExecArgv(maxHeapMb: number): string[] {
  return [
    ...process.execArgv.filter(
      (arg) => !/^--(watch|inspect|debug|max-old-space-size)/.test(arg),
    ),
    `--max-old-space-size=${maxHeapMb}`,
  ];
}

const unavailable = (message: string) =>
  new ExtensionHostError("unavailable", message);

class ExtensionHost {
  readonly #child: ChildProcess;
  readonly #pending = new Map<number, Pending>();
  /** 每个插件，版本调用应当使用：激活或激活。 */
  readonly #activations = new Map<string, Activation>();
  /** 输入此进程代码、 关闭或关闭的插件：它保存其模块。 */
  readonly #imported = new Set<string>();
  /** 每个插件，主机进程加载的。 */
  readonly #loaded = new Map<string, ActivePlugin & { root: string; sessions?: boolean }>();
  /** 每个插件，它的激活和停用，一次一个。 */
  readonly #queues = new Map<string, Promise<unknown>>();
  /** 每个插件在飞行中呼叫，所以一个新的版本等待旧的。 */
  readonly #inflight = new Map<string, Set<Promise<unknown>>>();
  readonly #ready: Promise<void>;
  #settleReady: ((error?: ExtensionHostError) => void) | undefined;
  readonly #started = performance.now();
  #startMs: number | undefined;
  #nextId = 1;
  #exited = false;
  /** 故意停止：闲置，处置，或关闭其瞄准镜。 */
  #stopping = false;
  /** 被杀死是因为电话一直没有解决；这与它的插件是不利的。 */
  #killing = false;
  /** 被打中导致主机死亡的插件，当它被打中时。 */
  #culprit: string | undefined;
  #idle: ReturnType<typeof setTimeout> | undefined;
  /** 持有使主机在闲暇时不能停止的功能，例如开放的游戏会话。 */
  #holds = 0;
  /** 主持人的 `game` 请求守护进程正在回答，由主持人的ID。 */
  readonly #sessionCalls = new Map<number, { plugin: string; controller: AbortController }>();
  readonly #browserCalls = new Map<number, { plugin: string; controller: AbortController }>();
  readonly #gameCalls = new Map<number, { plugin: string; controller: AbortController }>();
  readonly #modelCalls = new Map<number, { plugin: string; controller: AbortController }>();
  /** 插件在激活时可能调用主机 APIs。 */
  readonly #activating = new Set<string>();
  /** 末行的sdout和sdderr，用于诊断。 */
  readonly log: string[] = [];

  constructor(
    /** 哪个开始的它的搜索范围的主机是这个；一个新的主机得到一个更高的主机。 */
    readonly generation: number,
    readonly scope: string,
    readonly project: string | undefined,
    entry: string,
    private readonly options: typeof DEFAULTS,
    private readonly onExit: (host: ExtensionHost, plugins: string[], reason: string) => void,
    private readonly game: () => HostGameService | undefined,
    private readonly sessions: () => HostSessionService | undefined,
    private readonly browser: () => HostBrowserService | undefined,
    private readonly models: () => HostModelService | undefined,
    private readonly editors: NativeEngineSessions,
    private readonly onLog?: (plugin: string, level: PluginLogEntry["level"], text: string) => void,
  ) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    this.#ready = new Promise<void>((resolve, reject) => {
      this.#settleReady = (error) => {
        clearTimeout(timer);
        this.#settleReady = undefined;
        if (error) {
          reject(error);
          void this.stop().catch(() => {});
        } else {
          this.#startMs = performance.now() - this.#started;
          resolve();
        }
      };
    });
    this.#ready.catch(() => {});
    // 项目目录作为参数传递，而不是工作目录传递，因此加载器旗子仍然从应用中解析，而不是项目中解析。
    this.#child = fork(entry, project ? ["--project", project] : [], {
      execPath: process.execPath,
      execArgv: hostExecArgv(options.maxHeapMb),
      env: { ...projectProcessEnvironment(), ELECTRON_RUN_AS_NODE: "1" },
      stdio: ["ignore", "pipe", "pipe", "ipc"],
      detached: process.platform !== "win32",
    });
    registerProjectProcess(this.#child);
    timer = setTimeout(
      () =>
        this.#settleReady?.(
          new ExtensionHostError("failed", "Extension host did not start"),
        ),
      this.options.activationTimeoutMs,
    );
    for (const stream of [this.#child.stdout, this.#child.stderr])
      stream?.setEncoding("utf8").on("data", (chunk: string) => {
        this.log.push(...chunk.split("\n").filter(Boolean));
        this.log.splice(0, Math.max(0, this.log.length - 50));
      });
    this.#child.on("message", (message) => {
      try {
        this.#receive(message);
      } catch {
        // 一个坏消息最多会失败从来没有守护进程。
      }
    });
    this.#child.on("error", (error) => {
      this.log.push(`Extension host error: ${error.message}`);
      // 没有了药片，它就永远没有开始，也不会随之而来。
      if (this.#child.pid === undefined) this.#gone(error.message);
    });
    this.#child.once("exit", (code, signal) =>
      this.#gone(String(signal ?? code)),
    );
  }

  get pid() {
    return this.#child.pid;
  }

  get alive() {
    return !this.#exited && !this.#stopping && !this.#killing;
  }

  status(): Omit<ExtensionHostStatus, "stats"> {
    return {
      scope: this.scope,
      pid: this.pid,
      startMs: this.#startMs,
      pending: this.#pending.size,
      plugins: Object.fromEntries(this.#loaded),
    };
  }

  imported(plugin: string): boolean {
    return this.#imported.has(plugin);
  }

  /** 加载或加载插件，版本调用时会使用。 */
  plugins(): Record<string, ScopePlugin> {
    const plugins: Record<string, ScopePlugin> = {};
    for (const [id, loaded] of this.#loaded)
      plugins[id] = {
        version: loaded.version,
        root: loaded.root,
        loaded: true,
      };
    for (const [id, activation] of this.#activations) {
      const loaded = this.#loaded.get(id);
      plugins[id] = {
        version: activation.version,
        root: activation.root,
        loaded:
          loaded?.version === activation.version &&
          loaded.root === activation.root,
      };
    }
    return plugins;
  }

  #isActive(plugin: string) {
    return this.#loaded.has(plugin) || this.#activating.has(plugin);
  }

  /**
   * 激活插件一次。询问另一个版本，它让运行中的版本的调用结束，关闭它，然后激活新版本。
   */
  activate(plugin: ExtensionHostPlugin): Promise<void> {
    const current = this.#activations.get(plugin.id);
    if (current?.version === plugin.version && current.root === plugin.root)
      return current.done;
    const activation: Activation = {
      version: plugin.version,
      root: plugin.root,
      done: Promise.resolve(),
    };
    activation.done = this.#enqueue(plugin.id, async () => {
      // 在轮到它之前被替换：较新的一个会激活它。
      if (this.#activations.get(plugin.id) !== activation) return;
      if (this.#loaded.has(plugin.id)) {
        await this.#drained(plugin.id);
        await this.#unload(plugin.id);
      }
      await this.#ready;
      // 在旧版本耗尽时关闭或替换。
      if (this.#activations.get(plugin.id) !== activation) return;
      // 即使是一个不成功保存在进程模块缓存中的导入。
      this.#imported.add(plugin.id);
      this.#activating.add(plugin.id);
      let activated = false;
      try {
        const message = await this.#request(
          { type: "activate", plugin },
          plugin.id,
          this.options.activationTimeoutMs,
        );
        if (message.type === "activated") {
          this.#loaded.set(plugin.id, {
            sessions: plugin.sessions,
            version: plugin.version,
            root: plugin.root,
            tools: message.tools,
            commands: message.commands,
            activationMs: message.ms,
          });
          activated = true;
        }
      } finally {
        this.#activating.delete(plugin.id);
        // 失败的激活以它结束。
        if (!activated) {
          this.#release(plugin.id);
          await this.editors.stop(this, plugin.id);
        }
      }
    });
    // 失败的激活可以通过下一个调用重新进行。
    activation.done.catch(() => {
      if (this.#activations.get(plugin.id) === activation)
        this.#activations.delete(plugin.id);
    });
    this.#activations.set(plugin.id, activation);
    return activation.done;
  }

  async invoke(options: InvokeOptions): Promise<unknown> {
    const { plugin } = options;
    await this.activate(plugin);
    const current = () => {
      const activation = this.#activations.get(plugin.id);
      if (
        activation?.version !== plugin.version ||
        activation.root !== plugin.root ||
        this.#loaded.get(plugin.id)?.version !== plugin.version ||
        this.#loaded.get(plugin.id)?.root !== plugin.root
      )
        throw unavailable(
          `${plugin.id} ${plugin.version} was turned off or replaced while the call waited`,
        );
      return activation;
    };
    const activation = current();
    await options.check?.();
    if (current() !== activation)
      throw unavailable(`${plugin.id} was replaced while the call waited`);
    const call = this.#request(
      {
        type: "invoke",
        plugin: plugin.id,
        kind:
          options.command !== undefined
            ? "command"
            : options.projectType !== undefined
              ? "projectType"
              : options.hook !== undefined
                ? "hook"
                : "tool",
        name: (options.command ?? options.projectType ?? options.hook ?? options.tool)!,
        input: options.input,
        ...(options.turn ? { turn: options.turn } : {}),
        ...(options.configuration ? { configuration: options.configuration } : {}),
        ...(options.build ? { build: options.build } : {}),
      },
      plugin.id,
      options.timeoutMs ?? this.options.callTimeoutMs,
      options.signal,
      options.onProgress,
    );
    const inflight = this.#inflight.get(plugin.id) ?? new Set();
    this.#inflight.set(plugin.id, inflight);
    inflight.add(call);
    void call
      .catch(() => {})
      .finally(() => {
        inflight.delete(call);
        if (!inflight.size && this.#inflight.get(plugin.id) === inflight)
          this.#inflight.delete(plugin.id);
      });
    const message = await call;
    return message.type === "result" ? message.value : undefined;
  }

  /**
   * 关闭插件：取消其运行中的呼叫，然后处理它注册的。它的下一个呼叫会再次激活它。
   */
  deactivate(plugin: string): Promise<void> {
    this.#activations.delete(plugin);
    // 立即取消，而不是在为插件排队后取消。
    const cancel = () => {
      const error = new ExtensionHostError(
        "cancelled",
        `${plugin} was turned off`,
      );
      for (const pending of this.#pending.values())
        if (pending.plugin === plugin && pending.type === "invoke")
          pending.giveUp(error);
    };
    cancel();
    return this.#enqueue(plugin, async () => {
      cancel();
      await this.#drained(plugin);
      await this.#unload(plugin);
    });
  }

  async stats(): Promise<HostStats | undefined> {
    if (!this.alive) return undefined;
    await this.#ready;
    const message = await this.#request({ type: "stats" }, undefined, 5_000);
    return message.type === "stats" ? message.stats : undefined;
  }

  /**
   * 停止主机：要求它清理（`onDispose`， `deactivate`），然后停止其进程和任何开始的。
   */
  async stop(): Promise<void> {
    if (this.#exited) return this.editors.stop(this);
    this.#stopping = true;
    clearTimeout(this.#idle);
    await Promise.all([this.editors.stop(this), this.#stopHost()]);
  }

  async #stopHost() {
    if (this.#child.connected) {
      const exited = new Promise<void>((resolve) =>
        this.#child.once("exit", () => resolve()),
      );
      this.#send({ type: "shutdown", id: this.#nextId++ });
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        exited,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, this.options.cancelGraceMs);
        }),
      ]);
      clearTimeout(timer);
    }
    await terminateProjectProcess(this.#child);
  }

  #enqueue(plugin: string, task: () => Promise<void>): Promise<void> {
    const run = (this.#queues.get(plugin) ?? Promise.resolve()).then(task);
    const settled = run.catch(() => {});
    this.#queues.set(plugin, settled);
    void settled.then(() => {
      if (this.#queues.get(plugin) === settled) this.#queues.delete(plugin);
    });
    return run;
  }

  async #unload(plugin: string): Promise<void> {
    if (!this.#loaded.delete(plugin) || !this.alive) return;
    try {
      await Promise.all([
        this.editors.stop(this, plugin),
        this.#request({ type: "deactivate", plugin }, plugin, this.options.activationTimeoutMs),
      ]);
    } finally {
      this.#release(plugin);
    }
  }

  /**
   * 游戏会话插件，或每个插件，打开的结尾。它的请求仍然在运行中，被先放弃，所以之后没有会话打开。
   */
  #release(plugin?: string) {
    for (const [id, call] of this.#browserCalls)
      if (!plugin || call.plugin === plugin) {
        this.#browserCalls.delete(id);
        call.controller.abort(new Error(`${call.plugin} stopped`));
      }
    for (const [id, call] of this.#sessionCalls)
      if (!plugin || call.plugin === plugin) {
        this.#sessionCalls.delete(id);
        call.controller.abort(new Error(`${call.plugin} stopped`));
      }
    for (const [id, call] of this.#gameCalls)
      if (!plugin || call.plugin === plugin) {
        this.#gameCalls.delete(id);
        call.controller.abort(new Error(`${call.plugin} stopped`));
      }
    for (const [id, call] of this.#modelCalls)
      if (!plugin || call.plugin === plugin) {
        this.#modelCalls.delete(id);
        call.controller.abort(new Error(`${call.plugin} stopped`));
      }
    try {
      this.game()?.release({ scope: this.scope, generation: this.generation, ...(plugin ? { plugin } : {}) });
    } catch {
      // 清理失败并不能阻止主机。
    }
  }

  /** 回答插件的 `context.game` 请求；未加载此插件的插件不会得到任何结果。 */
  #serveGame(id: number, plugin: string, request: PluginGameRequest) {
    const service = this.game();
    const reply = (answer: { value?: unknown; error?: string }) => {
      this.#gameCalls.delete(id);
      if (this.alive) this.#send({ type: "game-reply", id, ...answer });
    };
    if (!service || !this.#isActive(plugin)) {
      reply({ error: `${plugin} can't play the game here` });
      return;
    }
    const controller = new AbortController();
    this.#gameCalls.set(id, { plugin, controller });
    void Promise.resolve()
      .then(() => service.handle({ scope: this.scope, project: this.project, generation: this.generation, plugin }, request, controller.signal))
      .then(
        (value) => reply({ value: value ?? null }),
        (error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          reply({ error: message.slice(0, HOST_MESSAGE_MAX_CHARS) });
        },
      );
  }

  #serveBrowser(id: number, plugin: string, request: PluginBrowserRequest): void {
    if (this.#browserCalls.has(id)) return;
    const service = this.browser();
    const folder = this.project;
    if (!service || !folder || !this.#isActive(plugin)) {
      this.#send({ type: "browser-reply", id, error: request.operation === "panel" ? "Panels can't be opened here" : "Browser access is unavailable here" });
      return;
    }
    if (this.#browserCalls.size >= 64) {
      this.#send({ type: "browser-reply", id, error: "Too many browser requests" });
      return;
    }
    const controller = new AbortController();
    const call = { plugin, controller };
    this.#browserCalls.set(id, call);
    const reply = (error?: string) => {
      if (this.#browserCalls.get(id) !== call) return;
      this.#browserCalls.delete(id);
      if (this.alive) this.#send({ type: "browser-reply", id, error });
    };
    void Promise.resolve()
      .then(() => service(folder, plugin, request, controller.signal))
      .then(() => reply(), (error: unknown) =>
        reply((error instanceof Error ? error.message : String(error)).slice(0, HOST_MESSAGE_MAX_CHARS)),
      );
  }

  #serveModels(id: number, plugin: string, request: PluginModelsHostRequest) {
    const service = this.models();
    const reply = (answer: { value?: unknown; error?: string }) => {
      this.#modelCalls.delete(id);
      if (this.alive) this.#send({ type: "models-reply", id, ...answer });
    };
    if (!service || !this.#isActive(plugin)) {
      reply({ error: "AI models are unavailable here" });
      return;
    }
    if (this.#modelCalls.has(id) || this.#modelCalls.size >= 64) {
      // 复制 IDs 无法替换另一个请求的拥有者。
      if (!this.#modelCalls.has(id)) reply({ error: "Too many model requests" });
      return;
    }
    const controller = new AbortController();
    this.#modelCalls.set(id, { plugin, controller });
    void Promise.resolve().then(() => service.handle({ scope: this.scope, project: this.project, generation: this.generation, plugin }, request, controller.signal))
      .then((value) => {
        if (Buffer.byteLength(JSON.stringify(value ?? null)) > HOST_RESULT_MAX_BYTES) throw new Error("The model's answer is too large");
        reply({ value: value ?? null });
      }).catch((error: unknown) => reply({ error: (error instanceof Error ? error.message : String(error)).slice(0, HOST_MESSAGE_MAX_CHARS) }));
  }

  #serveSessions(id: number, plugin: string, request: PluginSessionRequest) {
    const service = this.sessions();
    const reply = (answer: { value?: unknown; error?: string }) => {
      this.#sessionCalls.delete(id);
      if (this.alive) this.#send({ type: "sessions-reply", id, ...answer });
    };
    if (!service || this.scope !== "app" || !this.#isActive(plugin)) {
      reply({ error: "Session access is unavailable here" });
      return;
    }
    if (this.#sessionCalls.has(id) || this.#sessionCalls.size >= 64) {
      // 复制 IDs 无法替换另一个请求的拥有者。
      if (!this.#sessionCalls.has(id)) reply({ error: "Too many session requests" });
      return;
    }
    const controller = new AbortController();
    this.#sessionCalls.set(id, { plugin, controller });
    void Promise.resolve().then(() => service.handle({ scope: this.scope, project: this.project, generation: this.generation, plugin }, request, controller.signal))
      .then((value) => {
        if (Buffer.byteLength(JSON.stringify(value ?? null)) > HOST_RESULT_MAX_BYTES) throw new Error("Session response is too large");
        reply({ value: value ?? null });
      }).catch((error: unknown) => reply({ error: (error instanceof Error ? error.message : String(error)).slice(0, HOST_MESSAGE_MAX_CHARS) }));
  }

  async #drained(plugin: string): Promise<void> {
    await Promise.allSettled([...(this.#inflight.get(plugin) ?? [])]);
  }

  /** 进程已消失，退出或失败的启动；运行一次。 */
  #gone(reason: string) {
    if (this.#exited) return;
    this.#exited = true;
    void this.editors.stop(this).catch((error) => this.log.push(String(error)));
    clearTimeout(this.#idle);
    this.#settleReady?.(
      new ExtensionHostError("crashed", `Extension host exited (${reason})`),
    );
    const plugins = new Set<string>([...this.#loaded].filter(([, plugin]) => plugin.sessions).map(([id]) => id));
    for (const pending of this.#pending.values())
      if (pending.plugin) plugins.add(pending.plugin);
    const error = new ExtensionHostError(
      "crashed",
      `Extension host exited (${reason})`,
    );
    for (const pending of [...this.#pending.values()]) pending.settle(error);
    this.#pending.clear();
    this.#loaded.clear();
    this.#activations.clear();
    for (const call of this.#gameCalls.values()) call.controller.abort(error);
    this.#gameCalls.clear();
    this.#release();
    // 插件启动时，除非也停止，否则会比主机活得更久。
    void terminateProjectProcess(this.#child).catch(() => {});
    // 坠机无法追踪到一个呼叫，所以每个在飞行中发出呼叫的插件都被计算；吊车被追踪到挂的呼叫。
    const blamed = this.#stopping
      ? []
      : this.#culprit
        ? [this.#culprit]
        : [...plugins];
    this.onExit(this, blamed, reason);
  }

  #request(
    request: WithoutId<HostRequest>,
    plugin: string | undefined,
    timeoutMs: number,
    signal?: AbortSignal,
    onProgress?: (message: string, url?: string) => void,
  ): Promise<HostMessage> {
    if (!this.alive)
      return Promise.reject(
        new ExtensionHostError("crashed", "Extension host is not running"),
      );
    if (signal?.aborted)
      return Promise.reject(
        new ExtensionHostError("cancelled", "Plugin call cancelled"),
      );
    const activity = request.type !== "stats";
    if (activity) clearTimeout(this.#idle);
    const id = this.#nextId++;
    return new Promise<HostMessage>((resolve, reject) => {
      let grace: ReturnType<typeof setTimeout> | undefined;
      let failure: ExtensionHostError | undefined;
      // 合作先取消；忽略信号的代码，或者永远不减值，在宽限期后失去主机。
      const giveUp = (error: ExtensionHostError) => {
        if (failure || !this.#pending.has(id)) return;
        failure = error;
        this.#send({ type: "cancel", id });
        grace = setTimeout(() => {
          if (!this.#pending.has(id) || this.#exited) return;
          this.#killing = true;
          this.#culprit ??= plugin;
          void terminateProjectProcess(this.#child).catch(() => {});
        }, this.options.cancelGraceMs);
      };
      const abort = () =>
        giveUp(new ExtensionHostError("cancelled", "Plugin call cancelled"));
      const timer = setTimeout(
        () =>
          giveUp(
            new ExtensionHostError(
              "timeout",
              `Plugin call timed out after ${timeoutMs} ms`,
            ),
          ),
        timeoutMs,
      );
      signal?.addEventListener("abort", abort, { once: true });
      const settle = (message: HostMessage | ExtensionHostError) => {
        if (!this.#pending.has(id)) return;
        clearTimeout(timer);
        clearTimeout(grace);
        signal?.removeEventListener("abort", abort);
        this.#pending.delete(id);
        if (activity) this.#scheduleIdle();
        // 有个主机接到一个电话，但一直没有解决为什么被阻止。
        if (failure && message instanceof ExtensionHostError) reject(failure);
        else if (message instanceof ExtensionHostError) reject(message);
        else if (message.type === "error")
          reject(
            failure ??
              new ExtensionHostError(
                message.cancelled ? "cancelled" : "failed",
                message.message,
              ),
          );
        else if (failure) reject(failure);
        else if (message.type !== REPLIES[request.type])
          reject(
            new ExtensionHostError(
              "failed",
              `Extension host answered ${request.type} with ${message.type}`,
            ),
          );
        else resolve(message);
      };
      this.#pending.set(id, {
        type: request.type,
        plugin,
        activity,
        onProgress,
        settle,
        giveUp,
      });
      // 输入 IPC 不能携带（BigInt，循环）在此失效，不能作为吊销。
      this.#send({ ...request, id } as HostRequest, (error) =>
        settle(
          new ExtensionHostError(
            "failed",
            `The request could not be sent to the extension host: ${error.message}`,
          ),
        ),
      );
    });
  }

  #send(request: HostRequest, onError?: (error: Error) => void) {
    if (!this.#child.connected) {
      onError?.(new Error("not connected"));
      return;
    }
    try {
      this.#child.send(request, (error) => {
        if (error) onError?.(error);
      });
    } catch (error) {
      onError?.(error instanceof Error ? error : new Error(String(error)));
    }
  }

  #receive(message: unknown) {
    if (!isHostMessage(message)) return;
    if (message.type === "ready") {
      this.#settleReady?.(
        message.protocol === EXTENSION_HOST_PROTOCOL_VERSION
          ? undefined
          : new ExtensionHostError(
              "failed",
              "Extension host protocol mismatch",
            ),
      );
      return;
    }
    if (message.type === "engine-start" || message.type === "engine-stop") {
      const { id, plugin } = message;
      const reply = (error?: string) => this.#send({ type: "engine-reply", id, error });
      let done: Promise<void>;
      if (message.type === "engine-stop") {
        done = this.editors.stop(this, plugin, message.session);
      } else if (this.project && this.alive && this.#activations.has(plugin) && this.#isActive(plugin)) {
        done = this.editors.start(this, this.project, plugin, id, message.options);
      } else {
        reply("The native plugin is not active in this project");
        return;
      }
      void done.then(
        () => reply(),
        (error: unknown) => reply(error instanceof Error ? error.message : String(error)),
      );
      return;
    }
    if (message.type === "game") {
      this.#serveGame(message.id, message.plugin, message.request);
      return;
    }
    if (message.type === "browser") {
      this.#serveBrowser(message.id, message.plugin, message.request);
      return;
    }
    if (message.type === "browser-cancel") {
      const call = this.#browserCalls.get(message.id);
      this.#browserCalls.delete(message.id);
      call?.controller.abort(new Error("Browser request cancelled"));
      return;
    }
    if (message.type === "sessions") {
      this.#serveSessions(message.id, message.plugin, message.request);
      return;
    }
    if (message.type === "sessions-cancel") {
      this.#sessionCalls.get(message.id)?.controller.abort(new Error("Session request cancelled"));
      return;
    }
    if (message.type === "models") {
      this.#serveModels(message.id, message.plugin, message.request);
      return;
    }
    if (message.type === "models-cancel") {
      this.#modelCalls.get(message.id)?.controller.abort(new Error("Model request cancelled"));
      return;
    }
    if (message.type === "game-cancel") {
      this.#gameCalls.get(message.id)?.controller.abort(new Error("The plugin gave up on its game request"));
      return;
    }
    if (message.type === "log") {
      // 只有这个主机运行的插件才能打印出来。
      if (this.#activations.has(message.plugin)) this.onLog?.(message.plugin, message.level, message.text);
      return;
    }
    const pending = this.#pending.get(message.id);
    if (!pending) return;
    if (message.type === "progress") {
      if (pending.type !== "invoke") return;
      try {
        pending.onProgress?.(message.message, message.url);
      } catch {
        // 呼叫器的进度处理器故障不会使呼叫失败。
      }
    } else pending.settle(message);
  }

  /** 保持主机运行，闲置到调用返回的发布。 */
  hold(): () => void {
    this.#holds += 1;
    clearTimeout(this.#idle);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.#holds -= 1;
      this.#scheduleIdle();
    };
  }

  #scheduleIdle() {
    clearTimeout(this.#idle);
    const busy = [...this.#pending.values()].some(
      (pending) => pending.activity,
    );
    if (busy || this.#holds > 0 || !this.alive) return;
    this.#idle = setTimeout(
      () => void this.stop().catch(() => {}),
      this.options.idleMs,
    );
    this.#idle.unref();
  }
}

export class ExtensionHosts {
  readonly #hosts = new Map<string, ExtensionHost>();
  readonly #crashes = new Map<string, number[]>();
  /** 达到崩溃限制的插件；它们会一直停留到释放为止。 */
  readonly #quarantined = new Set<string>();
  #generation = 0;
  #game: HostGameService | undefined;
  #sessions: HostSessionService | undefined;
  #browser: HostBrowserService | undefined;
  #models: HostModelService | undefined;
  readonly #options: typeof DEFAULTS;
  readonly #entry: string;
  readonly #onLog: ExtensionHostOptions["onLog"];
  #disposed = false;
  readonly editors = new NativeEngineSessions();

  constructor(options: ExtensionHostOptions = {}) {
    const { hostEntry, onLog, ...rest } = options;
    this.#options = { ...DEFAULTS, ...rest };
    this.#entry = hostEntry ?? defaultHostEntry();
    this.#onLog = onLog;
  }

  /** 激活并持有一个应用插件，而不发明工具引用。 */
  async activate(options: { scope: string; plugin: ExtensionHostPlugin; check: () => Promise<void> }): Promise<() => void> {
    if (this.quarantined(options.plugin.id)) throw new ExtensionHostError("quarantined", `${options.plugin.id} is quarantined`);
    const host = this.#host(options.scope, undefined);
    const release = host.hold();
    try {
      await host.activate(options.plugin);
      await options.check();
      if (!host.alive) throw new Error("Extension host stopped during activation");
      return release;
    } catch (error) {
      release();
      await host.deactivate(options.plugin.id).catch(() => {});
      this.#onLog?.(options.plugin.id, { level: "error", source: "host", text: `App activation failed: ${error instanceof Error ? error.message : String(error)}`.slice(0, HOST_MESSAGE_MAX_CHARS) });
      throw error;
    }
  }

  serveBrowser(service: HostBrowserService): void { this.#browser = service; }

  serveSessions(service: HostSessionService): void { this.#sessions = service; }

  serveModels(service: HostModelService): void { this.#models = service; }

  /** 在主机中为 `scope` 调用插件的工具或命令之一，必要时启动。 */
  async invoke(options: InvokeOptions): Promise<unknown> {
    if (this.quarantined(options.plugin.id))
      throw new ExtensionHostError(
        "quarantined",
        `${options.plugin.id} stopped its extension host too often and is turned off until it is released`,
      );
    try {
      return await this.#host(options.scope, options.project).invoke(options);
    } catch (error) {
      // 取消，或者没有在这里，并不是插件的失败。
      const code = error instanceof ExtensionHostError ? error.code : "failed";
      if (code !== "cancelled" && code !== "unavailable") {
        const kind = options.command !== undefined ? `Command ${options.command}` : options.projectType !== undefined ? `Project type hook ${options.projectType}` : options.hook !== undefined ? `Hook ${options.hook}` : `Tool ${options.tool}`;
        this.#onLog?.(options.plugin.id, { level: "error", source: "call", text: `${kind} failed: ${error instanceof Error ? error.message : String(error)}` });
      }
      throw error;
    }
  }

  quarantined(plugin: string): boolean {
    return this.#quarantined.has(plugin);
  }

  /** 让隔离插件再次运行，就像当人打开它时一样。 */
  release(plugin: string) {
    this.#quarantined.delete(plugin);
    this.#crashes.delete(plugin);
  }

  /** 带有运行中主机的瞄准镜。 */
  scopes(): string[] {
    return [...this.#hosts.keys()];
  }

  /** 插件在瞄准镜主机中加载或加载，由 id。 */
  active(scope: string): Record<string, ScopePlugin> {
    const host = this.#hosts.get(scope);
    return host?.alive ? host.plugins() : {};
  }

  async status(): Promise<ExtensionHostStatus[]> {
    return Promise.all(
      [...this.#hosts.values()].map(async (host) => ({
        ...host.status(),
        stats: await host.stats().catch(() => undefined),
      })),
    );
  }

  /** 范围，运行中的主机导入了插件的代码，它会一直保存到停止。 */
  importers(plugin: string): string[] {
    return [...this.#hosts]
      .filter(([, host]) => host.alive && host.imported(plugin))
      .map(([scope]) => scope);
  }

  /** 关闭一个范围主机中的插件，如该插件被禁用时一样。 */
  async deactivate(scope: string, plugin: string): Promise<void> {
    await this.#hosts.get(scope)?.deactivate(plugin);
  }

  /** 在每个主机中，哪些答案插件的 `context.game`。 */
  serveGame(service: HostGameService): void {
    this.#game = service;
  }

  /** 瞄准镜运行的主机的哪个开始是，或者 undefined 当没有运行时。 */
  generation(scope: string): number | undefined {
    const host = this.#hosts.get(scope);
    return host?.alive ? host.generation : undefined;
  }

  /**
   * 使瞄准镜运行的主机在闲置时停止，直到调用返回的发布。当没有主机运行时未定义。崩溃或被停止的主机仍然会运行；控件不会被拖到下一个主机。
   */
  hold(scope: string): (() => void) | undefined {
    const host = this.#hosts.get(scope);
    return host?.alive ? host.hold() : undefined;
  }

  /** 瞄准镜主机写的最后几行，用于诊断。 */
  log(scope: string): string[] {
    return [...(this.#hosts.get(scope)?.log ?? [])];
  }

  async stop(scope: string): Promise<void> {
    await this.#hosts.get(scope)?.stop();
  }

  /** 停止每个主机；之后没有新的主机开始。 */
  async dispose(): Promise<void> {
    this.#disposed = true;
    await Promise.all([...this.#hosts.values()].map((host) => host.stop()));
    await this.editors.stop(); // 也排出引擎，主机已经退出。
    this.#hosts.clear();
  }

  #host(scope: string, project: string | undefined): ExtensionHost {
    if (this.#disposed)
      throw new ExtensionHostError("failed", "Extension hosts are shut down");
    const existing = this.#hosts.get(scope);
    if (existing?.alive) {
      if (existing.project !== project)
        throw new ExtensionHostError(
          "failed",
          `The extension host for ${scope} serves another folder`,
        );
      return existing;
    }
    let host: ExtensionHost;
    try {
      host = this.#start(scope, project);
    } catch (error) {
      throw new ExtensionHostError(
        "failed",
        `The extension host could not start: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    this.#hosts.set(scope, host);
    return host;
  }

  #start(scope: string, project: string | undefined): ExtensionHost {
    this.#generation += 1;
    return new ExtensionHost(
      this.#generation,
      scope,
      project,
      this.#entry,
      this.#options,
      (exited, plugins, reason) => {
        if (this.#hosts.get(scope) === exited) this.#hosts.delete(scope);
        const now = Date.now();
        for (const plugin of plugins) {
          const recent = [
            ...(this.#crashes.get(plugin) ?? []).filter(
              (time) => now - time < this.#options.crashWindowMs,
            ),
            now,
          ];
          this.#crashes.set(plugin, recent);
          this.#onLog?.(plugin, { level: "error", source: "host", text: `Its extension host stopped (${reason}) while it was running` });
          if (recent.length >= this.#options.crashLimit && !this.#quarantined.has(plugin)) {
            this.#quarantined.add(plugin);
            this.#onLog?.(plugin, { level: "error", source: "host", text: `Turned off: it stopped its extension host ${recent.length} times in ${Math.round(this.#options.crashWindowMs / 60_000)} minutes. It stays off until it is turned on again or OhMyGame restarts.` });
          }
        }
      },
      () => this.#game,
      () => this.#sessions,
      () => this.#browser,
      () => this.#models,
      this.editors,
      (plugin, level, text) => this.#onLog?.(plugin, { level, source: "native", text }),
    );
  }
}
