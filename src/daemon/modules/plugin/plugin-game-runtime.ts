import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { analyzeBitmap } from "../../../shared/utils/capture-analysis.js";
import type { GameUseHookInput, GameUseHookResults } from "../../../shared/contracts/extension-host-protocol.js";
import {
  supportsGameUseOperation,
  type GameUseCapabilities,
  type GameUseOperation,
  type GameUseSnapshot,
  type GameRuntimeAdapter,
  type PlaytestCapture,
  type PlaytestRequest,
  type PlaytestResult,
  type PlaytestViewport,
  type PluginGameUseSpec,
} from "../../../shared/preview/playtest.js";

// 一个插件运行在 OhMyGame 外的游戏，正如 `game_use` 所看到的。
// 该插件的项目类型声明它支持什么（`gameUse`），其原生的 `gameUse` 钩子完成工作。
// app拥有智能体所看到的会话ID，将每个会话与插件的版本和打开它的主机进程联系起来，并读取它所选择的文件的每个抓取。
// 本地代码是信任的，因此这些检查捕获错误，而不是一个针对伤害的插件集。

/** 运行时间需要从插件的本地代码中获取什么。 */
export interface PluginGameHooks {
  /** 在项目中运行该类型 `gameUse` 钩。 */
  call(input: GameUseHookInput, signal?: AbortSignal): Promise<unknown>;
  /** 如果一个是，项目扩展主机的哪个开始正在运行。 */
  generation(): Promise<number | undefined>;
  /** 在会话打开时保持项目主机运行。 */
  hold(): Promise<(() => void) | undefined>;
  /**
   * 该类型作为项目现在使用的版本的 `gameUse` 即是宣布，或者在它不再有时，或者不再使用时为 undefined。
   */
  current(): Promise<PluginGameUseSpec | undefined>;
}

export interface PluginGameRuntimeOptions {
  /** 项目类型 `publisher/name:type`。 */
  provider: string;
  /** 其插件的版本；运行时服务于一个，因为会话ids是该版本的。 */
  version: string;
  spec: PluginGameUseSpec;
  hooks: PluginGameHooks;
  /** 制作每个目录的地方；系统中暂不保存的临时目录。 */
  temporaryDirectory?: string;
  /** 这么长时间未使用的会话已关闭。 */
  idleMs?: number;
}

/** 一个项目的游戏可能同时开放，通过对话进行。 */
const MAX_SESSIONS = 4;
const IDLE_MS = 10 * 60_000;
/** 较大文件在读之前被拒绝。 */
export const MAX_CAPTURE_BYTES = 32 * 1024 * 1024;
/** 较大的图像在解码时被拒绝。 */
const MAX_CAPTURE_PIXELS = 8192 * 8192;
/** 捕捉量被缩小以适应这个，正如一个模型读它。 */
const CAPTURE_MAX_EDGE = 1568;
const CAPTURE_JPEG_QUALITY = 80;
const MAX_SESSION_ID = 200;
/** 一个插件说关于抓取的什么被切到这么多字符。 */
const MAX_NOTES = 2_000;

interface Session {
  id: string;
  /** 插件本身的ID。 */
  plugin: string;
  generation: number | undefined;
  release: (() => void) | undefined;
  viewport: PlaytestViewport | undefined;
  /** 请求一次一次一次。 */
  queue: Promise<unknown>;
  idle: ReturnType<typeof setTimeout> | undefined;
}

export class PluginGameRuntime implements GameRuntimeAdapter {
  readonly available = true;
  readonly capabilities: GameUseCapabilities;
  readonly #options: PluginGameRuntimeOptions;
  readonly #sessions = new Map<string, Session>();
  /** 打开仍在等待插件，所以会话限制数它们。 */
  #opening = 0;
  #closed = false;

  constructor(options: PluginGameRuntimeOptions) {
    this.#options = options;
    this.capabilities = pluginGameCapabilities(options.spec);
  }

