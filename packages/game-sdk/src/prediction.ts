/**
 * 预测这页的自家玩家在实时房间，由该服务运行规则。
 * 页面通过相同的规则，用它发送的每个输入来步数，并同时显示结果而不是以后的往返。
 * 每个勾选的快照都说，每个座位，勾选读（acks）的最新输入；页面从该快照重新开始，并重播服务尚未读到的输入。
 * 当服务读取输入的不同，如两个在一勾中到达时，下一个快照会校正猜想。
 */
import type { MultiplayerGameState, MultiplayerSnapshot, RealtimeInput } from "./multiplayer-protocol.js";
import type { GameAdapter } from "./rules.js";

/** 最多输入重播：大约1秒的勾选；服务读得更久的勾选。 */
const PENDING_MAX_MS = 1000;

export interface PredictionHooks {
  playerId(): string | undefined;
  tickMs(): number;
}

export class OwnPrediction {
  private pending: { inputId: number; input: RealtimeInput }[] = [];
  private confirmed?: MultiplayerSnapshot;
  private ack = -1;
  private guess?: MultiplayerGameState;

  constructor(
    private readonly adapter: GameAdapter,
    private readonly hooks: PredictionHooks,
  ) {}

  /** 要显示的状态：最新快照与此页面未读输入重播。 */
  get state(): MultiplayerGameState | undefined {
    return this.guess ?? this.confirmed?.state;
  }

  /** 这页刚以 `inputId` 的字母发送 `input`。 */
  sent(inputId: number, input: RealtimeInput): void {
    this.pending.push({ inputId, input });
    const kept = Math.max(1, Math.ceil(PENDING_MAX_MS / this.hooks.tickMs()));
    if (this.pending.length > kept) this.pending.splice(0, this.pending.length - kept);
    // 更进一步猜，而不是重放一切。
    const base = this.guess ?? this.confirmed?.state;
    if (base) this.guess = this.step(base, input);
  }

  /** 服务中的快照：从它开始重来。 */
  confirm(snapshot: MultiplayerSnapshot): void {
    this.confirmed = snapshot;
    const me = this.hooks.playerId();
    const seat = me === undefined ? -1 : snapshot.state.players.findIndex((player) => player.playerId === me);
    const ack = seat >= 0 ? snapshot.acks?.[seat] : undefined;
    if (ack !== undefined) this.ack = ack;
    this.pending = this.pending.filter((entry) => entry.inputId > this.ack);
    let state: MultiplayerGameState | undefined = snapshot.state;
    for (const { input } of this.pending) {
      state = this.step(state, input);
      if (!state) break;
    }
    this.guess = state;
  }

  reset(): void {
    this.pending = [];
    this.confirmed = undefined;
    this.ack = -1;
    this.guess = undefined;
  }

  /** 规则的勾选只包含此页面的输入，因为服务中的勾选会读取； undefined 在一个回合外或规则失败时。 */
  private step(state: MultiplayerGameState | undefined, input: RealtimeInput): MultiplayerGameState | undefined {
    const me = this.hooks.playerId();
    if (!state || state.phase !== "playing" || me === undefined || !this.adapter.step) return undefined;
    const now = Date.now();
    try {
      const next = this.adapter.step(state, new Map([[me, { input, at: now }]]), now, this.hooks.tickMs() / 1000, []);
      // 只有服务结束一轮。
      return next.phase === "playing" ? next : state;
    } catch {
      return undefined;
    }
  }
}
