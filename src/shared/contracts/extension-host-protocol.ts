// 守护进程和扩展主机进程之间的消息，插件的本地条目 API 可以看到。每一件跨越边界都是简单、可序列的数据：没有守护进程对象，没有节点手柄。
import type { PluginSessionRequest, PluginSessions } from "@/shared/plugins/plugin-sessions.js";
import type { PluginHook } from "@/shared/plugins/plugin-hooks.js";
import type { PluginModelInfo, PluginModelRequest, PluginModelResult } from "@/shared/plugins/plugin-models.js";

import type { GameRecordingSaved } from "./game-recording.js";
import type {
  GameUseCapabilities,
  GameUseSnapshot,
  PlaytestAction,
  PlaytestCapture,
  PlaytestSnapshot,
  PlaytestViewport,
} from "@/shared/preview/playtest.js";

/** 5：项目主机可以启动并停止本地引擎会话。 */
export const EXTENSION_HOST_PROTOCOL_VERSION = 5;

/** 其结果大于此，序列化，失败而不是被发送。 */
export const HOST_RESULT_MAX_BYTES = 8 * 1024 * 1024;
/** 较长的进展和错误消息被切到这么多字符上。 */
export const HOST_MESSAGE_MAX_CHARS = 2_000;
/** 最多每多毫秒发出一个进展信息。 */
export const HOST_PROGRESS_INTERVAL_MS = 100;

/** 插件作为主机需要它：它的ID，版本，软件包目录和本地条目。 */
export interface ExtensionHostPlugin {
  id: string;
  version: string;
  root: string;
  entry: string;
  /** 该插件自己的数据目录，由其版本和项目共享。 */
  dataFolder: string;
  /** 工具列表声明；条目只能注册这些。 */
  tools: string[];
  /** 同样，土著指挥人员也掌握了清单名称。 */
  commands: string[];
  /** 项目类型为清单贡献，条目可登记其钩子。 */
  projectTypes: string[];
  /** 是否列表要求 `game`；只有这样，项目上下文才会有 `game`。 */
  game: boolean;
  /** 活动列表的 `contributes.hooks` 列表，是条目中唯一可以注册的列表。 */
  hooks: string[];
  sessions?: boolean;
  /** 是否要 `models` 的列表；只有这样，才会有其上下文 `models`。 */
  models?: boolean;
  /** 是否包含面板；仅此之后，才会有项目上下文 `panels`。 */
  panels?: boolean;
  configuration?: PluginConfigurationValues;
}

/** 插件的 `context.models` 询问守护进程。 */
export type PluginModelsHostRequest = { operation: "list" } | { operation: "complete"; request: unknown };

export type HostCallKind = "tool" | "command" | "projectType" | "hook";

/** 项目型的本土钩子是怎样做的。 */
export const PROJECT_TYPE_HOOKS = ["createProject", "buildWeb", "gameUse"] as const;
export type ProjectTypeHook = (typeof PROJECT_TYPE_HOOKS)[number];

/** `buildWeb` 返回什么：已建游戏，相对于项目目录。 */
export interface WebBuild {
  /** 主机服务目录，如 `.ohmygame/build/web`。 */
  folder: string;
  /** 打开其中的页面； `index.html` 省略时。 */
  entry?: string;
}

/**
 * 一个类型中的 `gameUse` 钩子接收到的：一个 `game_use` 请求该插件运行的游戏。 `session` 是插件自己的代号，用于一个会话的 `open` 返回。一个抓取器会给 `output` 写一个 PNG 或 JPEG 图像，一个它为这个调用而选择的目录中的文件，并返回它的大小。
 */
export type GameUseHookInput =
  /** 撇开，游戏按自己的大小运行；在知道后在结果中报告。 */
  | { operation: "open"; viewport?: { width: number; height: number } }
  | { operation: "inspect" | "close"; session: string }
  | { operation: "act"; session: string; actions: unknown[] }
  | { operation: "capture"; session: string; output: string }
  | { operation: "captureFrame"; session: string; output: string; frame: number };

/** `gameUse` 钩子怎么还回来的？ */
export interface GameUseHookResults {
  /** `session` 是会话插件的ID；应用给智能体自己的。 */
  open: { session: string; viewport?: { width: number; height: number }; gameState?: unknown };
  inspect: { viewport?: { width: number; height: number }; gameState?: unknown };
  act: { viewport?: { width: number; height: number }; gameState?: unknown };
  /** `frame` 是捕获的帧，它可能比游戏未准备好时的询问晚。 */
  capture: { frame?: number; notes?: string };
  captureFrame: { frame?: number; notes?: string };
  close: unknown;
}