  get provider() { return this.#options.provider; }
  get spec() { return this.#options.spec; }
  get version() { return this.#options.version; }

  async request(request: PlaytestRequest, signal?: AbortSignal): Promise<PlaytestResult> {
    signal?.throwIfAborted();
    if (request.operation === "closeAll") {
      await this.#closeAll();
      return { operation: "closeAll" };
    }
    if (this.#closed) throw new Error("This game runtime has closed");
    // 插件自己的操作，只有网页游戏有。
    if (request.operation === "reload" || request.operation === "network") throw new Error(`${this.#options.provider} does not support ${request.operation}`);
    if (!supportsGameUseOperation(this.capabilities, request.operation))
      throw new Error(`${this.#options.provider} does not support ${request.operation} in game_use`);
    // 该项目可能已经转移到一个自工具制作以来就已经放弃的版本。
    const current = await this.#options.hooks.current();
    if (!current || !supportsGameUseOperation(pluginGameCapabilities(current), request.operation))
      throw new Error(`${this.#options.provider} no longer supports ${request.operation} in game_use; start a new conversation`);
    if (request.operation === "open") {
      if (request.target.runtime !== "plugin" || request.target.provider !== this.#options.provider)
        throw new Error(`This game runtime opens ${this.#options.provider}`);
      return { operation: "open", snapshot: await this.#open(request.viewport, signal) };
    }
    if (request.operation === "actTogether") throw new Error(`${this.#options.provider} does not support actTogether in game_use`);
    // 结束会议，但会议已结束，或东道主停止。
    if (request.operation === "close" && !this.#sessions.has(request.sessionId)) return { operation: "close" };
    const session = this.#session(request.sessionId);
    return this.#serial(session, async () => {
      // 重新启动的会话，无需询问新的会话即可被解除。
      if (request.operation === "close") {
        await this.#close(session);
        return { operation: "close" };
      }
      await this.#assertLive(session);
      switch (request.operation) {
        case "inspect":
        case "act": {
          const result = await this.#call(
            request.operation === "act"
              ? { operation: "act", session: session.plugin, actions: request.actions }
              : { operation: "inspect", session: session.plugin },
            signal,
          ) as Partial<GameUseHookResults["act"]> | undefined;
          return { operation: request.operation, snapshot: this.#snapshot(session, result) };
        }
        case "capture":
          return { operation: "capture", capture: await this.#capture(session, undefined, signal) };
        case "captureFrame": {
          const max = current.maxFrame ?? 0;
          if (!Number.isInteger(request.frame) || request.frame < 1 || request.frame > max)
            throw new Error(`frame must be a whole number from 1 to ${max}`);
          return { operation: "captureFrame", capture: await this.#capture(session, request.frame, signal) };
        }
        case "recordStart":
        case "recordStop":
          throw new Error(`${this.#options.provider} does not record video`);
      }
    });
  }

  close(): void {
    // 首先结束，所以仍在开放的届会本身结束。
    this.#closed = true;
    void this.#closeAll();
  }

  async #open(viewport: PlaytestViewport | undefined, signal?: AbortSignal): Promise<GameUseSnapshot> {
    if (viewport) validateViewport(viewport);
    if (this.#sessions.size + this.#opening >= MAX_SESSIONS)
      throw new Error(`At most ${MAX_SESSIONS} game sessions can be open in a project; close one first`);
    // 空档会话被保留到注册或关闭。插件的打开没有取消，因为取消的呼叫结果会随其中的会话丢失；一个放弃的会话到达后关闭。
    this.#opening += 1;
    let abandoned = false;
    const opening = (async () => {
      try {
        const result = await this.#call(viewport ? { operation: "open", viewport } : { operation: "open" }) as Partial<GameUseHookResults["open"]> | undefined;
        const plugin = result?.session;
        if (typeof plugin !== "string" || !plugin || plugin.length > MAX_SESSION_ID)
          throw new Error(`${this.#options.provider} opened the game without naming its session`);
        const session: Session = {
          id: `plugin-${randomUUID()}`,
          plugin,
          generation: await this.#options.hooks.generation(),
          release: await this.#options.hooks.hold(),
          viewport: viewportOf(result?.viewport) ?? viewport,
          queue: Promise.resolve(),
          idle: undefined,
        };
        if (abandoned || this.#closed) {
          await this.#close(session);
          return undefined;
        }
        this.#sessions.set(session.id, session);
        this.#touch(session);
        return this.#snapshot(session, result);
      } finally {
        this.#opening -= 1;
      }
    })();
    const snapshot = await untilAborted(opening, signal, () => { abandoned = true; });
    if (!snapshot) throw new Error("This game runtime has closed");
    return snapshot;
  }

  async #capture(session: Session, frame: number | undefined, signal?: AbortSignal): Promise<PlaytestCapture> {
    const folder = await mkdtemp(path.join(this.#options.temporaryDirectory ?? tmpdir(), "ohmygame-capture-"));
    try {
      const output = path.join(folder, "capture.image");
      const result = await this.#call(
        frame === undefined
          ? { operation: "capture", session: session.plugin, output }
          : { operation: "captureFrame", session: session.plugin, output, frame },
        signal,
      ) as Partial<GameUseHookResults["captureFrame"]> | undefined;
      signal?.throwIfAborted();
      const image = await readCapture(output);
      const captured = typeof result?.frame === "number" && Number.isInteger(result.frame) && result.frame > 0 ? result.frame : frame;
      const notes = typeof result?.notes === "string" ? result.notes.trim().slice(0, MAX_NOTES) : "";
      return {
        sessionId: session.id,
        ...image,
        ...(frame === undefined ? {} : { source: "fresh-run" as const, frame: captured }),
        ...(notes ? { notes } : {}),
      };
    } finally {
      await rm(folder, { recursive: true, force: true }).catch(() => {});
    }
  }

  async #close(session: Session): Promise<void> {
    this.#sessions.delete(session.id);
    clearTimeout(session.idle);
    try {
      // 一个重新开始的东道主已经忘记了会话。
      if (session.generation === await this.#options.hooks.generation())
        await this.#call({ operation: "close", session: session.plugin });
    } finally {
      session.release?.();
    }
  }

  async #closeAll(): Promise<void> {
    await Promise.allSettled([...this.#sessions.values()].map((session) => this.#serial(session, () => this.#close(session))));
  }

  /** 开会的主办方仍必须是正在开会的主办方。 */
  async #assertLive(session: Session): Promise<void> {
    if (!this.#sessions.has(session.id)) throw new Error(`Game session not found: ${session.id}`);
    if (session.generation !== await this.#options.hooks.generation()) {
      this.#sessions.delete(session.id);
      clearTimeout(session.idle);
      session.release?.();
      throw new Error(`Game session ${session.id} ended because ${this.#options.provider}'s plugin restarted; open a new one`);
    }
    this.#touch(session);
  }

  #session(id: string): Session {
    const session = this.#sessions.get(id);
    if (!session) throw new Error(`Game session not found: ${id}`);
    return session;
  }

  #serial<T>(session: Session, task: () => Promise<T>): Promise<T> {
    const run = session.queue.then(task, task);
    session.queue = run.catch(() => {});
    return run;
  }

  #touch(session: Session): void {
    clearTimeout(session.idle);
    session.idle = setTimeout(() => {
      if (this.#sessions.get(session.id) === session) void this.#serial(session, () => this.#close(session)).catch(() => {});
    }, this.#options.idleMs ?? IDLE_MS);
    session.idle.unref?.();
  }

  #snapshot(session: Session, result: Partial<GameUseHookResults["act"]> | undefined): GameUseSnapshot {
    const viewport = viewportOf(result?.viewport);
    if (viewport) session.viewport = viewport;
    return {
      sessionId: session.id,
      runtime: "plugin",
      capabilities: this.capabilities,
      ...(session.viewport ? { viewport: session.viewport } : {}),
      ...(result?.gameState === undefined ? {} : { gameState: result.gameState }),
    };
  }

  async #call(input: GameUseHookInput, signal?: AbortSignal): Promise<unknown> {
    try {
      return await this.#options.hooks.call(input, signal);
    } catch (error) {
      if (signal?.aborted) throw error;
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`${this.#options.provider} could not ${input.operation} the game: ${message}`);
    }
  }
}

/** 等待 `task`，或拒绝当 `signal` 第一次中止，在告诉 `onAbort` 之后； `task` 运行在。 */
function untilAborted<T>(task: Promise<T>, signal: AbortSignal | undefined, onAbort: () => void): Promise<T> {
  if (!signal) return task;
  return new Promise<T>((resolve, reject) => {
    const abort = () => {
      onAbort();
      void task.catch(() => {});
      reject(signal.reason);
    };
    if (signal.aborted) return abort();
    signal.addEventListener("abort", abort, { once: true });
    task.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

/** `game_use` 的插件的报价是已宣布的 `gameUse`。 */
export function pluginGameCapabilities(spec: PluginGameUseSpec): GameUseCapabilities {
  const captures = spec.operations.includes("capture") || spec.operations.includes("captureFrame");
  const operations: GameUseOperation[] = ["open", ...spec.operations, "close"];
  return {
    runtime: "plugin",
    projectTypes: [],
    input: spec.operations.includes("act") ? [...spec.input ?? []] : [],
    observation: captures ? ["screenshot"] : [],
    deterministic: [],
    watch: false,
    operations,
  };
}

/**
 * 读取插件所写的图像：限定大小的正则文件，而非链接，限定像素的 PNG 或 JPEG，缩放以适应模型，并发送到 JPEG，空白支票与网络运行时间的捕获相同。
 */
export async function readCapture(file: string): Promise<Omit<PlaytestCapture, "sessionId">> {
  let bytes: Buffer;
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch((error: NodeJS.ErrnoException) => {
    throw new Error(error.code === "ENOENT" ? "The plugin did not write the capture" : `The capture could not be read: ${error.code ?? error.message}`);
  });
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error("The capture is not a file");
    if (stat.size > MAX_CAPTURE_BYTES) throw new Error(`The capture is larger than ${MAX_CAPTURE_BYTES / 1024 / 1024} MB`);
    if (stat.size === 0) throw new Error("The capture is empty");
    bytes = await handle.readFile();
  } finally {
    await handle.close();
  }
  const decode = () => sharp(bytes, { limitInputPixels: MAX_CAPTURE_PIXELS, failOn: "error" });
  const metadata = await decode().metadata().catch(() => undefined);
  if (!metadata || (metadata.format !== "png" && metadata.format !== "jpeg") || !metadata.width || !metadata.height)
    throw new Error("The capture is not a PNG or JPEG image");
  const scaled = () => decode().resize({ width: CAPTURE_MAX_EDGE, height: CAPTURE_MAX_EDGE, fit: "inside", withoutEnlargement: true });
  const [{ data: pixels, info }, jpeg] = await Promise.all([
    scaled().ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
    scaled().flatten({ background: "#000000" }).jpeg({ quality: CAPTURE_JPEG_QUALITY }).toBuffer(),
  ]).catch(() => { throw new Error("The capture could not be decoded"); });
  const scaledDown = info.width !== metadata.width || info.height !== metadata.height;
  return {
    mediaType: "image/jpeg",
    data: jpeg.toString("base64"),
    width: info.width,
    height: info.height,
    ...(scaledDown ? { sourceWidth: metadata.width, sourceHeight: metadata.height } : {}),
    analysis: analyzeBitmap(pixels, info.width, info.height, "rgba"),
  };
}

function viewportOf(value: unknown): PlaytestViewport | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { width, height } = value as Record<string, unknown>;
  return typeof width === "number" && typeof height === "number" && Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0 && width <= 8192 && height <= 8192
    ? { width, height }
    : undefined;
}

function validateViewport(viewport: PlaytestViewport): void {
  if (!Number.isInteger(viewport.width) || !Number.isInteger(viewport.height) ||
      viewport.width < 240 || viewport.width > 4096 || viewport.height < 240 || viewport.height > 4096)
    throw new Error("Playtest viewport dimensions must be integers between 240 and 4096");
}
