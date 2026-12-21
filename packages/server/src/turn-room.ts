import { createHash, randomBytes, randomUUID } from "node:crypto";
import { CloseCode, Room, type Client, type Deferred } from "@colyseus/core";
import {
  isOwnerEmit,
  isP2PSignal,
  isOwnerPatch,
  isOwnerSharedChange,
  isLockstepInput,
  isLockstepReport,
  isRealtimeAction,
  isRealtimeInputMessage,
  isRecord,
  describeProtocolMismatch,
  isTurnCommand,
  MULTIPLAYER_PROTOCOL_UNSUPPORTED_CODE,
  MULTIPLAYER_ROOM_LIMIT_CODE,
  MULTIPLAYER_PROTOCOL_VERSIONS,
  negotiateProtocolVersion,
  OWNER_SHARED_MAX_CHANGES,
  OWNER_SHARED_MAX_KEYS,
  OWNER_STATE_MAX_LENGTH,
  sameJson,
  stateChanges,
  type SnapshotDelta,
  normalizeDisplayName,
  REALTIME_ACTIONS_PER_TICK,
  ROOM_MESSAGES_PER_SECOND,
  TICK_MS_RANGE,
  type JoinRoomOptions,
  type LockstepEarlyInput,
  type LockstepEvent,
  type LockstepFrame,
  type LockstepSync,
  type MultiplayerErrorCode,
  type MultiplayerEventType,
  type MultiplayerGameState,
  type MultiplayerManifestConfig,
  type MultiplayerPlayer,
  type OwnerFrame,
  type OwnerMessageEvent,
  type OwnerPatch,
  type OwnerSharedUpdate,
  type OwnerSync,
  type MultiplayerSnapshot,
  type RealtimeAction,
  type RealtimeInput,
  type TurnCommand,
  type TurnCommandResult,
} from "@ohmygame/game-sdk/protocol";
import type { MultiplayerIdentity } from "./auth.js";
import { nextTurn, tickMsOf } from "./game.js";
import { describePlayerRange, finishMatch, type GameAdapter } from "./adapters.js";
import type { RoomStore, StoredRoom } from "./store.js";
import type { ServerStore } from "./game-data.js";
import {
  HOST_MESSAGE_MAX_BYTES,
  HOST_REPLY_MS,
  mergeHostState,
  type HostReply,
  type HostRequest,
  type HostViews,
} from "@ohmygame/game-sdk/host";

/** 玩家在房间里的认证：他们是谁，而协议版本的房间里对他们说话。 */
export interface RoomIdentity extends MultiplayerIdentity {
  protocolVersion: number;
}

/** 请求主机，在房间增加其 ID，状态和时钟之前。 */
type HostAsk = HostRequest extends infer Request ? (Request extends HostRequest ? Omit<Request, "requestId" | "state" | "now"> : never) : never;

/** 一个小的平原对象，作为主机玩家的信息必须是。 */
function hostMessage(value: unknown): Record<string, unknown> | undefined {
  if (!isRecord(value)) return undefined;
  try {
    return JSON.stringify(value).length <= HOST_MESSAGE_MAX_BYTES ? value : undefined;
  } catch {
    return undefined;
  }
}
/** 房间读取的宿主状态的部分，在合并之前检查。 */
function isHostState(value: unknown): value is MultiplayerGameState {
  return (
    isRecord(value) &&
    typeof value.phase === "string" &&
    typeof value.currentPlayerId === "string" &&
    typeof value.winnerPlayerId === "string" &&
    typeof value.turnDeadline === "number" &&
    Array.isArray(value.players) &&
    value.players.every((player) => isRecord(player) && typeof player.playerId === "string") &&
    (value.winnerPlayerIds === undefined || (Array.isArray(value.winnerPlayerIds) && value.winnerPlayerIds.every((id) => typeof id === "string"))) &&
    (value.game === undefined || isRecord(value.game))
  );
}
function isHostViews(value: unknown): value is HostViews {
  return isRecord(value) && Object.values(value).every(isRecord);
}

export interface RoomServices {
  config: MultiplayerManifestConfig;
  store: RoomStore;
  restoring: Map<string, StoredRoom>;
  adapter: GameAdapter;
  reserve(roomId: string): boolean;
  /** 完成的投篮回合在下一轮开始前显示其结果多久。 */
  roundRestartMs: number;
  /** 当规则命名为 matchBoard，服务保存游戏数据时，完成匹配会去哪里。 */
  results?: { store: ServerStore; allowGame?(gameId: string): boolean | Promise<boolean> };
}
export const ROOM_IDLE_MS = 30 * 60 * 1000;
export const ROUND_RESTART_MS = 3000;
/** 消息在关闭前的轮次连接可能发送到秒。 */
const TURN_MAX_MESSAGES_PER_SECOND = 10;
/**
 * 实时连接最多一次发送输入，加上几个命令。它可能会发送两倍，并且每秒不低于40次，然后再关闭。
 */
function realtimeMessageLimit(tickMs: number): number {
  return Math.max(40, Math.ceil((2 * 1000) / tickMs));
}
/** 输入数直到玩家错过5个勾，至少250 ms。 */
function inputLifetimeMs(tickMs: number): number {
  return Math.max(250, 5 * tickMs);
}
/**
 * 锁步回合在最后一个检查站之后保存的最多帧是给到达的玩家；一个页面每两秒钟报告一个检查站，远在之前。
 */
const LOCKSTEP_MAX_FRAMES = 10_000;
/** 离房间有多远，一个页面可能要求输入数，以毫秒计。 */
const LOCKSTEP_MAX_LEAD_MS = 1500;
/** 输入播放器可能要等待后方帧。 */
const LOCKSTEP_MAX_PENDING = 8;

/** 房间保存时的主人公圆：每个玩家的状态，如他们的页面设置，以及共享的数据。 */
interface OwnerRound {
  round: number;
  states: Map<string, Record<string, unknown>>;
  /** 状态自上个框架以来的变化，按玩家划分。 */
  dirty: Map<string, OwnerPatch>;
  /** 上个框架后离开的玩家。 */
  left: string[];
  shared: Map<string, unknown>;
  /** 框架描述的座位。 */
  players: Set<string>;
  /** 每个玩家最新的状态版本，作为他们的页面编号。 */
  seqs: Map<string, number>;
}

/** 房间运行时的锁步轮：它编号输入框；玩家浏览器运行规则。 */
interface LockstepRound {
  round: number;
  start: LockstepSync["start"];
  /** 最后一个帧发送。 */
  frame: number;
  checkpoint?: LockstepSync["checkpoint"];
  /** 检查点后或启动后设置框架。 */
  frames: LockstepFrame[];
  /** 每个玩家的最新输入以及它首先计算到的帧。 */
  inputs: Map<string, { input: RealtimeInput; frame: number }>;
  /** 等待框架的输入，他们的页面显示他们在里面。 */
  pending: Map<string, { frame: number; inputId: number; input: RealtimeInput }[]>;
  /** 下一个框架的座位变化。 */
  events: LockstepEvent[];
  /** 至今为止，这些座位是用框送来的。 */
  players: MultiplayerPlayer[];
}

/**
 * 运输，会员身份和坚持性围绕纯游戏规则。Snapshot作为消息前往每个连接，从不作为共享房间状态，因此规则适配器可以隐藏一个玩家的数据与另一个玩家的数据。
 */
