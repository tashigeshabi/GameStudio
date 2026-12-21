/**
 * 在玩家浏览器中运行一个锁定步的回合。每个人输入的服务编号框架并传递到上；每页从同一个开始步入相同的规则，随机数和时钟相同，所以每页都到达相同的状态。
 * 一个帧需要一次到达的旅程，所以页面也比它拥有的帧（回滚）提前运行：它估计发送的输入的帧线现在到达服务，要求其输入在之后的帧线内计数，并显示规则所踩到的距离最新帧线那么远，有它自己的输入和每个人的：服务到达后即传承的输入，否则就是他们最后的输入。
 * 每一个到达的帧都会取代猜想，猜想纠正了它得到的错处：另一个玩家的输入还没有到达此页面。 docs/multiplayer.md 描述了交换。
 */
import {
  isLockstepEarlyInput,
  isLockstepFrame,
  isLockstepSync,
  type LockstepEvent,
  type LockstepFrame,
  type LockstepInput,
  type LockstepReport,
  type LockstepSync,
  type MultiplayerGameState,
  type RealtimeAction,
  type RealtimeInput,
} from "./multiplayer-protocol.js";
import type { GameAdapter } from "./rules.js";

/** 报告页会给服务发送一个检查点，为稍后到达的玩家提供多少次。 */
export const LOCKSTEP_CHECKPOINT_MS = 2000;
/** 页面在回合比赛时如何度量其往返。 */
export const LOCKSTEP_PING_MS = 2000;
/** 页面最远处是它拥有的帧。服务允许更多一些。 */
export const LOCKSTEP_MAX_AHEAD_MS = 1000;
/** 到达时间最近的显示服务时间在哪里。 */
const CLOCK_WINDOW_MS = 4000;
/** 轮回旅行是衡量的，中间的一次算上这一点。 */
const PING_SAMPLES = 5;

export interface LockstepHooks {
  /** 圆通的状态显示：最新帧的，或前作猜。 */
  show(state: MultiplayerGameState): void;
  /** 规则在这个框架结束了回合。 */
  finish(report: LockstepReport): void;
  /** 当本页报告时，给稍后到达的玩家保留状态。 */
  checkpoint(report: LockstepReport): void;
  /** 这页是否报告现在的检查站：房间里有一页。 */
  reporter(): boolean;
  /** 一个帧丢失，所以页面要求服务更新。 */
  resync(): void;
  /** 量度往返：服务答案相同。 */
  ping(sentAt: number): void;
  /** 这页的玩家，一旦房间说。 */
  playerId(): string | undefined;
  /** 拨打每分钟，直到调用返回的函数。 */
  every(ms: number, tick: () => void): () => void;
}

interface SentInput {
  inputId: number;
  frame: number;
  input: RealtimeInput;
}

export class LockstepRunner {
  private round?: number;
  /** 最新的服务框架，以及之后的州。 */
  private frame = 0;
  private state?: MultiplayerGameState;
  private startedAt = 0;
  private tickMs = 50;
  private finished = false;
  /** 每个玩家在最新帧中的输入，以及它首先计算到的帧。 */
  private held = new Map<string, { input: RealtimeInput; frame: number }>();
  /** 此页面输入服务尚未计算。 */
  private sent: SentInput[] = [];
  /** 此页面的动作尚未包含，每一个都带有它所发送的帧。 */
  private actions: { frame: number; action: RealtimeAction }[] = [];
  /** 其他玩家在计算到的帧之前输入服务传递。 */
  private early = new Map<string, SentInput[]>();
  /** 最近的帧到达时，减去它们的滴数：最早的是时钟。 */
  private arrivals: { at: number; base: number }[] = [];
  private trips: number[] = [];
  private stopClock?: () => void;
  private lastShown?: string;
  /** 框上最后一次显示到前面，所以框之间的检查只有在它移动时才会重画。 */
  private shownFrame = -1;

  constructor(
    private readonly adapter: GameAdapter,
    private readonly hooks: LockstepHooks,
    private readonly clock: () => number = () => performance.now(),
  ) {}

