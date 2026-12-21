/**
 * 玩家是主人公圆的一环。
 * 每页运行自己的玩家并设定状态；服务一次通过每个玩家的状态，一次更改共享数据一个请求，并传递消息。
 * 该页面立即显示自己的状态，其他人也随其到来，因此除了一个共同的更改，它输给了另一个玩家之外，它所显示的都从未被收回。 docs/multiplayer.md 描述了交换。
 */
import {
  isOwnerFrame,
  isSequence,
  isOwnerSharedUpdate,
  isOwnerState,
  isOwnerSync,
  isRecord,
  type OwnerPatch,
  type OwnerSharedChange,
} from "./multiplayer-protocol.js";
import { TickPacer, type TickClock } from "./pacing.js";

/** 共享请求等待服务多久，才会算作被拒绝。 */
export const OWNER_SHARED_TIMEOUT_MS = 5000;
/**
 * 复出到圆形编号的页面，其状态经过服务上一个版本有多远：直接发送到其他页面的复制本可能比那个更远。
 */
const SEQ_RESUME_GAP = 100;
/** 国家直接发送到其他页面最多时会这样；最新的一个获胜。 */
export const OWNER_DIRECT_INTERVAL_MS = 33;

/** 一个玩家的整个状态从他们的页面直接发送到另一个。 */
export interface OwnerDirectState {
  round: number;
  seq: number;
  state: Record<string, unknown>;
}

export interface OwnerHooks {
  send(type: "owner.state" | "owner.shared", value: unknown): void;
  /** 将本页面的全状态直接发送到它直接接触到的玩家，如果有的话。 */
  sendDirect?(packet: OwnerDirectState): void;
  /** 圆变：显示。 */
  show(): void;
  playerId(): string | undefined;
  tickMs(): number;
  /** 服务滴答的落点，所以这页的状态刚刚到达它。 */
  clock: TickClock;
}

/** 主人公回合的比赛显示的是 snapshot.state.game。 */
export interface OwnerGame extends Record<string, unknown> {
  /** 每个玩家的状态：这页是自己自己设定的，其他人也是最后一个传入的服务。 */
  players: Record<string, Record<string, unknown>>;
  shared: Record<string, unknown>;
}

export class OwnerSession {
  private round?: number;
  private readonly others = new Map<string, Record<string, unknown>>();
  private shared = new Map<string, unknown>();
  private own: Record<string, unknown> = {};
  /** 服务持有此页面的状态，因此只发送更改的键。 */
  private sent: Record<string, unknown> = {};
  private readonly pacer: TickPacer;
  private readonly waiting = new Map<string, { done: (ok: boolean) => void; timer: ReturnType<typeof setTimeout> }>();
  private requests = 0;
  /** 本页的状态版本：每 setState 个数为1个。 */
  private seq = 0;
  /** 最新版本的对方玩家状态本页显示。 */
  private readonly versions = new Map<string, number>();
  /** 离开这轮比赛的玩家，其后期直接状态被放弃。 */
  private readonly departed = new Set<string>();
  private directAt = 0;
  private directTimer?: ReturnType<typeof setTimeout>;

  constructor(private readonly hooks: OwnerHooks) {
    this.pacer = new TickPacer(hooks.clock, hooks.tickMs, () => this.flush());
  }

  /** 是否正在运行一回合，而此页面有它。 */
  get active(): boolean {
    return this.round !== undefined;
  }

  game(): OwnerGame {
    const players: Record<string, Record<string, unknown>> = Object.fromEntries(this.others);
    const me = this.hooks.playerId();
    if (me !== undefined) players[me] = this.own;
    return { players, shared: Object.fromEntries(this.shared) };
  }

  /** 一轮开始，或者这页到达或返回一次。 */
  sync(value: unknown): void {
    if (!isOwnerSync(value)) return;
    const me = this.hooks.playerId();
    const newRound = value.round !== this.round;
    this.round = value.round;
    this.others.clear();
    this.versions.clear();
    this.departed.clear();
    for (const [id, state] of Object.entries(value.players)) if (id !== me && isRecord(state)) this.others.set(id, state);
    for (const [id, seq] of Object.entries(value.seqs ?? {})) if (id !== me && isSequence(seq)) this.versions.set(id, seq);
    this.shared = new Map(Object.entries(value.shared));
    const held = me === undefined ? undefined : value.players[me];
    this.sent = isRecord(held) ? { ...held } : {};
    const heldSeq = me === undefined ? undefined : value.seqs?.[me];
    if (heldSeq !== undefined) this.seq = Math.max(this.seq, heldSeq + SEQ_RESUME_GAP);
    // 新回合开始为空；回到同一轮，页面继续其状态。
    if (newRound) this.own = { ...this.sent };
    this.flush();
    this.hooks.show();
  }