/**
 * `context.game` 问守护进程，对于主机所服务的项目的游戏， `session` 是它的 `open` 返回的之一。
 */
export type PluginGameRequest =
  | { operation: "open"; viewport?: PlaytestViewport; path?: string; networkControl?: boolean }
  | { operation: "inspect" | "capture" | "recordStart" | "recordStop" | "close" | "reload"; session: string }
  | { operation: "act"; session: string; actions: PlaytestAction[] }
  | { operation: "actTogether"; players: { session: string; actions: PlaytestAction[] }[] }
  | { operation: "network"; session: string; online: boolean }
  | { operation: "captureFrame"; session: string; frame: number };

/**
 * 原生代码显示项目窗口中的某些东西：在其浏览器面板中的一页，或者插件自己的一个面板，其页面中 `state` 的听觉（API 2.35.0.）。
 */
export type PluginBrowserRequest = { operation: "open"; url: string } | { operation: "panel"; panel: string; state?: unknown };

export interface NativeEngineStart {
  executable: string;
  args: string[];
  cwd?: string;
  label?: string;
}

export interface NativeEngineSession {
  stop(): Promise<void>;
}

export function validEngineStart(value: unknown): value is NativeEngineStart {
  const text = (s: unknown) => typeof s === "string" && s.length <= 4096 && !s.includes("\0");
  const options = value as Partial<NativeEngineStart> | null;
  return !!options && text(options.executable) && !!options.executable?.trim() &&
    Array.isArray(options.args) && options.args.length <= 64 && options.args.every(text) &&
    (options.cwd === undefined || text(options.cwd)) &&
    (options.label === undefined || (text(options.label) && options.label.length <= 120));
}

export type HostRequest =
  | { type: "engine-reply"; id: number; error?: string }
  | { type: "activate"; id: number; plugin: ExtensionHostPlugin }
  | {
      type: "invoke";
      id: number;
      plugin: string;
      kind: HostCallKind;
      name: string;
      input: unknown;
      turn?: string;
      configuration?: PluginConfigurationValues;
      build?: PluginBuild;
    }
  | { type: "cancel"; id: number }
  | { type: "deactivate"; id: number; plugin: string }
  | { type: "stats"; id: number }
  /** 解除一切，然后离开。 */
  | { type: "shutdown"; id: number }
  /** 使用此 `id` 的对寄主的 `game` 消息的回答。 */
  | { type: "game-reply" | "sessions-reply" | "browser-reply" | "models-reply"; id: number; value?: unknown; error?: string };

export interface HostStats {
  rss: number;
  heapUsed: number;
  plugins: string[];
}

export type HostMessage =
  | { type: "engine-start"; id: number; plugin: string; options: NativeEngineStart }
  | { type: "engine-stop"; id: number; plugin: string; session: number }
  | { type: "ready"; protocol: number }
  | { type: "result"; id: number; value: unknown }
  | { type: "error"; id: number; message: string; cancelled?: boolean }
  /** `url` 是个人可能打开的https链接，例如设备的登录页面。 */
  | { type: "progress"; id: number; message: string; url?: string }
  | {
      type: "activated";
      id: number;
      tools: string[];
      commands: string[];
      ms: number;
    }
  | { type: "stats"; id: number; stats: HostStats }
  /**
   * 插件的 `context.game` 询问守护进程； `id` 是主机自己的，守护进程 `game-reply` 的答案。
   */
  | { type: "game"; id: number; plugin: string; request: PluginGameRequest }
  /** 插件放弃了用这个 `id` 提出的 `game` 请求。 */
  | { type: "game-cancel" | "sessions-cancel" | "browser-cancel" | "models-cancel"; id: number }
  | { type: "models"; id: number; plugin: string; request: PluginModelsHostRequest }
  | { type: "browser"; id: number; plugin: string; request: PluginBrowserRequest }
  | { type: "sessions"; id: number; plugin: string; request: PluginSessionRequest }
  /** 插件运行时打印的一行代码，通过 `console`。 */
  | { type: "log"; plugin: string; level: "info" | "warn" | "error"; text: string };

// 插件的本地条目导出：
//
//   export function activate(context: PluginContext): void | Promise<void>
//   export function deactivate(): void | Promise<void>   // optional

/** 人物对插件的 `configuration` 字段的值；仅与 `capabilities.secrets` 密钥。 */
export type PluginConfigurationValues = Record<string, string | boolean>;