  /** 最新帧状态，或 undefined 在回合之间。 */
  get current(): MultiplayerGameState | undefined {
    return this.state;
  }
  /** 现在显示的状态：在得知往返后，先于最新帧猜测。 */
  get shown(): MultiplayerGameState | undefined {
    return this.state && this.predict(this.clock());
  }
  /** 测量的往返时间，以毫秒计，一旦有一次。 */
  get roundTrip(): number | undefined {
    if (!this.trips.length) return undefined;
    return [...this.trips].sort((a, b) => a - b)[Math.floor(this.trips.length / 2)];
  }

  /** 开始或赶上一回合。 */
  sync(value: unknown): void {
    if (!isLockstepSync(value) || !this.adapter.onRoundStart) return;
    const { start } = value;
    const sameRound = value.round === this.round;
    this.round = value.round;
    this.tickMs = value.tickMs;
    this.startedAt = start.startedAt;
    if (!sameRound) {
      this.sent = [];
      this.actions = [];
    }
    this.arrivals = [];
    this.held.clear();
    this.early.clear();
    if (value.checkpoint) {
      this.state = structuredClone(value.checkpoint.state);
      this.frame = value.checkpoint.frame;
    } else {
      const finished = start.previous ? { ...start.state, game: start.previous } : undefined;
      this.state = this.adapter.onRoundStart(structuredClone(start.state), start.startedAt, finished);
      this.frame = 0;
    }
    this.finished = this.state.phase !== "playing";
    for (const frame of value.frames as LockstepSync["frames"]) if (frame.frame > this.frame) this.apply(frame, false);
    this.startClock();
    this.show(true);
  }

  /** 应用圆轮下框。 */
  receive(value: unknown): void {
    if (!isLockstepFrame(value) || !this.state || value.round !== this.round || value.frame <= this.frame) return;
    if (value.frame !== this.frame + 1) {
      this.hooks.resync();
      return;
    }
    const now = this.clock();
    this.arrivals.push({ at: now, base: now - value.frame * this.tickMs });
    while (this.arrivals.length > 1 && this.arrivals[0]!.at < now - CLOCK_WINDOW_MS) this.arrivals.shift();
    this.apply(value, true);
    this.show(true);
  }

  /** 另一玩家的输入，在它算入的帧之前传承。 */
  receiveEarly(value: unknown): void {
    if (!isLockstepEarlyInput(value) || !this.state || value.round !== this.round || value.frame <= this.frame) return;
    if (value.playerId === this.hooks.playerId()) return;
    const waiting = this.early.get(value.playerId) ?? [];
    waiting.push({ inputId: value.inputId, frame: value.frame, input: value.input });
    this.early.set(value.playerId, waiting);
    this.show(true);
  }

  /** 服务对 sentAt 发送的一发铃声的回答。 */
  pong(sentAt: unknown): void {
    if (typeof sentAt !== "number" || !Number.isFinite(sentAt)) return;
    const trip = this.clock() - sentAt;
    if (trip < 0 || trip > 10_000) return;
    this.trips.push(trip);
    if (this.trips.length > PING_SAMPLES) this.trips.shift();
  }

  /**
   * 用于此页面现在发送的输入信息：对于它显示的后方框架，它出现在页面的下一位勾选中，并在服务上相同的框架中计数。
   */
  input(inputId: number, input: RealtimeInput): LockstepInput {
    const frame = this.state?.phase === "playing" ? Math.max(this.frame + 1, this.aheadFrame(this.clock()) + 1) : this.frame + 1;
    this.sent.push({ inputId, frame, input });
    return { inputId, frame, input };
  }

  /**
   * 页面中当前发送的动作，猜到其输入会算入，直到服务中包含的帧。服务在到达后将其放入框架。
   */
  action(action: RealtimeAction): void {
    if (this.state?.phase !== "playing") return;
    this.actions.push({ frame: Math.max(this.frame + 1, this.aheadFrame(this.clock()) + 1), action });
    this.show(true);
  }