  /** 其他玩家更改此勾选的状态。 */
  frame(value: unknown): void {
    if (!isOwnerFrame(value) || value.round !== this.round) return;
    const me = this.hooks.playerId();
    for (const [id, patch] of Object.entries(value.players ?? {})) {
      if (id === me || !isRecord(patch)) continue;
      // 一个新的状态已经直接来自玩家的页面。补丁基于服务之前的帧，这页的版本至少是新版本，因此一个更新的补丁仍然在直接状态之上应用。
      const seq = isSequence(patch.seq) ? patch.seq : undefined;
      if (seq !== undefined && seq <= (this.versions.get(id) ?? -1)) continue;
      const next = { ...this.others.get(id), ...(isRecord(patch.set) ? patch.set : undefined) };
      if (Array.isArray(patch.delete)) for (const key of patch.delete) if (typeof key === "string") delete next[key];
      this.others.set(id, next);
      if (seq !== undefined) this.versions.set(id, seq);
    }
    for (const id of value.left ?? [])
      if (typeof id === "string") {
        this.others.delete(id);
        this.versions.delete(id);
        this.departed.add(id);
      }
    // 服务发送其勾选框。
    this.hooks.clock.arrived();
    this.hooks.show();
  }

  /** 玩家的整个状态直接从他们的页面，显示是否比这页更新。 */
  direct(from: string, value: unknown): void {
    if (!isRecord(value) || value.round !== this.round || !isSequence(value.seq) || !isOwnerState(value.state)) return;
    if (from === this.hooks.playerId() || this.departed.has(from) || value.seq <= (this.versions.get(from) ?? -1)) return;
    this.others.set(from, value.state);
    this.versions.set(from, value.seq);
    this.hooks.show();
  }

  sharedUpdate(value: unknown): void {
    if (!isOwnerSharedUpdate(value) || value.round !== this.round) return;
    for (const change of value.changes) {
      if (!isRecord(change) || typeof change.key !== "string") continue;
      if (change.value === undefined) this.shared.delete(change.key);
      else this.shared.set(change.key, change.value);
    }
    this.hooks.show();
  }

  sharedResult(value: unknown): void {
    if (!isRecord(value) || typeof value.requestId !== "string") return;
    const waiting = this.waiting.get(value.requestId);
    if (!waiting) return;
    this.waiting.delete(value.requestId);
    clearTimeout(waiting.timer);
    waiting.done(value.ok === true);
  }

  /**
   * 设置此玩家的状态，该状态一次显示。它最多一次到达服务，时间在它被选中之前到达它，只有顶级键会更改，并在页面不断更改时继续运行。
   */
  setState(state: Record<string, unknown>): void {
    if (!isOwnerState(state)) throw new Error("A player's state must be a small plain object of JSON data.");
    this.own = structuredClone(state);
    this.seq++;
    this.pacer.wake();
    this.sendDirect();
    this.hooks.show();
  }

  /** 询问服务更改共享数据；确定是否更改。 */
  updateShared(changes: OwnerSharedChange[]): Promise<boolean> {
    if (!this.active) return Promise.resolve(false);
    const requestId = `${Date.now().toString(36)}-${(this.requests++).toString(36)}`;
    return new Promise((done) => {
      const timer = setTimeout(() => {
        this.waiting.delete(requestId);
        done(false);
      }, OWNER_SHARED_TIMEOUT_MS);
      this.waiting.set(requestId, { done, timer });
      this.hooks.send("owner.shared", { requestId, changes });
    });
  }

  reset(): void {
    this.round = undefined;
    this.others.clear();
    this.shared.clear();
    this.own = {};
    this.sent = {};
    this.versions.clear();
    this.departed.clear();
    clearTimeout(this.directTimer);
    this.directTimer = undefined;
    this.pacer.stop();
    for (const { done, timer } of this.waiting.values()) {
      clearTimeout(timer);
      done(false);
    }
    this.waiting.clear();
  }

  /**
   * 将全州直接送到直接到达的玩家，而无需等待服务的勾选，最多每 OWNER_DIRECT_INTERVAL_MS；其中的改变在其结尾处展开。
   */
  private sendDirect(): void {
    if (!this.hooks.sendDirect || !this.active || this.directTimer) return;
    const wait = this.directAt + OWNER_DIRECT_INTERVAL_MS - Date.now();
    const send = () => {
      this.directTimer = undefined;
      if (!this.active) return;
      this.directAt = Date.now();
      this.hooks.sendDirect?.({ round: this.round!, seq: this.seq, state: this.own });
    };
    if (wait <= 0) send();
    else this.directTimer = setTimeout(send, wait);
  }

  /** 发送自服务上一个版本以来更改的页面状态的键；是否有此功能。 */
  private flush(): boolean {
    if (!this.active) return false;
    const patch: OwnerPatch = {};
    for (const [key, value] of Object.entries(this.own))
      if (JSON.stringify(value) !== JSON.stringify(this.sent[key])) (patch.set ??= {})[key] = value;
    for (const key of Object.keys(this.sent)) if (!Object.hasOwn(this.own, key)) (patch.delete ??= []).push(key);
    if (!patch.set && !patch.delete) return false;
    patch.seq = this.seq;
    this.hooks.send("owner.state", patch);
    this.sent = structuredClone(this.own);
    this.pacer.sent();
    return true;
  }
}
