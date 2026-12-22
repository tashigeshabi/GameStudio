import type { ProjectType } from "@/shared/contracts/contracts.js";
import type { GameRecordingSaved } from "@/shared/contracts/game-recording.js";

export interface PlaytestViewport {
  width: number;
  height: number;
}

/** `plugin`：一个插件的本地代码运行的游戏，用于宣布 `gameUse` 的项目类型。 */
export type GameRuntime = "web" | "godot" | "unity" | "plugin";
export type GameProjectType = ProjectType;
export type GameUseInputCapability = "pointer" | "keyboard" | "text" | "touch" | "resize";
export type GameUseObservationCapability = "screenshot" | "video" | "dom" | "canvas" | "console" | "network";
export type GameUseDeterminismCapability = "snapshot" | "reset" | "seed" | "step";
/**
 * `game_use` 可以要求运行时间来完成。 `capture` 是运行会话的当前框架； `captureFrame` 从开始再次运行游戏，并捕获帧N，因此它显示运行，而不是会话现在显示的。 `actTogether` 同时运行多个会话的动作，作为一个多人游戏的玩家，可以在路上抽取每个会话的游戏状态。
 */
export const GAME_USE_OPERATIONS = ["open", "inspect", "act", "actTogether", "capture", "captureFrame", "recordStart", "recordStop", "close"] as const;
export type GameUseOperation = (typeof GAME_USE_OPERATIONS)[number];
/** 操作一个插件的项目类型可以声明； `open` 和 `close` 它总是有。 */
export const PLUGIN_GAME_USE_OPERATIONS = ["inspect", "act", "capture", "captureFrame"] as const;
export type PluginGameUseOperation = (typeof PLUGIN_GAME_USE_OPERATIONS)[number];
/** 输入插件的运行时间可能要花费。文本需要页面元素，而插件的快照没有这些元素。 */
export const PLUGIN_GAME_USE_INPUT = ["pointer", "keyboard", "touch", "resize"] as const;
export type PluginGameUseInput = (typeof PLUGIN_GAME_USE_INPUT)[number];
/** 插件项目类型的 `gameUse` 作为其表单宣布。 */
export interface PluginGameUseSpec {
  operations: readonly PluginGameUseOperation[];
  input?: readonly PluginGameUseInput[];
  maxFrame?: number;
}
/** 最高帧 `captureFrame` 可能要。 */
export const MAX_CAPTURE_FRAME = 100_000;

export interface GameUseCapabilities {
  runtime: GameRuntime;
  projectTypes: readonly GameProjectType[];
  input: readonly GameUseInputCapability[];
  observation: readonly GameUseObservationCapability[];
  deterministic: readonly GameUseDeterminismCapability[];
  watch: boolean;
  /**
   * 运行时间支持的操作。退出时，它支持 `captureFrame` 以外的每个操作，如网络运行时间所为； `recordStart` 和 `recordStop` 也需要 `video`， `capture` 需要 `screenshot`。
   */
  operations?: readonly GameUseOperation[];
}

/** 运行时间是否支持一项行动，通过它宣布的行动和观察。 */
export function supportsGameUseOperation(capabilities: GameUseCapabilities, operation: GameUseOperation): boolean {
  if (capabilities.operations && !capabilities.operations.includes(operation)) return false;
  if (!capabilities.operations && operation === "captureFrame") return false;
  if (operation === "capture" || operation === "captureFrame") return capabilities.observation.includes("screenshot");
  if (operation === "recordStart" || operation === "recordStop") return capabilities.observation.includes("video");
  return true;
}

export const WEB_GAME_USE_CAPABILITIES: GameUseCapabilities = {
  runtime: "web",
  projectTypes: ["web-game", "general"],
  input: ["pointer", "keyboard", "text", "touch", "resize"],
  observation: ["screenshot", "video", "dom", "canvas", "console", "network"],
  deterministic: [],
  watch: true,
};

export type GameUseOpenTarget =
  | { runtime: "web"; url: string }
  | { runtime: "godot" | "unity"; projectPath: string }
  /** `provider` 是项目类型， `publisher/name:type`，其插件运行游戏。 */
  | { runtime: "plugin"; provider: string; projectPath: string };

export type PlaytestTarget =
  | { selector: string }
  | { testId: string }
  | { text: string }
  | { role: string; name?: string }
  | { x: number; y: number };

export type PlaytestAction =
  | { type: "click"; target: PlaytestTarget }
  | { type: "type"; target: Exclude<PlaytestTarget, { x: number; y: number }>; text: string }
  | { type: "press"; key: string; duration?: number }
  | { type: "touch"; x: number; y: number }
  | { type: "wait"; milliseconds: number }
  | { type: "resize"; viewport: PlaytestViewport }
  | { type: "bridge"; method: "reset" }
  | { type: "bridge"; method: "setSeed" | "step"; value: number };

export interface PlaytestElement {
  index: number;
  tag: string;
  role?: string;
  name?: string;
  text?: string;
  testId?: string;
  disabled: boolean;
  box: { x: number; y: number; width: number; height: number };
}

export interface PlaytestCanvas {
  index: number;
  width: number;
  height: number;
  box: { x: number; y: number; width: number; height: number };
  visible: boolean;
}

export interface PlaytestLog {
  level: "debug" | "info" | "warning" | "error";
  message: string;
  source?: string;
  line?: number;
  timestamp: string;
}

export interface PlaytestFailedRequest {
  url: string;
  error: string;
  timestamp: string;
}