export class GameRoom extends Room {
  private record!: StoredRoom;
  private readonly controls = new Map<string, string>();
  /** 在当前第二位中，每一个玩家发送消息，对应 ROOM_MESSAGES_PER_SECOND。 */
  private readonly messagesSent = new Map<string, { second: number; count: number }>();
  /**
   * 连接在玩家重新连接时会打开服务，例如在旧套接字的近距离到达前刷新了一个页面。Colyseus 用 CloseCode.WITH_ERROR 关闭它们，与它关闭的洪泛连接的代码相同。
   */
  private readonly superseded = new Set<string>();
  /** 空出连接，位置等待它们，按会话排列。 */
  private readonly reconnections = new Map<string, Deferred<Client>>();
  private readonly playerInputs = new Map<
    string,
    { input: RealtimeInput; at: number }
  >();
  /** 下个勾点的动作，按他们到达的顺序进行。 */
  private actions: { playerId: string; action: RealtimeAction }[] = [];
  private shuttingDown = false;
  private lastInputId = new Map<string, number>();
  private inviteCode = "";
  private finishedAt = 0;
  /** 浏览器运行规则的连接，在一个主机室。 */
  private hostSession?: string;
  private readonly hostWaits = new Map<string, (reply: HostReply | undefined) => void>();
  /** 托管房间一次适用一条规则的更改，顺序。 */
  private hostQueue: Promise<void> = Promise.resolve();
  private hostTimeoutPending = false;
  private hostRoundPending = false;
  /** 轮回一个主人的房间运行。 */
  private ownerRound?: OwnerRound;
  /** 圆形锁步室正在运行，和多少已经开始。 */
  private lockstepRound?: LockstepRound;
  private lockRounds = 0;
  protected services!: RoomServices;

  /** 每个玩家的页面运行自己的部分；房间通过声明并保存共享数据。 */
  private get owner(): boolean {
    return this.services.adapter.owner === true;
  }
  /** 每个玩家的浏览器都运行规则；其输入的室号帧。 */
  private get lockstep(): boolean {
    return this.services.adapter.lockstep === true;
  }

  /** 玩家的浏览器运行规则；房间保留座位，相位，秩序和保存状态。 */
  private get hosted(): boolean {
    return this.services.adapter.hosted === true;
  }

  /** 玩家掉入一个运行的回合；房间开始并重启，所以没有人拥有它。 */
  private get dropIn(): boolean {
    return this.services.config.roomPolicy === "drop-in";
  }

  async onCreate(options: Record<string, unknown>): Promise<void> {
    const { config, store, restoring } = this.services;
    const restored =
      typeof options.restoreToken === "string"
        ? restoring.get(options.restoreToken)
        : undefined;
    if (restored) restoring.delete(String(options.restoreToken));
    const now = Date.now();
    if (restored) {
      this.roomId = restored.snapshot.roomId;
      this.record = structuredClone(restored);
      for (const player of this.record.snapshot.state.players)
        player.connected = false;
    } else {
      // 快剧按需打开投放室，因此没有带来创作键。
      if (
        !this.dropIn &&
        (typeof options.creationKey !== "string" ||
          !/^[a-f0-9-]{36}$/i.test(options.creationKey))
      )
        throw new Error("A room creation key is required.");
      this.inviteCode = randomBytes(8).toString("hex").toUpperCase();
      this.record = {
        config,
        snapshot: {
          roomId: this.roomId,
          gameId: config.gameId,
          deploymentId: config.deploymentId,
          mode: config.mode,
          sequence: 0,
          state: this.services.adapter.initialState(),
          serverTime: new Date(now).toISOString(),
        },
        members: [],
        inviteCodeHash: hashInviteCode(this.inviteCode),
        creationKeyHash: hashInviteCode(
          typeof options.creationKey === "string" ? options.creationKey : randomUUID(),
        ),
        updatedAt: now,
      };
    }
    if (!this.services.reserve(this.roomId))
      throw Object.assign(
        new Error("The multiplayer service has reached its room limit. Try again shortly."),
        { code: MULTIPLAYER_ROOM_LIMIT_CODE },
      );
    this.maxClients = config.maxClients;
    // 接待室不知道它的规矩，所以它允许最快的。
    this.maxMessagesPerSecond =
      config.mode === "realtime"
        ? realtimeMessageLimit(this.hosted ? TICK_MS_RANGE.min : this.tickMs)
        : TURN_MAX_MESSAGES_PER_SECOND;
    this.autoDispose = false;
    await this.setPrivate(
      config.roomPolicy === "invite-only" ||
        (!this.dropIn && this.record.snapshot.state.phase !== "lobby"),
    );
    await this.setMetadata({
      gameId: config.gameId,
      deploymentId: config.deploymentId,
      mode: config.mode,
    });
    store.save(this.record);
    // 失足室的一页，如步步锁步的一页，又要求全部。
    this.onMessage("sync", (client) => {
      this.welcome(client);
      if (this.hosted) this.assignHost();
    });
    // 缺少一勾的更改，或者没有应用这些更改的页面，要求整个房间。
    this.onMessage("snapshot.request", (client) => {
      client.send("snapshot", this.snapshotFor(this.controls.get(client.sessionId)));
    });
    this.onMessage("host.reply", (client, value: unknown) => this.hostReply(client, value));
    this.onMessage("host.state", (client, value: unknown) => this.hostState(client, value));
    this.onMessage("host.inputError", (client, value: unknown) => {
      const message = hostMessage(value);
      if (client.sessionId !== this.hostSession || typeof message?.playerId !== "string" || typeof message.message !== "string") return;
      for (const connection of this.clients)
        if (this.controls.get(connection.sessionId) === message.playerId)
          connection.send("input.error", { code: "invalid_command", message: message.message.slice(0, 300) });
    });
    this.onMessage("command", (client, value: unknown) =>
      this.command(client, value),
    );
    this.onMessage("input", (client, value: unknown) =>
      this.input(client, value),
    );
    this.onMessage("action", (client, value: unknown) =>
      this.action(client, value),
    );
    this.onMessage("lockstep.input", (client, value: unknown) => this.lockstepInput(client, value));
    // 页面测量他们的往返：锁定页面，以正确数量前进，实时和拥有者页面，以时间在他们发送到这个房间之前。
    this.onMessage("ping", (client, value: unknown) => {
      if (typeof value === "number" && Number.isFinite(value)) client.send("pong", value);
    });
    this.onMessage("lockstep.finish", (client, value: unknown) => this.lockstepFinish(client, value));
    this.onMessage("owner.state", (client, value: unknown) => this.ownerState(client, value));
    this.onMessage("owner.shared", (client, value: unknown) => this.ownerShared(client, value));
    this.onMessage("owner.emit", (client, value: unknown) => this.emitMessage(client, value));
    this.onMessage("owner.finish", (client, value: unknown) => this.ownerFinish(client, value));
    this.onMessage("p2p.signal", (client, value: unknown) => this.p2pSignal(client, value));
    this.onMessage("lockstep.checkpoint", (client, value: unknown) => this.lockstepCheckpoint(client, value));
    this.clock.setInterval(() => this.maintenance(), 1000);
    // 主机实时房间运行不勾选：主机玩家的浏览器运行不勾选。
    if (config.mode === "realtime" && !this.hosted)
      this.setTimestep(() => this.tick(), this.tickMs);
  }