export interface ToolCall {
  /** 呼叫者取消或呼叫时间终止时中止。 */
  signal: AbortSignal;
  /**
   * 说出电话的进行情况。使用 `url`，https 链接到个人需要，例如登录页面，应用在看到主机后会打开它；这些更新永远不会被删除。
   */
  progress(message: string, options?: { url?: string }): void;
  /** 智能体转调属于，当它来自一个。 */
  turn?: string;
  /** 插件的配置，用于此调用，默认已填充。 */
  configuration: Readonly<PluginConfigurationValues>;
  /** 对于一个其 `run.build` 为 `"web"` 的命令：游戏的网页构建，一旦呼叫结束就删除。 */
  build?: PluginBuild;
}

/** 一个网页构建一个命令所制作的应用：一个静态主机服务的文件， `index.html` 位于顶部。 */
export interface PluginBuild {
  folder: string;
}

export type ToolHandler = (
  input: unknown,
  call: ToolCall,
) => unknown | Promise<unknown>;

export interface Disposable {
  dispose(): void;
}

export interface PluginContext {
  nativeSessions?: { start(options: NativeEngineStart): Promise<NativeEngineSession> };
  pluginId: string;
  version: string;
  /** 此主机服务的项目； undefined 在应用主机中。 */
  project?: { folder: string };
  /**
   * 目录只使用此插件，用于下载、 缓存和项目间保存。每个版本都共享它；当最后一个版本未安装时，它将被删除。
   */
  dataFolder: string;
  /** 注册显示在表单中声明的插件的工具。 */
  registerTool(name: string, handler: ToolHandler): Disposable;
  /** 将处理器注册为 `run.native` 中的显示命令名称。 */
  registerCommand(name: string, handler: ToolHandler): Disposable;
  /**
   * 注册一个贡献的项目类型钩子： `createProject` 在类型没有模板（输入 `{ name }`）时会制作一个新项目， `buildWeb` 会构建一个 `"web-build"` 类型游戏并返回一个 `WebBuild`， `gameUse` 会运行一个 `"native"` 类型游戏的 `game_use` ( `GameUseHookInput`），如该类型 `gameUse` 所声明的那样。
   */
  registerProjectType(
    id: string,
    hooks: Partial<Record<ProjectTypeHook, ToolHandler>>,
  ): Disposable;
  /**
   * 登记清单的 `contributes.hooks` 列表中的某一事件的处理者。请参见 `PluginHookInputs`。
   */
  registerHook(event: PluginHook, handler: ToolHandler): Disposable;
  /** 当插件被关闭或主机停止时运行。 */
  onDispose(dispose: () => void | Promise<void>): void;
  /**
   * 项目的游戏，作为智能体的 `game_use` 的游戏，当运单要求 `game` 能力时进行； undefined 在应用主机中进行。
   */
  game?: PluginGame;
  /** 在桌面浏览器面板中打开一个页面；应用主机中不存在。 */
  browser?: {
    open(url: string): Promise<void>;
  };
  /**
   * 在项目的开放窗口中显示插件自己的一个面板，并有一个 `state` 的页面听觉（`host.opened`，或者 `open` 事件）： JSON 最多为 16，000个字符，如要去哪儿。 API 2.3.5.；程序主机和没有面板的插件中缺席。当项目未打开时失败。
   */
  panels?: {
    open(panel: string, options?: { state?: unknown }): Promise<void>;
  };
  /** 整个App系统，明确准许访问；项目主办方缺席。 */
  sessions?: PluginSessions;
  /**
   * 当运单要求 `models` 能力（API 2.3.5。0）时，个人设置的语言模型。每个请求都算在它们的使用上，并写在插件日志中；插件最多运行3个，并且每分钟30个，包含它的页。
   */
  models?: {
    list(): Promise<PluginModelInfo[]>;
    complete(request: PluginModelRequest, options?: { signal?: AbortSignal }): Promise<PluginModelResult>;
  };
  /** 激活快照。配置改变时重启持续插件。 */
  configuration: Readonly<PluginConfigurationValues>;
}

export interface PluginGameCallOptions {
  /** 中止放弃请求；放弃的 `open` 已关闭。 */
  signal?: AbortSignal;
}

/**
 * 项目的插件游戏：自己窗口中的网页游戏，或本地类型的游戏通过其插件。插件打开的会话是自己的，当它被关闭或主机停止时结束，并算入与智能体相同的限制。插件不能自己玩它所运行的游戏。
 */