  reset(): void {
    this.round = undefined;
    this.state = undefined;
    this.frame = 0;
    this.sent = [];
    this.actions = [];
    this.held.clear();
    this.early.clear();
    this.arrivals = [];
    this.lastShown = undefined;
    this.shownFrame = -1;
    this.stopClock?.();
    this.stopClock = undefined;
  }

  private startClock(): void {
    if (this.stopClock) return;
    let pinged = -Infinity;
    // 将猜局在帧之间推进，检查几遍帧，使其在帧开始时接近时移动，并保持对往返进行测量。
    const stopTicks = this.hooks.every(Math.max(10, Math.round(this.tickMs / 4)), () => {
      const now = this.clock();
      if (now - pinged >= LOCKSTEP_PING_MS && this.state?.phase === "playing") {
        pinged = now;
        this.hooks.ping(now);
      }
      this.show(false);
    });
    this.stopClock = stopTicks;
  }

  private show(changed: boolean): void {
    if (!this.state) return;
    const now = this.clock();
    const target = this.aheadFrame(now);
    if (!changed && target === this.shownFrame) return;
    this.shownFrame = target;
    const state = this.predict(now);
    const text = JSON.stringify(state);
    if (!changed && text === this.lastShown) return;
    this.lastShown = text;
    this.hooks.show(state);
  }

  /**
   * 发送的输入框现在到达服务范围如下：服务框按最新帧到达时的提示，加上半个往返；从未经过过最短的页。最新的帧本身在往返之前是已知的。
   */
  private aheadFrame(now: number): number {
    const trip = this.roundTrip;
    if (trip === undefined || !this.arrivals.length) return this.frame;
    const base = Math.min(...this.arrivals.map((arrival) => arrival.base));
    // 基础是0帧到达时，也就是服务发送后半程到达时。
    const frame = Math.ceil((now - base + trip) / this.tickMs);
    return Math.min(Math.max(frame, this.frame), this.frame + Math.floor(LOCKSTEP_MAX_AHEAD_MS / this.tickMs));
  }

  /** 最新框架的状态提前到框架现在发送的输入将算入。 */
  private predict(now: number): MultiplayerGameState {
    const state = this.state!;
    const me = this.hooks.playerId();
    if (state.phase !== "playing" || me === undefined || !this.adapter.step) return state;
    const target = this.aheadFrame(now);
    const lifetime = Math.ceil(Math.max(250, 5 * this.tickMs) / this.tickMs);
    let guess = state;
    for (let frame = this.frame + 1; frame <= target; frame++) {
      const at = this.startedAt + frame * this.tickMs;
      const inputs = new Map<string, { input: RealtimeInput; at: number }>();
      // 其他所有人：通过这个框架传递的最新输入，也就是他们最后输入，直至服务也用完。
      for (const playerId of new Set([...this.held.keys(), ...this.early.keys()])) {
        if (playerId === me) continue;
        const known = this.latest(this.early.get(playerId), frame) ?? this.held.get(playerId);
        if (known && frame - known.frame <= lifetime) inputs.set(playerId, { input: known.input, at });
      }
      const mine = this.mine(frame);
      if (mine && frame - mine.frame <= lifetime) inputs.set(me, { input: mine.input, at });
      // 这页的自己动作，在他们被发送的框架中，或者如果它通过，下一个动作。
      const actions = this.actions
        .filter((entry) => Math.max(entry.frame, this.frame + 1) === frame)
        .map((entry) => ({ playerId: me, action: entry.action }));
      const next = this.adapter.step(guess, inputs, at, this.tickMs / 1000, actions);
      // 只有服务中的帧结束一回合。
      if (next.phase !== "playing") break;
      guess = next;
    }
    return guess;
  }

  /** 这页的输入在最新时段前的帧：最新时段到期，否则服务持有的页。 */
  private mine(frame: number): { input: RealtimeInput; frame: number } | undefined {
    const latest = this.latest(this.sent, frame);
    if (latest) return latest;
    const me = this.hooks.playerId();
    return me === undefined ? undefined : this.held.get(me);
  }

