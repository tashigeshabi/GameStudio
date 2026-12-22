import { projectTypePlugin } from "@/shared/project/project-file.js";
import type { PluginGameRequest } from "@/shared/contracts/extension-host-protocol.js";
import {
  ACT_TOGETHER_MAX_PLAYERS,
  ACT_TOGETHER_MIN_PLAYERS,
  GAME_USE_OPERATIONS,
  MAX_CAPTURE_FRAME,
  supportsGameUseOperation,
  type GameRuntimeAdapter,
  type GameUseOpenTarget,
  type GameUseOperation,
} from "@/shared/preview/playtest.js";
import { OwnedPlaytestDriver } from "@/daemon/modules/preview/owned-playtest.js";
import { checkedActions, previewUrl } from "@/daemon/modules/preview/playtest-tools.js";

// 一个插件的 `context.game`：项目游戏作为智能体的 game_use 播放，通过相同的运行时间，等等在相同的限度内。
// 每个插件的会话都是自己的，每个项目主机的启动时间，当主机停止或卸下插件时结束。
// 原生代码是信任的； `game` 能力是人物的说辞，而不是墙。

/** 项目的游戏，作为智能体 game_use 获得的。 */
export interface ProjectGame {
  runtime: GameRuntimeAdapter;
  target(signal?: AbortSignal): Promise<GameUseOpenTarget>;
  /** 对于本地类型的游戏，类型为 `publisher/name:type`，其插件运行该游戏。 */
  provider?: string;
  /** 媒体有录音的节目。 */
  projectId: string;
}

export interface PluginGameCaller {
  /** 主机服务的项目目录。 */
  folder: string;
  plugin: string;
  /** 项目主机插件的哪个开始运行。 */
  generation: number;
}

interface Owner {
  runtime: GameRuntimeAdapter;
  driver: OwnedPlaytestDriver;
  /** 每期请示，一时一刻。 */
  queues: Map<string, Promise<unknown>>;
}

const MAX_SESSION_ID = 200;
const key = (folder: string, plugin: string, generation: number) => JSON.stringify([folder, plugin, generation]);

export class PluginGameBridge {
  readonly #owners = new Map<string, Owner>();

  constructor(private readonly game: (folder: string) => Promise<ProjectGame | undefined>) {}