export interface GameUseSnapshot {
  sessionId: string;
  runtime: GameRuntime;
  capabilities: GameUseCapabilities;
  /** 当一个插件的运行时间按自己的大小打开，而还没有说出来时，就被抛在一边。 */
  viewport?: PlaytestViewport;
  gameState?: unknown;
  bridgeCapabilities?: string[];
}

export interface PlaytestSnapshot extends GameUseSnapshot {
  url: string;
  title: string;
  readyState: string;
  elements: PlaytestElement[];
  canvases: PlaytestCanvas[];
  /** 页面及其框的可见文本，截图。 */
  text?: string;
  logs: PlaytestLog[];
  failedRequests: PlaytestFailedRequest[];
}

export interface PlaytestCapture {
  sessionId: string;
  mediaType: "image/jpeg";
  data: string;
  width: number;
  height: number;
  /**
   * `fresh-run` 当游戏从开始再次运行时，用于此抓取（`captureFrame`），位于 `frame`。新的运行不会被保证要重现。离开，是会话当前框架。
   */
  source?: "fresh-run";
  frame?: number;
  /** 所捕获的运行时间大小，当图像从它缩小时。 */
  sourceWidth?: number;
  sourceHeight?: number;
  /** 运行时间对抓获的描述，比如游戏还在装填。 */
  notes?: string;
  analysis: {
    sampledPixels: number;
    opaqueRatio: number;
    luminanceMean: number;
    luminanceVariance: number;
    likelyBlank: boolean;
  };
}

/** 一次 `actTogether` 会话同时运行，其所带样品在途中。 */
export const ACT_TOGETHER_MIN_PLAYERS = 2;
export const ACT_TOGETHER_MAX_PLAYERS = 4;
export const ACT_TOGETHER_MAX_SAMPLES = 5;
export const ACT_TOGETHER_MAX_SAMPLE_MS = 10_000;

export interface PlaytestPlayerActions {
  sessionId: string;
  actions: PlaytestAction[];
}

/**
 * 如何运行一个 `actTogether`：从一开始，每个玩家的行动结束，最后检查前的整个呼叫。玩家的 `elapsedMs` 重叠同时行动。
 */
export interface PlaytestTogetherTiming {
  elapsedMs: number;
  players: { sessionId: string; elapsedMs: number }[];
}

/** 每场比赛的比赛状态，从其桥 `snapshot`，在 `actTogether` 的某一时刻。 */
export interface PlaytestStateSample {
  /** 玩家动作开始后米利秒。 */
  atMs: number;
  /** 按会话 ID 的游戏状态；没有快照桥的会话被忽略。 */
  states: Record<string, unknown>;
}

export interface PlaytestWatchState {
  visible: boolean;
  activeSessions: number;
}

export type PlaytestRequest =
  /** 左撇子，插件的运行时间使用游戏自己的大小；网络运行时间总是得到一个。 */
  | {
    operation: "open";
    target: GameUseOpenTarget;
    viewport?: PlaytestViewport;
    /** 网络运行时间：让 `network` 关闭会话，并在线上，包含已打开的连接。 */
    networkControl?: boolean;
  }
  | { operation: "inspect"; sessionId: string }
  | { operation: "act"; sessionId: string; actions: PlaytestAction[] }
  /** `samples` 是开始后的毫秒，以递增顺序排列。 */
  | { operation: "actTogether"; players: PlaytestPlayerActions[]; samples?: number[] }
  | { operation: "capture"; sessionId: string }
  | { operation: "captureFrame"; sessionId: string; frame: number }
  /** `title` 将项目媒体中的录音命名；智能体的录音是 " Agent 游戏测试"。 */
  /** `projectId`：其媒体保持录音的项目。 */
  | { operation: "recordStart"; sessionId: string; projectId: string; title?: string }
  | { operation: "recordStop"; sessionId: string }
  | { operation: "close"; sessionId: string }
  | { operation: "closeAll" }
  /** 插件的 `context.game`，在网络运行时间：重新加载页面，保持其存储，作为玩家刷新。 */
  | { operation: "reload"; sessionId: string }
  /** 一个插件的 `context.game`，用于一个以 `networkControl` 打开的会话：离线结束每条连接，拒绝新的连接。 */
  | { operation: "network"; sessionId: string; online: boolean };

export type PlaytestResult =
  | { operation: "open"; snapshot: GameUseSnapshot }
  | { operation: "inspect"; snapshot: GameUseSnapshot }
  | { operation: "act"; snapshot: GameUseSnapshot }
  /** 按请求顺序，每个玩家一张快照。 */
  | { operation: "actTogether"; snapshots: GameUseSnapshot[]; timing: PlaytestTogetherTiming; samples?: PlaytestStateSample[] }
  | { operation: "capture"; capture: PlaytestCapture }
  | { operation: "captureFrame"; capture: PlaytestCapture }
  | { operation: "recordStart"; sessionId: string; maxSeconds: number }
  | { operation: "recordStop"; sessionId: string; recording: GameRecordingSaved }
  | { operation: "close" | "closeAll" }
  | { operation: "reload"; snapshot: GameUseSnapshot }
  | { operation: "network"; snapshot: GameUseSnapshot };

export interface GameRuntimeAdapter {
  readonly available: boolean;
  readonly capabilities: GameUseCapabilities;
  request(request: PlaytestRequest, signal?: AbortSignal): Promise<PlaytestResult>;
  close(): void;
}

export type PlaytestIpcMessage =
  | { channel: "ohmygame:playtest-request"; id: string; request: PlaytestRequest }
  | { channel: "ohmygame:playtest-cancel"; id: string }
  | { channel: "ohmygame:playtest-response"; id: string; result?: PlaytestResult; error?: string };
