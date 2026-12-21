/**
 * 规则玩家的浏览器运行到房间：游戏自 defineGame 或 defineRealtimeGame 的规则，游戏服务从未运行过。
 * 服务保留房间——座位，阶段，顺序，重联和保存状态——并要求主机玩家应用规则；它只接受游戏的部分答案。 docs/multiplayer.md 描述了交换。
 */
import {
  isRecord,
  type MultiplayerGameState,
  type RealtimeAction,
  type RealtimeInput,
  type TurnCommand,
} from "./multiplayer-protocol.js";
import { nextTurn, type GameAdapter } from "./rules.js";

/** 其规则运行在玩家浏览器上的部署的 adapterId。 */
export const HOST_ADAPTER_ID = "host";
/** 主机播放器可能发送的最大消息，以它的 JSON 字节表示。 */
export const HOST_MESSAGE_MAX_BYTES = 128 * 1024;
/** 服务在另一玩家主机之前等待托管玩家的时间有多长。 */
export const HOST_REPLY_MS = 5000;

/** 服务要求主机玩家向状态申请什么。 */
export type HostRequest = {
  requestId: string;
  /** 室之州，未有过滤。 */
  state: MultiplayerGameState;
  now: number;
} & (
  | { kind: "command"; playerId: string; command: TurnCommand }
  | { kind: "join" | "leave"; playerId: string }
  /** 圆开始；完成是前面的圆，当有一个。 */
  | { kind: "round"; finished?: MultiplayerGameState }
  | { kind: "timeout" }
);
/** 每个座位对规则的视图为 playerView，由玩家 ID 键入；""是一个旁观者的。 */
export type HostViews = Record<string, Record<string, unknown>>;
export interface HostReply {
  requestId: string;
  state?: MultiplayerGameState;
  views?: HostViews;
  /** 为什么规则拒绝命令？ */
  error?: string;
}

/** defineGame 或 defineRealtimeGame 的规则是显示玩家不同的事物。 */
export function hasPlayerView(rules: unknown): boolean {
  return isRecord(rules) && typeof rules.playerView === "function";
}

/** 每个座位，一个旁观者，都能看到什么状态。 */
export function hostViews(adapter: GameAdapter, state: MultiplayerGameState): HostViews {
  const views: HostViews = {};
  for (const id of [...state.players.map((player) => player.playerId), ""]) {
    const view = adapter.viewFor ? adapter.viewFor(state, id || undefined) : state;
    views[id] = (view.game ?? {}) as Record<string, unknown>;
  }
  return views;
}

/** 适用一个要求与规则，服务如果运行它们。 */
export function runHostRequest(adapter: GameAdapter, request: HostRequest, playerView: boolean): HostReply {
  const { requestId, state, now } = request;
  try {
    let next: MultiplayerGameState;
    switch (request.kind) {
      case "command": {
        const { playerId, command } = request;
        if (command.type === "start" || command.type === "restart") {
          const connected = state.players.filter((player) => player.connected).length;
          if (connected < adapter.players.min) {
            const { min, max } = adapter.players;
            throw new Error(`This game needs ${min === max ? `exactly ${min}` : `${min} to ${max}`} connected players to start.`);
          }
        }
        adapter.validateCommand(state, playerId, command);
        next = adapter.applyCommand(state, playerId, command);
        if ((command.type === "start" || command.type === "restart") && adapter.onRoundStart)
          next = adapter.onRoundStart(next, now, command.type === "restart" ? state : undefined);
        break;
      }
      case "join":
        next = adapter.onPlayerJoin ? adapter.onPlayerJoin(state, request.playerId, now) : state;
        break;
      case "leave":
        next = adapter.onPlayerLeave ? adapter.onPlayerLeave(state, request.playerId, now) : state;
        break;
      case "round":
        next = adapter.onRoundStart ? adapter.onRoundStart(state, now, request.finished) : state;
        break;
      case "timeout":
        if (adapter.onTurnTimeout) next = adapter.onTurnTimeout(state, now);
        else {
          next = structuredClone(state);
          nextTurn(next, now);
        }
        break;
    }
    return { requestId, state: next, ...(playerView ? { views: hostViews(adapter, next) } : {}) };
  } catch (cause) {
    return { requestId, error: cause instanceof Error ? cause.message.slice(0, 300) : "The rules refused the request." };
  }
}

const HOST_PHASES = new Set(["lobby", "playing", "finished"]);

/**
 * 房间在主机玩家回答后进行状态。
 * 服务保留了它拥有的东西：座位及其连接，主人，以及它自己设定的玩家在工作期间的任何阶段，例如关闭房间。
 * 从玩家开始，它采取游戏，位置，轮次，在座席中截止和获胜。基数是所携带的请求状态；一个实时勾选没有，仅在一回合比赛时更改阶段。
 */
export function mergeHostState(
  host: MultiplayerGameState,
  room: MultiplayerGameState,
  base?: MultiplayerGameState,
): MultiplayerGameState {
  const seats = new Set(room.players.map((player) => player.playerId));
  const hostPlayers = new Map(host.players.map((player) => [player.playerId, player]));
  const phaseSettled = base ? base.phase === room.phase : room.phase === "playing";
  const phase = phaseSettled && HOST_PHASES.has(host.phase) ? host.phase : room.phase;
  const winners = (host.winnerPlayerIds ?? []).filter((id) => seats.has(id));
  const next: MultiplayerGameState = {
    ...room,
    phase,
    currentPlayerId: seats.has(host.currentPlayerId) ? host.currentPlayerId : "",
    turnDeadline: Number.isFinite(host.turnDeadline) ? host.turnDeadline : room.turnDeadline,
    winnerPlayerId: seats.has(host.winnerPlayerId) ? host.winnerPlayerId : "",
    players: room.players.map((player) => {
      const placed = hostPlayers.get(player.playerId);
      return placed && Number.isFinite(placed.x) && Number.isFinite(placed.y) ? { ...player, x: placed.x, y: placed.y } : player;
    }),
  };
  if (host.winnerPlayerIds) next.winnerPlayerIds = winners;
  else delete next.winnerPlayerIds;
  if (host.game === undefined) delete next.game;
  else next.game = host.game;
  return next;
}