export interface PluginGame {
  /**
   * 网页游戏 API 2.3.7.0： `path` 在游戏预览中打开路径，查询或散列，如 `game_use` 's所做的那样；与 `networkControl` 一起，会话网络可以被切换，用 `setOnline` 恢复。
   */
  open(options?: PluginGameCallOptions & { viewport?: PlaytestViewport; path?: string; networkControl?: boolean }): Promise<PluginGameSession>;
  /**
   * 一次播放插件的几个会话（API 2.3.7.0），每个会话都有自己的动作，如 `game_use` 的 `actTogether`；每个玩家一张快照，按顺序排列。
   */
  actTogether(
    players: { session: PluginGameSession; actions: PlaytestAction[] }[],
    options?: PluginGameCallOptions,
  ): Promise<(GameUseSnapshot | PlaytestSnapshot)[]>;
}

/** 游戏会话；其请求一次运行一次。 */
export interface PluginGameSession {
  readonly id: string;
  /** 游戏的运行时间可以做什么，如 `game_use` 所描述。 */
  readonly capabilities: GameUseCapabilities;
  /** 州 `open` 还。 */
  readonly snapshot: GameUseSnapshot | PlaytestSnapshot;
  inspect(options?: PluginGameCallOptions): Promise<GameUseSnapshot | PlaytestSnapshot>;
  act(actions: PlaytestAction[], options?: PluginGameCallOptions): Promise<GameUseSnapshot | PlaytestSnapshot>;
  capture(options?: PluginGameCallOptions): Promise<PlaytestCapture>;
  captureFrame(frame: number, options?: PluginGameCallOptions): Promise<PlaytestCapture>;
  /** 记录到项目媒体的最多60秒。 */
  recordStart(options?: PluginGameCallOptions): Promise<{ maxSeconds: number }>;
  recordStop(options?: PluginGameCallOptions): Promise<GameRecordingSaved>;
  /** 网页游戏（API 2.37.0）：作为玩家刷新，保留其存储功能，重新加载页面。 */
  reload(options?: PluginGameCallOptions): Promise<GameUseSnapshot | PlaytestSnapshot>;
  /**
   * 以 `networkControl` ( API 2.37.0)打开的网页游戏：离线结束页面已打开的每一个连接，拒绝新连接，直到再次上线。
   */
  setOnline(online: boolean, options?: PluginGameCallOptions): Promise<GameUseSnapshot | PlaytestSnapshot>;
  close(options?: PluginGameCallOptions): Promise<void>;
}

/** 进度更新链接是否是应用可能提供的链接：https，限定长度。 */
export function isProgressLink(value: unknown): value is string {
  return typeof value === "string" && value.length <= HOST_MESSAGE_MAX_CHARS && URL.canParse(value) && new URL(value).protocol === "https:";
}

const isStrings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

/** 检查每个字段，因为主机是一个单独的进程。 */
export function isHostMessage(value: unknown): value is HostMessage {
  if (!value || typeof value !== "object") return false;
  const message = value as Record<string, unknown>;
  if (message.type === "ready") return typeof message.protocol === "number";
  if (message.type === "log")
    return typeof message.plugin === "string" && typeof message.text === "string" && (message.level === "info" || message.level === "warn" || message.level === "error");
  if (typeof message.id !== "number") return false;
  switch (message.type) {
    case "engine-start":
      return typeof message.plugin === "string" && validEngineStart(message.options);
    case "engine-stop":
      return typeof message.plugin === "string" && typeof message.session === "number";
    case "result":
      return true;
    case "error":
      return (
        typeof message.message === "string" &&
        (message.cancelled === undefined ||
          typeof message.cancelled === "boolean")
      );
    case "progress":
      // 此处检查过：本地代码可以发送自己的消息给守护进程。
      return typeof message.message === "string" && (message.url === undefined || isProgressLink(message.url));
    case "activated":
      return (
        isStrings(message.tools) &&
        isStrings(message.commands) &&
        typeof message.ms === "number"
      );
    case "sessions":
    case "game": {
      const request = message.request as Record<string, unknown> | null;
      return typeof message.plugin === "string" && typeof request === "object" && request !== null && typeof request.operation === "string";
    }
    case "browser": {
      const request = message.request as Record<string, unknown> | null;
      return typeof message.plugin === "string" && (
        (request?.operation === "open" && typeof request.url === "string") ||
        (request?.operation === "panel" && typeof request.panel === "string"));
    }
    case "models": {
      const request = message.request as Partial<PluginModelsHostRequest> | null;
      return typeof message.plugin === "string" && (request?.operation === "list" || request?.operation === "complete");
    }
    case "models-cancel":
    case "browser-cancel":
    case "sessions-cancel":
    case "game-cancel":
      return true;
    case "stats": {
      const stats = message.stats as Record<string, unknown> | null;
      return (
        typeof stats === "object" &&
        stats !== null &&
        typeof stats.rss === "number" &&
        typeof stats.heapUsed === "number" &&
        isStrings(stats.plugins)
      );
    }
    default:
      return false;
  }
}