  /**
   * 随着服务的选择：最新的输入数，即它应该完成的输入数。最新输入数之后，错过了它的框架数。
   */
  private latest(entries: SentInput[] | undefined, frame: number): { input: RealtimeInput; frame: number } | undefined {
    let latest: SentInput | undefined;
    for (const entry of entries ?? []) {
      const due = Math.max(entry.frame, this.frame + 1);
      if (due <= frame && (!latest || entry.inputId > latest.inputId)) latest = { ...entry, frame: due };
    }
    return latest;
  }

  private apply(frame: LockstepFrame, live: boolean): void {
    if (frame.frame !== this.frame + 1 || !this.state) return;
    // 每页读取同时钟：圆形的起始和帧数。
    const now = this.startedAt + frame.frame * this.tickMs;
    let state = this.state;
    if (state.phase === "playing") {
      for (const event of frame.events ?? []) state = this.seat(state, event, now);
      const inputs = new Map<string, { input: RealtimeInput; at: number }>();
      for (const [playerId, input] of Object.entries(frame.inputs)) inputs.set(playerId, { input, at: now });
      state = this.adapter.step!(state, inputs, now, this.tickMs / 1000, frame.actions ?? []);
    }
    // 每一个玩家在这帧之后，以及从什么时候开始，都持有它之前的猜测。
    for (const playerId of [...this.held.keys()]) if (!Object.hasOwn(frame.inputs, playerId)) this.held.delete(playerId);
    for (const [playerId, input] of Object.entries(frame.inputs)) {
      const counted = frame.acks?.[playerId] !== undefined || !this.held.has(playerId);
      this.held.set(playerId, { input, frame: counted ? frame.frame : this.held.get(playerId)!.frame });
    }
    const me = this.hooks.playerId();
    const acked = me === undefined ? undefined : frame.acks?.[me];
    if (acked !== undefined) this.sent = this.sent.filter((entry) => entry.inputId > acked);
    // 服务会按每个玩家的到场顺序保持动作：帧包含此页面最古老的。没有一个帧在最远的距离内被拒绝，并且不再被猜测。
    const carried = (frame.actions ?? []).filter((entry) => entry.playerId === me).length;
    const stale = frame.frame - Math.ceil(LOCKSTEP_MAX_AHEAD_MS / this.tickMs);
    this.actions = this.actions.slice(carried).filter((entry) => entry.frame > stale);
    // 早期传递的输入器现在框中，或者被那里较新的输入器所取代。
    for (const [playerId, waiting] of this.early) {
      const ack = frame.acks?.[playerId];
      const left = waiting.filter((entry) => entry.frame > frame.frame && (ack === undefined || entry.inputId > ack));
      if (left.length) this.early.set(playerId, left);
      else this.early.delete(playerId);
    }
    this.state = state;
    this.frame = frame.frame;
    if (!live) return;
    const report = { round: this.round!, frame: this.frame, state };
    if (state.phase !== "playing") {
      if (!this.finished) this.hooks.finish(report);
      this.finished = true;
    } else if (this.frame % Math.max(1, Math.round(LOCKSTEP_CHECKPOINT_MS / this.tickMs)) === 0 && this.hooks.reporter()) {
      this.hooks.checkpoint(report);
    }
  }

  /** 换座，在服务时应用，在帧的勾选之前。 */
  private seat(state: MultiplayerGameState, event: LockstepEvent, now: number): MultiplayerGameState {
    if (event.type === "join") {
      if (state.players.some((player) => player.playerId === event.player.playerId)) return state;
      const joined = { ...state, players: [...state.players, structuredClone(event.player)] };
      return this.adapter.onPlayerJoin ? this.adapter.onPlayerJoin(joined, event.player.playerId, now) : joined;
    }
    if (event.type === "leave") {
      if (!state.players.some((player) => player.playerId === event.playerId)) return state;
      const left = { ...state, players: state.players.filter((player) => player.playerId !== event.playerId) };
      return this.adapter.onPlayerLeave ? this.adapter.onPlayerLeave(left, event.playerId, now) : left;
    }
    return {
      ...state,
      players: state.players.map((player) => player.playerId === event.playerId ? { ...player, connected: event.connected } : player),
    };
  }
}