  onJoin(client: Client, options: JoinRoomOptions): void {
    this.validateVersion(options);
    const identity = client.auth as RoomIdentity | undefined;
    if (!identity?.userId)
      throw new Error("Player authentication is required.");
    const known = this.record.members.find(
      (member) => member.userId === identity.userId,
    );
    if (known?.banned) throw new Error("You have been removed from this room.");
    const ownerCreating =
      !this.record.snapshot.state.ownerId &&
      typeof options.creationKey === "string" &&
      hashInviteCode(options.creationKey) === this.record.creationKeyHash;
    if (
      this.services.config.roomPolicy === "invite-only" &&
      !known &&
      !ownerCreating &&
      !this.matchesInvite(options.roomCode)
    )
      throw new Error("A valid invite code is required.");
    if (options.roomCode && !this.matchesInvite(options.roomCode))
      throw new Error("The invite code is invalid.");
    let state = structuredClone(this.record.snapshot.state);
    if (state.phase === "closed") throw new Error("The room is closed.");
    if (!this.dropIn && !state.ownerId && !ownerCreating)
      throw new Error("The room owner has not joined yet.");
    let player =
      known && state.players.find((p) => p.playerId === known.playerId);
    const held = known && [...this.controls].find(([, id]) => id === known.playerId)?.[0];
    const dropped = held ? this.reconnections.get(held) : undefined;
    if (!dropped && (player?.connected || held))
      throw new Error("This player already controls the room in another tab.");
    if (held && dropped) {
      // 玩家重新回到一个新的连接上，比如另一个设备或一个浏览器丢失了保存的房间：它占据了被丢弃的连接所持的座位。
      this.controls.delete(held);
      this.reconnections.delete(held);
      dropped.reject(new Error("The player joined again on another connection."));
    }
    const members = this.record.members.map((member) => ({ ...member }));
    if (!player) {
      if (state.players.length >= this.maxClients)
        throw new Error("The room is full.");
      if (state.phase !== "lobby" && !this.dropIn)
        throw new Error("This game has already started.");
      const playerId = known?.playerId ?? randomUUID();
      player = {
        playerId,
        // 签入的玩家，谁不给任何人命名作为他们的账户。
        displayName: normalizeDisplayName(options.displayName ?? identity.name),
        connected: true,
        x: 5 + (state.players.length * 80) / this.maxClients,
        y: 5,
      };
      state.players.push(player);
      if (!known) members.push({ playerId, userId: identity.userId });
      if (!state.ownerId && !this.dropIn) state.ownerId = playerId;
      if (this.hosted) {
        if (state.phase === "playing") this.hostTask({ kind: "join", playerId });
      } else if (this.services.adapter.onPlayerJoin)
        state = this.services.adapter.onPlayerJoin(state, playerId, Date.now());
    } else player.connected = true;
    const playerId = player.playerId;
    this.controls.set(client.sessionId, playerId);
    this.lastInputId.delete(playerId);
    if (this.dropIn && state.phase === "lobby" && this.enoughPlayers(state)) {
      if (this.hosted) this.hostStartRound();
      else state = this.startRound(state);
    }
    this.commit(
      state,
      "member.joined",
      { playerId },
      undefined,
      true,
      true,
      members,
    );
    this.welcome(client);
    // 新连接在 onJoin 返回之前不在房间的客户中。
    if (this.hosted) this.clock.setTimeout(() => this.assignHost(), 0);
  }

  /** 重联：科利修斯在让座之前关闭了它仍然持有的对符的连接。 */
  checkReconnectionToken(reconnectionToken: string): string {
    const stale = this.clients.find((client) => client.reconnectionToken === reconnectionToken);
    if (stale) this.superseded.add(stale.sessionId);
    return super.checkReconnectionToken(reconnectionToken);
  }
  async onDrop(client: Client, code?: number): Promise<void> {
    // 服务关闭了此连接，例如用于淹没消息。
    // 持有其座椅会让套接字打开，而每条消息都被忽视，所以玩家会看到一个被冻结的游戏；现在放出它，让客户端得知它已经关闭。
    // 连接关闭，因为它的玩家正在重新连接，为他们保留座位。
    const reconnecting = this.superseded.delete(client.sessionId);
    if (code === CloseCode.WITH_ERROR && !reconnecting) {
      this.onLeave(client);
      return;
    }
    this.connected(client, false);
    const reconnection = this.allowReconnection(
      client,
      this.services.config.reconnectSeconds,
    );
    this.reconnections.set(client.sessionId, reconnection);
    try {
      await reconnection;
    } catch {
      /* onLeave 在科利修斯释放座位后手柄失效。 */
    } finally {
      if (this.reconnections.get(client.sessionId) === reconnection)
        this.reconnections.delete(client.sessionId);
    }
  }
  onReconnect(client: Client): void {
    this.validateIdentity(client);
    this.lastInputId.delete(this.controls.get(client.sessionId)!);
    this.connected(client, true);
    this.welcome(client);
  }
  /**
   * 一页一旦进入房间，无论加入，还是重新连接的符号上都回来，或者用"同步"问：它的玩家，回合至今和房间。页面在加入之后都无所求，所以返回的托管页面也恢复了从这里运行规则。
   */
  private welcome(client: Client): void {
    const playerId = this.controls.get(client.sessionId);
    // 玩家在锁步或主人圆时到达，在房间状态显示前赶到。
    this.sendLockstep(client);
    this.sendOwner(client);
    client.send("ready", {
      playerId,
      protocolVersion: (client.auth as RoomIdentity | undefined)?.protocolVersion ?? MULTIPLAYER_PROTOCOL_VERSIONS.min,
      ...this.tickInfo(),
      // 任何在客房的人都可以邀请朋友参加；其他地方的店主也可以参加。
      inviteCode:
        playerId && (this.dropIn || playerId === this.record.snapshot.state.ownerId)
          ? this.inviteCode || undefined
          : undefined,
    });
    client.send("snapshot", this.snapshotFor(playerId));
    // 重新连接的宿主在规则被放弃时停止运行。
    if (this.hosted && client.sessionId === this.hostSession)
      client.send("host", { active: true, state: this.record.snapshot.state, tickMs: this.services.adapter.tickMs });
  }
  onLeave(client: Client): void {
    const id = this.controls.get(client.sessionId);
    this.controls.delete(client.sessionId);
    if (!id || this.shuttingDown) return;
    const state = structuredClone(this.record.snapshot.state);
    const player = state.players.find((p) => p.playerId === id);
    if (!player) return;
    player.connected = false;
    this.forgetInput(id);
    // 在比赛席位持续同步轮次；超时跳过它们。一旦重新连接窗口结束，即空出空位，因此新人可以坐上。
    let next = state;
    if (state.phase === "lobby" || this.dropIn) {
      state.players = state.players.filter((p) => p.playerId !== id);
      if (state.ownerId === id)
        state.ownerId = state.players[0]?.playerId ?? "";
      if (!state.players.length) state.phase = "closed";
      else {
        if (this.hosted) {
          if (state.phase === "playing") this.hostTask({ kind: "leave", playerId: id });
        } else if (this.services.adapter.onPlayerLeave) next = this.services.adapter.onPlayerLeave(state, id, Date.now());
        if (this.dropIn && next.phase === "playing" && !this.enoughPlayers(next))
          next = { ...next, phase: "lobby" };
      }
    }
    this.commit(next, "member.left", { playerId: id });
    if (next.phase === "closed") void this.disconnect();
    else if (this.hosted) this.assignHost();
  }
  onBeforeShutdown(): void {
    this.shuttingDown = true;
    const state = structuredClone(this.record.snapshot.state);
    for (const player of state.players) player.connected = false;
    if (this.services.config.mode === "realtime") state.phase = "closed";
    this.commit(
      state,
      state.phase === "closed" ? "room.closed" : "state.updated",
      { reason: "service_restart" },
    );
    void this.disconnect(
      this.services.config.mode === "turn-based" ? 1001 : undefined,
    );
  }

  /** 不论每个座位和观众都能看到整个状态，所以一个快照都为所有人服务。 */
  private get sharedSnapshot(): boolean {
    return !this.services.adapter.viewFor && !(this.hosted && this.record.views && this.record.snapshot.state.game !== undefined);
  }
  /** 所见一席；无坐，观者所见。 */
  snapshotFor(playerId: string | undefined): MultiplayerSnapshot {
    const snapshot = structuredClone(this.record.snapshot);
    const views = this.record.views;
    if (this.hosted && views && snapshot.state.game !== undefined) {
      const game = views[playerId ?? ""] ?? views[""];
      return { ...snapshot, state: { ...snapshot.state, game: structuredClone(game) ?? {} } };
    }
    const { viewFor } = this.services.adapter;
    return viewFor ? { ...snapshot, state: viewFor(snapshot.state, playerId) } : snapshot;
  }
  authorizedSnapshot(userId: string): MultiplayerSnapshot {
    const member = this.record.members.find(
      (candidate) => candidate.userId === userId && !candidate.banned,
    );
    if (!member) throw new Error("Room membership is required.");
    return this.snapshotFor(member.playerId);
  }
  matchesInvite(code: unknown): boolean {
    return (
      typeof code === "string" &&
      /^[a-f0-9]{16}$/i.test(code.trim()) &&
      hashInviteCode(code) === this.record.inviteCodeHash
    );
  }