/** 一个玩家的输入，因为主机玩家保留它。 */
interface HeldInput {
  input: RealtimeInput;
  at: number;
}

/** 最多勾选的循环在计时器被扣后立即补足。 */
const MAX_CATCH_UP_TICKS = 5;

/**
 * 拨打每毫秒。在浏览器中，计时器运行在工人中：浏览器将隐藏的页面的计时器慢到大约每秒一次，这样会拖慢整个房间，而主机则查看另一个标签或窗口。倒回到页面的计时器上。
 */
export function startTicker(ms: number, tick: () => void): () => void {
  if (typeof document !== "undefined" && typeof Worker === "function" && typeof Blob === "function" && typeof URL.createObjectURL === "function") {
    let url: string | undefined;
    try {
      url = URL.createObjectURL(new Blob([`setInterval(() => postMessage(0), ${ms});`], { type: "text/javascript" }));
      const worker = new Worker(url);
      let fallback: (() => void) | undefined;
      worker.onmessage = () => tick();
      worker.onerror = () => {
        worker.terminate();
        fallback ??= startPageTicker(ms, tick);
      };
      const created = url;
      return () => {
        worker.terminate();
        fallback?.();
        URL.revokeObjectURL(created);
      };
    } catch {
      if (url) URL.revokeObjectURL(url);
    }
  }
  return startPageTicker(ms, tick);
}
function startPageTicker(ms: number, tick: () => void): () => void {
  const timer = setInterval(tick, ms);
  return () => clearInterval(timer);
}

/**
 * 实时循环一个主机玩家浏览器运行：每勾选一次，它会用玩家最新的输入和自上次勾选以来的动作来步入规则，并发送新状态。
 * 主机玩家自己的输入直接进入循环，显示让他们的游戏一次抽取每个勾选，而不是在经过服务后进行。
 */
export class HostLoop {
  private state?: MultiplayerGameState;
  private readonly inputs = new Map<string, HeldInput>();
  private actions: { playerId: string; action: RealtimeAction }[] = [];
  private stopTicker?: () => void;
  /** 下一时下钩应。 */
  private due = 0;

  constructor(
    private readonly adapter: GameAdapter,
    private readonly tickMs: number,
    private readonly playerView: boolean,
    private readonly send: (state: MultiplayerGameState, views?: HostViews) => void,
    private readonly show?: (state: MultiplayerGameState) => void,
  ) {}

  /** 循环状态的阶段，在一回合比赛时，先于服务状态进行。 */
  get phase(): MultiplayerGameState["phase"] | undefined {
    return this.state?.phase;
  }
  start(state: MultiplayerGameState): void {
    this.state = state;
    this.due = Date.now() + this.tickMs;
    this.stopTicker ??= startTicker(this.tickMs, () => this.tick());
    if (state.phase === "playing") this.show?.(state);
  }
  /** 房间没有这个玩家的规则而改变，例如一个座位被取走。 */
  sync(state: MultiplayerGameState): void {
    if (!this.state) return;
    this.state = this.state.phase === "playing" && state.phase === "playing" ? mergeHostState(this.state, state) : state;
    if (state.phase !== "playing") {
      this.inputs.clear();
      this.actions = [];
    } else this.show?.(this.state);
  }
  input(playerId: string, input: RealtimeInput): void {
    this.inputs.set(playerId, { input, at: Date.now() });
  }
  action(playerId: string, action: RealtimeAction): void {
    this.actions.push({ playerId, action });
  }
  stop(): void {
    this.stopTicker?.();
    this.stopTicker = undefined;
    this.state = undefined;
    this.inputs.clear();
    this.actions = [];
  }

  private tick(): void {
    const start = this.state;
    if (!start || start.phase !== "playing" || !this.adapter.step) return;
    const now = Date.now();
    // 输入数在玩家错过5个勾点之前，如同服务一样。
    const lifetime = Math.max(250, 5 * this.tickMs);
    for (const [id, held] of this.inputs) if (now - held.at > lifetime) this.inputs.delete(id);
    // 计时器的点火时间稍早或迟到；一滴时间不到半滴。一个扣时器会弥补缺时的滴，最多几滴，所以圆能保持速度。
    let state = start;
    let ticks = 0;
    while (now >= this.due - this.tickMs / 2 && ticks < MAX_CATCH_UP_TICKS && state.phase === "playing") {
      const actions = ticks === 0 ? this.actions : [];
      if (ticks === 0) this.actions = [];
      state = this.adapter.step(state, this.inputs, now, this.tickMs / 1000, actions);
      this.due += this.tickMs;
      ticks++;
    }
    if (now >= this.due) this.due = now + this.tickMs;
    if (JSON.stringify(state) === JSON.stringify(start)) return;
    this.state = state;
    this.show?.(state);
    this.send(state, this.playerView ? hostViews(this.adapter, state) : undefined);
  }
}