  async handle(caller: PluginGameCaller, request: PluginGameRequest, signal: AbortSignal): Promise<unknown> {
    const game = await this.game(caller.folder);
    if (!game?.runtime.available) throw new Error("This project has no game to play here");
    // 自己的游戏会通过它的 gameUse 钩子回到它。
    if (game.provider && projectTypePlugin(game.provider) === caller.plugin)
      throw new Error(`${caller.plugin} runs this project's game itself`);
    const operation = request?.operation;
    // 重新加载和网络是网络运行时间的，它运行的不是插件。
    const webOnly = operation === "reload" || operation === "network" || (operation === "open" && (request.networkControl === true || request.path !== undefined));
    if (webOnly ? !!game.provider : !GAME_USE_OPERATIONS.includes(operation as GameUseOperation) || !supportsGameUseOperation(game.runtime.capabilities, operation as GameUseOperation))
      throw new Error(`This project's game can't ${operation === "open" ? (request.networkControl === true ? "control the network" : "open a path") : operation === "network" ? "control the network" : String(operation)}`);
    const owner = await this.#owner(caller, game.runtime);
    if (request.operation === "open") {
      if (request.path !== undefined && (typeof request.path !== "string" || request.path.length > 1_000)) throw new Error("path is a string of at most 1000 characters");
      let target = await game.target(signal);
      if (request.path && target.runtime === "web") target = { ...target, url: previewUrl(target.url, request.path) };
      const result = await owner.driver.request({
        operation: "open",
        target,
        ...(request.viewport ? { viewport: request.viewport } : target.runtime === "plugin" ? {} : { viewport: { width: 1280, height: 720 } }),
        ...(request.networkControl === true ? { networkControl: true } : {}),
      }, signal);
      if (result.operation !== "open") throw new Error("Unexpected game response");
      if (signal.aborted) {
        await owner.driver.request({ operation: "close", sessionId: result.snapshot.sessionId }).catch(() => {});
        signal.throwIfAborted();
      }
      return result.snapshot;
    }
    if (request.operation === "actTogether") {
      const players = Array.isArray(request.players) ? request.players : [];
      const sessionIds = players.map((player) => player?.session);
      if (players.length < ACT_TOGETHER_MIN_PLAYERS || players.length > ACT_TOGETHER_MAX_PLAYERS || new Set(sessionIds).size !== players.length || sessionIds.some((id) => typeof id !== "string" || !id || id.length > MAX_SESSION_ID))
        throw new Error(`actTogether takes ${ACT_TOGETHER_MIN_PLAYERS} to ${ACT_TOGETHER_MAX_PLAYERS} different sessions`);
      const checked = players.map((player) => ({ sessionId: player.session, actions: checkedActions(game.runtime, player.actions) }));
      return this.#serial(owner, sessionIds, async () => {
        const result = await owner.driver.request({ operation: "actTogether", players: checked }, signal);
        return result.operation === "actTogether" ? result.snapshots : null;
      });
    }
    const sessionId = request.session;
    if (typeof sessionId !== "string" || !sessionId || sessionId.length > MAX_SESSION_ID) throw new Error("session is required");
    return this.#serial(owner, [sessionId], async () => {
      switch (request.operation) {
        case "reload": {
          const result = await owner.driver.request({ operation: "reload", sessionId }, signal);
          return result.operation === "reload" ? result.snapshot : null;
        }
        case "network": {
          if (typeof request.online !== "boolean") throw new Error("online must be true or false");
          const result = await owner.driver.request({ operation: "network", sessionId, online: request.online }, signal);
          return result.operation === "network" ? result.snapshot : null;
        }
        case "inspect":
        case "capture":
        case "recordStop":
        case "close": {
          const result = await owner.driver.request({ operation: request.operation, sessionId }, signal);
          if (result.operation === "inspect") return result.snapshot;
          if (result.operation === "capture") return result.capture;
          if (result.operation === "recordStop") return result.recording;
          return null;
        }
        case "act": {
          const result = await owner.driver.request({ operation: "act", sessionId, actions: checkedActions(game.runtime, request.actions) }, signal);
          return result.operation === "act" ? result.snapshot : null;
        }
        case "captureFrame": {
          if (!Number.isInteger(request.frame) || request.frame < 1 || request.frame > MAX_CAPTURE_FRAME) throw new Error("frame must be a whole number from 1");
          const result = await owner.driver.request({ operation: "captureFrame", sessionId, frame: request.frame }, signal);
          return result.operation === "captureFrame" ? result.capture : null;
        }
        case "recordStart": {
          const result = await owner.driver.request({ operation: "recordStart", sessionId, projectId: game.projectId, title: `${caller.plugin} playtest` }, signal);
          return result.operation === "recordStart" ? { maxSeconds: result.maxSeconds } : null;
        }
      }
    });
  }

  /** 停止打开的会话，或它卸下的一个插件的会话，关闭。 */
  release({ folder, generation, plugin }: { folder: string; generation: number; plugin?: string }): void {
    for (const [ownerKey, owner] of this.#owners) {
      const [ownerFolder, ownerPlugin, ownerGeneration] = JSON.parse(ownerKey) as [string, string, number];
      if (ownerFolder !== folder || ownerGeneration !== generation || (plugin && ownerPlugin !== plugin)) continue;
      this.#owners.delete(ownerKey);
      void owner.driver.cleanup();
    }
  }

  async close(): Promise<void> {
    const owners = [...this.#owners.values()];
    this.#owners.clear();
    await Promise.allSettled(owners.map((owner) => owner.driver.cleanup()));
  }

  async #owner(caller: PluginGameCaller, runtime: GameRuntimeAdapter): Promise<Owner> {
    const ownerKey = key(caller.folder, caller.plugin, caller.generation);
    const existing = this.#owners.get(ownerKey);
    if (existing?.runtime === runtime) return existing;
    // 该项目的游戏运行时间再次完成；旧的游戏中打开的则关闭。
    if (existing) await existing.driver.cleanup();
    const owner: Owner = { runtime, driver: new OwnedPlaytestDriver(runtime), queues: new Map() };
    this.#owners.set(ownerKey, owner);
    return owner;
  }

  /** 在每届届会的每一个较早的请求后执行任务。 */
  #serial<T>(owner: Owner, sessionIds: string[], task: () => Promise<T>): Promise<T> {
    const before = Promise.allSettled(sessionIds.map((sessionId) => owner.queues.get(sessionId) ?? Promise.resolve()));
    const run = before.then(task);
    const settled = run.catch(() => {});
    for (const sessionId of sessionIds) owner.queues.set(sessionId, settled);
    void settled.then(() => {
      for (const sessionId of sessionIds) if (owner.queues.get(sessionId) === settled) owner.queues.delete(sessionId);
    });
    return run;
  }
}