  private validateVersion(options: JoinRoomOptions): void {
    if (
      !isRecord(options) ||
      options.gameId !== this.services.config.gameId ||
      options.deploymentId !== this.services.config.deploymentId
    )
      throw new Error("The room belongs to a different game deployment.");
    // onAuth 已经谈判；超出范围的一个版本从来就没有到达一个房间。
    if (negotiateProtocolVersion(options) === undefined)
      throw Object.assign(new Error(describeProtocolMismatch(options)), { code: MULTIPLAYER_PROTOCOL_UNSUPPORTED_CODE });
  }
  private validateIdentity(client: Client): void {
    const id = this.controls.get(client.sessionId);
    if (
      !id ||
      this.record.members.find((member) => member.playerId === id)?.banned
    )
      throw new Error("This player cannot control the room.");
  }
  private connected(client: Client, connected: boolean): void {
    const id = this.controls.get(client.sessionId);
    const state = structuredClone(this.record.snapshot.state);
    const player = state.players.find((p) => p.playerId === id);
    if (!player || this.shuttingDown) return;
    player.connected = connected;
    this.forgetInput(player.playerId);
    this.commit(state, connected ? "member.joined" : "member.left", {
      playerId: id,
      reconnected: connected,
    });
    if (this.hosted) this.assignHost();
  }
  private command(client: Client, value: unknown): void {
    const id = this.controls.get(client.sessionId);
    if (!id) return;
    const commandId =
      isRecord(value) && typeof value.commandId === "string"
        ? value.commandId.slice(0, 100)
        : "invalid";
    const reject = (code: MultiplayerErrorCode, message: string) => {
      const result: TurnCommandResult = {
        commandId,
        accepted: false,
        sequence: this.record.snapshot.sequence,
        error: { code, message },
      };
      if (isTurnCommand(value))
        this.services.store.save(this.record, { playerId: id, value, result });
      client.send("command.result", result);
    };
    if (!isTurnCommand(value)) {
      reject("invalid_command", "The command is invalid.");
      return;
    }
    /** 发送此命令已经得到的结果，如果有的话：重试获得第一个答案。 */
    const answered = () => {
      const previous = this.services.store.result(this.roomId, id, value.commandId);
      if (previous) client.send("command.result", previous);
      return Boolean(previous);
    };
    if (answered()) return;
    if (value.expectedSequence !== this.record.snapshot.sequence) {
      reject("sequence_conflict", "The room state changed. Try again.");
      client.send("snapshot", this.snapshotFor(this.controls.get(client.sessionId)));
      return;
    }
    // 只有关闭房间不需要任何规则；主机播放器应用其他所有命令。
    if (this.hosted && value.type !== "close") {
      const base = this.record.snapshot.state;
      this.queueHost(async () => {
        try {
          // 一份在第一人等待的时候到达的复印件通过了上面的支票。
          if (answered()) return;
          if (this.record.snapshot.sequence !== value.expectedSequence) {
            reject("sequence_conflict", "The room state changed. Try again.");
            return;
          }
          const reply = await this.askHost({ kind: "command", playerId: id, command: value });
          if (reply.error !== undefined || !reply.state) throw new Error(reply.error ?? "The rules refused the command.");
          this.accepted(client, id, value, commandId, mergeHostState(reply.state, this.record.snapshot.state, base), reply.views);
        } catch (cause) {
          reject(
            this.record.snapshot.state.currentPlayerId !== id && value.type === "action" ? "not_your_turn" : "invalid_command",
            cause instanceof Error ? cause.message : "The command failed.",
          );
        }
      });
      return;
    }
    try {
      const adapter = this.services.adapter;
      if (value.type === "start" || value.type === "restart") {
        const connected = this.record.snapshot.state.players.filter((p) => p.connected).length;
        if (connected < adapter.players.min)
          throw new Error(`This game needs ${describePlayerRange(adapter.players)} connected players to start.`);
      }
      adapter.validateCommand(this.record.snapshot.state, id, value);
      let state = adapter.applyCommand(this.record.snapshot.state, id, value);
      if (value.type === "start" || value.type === "restart")
        state = this.roundStarted(
          state,
          Date.now(),
          value.type === "restart" ? this.record.snapshot.state : undefined,
        );
      this.accepted(client, id, value, commandId, state);
    } catch (cause) {
      reject(
        this.record.snapshot.state.currentPlayerId !== id &&
          value.type === "action"
          ? "not_your_turn"
          : "invalid_command",
        cause instanceof Error ? cause.message : "The command failed.",
      );
    }
  }
  /** 执行一个被接受的命令状态，并进行房间欠下的东西，例如移除一个被踢玩家。 */
  private accepted(
    client: Client,
    id: string,
    value: TurnCommand,
    commandId: string,
    state: MultiplayerGameState,
    views?: HostViews,
  ): void {
    if (value.type === "start" || value.type === "restart") {
      this.playerInputs.clear();
      this.actions = [];
    }
    {
      const members = this.record.members.map((member) => ({ ...member }));
      if (value.type === "kick") {
        const member = members.find(
          (m) => m.playerId === value.payload?.playerId,
        );
        if (member) member.banned = true;
      }
      const result: TurnCommandResult = {
        commandId,
        accepted: true,
        sequence: this.record.snapshot.sequence + 1,
      };
      const type =
        state.phase === "closed"
          ? "room.closed"
          : state.phase === "finished"
            ? "room.finished"
            : value.type === "action"
              ? "turn.changed"
              : "state.updated";
      this.commit(
        state,
        type,
        { actorId: id },
        { playerId: id, value, result },
        true,
        true,
        members,
        views ? { views } : {},
      );
      if (state.phase !== "lobby" && !this.dropIn) void this.setPrivate(true);
      client.send("command.result", result);
      if (value.type === "kick")
        for (const connection of this.clients)
          if (
            this.controls.get(connection.sessionId) === value.payload?.playerId
          )
            connection.leave(4003, "Removed by the room owner.");
      if (state.phase === "closed") void this.disconnect();
    }
  }
  /** 房间的滴答，从其规则。 */
  private get tickMs(): number {
    return tickMsOf(this.services.adapter);
  }
  /** 实时客户按房间的滴答来加速输入。 */
  private tickInfo(): { tickMs?: number } {
    return this.services.config.mode === "realtime" ? { tickMs: this.tickMs } : {};
  }
  private input(client: Client, value: unknown): void {
    const id = this.controls.get(client.sessionId);
    const reject = (message: string) =>
      client.send("input.error", { code: "invalid_command", message });
    if (
      !id ||
      !isRealtimeInputMessage(value) ||
      this.services.config.mode !== "realtime" ||
      this.record.snapshot.state.phase !== "playing"
    )
      return reject("The input is invalid.");
    const { inputId, ...input } = value;
    if (inputId <= (this.lastInputId.get(id) ?? -1)) return;
    if (this.lockstep) {
      // 每个玩家的规则都读取并检查，从下一个框架开始。
      this.lastInputId.set(id, inputId);
      const lock = this.lockstepRound;
      if (lock) this.lockstepQueue(client, id, { frame: lock.frame + 1, inputId, input });
      this.record.updatedAt = Date.now();
      return;
    }
    if (this.hosted) {
      // 主机玩家的规则阅读并检查。
      this.lastInputId.set(id, inputId);
      this.hostConnection()?.send("host.input", { playerId: id, input });
      return;
    }
    try {
      this.services.adapter.validateInput?.(input, id);
    } catch (cause) {
      return reject(cause instanceof Error ? cause.message : "The input is invalid.");
    }
    this.lastInputId.set(id, inputId);
    this.playerInputs.set(id, { input, at: Date.now() });
  }
  /** 一次性动作等待下个勾，它读过一次。 */
  private action(client: Client, value: unknown): void {
    const id = this.controls.get(client.sessionId);
    const reject = (message: string) =>
      client.send("input.error", { code: "invalid_command", message });
    const { validateAction } = this.services.adapter;
    if (!id || !isRealtimeAction(value) || this.services.config.mode !== "realtime")
      return reject("The action is invalid.");
    if (this.hosted) {
      if (this.record.snapshot.state.phase !== "playing") return reject("The round is not running.");
      this.hostConnection()?.send("host.action", { playerId: id, action: value });
      return;
    }
    if (this.lockstep) {
      // 每个玩家的规则都读取并检查；页面发送前检查了。
      if (this.record.snapshot.state.phase !== "playing" || !this.lockstepRound) return reject("The round is not running.");
      if (this.actions.filter((entry) => entry.playerId === id).length >= REALTIME_ACTIONS_PER_TICK)
        return reject("Too many actions at once. Send fewer actions per tick.");
      this.actions.push({ playerId: id, action: value });
      this.record.updatedAt = Date.now();
      return;
    }
    if (!validateAction) return reject("This game takes no actions.");
    if (this.record.snapshot.state.phase !== "playing")
      return reject("The round is not running.");
    if (this.actions.filter((entry) => entry.playerId === id).length >= REALTIME_ACTIONS_PER_TICK)
      return reject("Too many actions at once. Send fewer actions per tick.");
    try {
      validateAction(value, id);
    } catch (cause) {
      return reject(cause instanceof Error ? cause.message : "The action is invalid.");
    }
    this.actions.push({ playerId: id, action: value });
  }
  /** 离开或掉落的玩家停止方向，他们的等待动作便会展开。 */
  private forgetInput(playerId: string): void {
    this.playerInputs.delete(playerId);
    this.lockstepRound?.inputs.delete(playerId);
    this.lockstepRound?.pending.delete(playerId);
    this.actions = this.actions.filter((entry) => entry.playerId !== playerId);
    this.messagesSent.delete(playerId);
  }
  /** 跑一圈，规则可以移动没人在引导的东西。 */
  private tick(): void {
    if (this.lockstep) return this.lockstepTick();
    if (this.owner) return this.ownerTick();
    const actions = this.actions;
    this.actions = [];
    if (this.record.snapshot.state.phase !== "playing") return;
    const now = Date.now();
    const lifetime = inputLifetimeMs(this.tickMs);
    for (const [id, entry] of this.playerInputs)
      if (now - entry.at > lifetime) this.playerInputs.delete(id);
    const state = this.services.adapter.step!(
      this.record.snapshot.state,
      this.playerInputs,
      now,
      this.tickMs / 1000,
      actions,
    );
    // 每个座位的最新输入是此勾选读取的：预言自己玩家在之后重播输入的页面。仅移动一个ock的选项仍然会出局，或者一个页面向墙壁推动会保留输入，它永远不会掉落。
    const acks = state.players.map((player) => this.lastInputId.get(player.playerId) ?? -1);
    // 任何一滴不漏的画面都无一落花，它就如同无人阅读一样。
    const acked = this.record.snapshot.acks ?? this.record.snapshot.state.players.map(() => -1);
    if (sameJson(state, this.record.snapshot.state) && sameJson(acks, acked)) return;
    // 实时游戏在服务重启时关闭，所以只有终端状态需要磁盘写入。
    this.commit(
      state,
      state.phase === "finished" ? "room.finished" : "state.updated",
      {},
      undefined,
      state.phase === "finished",
      true,
      this.record.members,
      { tick: true, acks },
    );
  }
  /** 是否有足够的座位连接到规则来进行回合比赛。 */
  private enoughPlayers(state: MultiplayerGameState): boolean {
    return state.players.filter((p) => p.connected).length >= this.services.adapter.players.min;
  }
  /** 滴滴房间本身开始一回合；完成的是之前的回合，当它重启时。 */
  private startRound(
    state: MultiplayerGameState,
    now = Date.now(),
    finished?: MultiplayerGameState,
  ): MultiplayerGameState {
    const next: MultiplayerGameState = { ...state, phase: "playing", winnerPlayerId: "", currentPlayerId: "" };
    delete next.winnerPlayerIds;
    return this.roundStarted(next, now, finished);
  }
  /** 每轮开始都是干净的：没有输入或动作会结转，规则设置了。 */
  private roundStarted(
    state: MultiplayerGameState,
    now: number,
    finished?: MultiplayerGameState,
  ): MultiplayerGameState {
    this.playerInputs.clear();
    this.actions = [];
    if (this.lockstep) return this.beginLockstep(state, now, finished);
    if (this.owner) return this.beginOwner(state);
    const { onRoundStart } = this.services.adapter;
    return onRoundStart ? onRoundStart(state, now, finished) : state;
  }
  /**
   * 开始一个锁步回合：每页从此状态，种子和时钟，以及最后一回合的比赛设置它，房间运行时不保留游戏。
   */
  private beginLockstep(state: MultiplayerGameState, now: number, finished?: MultiplayerGameState): MultiplayerGameState {
    this.lockstepRound = undefined;
    const start: MultiplayerGameState = { ...structuredClone(state), seed: randomBytes(4).readUInt32LE(0) };
    delete start.game;
    this.lockstepRound = {
      round: ++this.lockRounds,
      start: { state: start, startedAt: now, ...(finished?.game ? { previous: structuredClone(finished.game) } : {}) },
      frame: 0,
      frames: [],
      inputs: new Map(),
      pending: new Map(),
      events: [],
      players: structuredClone(state.players),
    };
    // 室州前说圆音戏，故每页有其表。
    for (const client of this.clients) this.sendLockstep(client);
    const next = { ...state };
    delete next.game;
    return next;
  }
  /** 启动一个没有状态和共享数据的所有者回合：每个页面都设置自己的数据。 */
  private beginOwner(state: MultiplayerGameState): MultiplayerGameState {
    this.ownerRound = {
      round: ++this.lockRounds,
      states: new Map(),
      dirty: new Map(),
      left: [],
      shared: new Map(),
      players: new Set(state.players.map((player) => player.playerId)),
      seqs: new Map(),
    };
    for (const client of this.clients) this.sendOwner(client);
    const next = { ...state };
    delete next.game;
    return next;
  }
  private sendOwner(client: Client): void {
    const round = this.ownerRound;
    if (!round) return;
    const sync: OwnerSync = {
      round: round.round,
      players: Object.fromEntries(round.states),
      shared: Object.fromEntries(round.shared),
      ...(round.seqs.size ? { seqs: Object.fromEntries(round.seqs) } : {}),
    };
    client.send("owner.sync", sync);
  }
  /** 把所有改变这个勾子的州都派来一起走。 */
  private ownerTick(): void {
    const round = this.ownerRound;
    if (!round || (!round.dirty.size && !round.left.length)) return;
    const frame: OwnerFrame = { round: round.round };
    if (round.dirty.size) frame.players = Object.fromEntries(round.dirty);
    if (round.left.length) frame.left = round.left;
    round.dirty = new Map();
    round.left = [];
    this.broadcast("owner.frame", frame);
  }
  /** 回合期间离开的玩家会随身携带状态。 */
  private ownerSeats(players: MultiplayerPlayer[]): void {
    const round = this.ownerRound!;
    const now = new Set(players.map((player) => player.playerId));
    for (const id of round.players)
      if (!now.has(id)) {
        round.states.delete(id);
        round.dirty.delete(id);
        round.seqs.delete(id);
        round.left.push(id);
      }
    round.players = now;
  }
  /** 一页自己的状态变了：房间保存下来，在下一勾时传递。 */
  private ownerState(client: Client, value: unknown): void {
    const id = this.controls.get(client.sessionId);
    const round = this.ownerRound;
    if (!id || !round || !round.players.has(id) || !isOwnerPatch(value)) return;
    const next = { ...round.states.get(id), ...value.set };
    for (const key of value.delete ?? []) delete next[key];
    if (JSON.stringify(next).length > OWNER_STATE_MAX_LENGTH) {
      client.send("input.error", { code: "invalid_command", message: `A player's state must be at most ${OWNER_STATE_MAX_LENGTH} characters of JSON.` });
      return;
    }
    round.states.set(id, next);
    if (value.seq !== undefined) round.seqs.set(id, value.seq);
    const pending = round.dirty.get(id) ?? {};
    const set = { ...pending.set, ...value.set };
    const removed = new Set(pending.delete ?? []);
    for (const key of Object.keys(value.set ?? {})) removed.delete(key);
    for (const key of value.delete ?? []) {
      delete set[key];
      removed.add(key);
    }
    const seq = round.seqs.get(id);
    round.dirty.set(id, { ...(Object.keys(set).length ? { set } : {}), ...(removed.size ? { delete: [...removed] } : {}), ...(seq !== undefined ? { seq } : {}) });
    this.record.updatedAt = Date.now();
  }
  /**
   * 更改共享数据，一次一个请求：一个请求的所有更改都适用，或者当人们发现其键不再如预期那样时没有，所以两个玩家不能拿一个东西。
   */
  private ownerShared(client: Client, value: unknown): void {
    const id = this.controls.get(client.sessionId);
    const round = this.ownerRound;
    const request = isRecord(value) ? value : undefined;
    const requestId = typeof request?.requestId === "string" && request.requestId.length <= 64 ? request.requestId : undefined;
    if (!requestId) return;
    const answer = (ok: boolean) => client.send("owner.shared.result", { requestId, ok });
    const changes = request!.changes;
    if (!id || !round || !round.players.has(id) || !Array.isArray(changes) || !changes.length || changes.length > OWNER_SHARED_MAX_CHANGES || !changes.every(isOwnerSharedChange))
      return answer(false);
    for (const change of changes) {
      const has = round.shared.has(change.key);
      if (change.expectAbsent && has) return answer(false);
      if (change.expect !== undefined && (!has || !sameJson(round.shared.get(change.key), change.expect))) return answer(false);
    }
    const after = new Map(round.shared);
    for (const change of changes) {
      if (change.value === undefined) after.delete(change.key);
      else after.set(change.key, change.value);
    }
    if (after.size > OWNER_SHARED_MAX_KEYS) return answer(false);
    round.shared = after;
    const update: OwnerSharedUpdate = {
      round: round.round,
      by: id,
      changes: changes.map((change) => (change.value === undefined ? { key: change.key } : { key: change.key, value: change.value })),
    };
    // 每个人，请求者也都先了解变化，然后才听到请求者听闻它起作用。
    this.broadcast("owner.shared", update);
    answer(true);
    this.record.updatedAt = Date.now();
  }
  /**
   * 一个坐着的玩家给房间里其他任何连接的一次性信息，在任何房间和阶段：一个模具或准备的支票，或者在主人房里只有一页看到碰撞。它从未达到规则，没有任何东西能让它保持：一个玩家离开时错过它。
   */
  private emitMessage(client: Client, value: unknown): void {
    const id = this.controls.get(client.sessionId);
    if (!id || !isOwnerEmit(value) || !this.record.snapshot.state.players.some((player) => player.playerId === id)) return;
    const second = Math.floor(Date.now() / 1000);
    const sent = this.messagesSent.get(id);
    const count = sent?.second === second ? sent.count + 1 : 1;
    this.messagesSent.set(id, { second, count });
    if (count > ROOM_MESSAGES_PER_SECOND) return;
    const event: OwnerMessageEvent = { from: id, id: value.id, message: value.message };
    for (const other of this.clients) if (other !== client) other.send("owner.message", event);
  }
  /**
   * 从一页连接到另一页玩家的，未读的连接设置：在拥有者房间，两页可以直接发送状态到对方，只有给这个房间的玩家。
   */
  private p2pSignal(client: Client, value: unknown): void {
    const from = this.controls.get(client.sessionId);
    if (!from || !this.owner || !isP2PSignal(value) || value.to === from) return;
    for (const other of this.clients)
      if (this.controls.get(other.sessionId) === value.to) other.send("p2p.signal", { from, data: value.data });
  }
  /** 一页说回合已经结束；第一个说到决定胜者，在席位中。 */
  private ownerFinish(client: Client, value: unknown): void {
    const id = this.controls.get(client.sessionId);
    if (!id || !this.ownerRound || this.record.snapshot.state.phase !== "playing" || !isRecord(value) || !Array.isArray(value.winners)) return;
    const seats = new Set(this.record.snapshot.state.players.map((player) => player.playerId));
    const winners = [...new Set(value.winners.filter((winner): winner is string => typeof winner === "string" && seats.has(winner)))];
    const state = structuredClone(this.record.snapshot.state);
    finishMatch(state, winners);
    this.commit(state, "room.finished", { reason: "round_end" }, undefined, true);
  }
  /** 编号锁步回合的下一个框架，并发送给每个人。 */
  private lockstepTick(): void {
    const lock = this.lockstepRound;
    if (!lock || this.record.snapshot.state.phase !== "playing") return;
    lock.frame++;
    // 其框架从现在开始计算；最新赢家。
    const acks: Record<string, number> = {};
    for (const [id, waiting] of lock.pending) {
      const due = waiting.filter((entry) => entry.frame <= lock.frame);
      if (!due.length) continue;
      const latest = due.reduce((a, b) => (b.inputId > a.inputId ? b : a));
      lock.inputs.set(id, { input: latest.input, frame: lock.frame });
      acks[id] = latest.inputId;
      const rest = waiting.filter((entry) => entry.frame > lock.frame);
      if (rest.length) lock.pending.set(id, rest);
      else lock.pending.delete(id);
    }
    const lifetime = Math.ceil(inputLifetimeMs(this.tickMs) / this.tickMs);
    const inputs: Record<string, RealtimeInput> = {};
    for (const [id, held] of lock.inputs)
      if (lock.frame - held.frame > lifetime) lock.inputs.delete(id);
      else inputs[id] = held.input;
    const frame: LockstepFrame = { round: lock.round, frame: lock.frame, inputs };
    if (this.actions.length) frame.actions = this.actions;
    if (lock.events.length) frame.events = lock.events;
    if (Object.keys(acks).length) frame.acks = acks;
    this.actions = [];
    lock.events = [];
    if (lock.frames.length < LOCKSTEP_MAX_FRAMES) lock.frames.push(frame);
    this.broadcast("lockstep.frame", frame);
  }
  /**
   * 框的输入显示它。框后到达的输入从下一个框算起；前面的输入太远，只要一个页会向前跑就只能等待。
   */
  private lockstepInput(client: Client, value: unknown): void {
    const id = this.controls.get(client.sessionId);
    const lock = this.lockstepRound;
    if (!id || !lock || !isLockstepInput(value) || this.record.snapshot.state.phase !== "playing") return;
    if (value.inputId <= (this.lastInputId.get(id) ?? -1)) return;
    this.lastInputId.set(id, value.inputId);
    const latest = lock.frame + Math.ceil(LOCKSTEP_MAX_LEAD_MS / this.tickMs);
    const frame = Math.min(Math.max(value.frame, lock.frame + 1), latest);
    this.lockstepQueue(client, id, { frame, inputId: value.inputId, input: value.input });
    this.record.updatedAt = Date.now();
  }
  /**
   * 保留它所统计的帧的输入，并随即随该帧传给其他人，因此他们的页面会先猜测，而不是等待帧。
   */
  private lockstepQueue(client: Client, playerId: string, entry: { frame: number; inputId: number; input: RealtimeInput }): void {
    const lock = this.lockstepRound!;
    lock.pending.set(playerId, [...(lock.pending.get(playerId) ?? []), entry].slice(-LOCKSTEP_MAX_PENDING));
    const early: LockstepEarlyInput = { round: lock.round, playerId, ...entry };
    for (const other of this.clients) if (other !== client) other.send("lockstep.early", early);
  }
  /** 锁步圆形期间变化的座位到达下一个框中的每个页面。 */
  private lockstepSeats(players: MultiplayerPlayer[]): void {
    const lock = this.lockstepRound!;
    const before = new Map(lock.players.map((player) => [player.playerId, player]));
    const after = new Set(players.map((player) => player.playerId));
    for (const player of lock.players)
      if (!after.has(player.playerId)) lock.events.push({ type: "leave", playerId: player.playerId });
    for (const player of players) {
      const was = before.get(player.playerId);
      if (!was) lock.events.push({ type: "join", player: structuredClone(player) });
      else if (was.connected !== player.connected)
        lock.events.push({ type: "connected", playerId: player.playerId, connected: player.connected });
    }
    lock.players = structuredClone(players);
  }
  private sendLockstep(client: Client): void {
    const lock = this.lockstepRound;
    if (!lock) return;
    const sync: LockstepSync = {
      round: lock.round,
      tickMs: this.tickMs,
      start: lock.start,
      ...(lock.checkpoint ? { checkpoint: lock.checkpoint } : {}),
      frames: lock.frames,
    };
    client.send("lockstep.sync", sync);
  }
  /** 一页规则结束了回合；第一份报告决定了这一点。 */
  private lockstepFinish(client: Client, value: unknown): void {
    const lock = this.lockstepRound;
    const report = hostMessage(value);
    if (
      !lock ||
      !this.controls.get(client.sessionId) ||
      !isLockstepReport(report) ||
      report.round !== lock.round ||
      report.frame > lock.frame ||
      !isHostState(report.state) ||
      report.state.phase !== "finished" ||
      this.record.snapshot.state.phase !== "playing"
    )
      return;
    // 与主机玩家相同：房间保留座位，主人和连接。
    const state = mergeHostState(report.state, this.record.snapshot.state);
    delete state.seed;
    this.commit(state, "room.finished", { reason: "round_end" }, undefined, true);
  }
  /** 页面的状态在回合中贯穿，为后来到达的玩家提供。 */
  private lockstepCheckpoint(client: Client, value: unknown): void {
    const lock = this.lockstepRound;
    const report = hostMessage(value);
    if (
      !lock ||
      !this.controls.get(client.sessionId) ||
      !isLockstepReport(report) ||
      report.round !== lock.round ||
      report.frame <= (lock.checkpoint?.frame ?? 0) ||
      report.frame > lock.frame ||
      !isHostState(report.state) ||
      report.state.phase !== "playing"
    )
      return;
    lock.checkpoint = { frame: report.frame, state: report.state };
    lock.frames = lock.frames.filter((frame) => frame.frame > report.frame);
  }
  private maintenance(): void {
    const now = Date.now();
    if (this.shuttingDown) return;
    if (
      this.dropIn &&
      this.record.snapshot.state.phase === "finished" &&
      now - this.finishedAt >= this.services.roundRestartMs
    ) {
      const state = structuredClone(this.record.snapshot.state);
      if (this.hosted && this.enoughPlayers(state)) {
        this.hostStartRound(this.record.snapshot.state);
        return;
      }
      this.commit(
        this.enoughPlayers(state) ? this.startRound(state, now, this.record.snapshot.state) : { ...state, phase: "lobby" },
        "state.updated",
        { reason: "round_restart" },
      );
    } else if (now - this.record.updatedAt > ROOM_IDLE_MS) {
      this.commit(
        { ...this.record.snapshot.state, phase: "closed" },
        "room.closed",
        { reason: "idle_timeout" },
      );
      void this.disconnect();
    } else if (
      this.services.config.mode === "turn-based" &&
      this.record.snapshot.state.phase === "playing" &&
      now >= this.record.snapshot.state.turnDeadline
    ) {
      if (this.hosted) {
        // 规则运行在玩家的页面上：没有连接，轮次等待一个返回。
        if (this.hostTimeoutPending || !this.hostAvailable()) return;
        this.hostTimeoutPending = true;
        this.hostTask({ kind: "timeout" }, "turn.changed", () => {
          this.hostTimeoutPending = false;
        });
        return;
      }
      let state = structuredClone(this.record.snapshot.state);
      if (this.services.adapter.onTurnTimeout) state = this.services.adapter.onTurnTimeout(state, now);
      else nextTurn(state, now);
      this.commit(
        state,
        "turn.changed",
        { reason: "turn_timeout" },
        undefined,
        true,
        false,
      );
    }
  }
  /**
   * 计算规则的比赛板上胜者完成的比赛。失败会让领头板产生一个结果，而永远不会有比赛，所以它只记录在记录上。
   */
  private async recordResult(state: MultiplayerGameState, now: number): Promise<void> {
    const board = this.services.adapter.matchBoard;
    const results = this.services.results;
    const winners = state.winnerPlayerIds ?? (state.winnerPlayerId ? [state.winnerPlayerId] : []);
    if (!board || !results || !winners.length) return;
    const { gameId } = this.services.config;
    try {
      if (results.allowGame && !(await results.allowGame(gameId))) return;
      for (const playerId of winners) {
        const userId = this.record.members.find((member) => member.playerId === playerId)?.userId;
        if (!userId) continue;
        await results.store.addScore(gameId, board, {
          playerId: userId,
          name: state.players.find((player) => player.playerId === playerId)?.displayName ?? "Player",
          delta: 1,
          // 如同提交的分数一样，只有签入的玩家公开出现。
          public: userId.startsWith("account:"),
          now,
        });
      }
    } catch (cause) {
      console.error("Recording a match result failed", cause);
    }
  }
  private commit(
    state: MultiplayerGameState,
    type: MultiplayerEventType,
    payload: unknown,
    command?: {
      playerId: string;
      value: TurnCommand;
      result: TurnCommandResult;
    },
    persist = true,
    active = true,
    members = this.record.members,
    /**
     * 视图和 fromHost：主机玩家的回答。勾选：实时勾选，仅快照就报告；ocks： inputId 每个座位的勾选读取，按座位顺序排列。
     */
    host: { views?: HostViews; fromHost?: boolean; tick?: boolean; acks?: number[] } = {},
  ): void {
    const now = Date.now();
    const previous = this.record.snapshot;
    if (this.lockstepRound) {
      if (state.phase !== "playing") this.lockstepRound = undefined;
      else this.lockstepSeats(state.players);
    }
    if (this.ownerRound) {
      if (state.phase !== "playing") this.ownerRound = undefined;
      else this.ownerSeats(state.players);
    }
    if (state.phase === "finished" && this.record.snapshot.state.phase !== "finished") {
      this.finishedAt = now;
      void this.recordResult(state, now);
    }
    // 沉船属于读它们时的勾子的座位；任何其他变化都把它们抛在外。
    const { acks: _acks, ...kept } = this.record.snapshot;
    const record: StoredRoom = {
      ...this.record,
      members,
      snapshot: {
        ...kept,
        sequence: this.record.snapshot.sequence + 1,
        state,
        serverTime: new Date(now).toISOString(),
        ...(host.acks ? { acks: host.acks } : {}),
      },
      updatedAt: active ? now : this.record.updatedAt,
      ...(host.views ? { views: host.views } : {}),
    };
    if (persist) this.services.store.save(record, command);
    this.record = record;
    // 关闭的房间在处置之前，不得提供快速播放或合并玩家。
    if (state.phase === "closed" && !this.locked) void this.lock();
    // 没有平座视图，每个连接都会看到相同的快照：编码一次。实时勾选只发送自前一次快照以来的变化，它们都持有。
    if (this.sharedSnapshot && host.tick) {
      const delta: SnapshotDelta = {
        roomId: record.snapshot.roomId,
        sequence: record.snapshot.sequence,
        base: previous.sequence,
        serverTime: record.snapshot.serverTime,
        changes: stateChanges(previous.state, record.snapshot.state),
        ...(host.acks ? { acks: host.acks } : {}),
      };
      this.broadcast("snapshot.delta", delta);
    } else if (this.sharedSnapshot) this.broadcast("snapshot", record.snapshot);
    else
      for (const client of this.clients)
        client.send("snapshot", this.snapshotFor(this.controls.get(client.sessionId)));
    // 实时勾选一秒改变状态多次；其快照说明一切，每场之外的活动会给每个玩家得到的加六分之一左右。
    if (!(host.tick && type === "state.updated"))
      this.broadcast("event", {
        type,
        roomId: this.roomId,
        deploymentId: this.services.config.deploymentId,
        sequence: record.snapshot.sequence,
        serverTime: record.snapshot.serverTime,
        payload,
      });
    // 主机玩家的实时循环学习了它没有做出的改变，比如一个被占据的座位。
    if (this.hosted && this.services.config.mode === "realtime" && !host.fromHost)
      this.hostConnection()?.send("host.sync", { state: record.snapshot.state });
  }

  /** 主机玩家的连接，如果它们仍然连接的话。 */
  private hostConnection(): Client | undefined {
    return this.hostSession ? this.clients.find((client) => client.sessionId === this.hostSession) : undefined;
  }
  /**
   * 玩家是否在线运行规则。空投连接在客户端中停留，等待它，因此询问座位。
   */
  private hostAvailable(): boolean {
    return this.record.snapshot.state.players.some(
      (player) => player.connected && this.clients.some((client) => this.controls.get(client.sessionId) === player.playerId),
    );
  }
  /**
   * 选择运行规则的操作者：在连接时的主人，否则第一个连接的座位。新主机获得房间的全状态；老主机被告知停止。
   */
  private assignHost(unresponsive?: string): void {
    if (this.shuttingDown || this.record.snapshot.state.phase === "closed") return;
    const state = this.record.snapshot.state;
    const connection = (playerId: string) =>
      this.clients.find((client) => this.controls.get(client.sessionId) === playerId && client.sessionId !== unresponsive);
    // 空投连接在客户之间停留，而其座位等待，所以请问座位。
    const current = this.hostConnection();
    const currentPlayer = current && state.players.find((player) => player.playerId === this.controls.get(current.sessionId));
    const next =
      current && currentPlayer?.connected && current.sessionId !== unresponsive
        ? current
        : (state.ownerId ? connection(state.ownerId) : undefined) ??
          state.players.filter((player) => player.connected).map((player) => connection(player.playerId)).find((client) => client);
    if (next?.sessionId === this.hostSession) return;
    current?.send("host", { active: false });
    this.hostSession = next?.sessionId;
    // 一个老主机从未回答的请求去了新的。
    for (const [, resolve] of this.hostWaits) resolve(undefined);
    next?.send("host", { active: true, state: this.record.snapshot.state, tickMs: this.services.adapter.tickMs });
    const hostPlayerId = next ? this.controls.get(next.sessionId) : undefined;
    if (hostPlayerId !== state.hostPlayerId) {
      const updated = { ...structuredClone(state) };
      if (hostPlayerId) updated.hostPlayerId = hostPlayerId;
      else delete updated.hostPlayerId;
      this.commit(updated, "state.updated", { hostPlayerId: hostPlayerId ?? "" }, undefined, true, false);
    }
  }
  /**
   * 要求主机玩家应用请求。无法及时回答的玩家将角色丢给下一个被连接的玩家，而由他来代替。
   */
  private async askHost(ask: HostAsk, state?: MultiplayerGameState): Promise<HostReply> {
    for (let attempt = 0; attempt <= this.services.config.maxClients; attempt++) {
      const host = this.hostConnection() ?? (this.assignHost(), this.hostConnection());
      if (!host) throw new Error("No connected player can run the game's rules right now.");
      const requestId = randomUUID();
      const reply = await new Promise<HostReply | undefined>((resolve) => {
        const timer = this.clock.setTimeout(() => resolve(undefined), HOST_REPLY_MS);
        this.hostWaits.set(requestId, (value) => {
          timer.clear();
          this.hostWaits.delete(requestId);
          resolve(value);
        });
        host.send("host.request", { ...ask, requestId, state: state ?? this.record.snapshot.state, now: Date.now() } as HostRequest);
      });
      this.hostWaits.delete(requestId);
      if (reply) return reply;
      if (this.hostSession === host.sessionId) this.assignHost(host.sessionId);
    }
    throw new Error("No connected player could run the game's rules.");
  }
  private hostReply(client: Client, value: unknown): void {
    const reply = hostMessage(value);
    if (client.sessionId !== this.hostSession || typeof reply?.requestId !== "string") return;
    const valid =
      (reply.error === undefined || typeof reply.error === "string") &&
      (reply.state === undefined || isHostState(reply.state)) &&
      (reply.views === undefined || isHostViews(reply.views));
    this.hostWaits.get(reply.requestId)?.(valid ? (reply as unknown as HostReply) : { requestId: reply.requestId, error: "The host sent an invalid answer." });
  }
  /** 运行在它之前排队的任务；失败的任务不能停止它之后的任务。 */
  private queueHost(task: () => Promise<void>): void {
    this.hostQueue = this.hostQueue.then(task).catch((cause) => console.error("A request to the hosting player failed", cause));
  }
  /** 运行一个通过主机玩家规则更改游戏的请求，在它之前任何一项请求之后。 */
  private hostTask(ask: HostAsk, type: MultiplayerEventType = "state.updated", done?: () => void): void {
    this.queueHost(async () => {
      try {
        const base = this.record.snapshot.state;
        const reply = await this.askHost(ask);
        if (!reply.state || this.record.snapshot.state.phase === "closed") return;
        const state = mergeHostState(reply.state, this.record.snapshot.state, base);
        this.commit(state, state.phase === "finished" ? "room.finished" : type, { reason: ask.kind }, undefined, true, ask.kind !== "timeout", this.record.members, reply.views ? { views: reply.views } : {});
      } catch (cause) {
        console.error(`The hosting player could not apply ${ask.kind}`, cause);
      } finally {
        done?.();
      }
    });
  }
  /** 滴滴房间开始一轮；托管玩家的规则设置了。 */
  private hostStartRound(finished?: MultiplayerGameState): void {
    if (this.hostRoundPending) return;
    this.hostRoundPending = true;
    this.queueHost(async () => {
      try {
        const state = this.record.snapshot.state;
        if (state.phase === "playing" || state.phase === "closed" || !this.enoughPlayers(state)) return;
        this.playerInputs.clear();
        this.actions = [];
        const base: MultiplayerGameState = { ...structuredClone(state), phase: "playing", winnerPlayerId: "", currentPlayerId: "" };
        delete base.winnerPlayerIds;
        const reply = await this.askHost({ kind: "round", ...(finished ? { finished } : {}) }, base);
        if (!reply.state) return;
        const current = this.record.snapshot.state;
        if (current.phase !== state.phase) return;
        // 房间决定了回合开始；规则设置了它的比赛。
        const next = mergeHostState({ ...reply.state, phase: "playing" }, { ...current, phase: "playing" }, { ...current, phase: "playing" });
        this.commit(next, "state.updated", { reason: "round_start" }, undefined, true, true, this.record.members, reply.views ? { views: reply.views } : {});
      } catch (cause) {
        console.error("The hosting player could not start a round", cause);
      } finally {
        this.hostRoundPending = false;
      }
    });
  }
  /** 由主机播放器循环实时勾选。 */
  private hostState(client: Client, value: unknown): void {
    const message = hostMessage(value);
    if (
      client.sessionId !== this.hostSession ||
      this.services.config.mode !== "realtime" ||
      this.record.snapshot.state.phase !== "playing" ||
      !isHostState(message?.state) ||
      (message.views !== undefined && !isHostViews(message.views))
    )
      return;
    const state = mergeHostState(message.state, this.record.snapshot.state);
    if (sameJson(state, this.record.snapshot.state)) return;
    // 和服务本身的勾选一样，只有回合的结束需要磁盘写入。
    this.commit(state, state.phase === "finished" ? "room.finished" : "state.updated", {}, undefined, state.phase === "finished", true, this.record.members, {
      ...(message.views ? { views: message.views as HostViews } : {}),
      fromHost: true,
      tick: true,
    });
  }
}

export function hashInviteCode(value: string): string {
  return createHash("sha256").update(value.trim().toUpperCase()).digest("hex");
}
