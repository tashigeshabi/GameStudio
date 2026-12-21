import { Client as ColyseusClient, type Room } from "@colyseus/sdk";
import {
  DEFAULT_TICK_MS,
  isMultiplayerEvent,
  isRealtimeAction,
  isRealtimeInput,
  isMultiplayerManifestConfig,
  isMultiplayerSnapshot,
  isTurnCommand,
  isRecord,
  sameJson,
  applyStateChanges,
  isSnapshotDelta,
  isTurnCommandResult,
  LOCKSTEP_ADAPTER_ID,
  MULTIPLAYER_PROTOCOL_UNSUPPORTED_CODE,
  MULTIPLAYER_PROTOCOL_VERSION,
  MULTIPLAYER_ROOM_LIMIT_CODE,
  ROOM_MESSAGES_PER_SECOND,
  OWNER_ADAPTER_ID,
  isOwnerMessage,
  isOwnerMessageEvent,
  isOwnerEmit,
  type OwnerEmit,
  type OwnerSharedChange,
  multiplayerRoomType,
  TICK_MS_RANGE,
  type JoinRoomOptions,
  type MultiplayerEvent,
  type MultiplayerManifestConfig,
  type MultiplayerSnapshot,
  type PublicMultiplayerRoom,
  type RealtimeInput,
  type TurnCommand,
  type TurnCommandResult,
} from "./multiplayer-protocol.js";
import { isOhMyGameError, OhMyGameError, type OhMyGameErrorCode } from "./errors.js";
import { browserStorage, GuestIdentity, serviceRequest, type IdentityProvider } from "./identity.js";
import type { ClientAction, ClientInput, ClientMoves } from "./define-game.js";
import { compileGame, tickMsOf, type GameAdapter } from "./rules.js";
import {
  hasPlayerView,
  HOST_ADAPTER_ID,
  HostLoop,
  mergeHostState,
  runHostRequest,
  startTicker,
  type HostRequest,
} from "./host.js";
import type { OhMyGame } from "./index.js";
import { LockstepRunner } from "./lockstep.js";
import { OwnerSession } from "./owner.js";
import { PeerMesh, type PeerOptions, type PeerStatus } from "./peers.js";
import { PING_INTERVAL_MS, TickClock, TickPacer } from "./pacing.js";
import { OwnPrediction } from "./prediction.js";
import { offerPlaytestSnapshot } from "./playtest.js";

export { Smoother, type SmoothingMode, type SmoothingOptions } from "./smoothing.js";

/**
 * 更改的输入在下一个勾选发送之前提前发送，最多是平均发送，并且一次发送这么多。随即，发送一个勾选，将保留在服务上限之内，即每秒发送信息时的勾选率的两倍，甚至对于一个修改每个帧的输入，也会如此。
 */
const EARLY_SENDS_PER_SECOND = 4;
const EARLY_SENDS_BURST = 2;

export type MultiplayerConnectionStatus =
  "idle" | "connecting" | "connected" | "reconnecting" | "closed" | "error";
export interface MultiplayerClientOptions {
  manifest: MultiplayerManifestConfig;
  /**
   * 签名的玩家，在每次加入前再次询问。没有符号，当部署允许客人时客户端作为客人加入。
   */
  identity?: IdentityProvider;
  /**
   * 两种默认为 localStorage：在一个浏览器是玩家，在每一个标签和关闭之后，都可以返回到它的座位上。测试每个玩家注入单独的存储器。
   */
  storage?: Storage;
  identityStorage?: Storage;
  /** @internal 对就地安置检测进行依赖性注射；不采用公布的种类。 */
  transport?: RoomTransport;
  /** 仅用于回转开发，从未用于发布部署。 */
  allowLocalhost?: boolean;
  /**
   * 游戏的规则来自 defineGame 或 defineRealtimeGame，通常默认导出 server/rules.ts.
   * 当部署在玩家浏览器上运行规则时（adapterId "宿主"或"锁步"）需要。
   * 对于一个其服务运行规则的实时房间，通过同样的规则预测了这个玩家自己的动作：快照一次显示它们，确认是服务的最新动作。
   * 与 playerView 的规则没有预测。
   */
  rules?: unknown;
  connectionTimeoutMs?: number;
  /** 每次快游戏之前，等待在服务到房间极限时重试。 */
  roomLimitRetryMs?: number[];
  /**
   * 仅输入：玩家在与其他玩家一起移动到房间前必须单独呆多久，并且大概检查次数。默认为5秒。
   */
  mergeCheckMs?: number;
  /**
   * 拥有者房间：也直接将状态和消息发送到 WebRTC 上的其他玩家页面，其中开启直接连接，无需前往服务。
   * 服务也依然如此，连接到玩家无法。
   * 玩家互相看到对方的网络地址，所以离开，除非游戏想要速度。 iceServers 替换默认的公共 STUN 服务器。
   */
  p2p?: boolean | PeerOptions;
}
export interface MultiplayerClientCallbacks {
  onStatus?: (status: MultiplayerConnectionStatus) => void;
  /**
   * 房间事件，如玩家加入或完成匹配。实时房间的勾选不会增加：监视 onSnapshot 更改。
   */
  onEvent?: (event: MultiplayerEvent) => void;
  onReady?: (playerId: string, inviteCode?: string) => void;
  onCommandResult?: (result: TurnCommandResult) => void;
  onSnapshot?: (snapshot: MultiplayerSnapshot) => void;
  onError?: (error: OhMyGameError) => void;
  /** 此玩家的浏览器开始或停止运行游戏对房间的规则。 */
  onHost?: (hosting: boolean) => void;
  /** 另一角色的信息从发射，在任何种类的房间。 */
  onMessage?: (from: string, message: Record<string, unknown>) => void;
}
/**
 * @internal 客户需要的从一个客房服务连接。科利修斯今天提供；另一台运输机只需提供同样的通话。
 */
export interface RoomTransport {
  auth: { token: string | undefined };
  /** 服务所在处，为其 HTTP 路线。 */
  settings: { secure?: boolean; hostname?: string; port?: number | string };
  create(roomName: string, options: JoinRoomOptions): Promise<Room>;
  join(roomName: string, options: JoinRoomOptions): Promise<Room>;
  joinOrCreate(roomName: string, options: JoinRoomOptions): Promise<Room>;
  joinById(roomId: string, options: JoinRoomOptions): Promise<Room>;
  reconnect(reconnectionToken: string): Promise<Room>;
}
interface SavedRoom {
  roomId: string;
  reconnectionToken: string;
  playerId?: string;
  roomCode?: string;
  pending: TurnCommand[];
}

/**
 * Colyseus拥有瞬态重联；此包装器增加了刷新和重启恢复。Games是 defineGame 的规则类型，该规则类型为 client.moves。
 */
export class MultiplayerClient<Game = unknown> {
  /**
   * 发送游戏规则的一个动作，例如 client.moves.play ({牌})。返回 onCommandResult 报告的命令 ID。关键“ 动作” 被保留。
   */
  readonly moves: ClientMoves<Game> = new Proxy({} as ClientMoves<Game>, {
    get: (_target, name) =>
      typeof name === "string"
        ? (args?: Record<string, unknown>) => this.sendCommand("action", { ...args, action: name })
        : undefined,
  });
  private readonly client: RoomTransport;
  private readonly storage?: Storage;
  private readonly guest: GuestIdentity;
  private readonly storageKey: string;
  private room?: Room;
  private saved?: SavedRoom;
  private current?: MultiplayerSnapshot;
  /** 服务的最新快照，一个主机玩家自己的勾勾所建立。 */
  private fromService?: MultiplayerSnapshot;
  private lastEventSequence = -1;
  /** 整个快照是否在路上，所以一个滴答的改变不适合等待。 */
  private awaitingSnapshot = false;
  /** 连接是否已经报告过快照，它无法读取。 */
  private reportedUnreadable = false;
  private generation = 0;
  private busy = false;
  private disposed = false;
  private inputId = 0;
  private latestInput?: RealtimeInput;
  /** 房间的滴答，从服务；输入出不快。 */
  private roomTickMs = DEFAULT_TICK_MS;
  /** 服务滴答的下降，所以输入和所有者状态到达它之前。 */
  private readonly tickClock = new TickClock(() => this.roomTickMs);
  private readonly inputPacer = new TickPacer(this.tickClock, () => this.roomTickMs, () => {
    if (!this.latestInput) return false;
    this.flushInput();
    return true;
  });
  private pingTimer?: ReturnType<typeof setInterval>;
  /** 上次发送的页面输入，因此在下一个勾选发送前可以进行更改。 */
  private sentInput?: RealtimeInput;
  /** 早期发送左：几秒，所以一个可以改变每个帧的输入不能使消息翻倍。 */
  private earlySends = EARLY_SENDS_BURST;
  private earlySendsAt = 0;
  /** 拥有者房间：本页已发送信息，编号为 IDs。 */
  private messageCount = 0;
  /** 在当前第二位发送消息，以反对 ROOM_MESSAGES_PER_SECOND。 */
  private messagesSent = { second: 0, count: 0 };
  private displayName?: string;
  private mergeTimer?: ReturnType<typeof setTimeout>;
  private aloneSince?: number;
  private merging = false;
  private connectionStatus: MultiplayerConnectionStatus = "idle";
  /** 编译的规则，用于在玩家浏览器上运行其规则的部署。 */
  private readonly hostRules?: { adapter: GameAdapter; playerView: boolean };
  private hostLoop?: HostLoop;
  private hostingRoom = false;
  /** 与其它玩家同步运行规则，用于锁定步部署。 */
  private readonly lockstep?: { adapter: GameAdapter; runner: LockstepRunner };
  /** 这个玩家是回合的一部分，用于一个所有者部署。 */
  private readonly owner?: OwnerSession;
  /** 拥有p2p的拥有房间：连接直接到其他玩家的页面。 */
  private readonly mesh?: PeerMesh;
  /** 消息已经通过发送者和 ID 传递到 onMessage，因此从另一个路径中丢弃一份副本。 */
  private readonly delivered = new Set<string>();
  /** 这个玩家在服务勾选前自己显示的动作读取，当页面通过规则服务运行时。 */
  private readonly prediction?: OwnPrediction;
  /** 把客户的房间从页面的玩偶桥上移走。 */
  private readonly withdrawPlaytest: () => void;

  constructor(
    private readonly options: MultiplayerClientOptions,
    private readonly callbacks: MultiplayerClientCallbacks = {},
  ) {
    if (
      !isMultiplayerManifestConfig(options.manifest, {
        allowLocalhost: options.allowLocalhost,
      })
    )
      throw new OhMyGameError(
        "not_configured",
        "The multiplayer service is not configured. Supply a valid Colyseus deployment manifest.",
      );
    if (
      options.connectionTimeoutMs !== undefined &&
      (!Number.isFinite(options.connectionTimeoutMs) ||
        options.connectionTimeoutMs <= 0)
    )
      throw new OhMyGameError("invalid_option", "connectionTimeoutMs must be positive.");
    // 只有所有者房间可以直接连接页面。在其他地方，选项会被忽略，因此一个游戏的部署停止了是一个所有者，仍然通过服务连接。
    const p2p = options.manifest.adapterId === OWNER_ADAPTER_ID ? options.p2p : undefined;
    if (options.p2p && !p2p)
      console.warn("p2p is for owner deployments; this game connects through the service only.");
    if (p2p) {
      this.mesh = new PeerMesh(
        {
          signal: (to, data) => this.room?.send("p2p.signal", { to, data }),
          playerId: () => this.saved?.playerId,
          state: (from, packet) => this.owner?.direct(from, packet),
          message: (from, packet) => {
            if (isOwnerEmit(packet)) this.deliverMessage(from, packet.id, packet.message);
          },
        },
        p2p === true ? {} : p2p,
      );
    }
    if (options.manifest.adapterId === OWNER_ADAPTER_ID)
      this.owner = new OwnerSession({
        send: (type, value) => this.room?.send(type, value),
        ...(this.mesh ? { sendDirect: (packet) => this.mesh!.sendState(packet) } : {}),
        show: () => this.showOwner(),
        playerId: () => this.saved?.playerId,
        tickMs: () => this.tickMs,
        clock: this.tickClock,
      });
    const runsRules = options.manifest.adapterId === HOST_ADAPTER_ID || options.manifest.adapterId === LOCKSTEP_ADAPTER_ID;
    if (!runsRules && options.manifest.mode === "realtime" && options.manifest.adapterId !== OWNER_ADAPTER_ID && options.rules !== undefined)
      this.prediction = this.predictionFor(options.rules);
    if (runsRules) {
      if (options.rules === undefined)
        throw new OhMyGameError(
          "not_configured",
          "This game runs its rules on the players' browsers. Pass { rules } from server/rules.ts to createMultiplayerClient.",
        );
      let adapter: GameAdapter;
      try {
        adapter = compileGame(options.rules as Parameters<typeof compileGame>[0]);
      } catch (cause) {
        throw new OhMyGameError("invalid_option", `The game's rules are invalid: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
      }
      if (adapter.mode !== options.manifest.mode)
        throw new OhMyGameError("invalid_option", `The game's rules are ${adapter.mode}, but the deployment is ${options.manifest.mode}. Run multiplayer_setup again.`);
      if (options.manifest.adapterId === LOCKSTEP_ADAPTER_ID) {
        // 每页必须在勾选时将规则步入服务编号框。
        if (tickMsOf(adapter) !== options.manifest.tickMs || adapter.playerView)
          throw new OhMyGameError("invalid_option", "The game's rules changed since its multiplayer deployment was set up. Run multiplayer_setup again.");
        this.lockstep = { adapter, runner: new LockstepRunner(adapter, this.lockstepHooks()) };
      } else this.hostRules = { adapter, playerView: hasPlayerView(options.rules) };
    }
    this.client = options.transport ?? colyseusClient(options.manifest.serverUrl);
    this.storage = options.storage ?? browserStorage();
    this.guest = new GuestIdentity({
      serverUrl: options.manifest.serverUrl,
      storage: options.identityStorage,
      endpoint: this.endpoint(),
    });
    this.storageKey = `ohmygame:multiplayer:${options.manifest.serverUrl}:${options.manifest.gameId}:${options.manifest.deploymentId}`;
    try {
      const value: unknown = JSON.parse(
        this.storage?.getItem(this.storageKey) ?? "null",
      );
      if (
        isRecord(value) &&
        typeof value.roomId === "string" &&
        typeof value.reconnectionToken === "string" &&
        Array.isArray(value.pending)
      )
        this.saved = {
          roomId: value.roomId,
          reconnectionToken: value.reconnectionToken,
          playerId:
            typeof value.playerId === "string" ? value.playerId : undefined,
          roomCode:
            typeof value.roomCode === "string" ? value.roomCode : undefined,
          pending: value.pending.filter(isTurnCommand).slice(0, 32),
        };
    } catch {
      /* 破损的储蓄永远无法阻止新房间。 */
    }
    // 加入等待此玩家的代号以及服务连接，在玩家还在菜单上时，两者同时开始，所以一个加入会留下配对和房间自己的 WebSocket。
    if (!options.transport) {
      preconnect(this.endpoint());
      void this.token().catch(() => {});
    }
    // OhMyGame 的游戏测试中，智能体阅读每页房间时，没有游戏写快照。
    this.withdrawPlaytest = offerPlaytestSnapshot(() => this.playtestState());
  }
  /**
   * 房间的滴答数以毫秒计，如服务员在玩家加入时报告：实时房间的快照，以及所有者房间的玩家的状态，最多到达一次，传到一个平滑器上作为 intervalMs。
   */
  get tickMs(): number {
    return this.roomTickMs;
  }
  /**
   * 拥有p2p的拥有者房间：对方玩家本页面尝试直接接触，通过 playerId："连接"，"打开"(状态和消息也直接到那里)，或"失败"(仅通过服务；在稍后再次尝试)。空无p2p。
   */
  get peers(): Record<string, PeerStatus> {
    return this.mesh?.status() ?? {};
  }
  get status(): MultiplayerConnectionStatus {
    return this.connectionStatus;
  }
  get roomId(): string | undefined {
    return this.room?.roomId;
  }
  get playerId(): string | undefined {
    return this.saved?.playerId;
  }
  get roomCode(): string | undefined {
    return this.saved?.roomCode;
  }
  /**
   * onSnapshot 上一个报告的房间。在锁步回合中，这会在服务前运行，所以玩家自己输入的显示会同时出现，而其他玩家的部分则可能是猜测下一个框架可能正确。
   */
  get snapshot(): MultiplayerSnapshot | undefined {
    return this.current;
  }
  /**
   * 最新发送服务框的房间，没有猜测：在锁步的圆形中，它以大约一次往返的路程跟踪快照，并且从未被纠正，因此从中绘制其他玩家显示他们有点晚，但没有跳跃。
   * 有了预言的动作，这是服务的最新快照。
   * 否则就是快照。
   */
  get confirmed(): MultiplayerSnapshot | undefined {
    if (this.prediction) return this.fromService ?? this.current;
    const round = this.lockstep?.runner.current;
    const base = this.fromService;
    if (!round || !base || base.state.phase !== "playing" || this.current?.state.phase !== "playing") return this.current;
    return { ...base, state: mergeHostState(round, base.state) };
  }
  /**
   * 播放测试从这页读到什么：这个玩家是谁，连接，以及这个页面显示的房间。 confirmedSequence 是服务的最新更新本页。
   */
  private playtestState(): { multiplayer: Record<string, unknown> } {
    const shown = this.current;
    const state = shown?.state;
    return {
      multiplayer: {
        playerId: this.playerId,
        status: this.status,
        roomId: this.roomId,
        roomCode: this.roomCode,
        ...(shown && state ? {
          sequence: shown.sequence,
          confirmedSequence: this.confirmed?.sequence,
          phase: state.phase,
          ownerId: state.ownerId,
          currentPlayerId: state.currentPlayerId,
          winnerPlayerId: state.winnerPlayerId,
          ...(state.winnerPlayerIds ? { winnerPlayerIds: state.winnerPlayerIds } : {}),
          ...(state.hostPlayerId ? { hostPlayerId: state.hostPlayerId } : {}),
          players: state.players,
          ...(state.game ? { game: state.game } : {}),
        } : {}),
      },
    };
  }
  /** 此玩家的浏览器是否为房间执行游戏规则。 */
  get hosting(): boolean {
    return this.hostingRoom;
  }

  async createRoom(options: { displayName?: string } = {}): Promise<void> {
    this.displayName = options.displayName;
    await this.connect(async () =>
      this.client.create(multiplayerRoomType(this.options.manifest), {
        ...this.joinOptions(options),
        creationKey: crypto.randomUUID(),
      }),
    );
  }
  /**
   * 投放部署只：加入最完整房间，可免费坐，或每间房间满后打开新房间，在错误到达游戏前，其房间限制的服务会经过几次重试。
   */
  async quickPlay(options: { displayName?: string } = {}): Promise<void> {
    if (this.options.manifest.roomPolicy !== "drop-in")
      throw new OhMyGameError("unsupported", "Quick play needs a drop-in deployment. Create or join a room instead.");
    this.displayName = options.displayName;
    await this.connect(async () => {
      const join = this.joinOptions(options);
      for (const delay of [...(this.options.roomLimitRetryMs ?? [1000, 2000]), undefined]) {
        try {
          return await this.client.joinOrCreate(multiplayerRoomType(this.options.manifest), join);
        } catch (cause) {
          const full = isRecord(cause) && cause.code === MULTIPLAYER_ROOM_LIMIT_CODE;
          if (full && delay === undefined)
            throw new OhMyGameError("room_limit", cause instanceof Error ? cause.message : "The multiplayer service is full.", { cause });
          if (!full) throw cause;
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
      }
      throw new OhMyGameError("room_limit", "Quick play could not find a room.");
    });
  }
  async joinRoom(
    options: { displayName?: string; roomCode?: string; roomId?: string } = {},
  ): Promise<void> {
    this.displayName = options.displayName;
    await this.connect(async () => {
      const join = this.joinOptions(options);
      if (options.roomId || options.roomCode)
        return this.client.joinById(
          options.roomId ?? (await this.resolveRoom(options.roomCode!)),
          join,
        );
      // 加入绝不创建空的私人房间，也绝不绕过所有者流。
      return this.client.join(multiplayerRoomType(this.options.manifest), join);
    });
  }
  async reconnect(): Promise<boolean> {
    if (!this.saved || this.busy || this.disposed || this.room) return false;
    const saved = this.saved;
    try {
      await this.connect(async () => {
        this.setStatus("reconnecting");
        try {
          return await this.client.reconnect(saved.reconnectionToken);
        } catch {
          // 服务重新启动会使传输符无效。验证身份可以恢复一个恒定的轮次座椅；它不能创建替换匹配。
          return this.client.joinById(
            saved.roomId,
            this.joinOptions({ roomCode: saved.roomCode }),
          );
        }
      }, true);
      return true;
    } catch {
      return false;
    }
  }
  sendCommand(
    type: TurnCommand["type"],
    payload?: TurnCommand["payload"],
  ): string {
    if (
      !this.room ||
      this.status !== "connected" ||
      !this.current ||
      !this.saved
    )
      throw new OhMyGameError("not_connected", "The multiplayer room is not connected.");
    if (this.saved.pending.length >= 32)
      throw new OhMyGameError("busy", "Wait for pending commands to finish.");
    const value: TurnCommand = {
      commandId: crypto.randomUUID(),
      expectedSequence: this.current.sequence,
      type,
      ...(payload ? { payload } : {}),
    };
    this.saved.pending.push(value);
    this.persist();
    this.room.send("command", value);
    return value.commandId;
  }
  /**
   * 发送玩家在实时游戏中正在做的事情，形状为规则读取，如{x，y}为方向。
   * 安全地调用每个帧：最新输入大约每服务勾选一次，在计时前到达服务，并在游戏不停的调用时继续出局，所以一个被扣键保持新鲜。
   * 一种改变的输入，如刚按下的键，一次就出，最多几次一秒。
   * 更快的发送只会被丢弃，洪水会关闭连接。
   * 扔 invalid_option，用于输入非普通 JSON 最多为 REALTIME_INPUT_MAX_LENGTH 字符的输入，或使用保留键 inputId。
   */
  sendInput(input: ClientInput<Game>): void {
    if (!isRealtimeInput(input))
      throw new OhMyGameError(
        "invalid_option",
        "An input must be a small plain object of JSON data, without the key inputId.",
      );
    if (!this.room || this.status !== "connected") return;
    this.latestInput = input;
    // 改变输入，如按键，现在会出局，而不是在下一个勾选的发送时，只要早发津贴持续。
    if (this.inputPacer.running && !sameJson(input, this.sentInput) && this.earlySend() && this.inputPacer.hurry()) this.earlySends--;
    else this.inputPacer.wake();
  }
  /** 现在是否允许提前发送；重新填充 EARLY_SENDS_PER_SECOND，最多为 EARLY_SENDS_BURST。 */
  private earlySend(): boolean {
    const now = performance.now();
    this.earlySends = Math.min(EARLY_SENDS_BURST, this.earlySends + ((now - this.earlySendsAt) * EARLY_SENDS_PER_SECOND) / 1000);
    this.earlySendsAt = now;
    return this.earlySends >= 1;
  }
  /**
   * 发送玩家在实时游戏中一次做的东西，例如{fire： true }，形状为规则的动作函数读取。
   * 规则是用一个字来读，所以每份新闻就发一次，不是每个框。
   * 当没有房间连接时返回 false，在这种情况下，任何信息都不会发送：动作大约是此时，所以它从未排队。
   * 扔 invalid_option 用于一个非平方 JSON 最多 REALTIME_INPUT_MAX_LENGTH 字符的动作。
   * 服务报告，一个拒绝行动通过 onError。
   */
  /**
   * 拥有者房间：设置此玩家状态，是页面在玩家移动时保持更新的 JSON 数据的一个小平面对象，如 {x，y，dir}。
   * 它一次在 snapshot.state.game.players 中显示，并在一个勾选内到达其他人；只有更改的顶级键被发送，所以保留了很少在自己的键中更改的大部。
   * 扔 invalid_option 做其他任何，或者在主人部署之外。
   */
  setState(state: Record<string, unknown>): void {
    if (!this.owner) throw new OhMyGameError("invalid_option", "setState is for owner deployments.");
    try {
      this.owner.setState(state);
    } catch (cause) {
      throw new OhMyGameError("invalid_option", cause instanceof Error ? cause.message : "The state is invalid.");
    }
  }
  /**
   * 拥有者房间：更改 snapshot.state.game.shared，每个玩家共享的数据，如食物或一扇门。
   * 所有更改都适用或不适用：每个都可能要求其键子持有期望值或缺席值（expectAbsent），因此当两个玩家采取相同的做法时，只有第一个得到。
   * 当服务应用时解决 true， false 其它。
   */
  updateShared(changes: OwnerSharedChange[]): Promise<boolean> {
    if (!this.owner) throw new OhMyGameError("invalid_option", "updateShared is for owner deployments.");
    return this.owner.updateShared(changes);
  }
  /**
   * 向房间里的每一位其他玩家发送一次性信息，通过 onMessage 传递给他们：一个模具，一个快速短语或一个即时检查，在任何房间和比赛开始前。
   * 在房主房间里，它还携带着这页上只看到的东西，如碰撞。
   * 消息从未达到规则，也没有被保存：离开的玩家错过了。
   * 在规则室，最重要的是锁步室，页面在不同时刻接收，用动作，输入或动作来改变游戏，从不发信息。
   * 返回 false，当房间没有连接；扔出 rate_limited 过 ROOM_MESSAGES_PER_SECOND。
   */
  emit(message: Record<string, unknown>): boolean {
    if (!isOwnerMessage(message)) throw new OhMyGameError("invalid_option", "A message must be a small plain object of JSON data.");
    if (!this.room || this.status !== "connected") return false;
    const second = Math.floor(Date.now() / 1000);
    this.messagesSent = this.messagesSent.second === second ? { second, count: this.messagesSent.count + 1 } : { second, count: 1 };
    if (this.messagesSent.count > ROOM_MESSAGES_PER_SECOND)
      throw new OhMyGameError("rate_limited", `A player may send at most ${ROOM_MESSAGES_PER_SECOND} messages a second.`);
    const emitted: OwnerEmit = { id: `${Date.now().toString(36)}.${(this.messageCount++).toString(36)}`, message };
    this.mesh?.sendMessage(emitted);
    this.room.send("owner.emit", emitted);
    return true;
  }
  /** 拥有者房间：以这些胜者结束回合；第一页说决定。 */
  finishRound(winners: string[]): void {
    if (!this.owner) throw new OhMyGameError("invalid_option", "finishRound is for owner deployments.");
    this.room?.send("owner.finish", { winners });
  }
  /** 传一个信息一次，无论哪条路先带给它。 */
  private deliverMessage(from: string, id: string, message: Record<string, unknown>): void {
    const key = `${from} ${id}`;
    if (this.delivered.has(key)) return;
    this.delivered.add(key);
    // 副本在彼此的瞬间内到达；旧的 IDs 不需要保存。
    if (this.delivered.size > 512) this.delivered.delete(this.delivered.values().next().value!);
    this.callbacks.onMessage?.(from, message);
  }
  /** 直接连接到房间的连接玩家，并放下离开的人。 */
  private updatePeers(): void {
    if (!this.mesh) return;
    const players = this.room ? (this.fromService?.state.players ?? []) : [];
    this.mesh.update(players.filter((player) => player.connected).map((player) => player.playerId));
  }
  /** 显示主人公圆：房间的座位和相位，包含每个玩家的状态和共享数据。 */
  private showOwner(): void {
    this.updatePeers();
    const base = this.fromService;
    if (!this.owner?.active || !base || base.state.phase !== "playing") return;
    this.current = { ...base, state: { ...base.state, game: this.owner.game() } };
    this.callbacks.onSnapshot?.(this.current);
  }
  sendAction(action: ClientAction<Game>): boolean {
    if (!isRealtimeAction(action))
      throw new OhMyGameError("invalid_option", "An action must be a small plain object of JSON data.");
    if (!this.room || this.status !== "connected") return false;
    const local = this.localLoop();
    if (local) {
      try {
        if (!this.hostRules!.adapter.validateAction) throw new Error("This game takes no actions.");
        this.hostRules!.adapter.validateAction(action, local.playerId);
        local.loop.action(local.playerId, action);
      } catch (cause) {
        this.error(new OhMyGameError("request_failed", cause instanceof Error ? cause.message : "The action is invalid."));
      }
      return true;
    }
    if (this.lockstep) {
      // 每个页面的规则都读出来，他们会掉一个他们拒绝的，所以说为什么在这里。
      const { validateAction } = this.lockstep.adapter;
      try {
        if (!validateAction) throw new Error("This game takes no actions.");
        validateAction(action, this.saved?.playerId ?? "");
      } catch (cause) {
        this.error(new OhMyGameError("request_failed", cause instanceof Error ? cause.message : "The action is invalid."));
        return true;
      }
    }
    this.room.send("action", action);
    this.lockstep?.runner.action(action);
    return true;
  }
  private flushInput(): void {
    const input = this.latestInput;
    this.latestInput = undefined;
    if (!input || !this.room || this.status !== "connected") return;
    this.sentInput = input;
    const local = this.localLoop();
    if (local) {
      try {
        this.hostRules!.adapter.validateInput?.(input, local.playerId);
        local.loop.input(local.playerId, input);
      } catch (cause) {
        this.error(new OhMyGameError("request_failed", cause instanceof Error ? cause.message : "The input is invalid."));
      }
      return;
    }
    if (this.lockstep) {
      try {
        this.lockstep.adapter.validateInput?.(input, this.saved?.playerId ?? "");
      } catch (cause) {
        this.error(new OhMyGameError("request_failed", cause instanceof Error ? cause.message : "The input is invalid."));
        return;
      }
      // 对于框架，本页显示的是它，它运行在服务前。
      this.room.send("lockstep.input", this.lockstep.runner.input(this.inputId++, input));
      return;
    }
    const inputId = this.inputId++;
    this.room.send("input", { ...input, inputId });
    if (this.prediction) {
      this.prediction.sent(inputId, input);
      this.showPredicted();
    }
  }
  /**
   * 从服务运行的规则中预知此玩家：从 defineRealtimeGame 即时规则，或编译的实时适配器。规则与 playerView 不预知，因为页面没有看到他们所步过的全状态。
   */
  private predictionFor(rules: unknown): OwnPrediction | undefined {
    let adapter: GameAdapter;
    if (isRecord(rules) && typeof rules.step === "function" && rules.mode === "realtime") adapter = rules as unknown as GameAdapter;
    else {
      try {
        adapter = compileGame(rules as Parameters<typeof compileGame>[0]);
      } catch (cause) {
        throw new OhMyGameError("invalid_option", `The game's rules are invalid: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
      }
      if (adapter.mode !== "realtime")
        throw new OhMyGameError("invalid_option", "The game's rules are turn-based, but the deployment is realtime.");
    }
    if (adapter.playerView || adapter.viewFor) return undefined;
    return new OwnPrediction(adapter, { playerId: () => this.saved?.playerId, tickMs: () => this.roomTickMs });
  }
  /** 显示此玩家在室内最新座位和阶段的预言动作。 */
  private showPredicted(): void {
    const base = this.fromService;
    const state = this.prediction?.state;
    if (!base || !state || base.state.phase !== "playing") return;
    this.current = { ...base, state };
    this.callbacks.onSnapshot?.(this.current);
  }
  /** 锁步跑者对圆圈的处理方式：显示，并报告服务。 */
  private lockstepHooks() {
    return {
      show: (state: MultiplayerSnapshot["state"]) => this.showLockstep(state),
      finish: (report: unknown) => this.room?.send("lockstep.finish", report),
      checkpoint: (report: unknown) => this.room?.send("lockstep.checkpoint", report),
      // 首个连接的座位报告检查站；每个页面都能够分辨出是哪一个。
      reporter: () => {
        const first = this.fromService?.state.players.find((player) => player.connected);
        return !!first && first.playerId === this.saved?.playerId;
      },
      resync: () => this.room?.send("sync"),
      ping: (sentAt: number) => this.room?.send("ping", sentAt),
      playerId: () => this.saved?.playerId,
      every: startTicker,
    };
  }
  /** 在室内最新座位和阶段上显示锁步轮的状态。 */
  private showLockstep(state: MultiplayerSnapshot["state"]): void {
    const base = this.fromService;
    // 圆圈显示的是，一旦房间说它演奏；一页被赶上了很早的等待。
    if (!base || base.state.phase !== "playing") return;
    this.current = { ...base, state: mergeHostState(state, base.state) };
    this.callbacks.onSnapshot?.(this.current);
  }
  /**
   * 这个播放器在主持回合时为房间运行的环路：他们自己的输入和行动直接进入，因为服务只会将它们传回，在回合之间，他们去服务，这解释了它拒绝它们的原因。
   */
  private localLoop(): { loop: HostLoop; playerId: string } | undefined {
    const playerId = this.saved?.playerId;
    return this.hostingRoom && this.hostLoop?.phase === "playing" && playerId ? { loop: this.hostLoop, playerId } : undefined;
  }
  /**
   * 一次显示此玩家自身循环的一勾，因为一旦勾选完成行程，服务就会：房间的部分来自服务，游戏的规律，在这个玩家的视角中。
   */
  private showHosted(room: Room, state: MultiplayerSnapshot["state"]): void {
    const base = this.fromService;
    // 服务说到时开始一回合；在此之前游戏显示服务的房间。
    if (this.room !== room || !base || base.state.phase !== "playing" || !this.hostRules) return;
    let shown = mergeHostState(state, base.state);
    const { viewFor } = this.hostRules.adapter;
    if (this.hostRules.playerView && viewFor) {
      const view = viewFor(shown, this.saved?.playerId);
      shown = { ...shown, game: view.game ?? {} };
    }
    this.current = { ...base, state: shown };
    this.callbacks.onSnapshot?.(this.current);
  }
  /**
   * 快球只将玩家送抵后放置，因此两个玩家最终可以单独单独进入不同房间，例如，一个玩家返回一个被搁置的座位后。
   * 一个人呆着的投玩家会移动到最繁忙的房间，那里有其他人，还有一个免费的座位。
   * 检查时很紧张，因此两个孤独的玩家很少在同一时刻移动；当他们同时移动时，快游戏的室创建锁仍然能把他们聚集在一起。
   */
  private scheduleMerge(): void {
    if (this.options.manifest.roomPolicy !== "drop-in" || this.disposed) return;
    clearTimeout(this.mergeTimer);
    const interval = this.options.mergeCheckMs ?? 5000;
    this.mergeTimer = setTimeout(() => {
      void this.checkMerge().finally(() => {
        if (this.room) this.scheduleMerge();
      });
    }, interval * (0.5 + Math.random()));
  }
  private stopMerge(): void {
    clearTimeout(this.mergeTimer);
    this.mergeTimer = undefined;
    this.aloneSince = undefined;
  }
  private alone(): boolean {
    const connected = this.current?.state.players.filter((player) => player.connected) ?? [];
    return connected.length === 1 && connected[0]!.playerId === this.saved?.playerId;
  }
  private async checkMerge(): Promise<void> {
    if (this.merging || this.busy || this.disposed || !this.room || this.status !== "connected") return;
    if (!this.alone()) {
      this.aloneSince = undefined;
      return;
    }
    this.aloneSince ??= Date.now();
    if (Date.now() - this.aloneSince < (this.options.mergeCheckMs ?? 5000)) return;
    const here = this.room.roomId;
    let target: PublicMultiplayerRoom | undefined;
    try {
      target = (await this.publicRooms())
        .filter((room) => room.roomId !== here && room.clients > 0 && room.clients < room.maxClients)
        .sort((left, right) => right.clients - left.clients)[0];
    } catch {
      return; // 无法到达的房间列表会让玩家离开他们的位置。
    }
    if (!target || this.room?.roomId !== here || !this.alone()) return;
    this.merging = true;
    try {
      const displayName = this.displayName;
      await this.leaveRoom();
      try {
        await this.joinRoom({ roomId: target.roomId, displayName });
      } catch {
        // 房间被填满或关闭，快游戏找到下一个最佳的。
        await this.quickPlay({ displayName });
      }
    } catch {
      /* 连接（）已经通过 onStatus 和 onError 报告失败。 */
    } finally {
      this.merging = false;
    }
  }
  private stopInput(): void {
    this.inputPacer.stop();
    this.latestInput = undefined;
    this.sentInput = undefined;
    clearInterval(this.pingTimer);
    this.pingTimer = undefined;
    this.tickClock.reset();
  }
  /**
   * 服务勾选的会议室读取页面发送的每分一秒，服务运行的实时房间和所有者房间，时间寄给：页面测量其往返。主机的循环和锁步框保留自己的时间。
   */
  private pacesToServiceTick(): boolean {
    return this.options.manifest.mode === "realtime" && !this.lockstep && !this.hostRules;
  }
  private startPinging(): void {
    if (this.pingTimer || !this.pacesToServiceTick()) return;
    const ping = () => this.room?.send("ping", performance.now());
    ping();
    this.pingTimer = setInterval(ping, PING_INTERVAL_MS);
  }
  async publicRooms(): Promise<PublicMultiplayerRoom[]> {
    const { gameId, deploymentId } = this.options.manifest;
    const response = await this.request(
      `/v1/games/${encodeURIComponent(gameId)}/rooms?deploymentId=${encodeURIComponent(deploymentId)}`,
    );
    const value: unknown = await response.json();
    if (!Array.isArray(value)) throw new OhMyGameError("invalid_response", "Invalid public room list.");
    return value.filter(
      (room): room is PublicMultiplayerRoom =>
        isRecord(room) &&
        typeof room.roomId === "string" &&
        typeof room.clients === "number" &&
        typeof room.maxClients === "number",
    );
  }
  async leave(): Promise<void> {
    await this.leaveRoom();
    this.setStatus("closed");
  }
  /** 离开时没有报告连接关闭，以便搬到另一个房间。 */
  private async leaveRoom(): Promise<void> {
    this.stopHosting();
    this.stopInput();
    this.stopMerge();
    this.generation++;
    const room = this.room;
    this.room = undefined;
    this.saved = undefined;
    this.current = undefined;
    this.fromService = undefined;
    this.lockstep?.runner.reset();
    this.owner?.reset();
    this.mesh?.close();
    this.persist();
    room?.removeAllListeners();
    if (room) {
      room.reconnection.enabled = false;
      await room.leave(true);
    }
  }
  dispose(): void {
    this.withdrawPlaytest();
    this.stopHosting();
    this.stopInput();
    this.stopMerge();
    this.mesh?.close();
    this.disposed = true;
    this.generation++;
    const room = this.room;
    this.room = undefined;
    if (room) {
      room.removeAllListeners();
      room.reconnection.enabled = false;
      void room.leave(false);
    }
  }
  private async connect(
    open: () => Promise<Room>,
    restoring = false,
  ): Promise<void> {
    if (this.busy || this.room || this.disposed)
      throw new OhMyGameError("busy", "A room connection is already active.");
    this.busy = true;
    const generation = ++this.generation;
    this.setStatus(restoring ? "reconnecting" : "connecting");
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const opening = (async () => {
        const token = await this.token();
        if (generation !== this.generation)
          throw new OhMyGameError("cancelled", "Room connection cancelled.");
        this.client.auth.token = token;
        const room = await open();
        if (generation !== this.generation) {
          room.reconnection.enabled = false;
          await room.leave(true);
          throw new OhMyGameError("cancelled", "Room connection cancelled.");
        }
        return room;
      })();
      const room = await Promise.race([
        opening,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new OhMyGameError(
                  "timeout",
                  "The multiplayer connection timed out. Check that the Colyseus service is running and try again.",
                ),
              ),
            this.options.connectionTimeoutMs ?? 15_000,
          );
        }),
      ]);
      const old = restoring ? this.saved : undefined;
      this.saved = {
        roomId: room.roomId,
        reconnectionToken: room.reconnectionToken,
        playerId: old?.playerId,
        roomCode: old?.roomCode,
        pending: old?.pending ?? [],
      };
      this.room = room;
      this.current = undefined;
      this.fromService = undefined;
      this.lockstep?.runner.reset();
      this.owner?.reset();
      this.lastEventSequence = -1;
      this.reportedUnreadable = false;
      this.inputId = 0;
      this.prediction?.reset();
      this.bind(room);
      this.persist();
      this.setStatus("connected");
      // 服务会发送这个玩家的座位，一旦加入完成，房间就会发出。
      this.awaitingSnapshot = true;
      this.startPinging();
      this.scheduleMerge();
    } catch (cause) {
      const error = toOhMyGameError(cause, "request_failed");
      if (generation === this.generation) {
        this.generation++;
        this.error(error);
        this.setStatus("error");
      }
      throw error;
    } finally {
      clearTimeout(timer);
      this.busy = false;
    }
  }
  /** 接受或放弃运行规则的房间，当服务问。 */
  private setHosting(room: Room, value: unknown): void {
    const rules = this.hostRules;
    if (!rules || !isRecord(value)) return;
    const active = value.active === true;
    this.hostLoop?.stop();
    this.hostLoop = undefined;
    if (active && rules.adapter.mode === "realtime" && isRecord(value.state)) {
      this.hostLoop = new HostLoop(
        rules.adapter,
        tickMsOf(rules.adapter),
        rules.playerView,
        (state, views) => {
          if (this.room === room) room.send("host.state", { state, ...(views ? { views } : {}) });
        },
        (state) => this.showHosted(room, state),
      );
      this.hostLoop.start(value.state as unknown as MultiplayerSnapshot["state"]);
    }
    if (active !== this.hostingRoom) {
      this.hostingRoom = active;
      this.callbacks.onHost?.(active);
    }
  }
  private stopHosting(): void {
    this.hostLoop?.stop();
    this.hostLoop = undefined;
    if (this.hostingRoom) {
      this.hostingRoom = false;
      this.callbacks.onHost?.(false);
    }
  }
  private bindHost(room: Room): void {
    const rules = this.hostRules;
    if (!rules) return;
    room.onMessage("host", (value: unknown) => this.setHosting(room, value));
    room.onMessage("host.request", (value: unknown) => {
      if (!this.hostingRoom || !isRecord(value) || typeof value.requestId !== "string" || !isRecord(value.state)) return;
      const reply = runHostRequest(rules.adapter, value as unknown as HostRequest, rules.playerView);
      // 实时循环从规则刚刚决定的开始。
      if (reply.state) this.hostLoop?.start(reply.state);
      room.send("host.reply", reply);
    });
    room.onMessage("host.sync", (value: unknown) => {
      if (isRecord(value) && isRecord(value.state)) this.hostLoop?.sync(value.state as unknown as MultiplayerSnapshot["state"]);
    });
    room.onMessage("host.input", (value: unknown) => {
      if (!this.hostLoop || !isRecord(value) || typeof value.playerId !== "string" || !isRecord(value.input)) return;
      try {
        rules.adapter.validateInput?.(value.input, value.playerId);
        this.hostLoop.input(value.playerId, value.input);
      } catch (cause) {
        room.send("host.inputError", { playerId: value.playerId, message: cause instanceof Error ? cause.message : "The input is invalid." });
      }
    });
    room.onMessage("host.action", (value: unknown) => {
      if (!this.hostLoop || !isRecord(value) || typeof value.playerId !== "string" || !isRecord(value.action)) return;
      try {
        if (!rules.adapter.validateAction) throw new Error("This game takes no actions.");
        rules.adapter.validateAction(value.action, value.playerId);
        this.hostLoop.action(value.playerId, value.action);
      } catch (cause) {
        room.send("host.inputError", { playerId: value.playerId, message: cause instanceof Error ? cause.message : "The action is invalid." });
      }
    });
  }
  private bind(room: Room): void {
    room.reconnection.minUptime = 0;
    this.bindHost(room);
    // 每个玩家都得到自己的快照，因此规则可以保持手或角色的隐私。
    room.onMessage("snapshot", (value: unknown) => this.receiveSnapshot(value));
    room.onMessage("snapshot.delta", (value: unknown) => this.receiveDelta(value));
    room.onMessage("lockstep.sync", (value: unknown) => this.lockstep?.runner.sync(value));
    room.onMessage("lockstep.frame", (value: unknown) => this.lockstep?.runner.receive(value));
    room.onMessage("pong", (value: unknown) => {
      this.lockstep?.runner.pong(value);
      this.tickClock.pong(value);
    });
    room.onMessage("lockstep.early", (value: unknown) => this.lockstep?.runner.receiveEarly(value));
    room.onMessage("owner.sync", (value: unknown) => this.owner?.sync(value));
    room.onMessage("owner.frame", (value: unknown) => this.owner?.frame(value));
    room.onMessage("owner.shared", (value: unknown) => this.owner?.sharedUpdate(value));
    room.onMessage("owner.shared.result", (value: unknown) => this.owner?.sharedResult(value));
    room.onMessage("owner.message", (value: unknown) => {
      if (isOwnerMessageEvent(value)) this.deliverMessage(value.from, value.id, value.message);
    });
    room.onMessage("p2p.signal", (value: unknown) => {
      if (isRecord(value) && typeof value.from === "string") void this.mesh?.receive(value.from, value.data);
    });
    room.onMessage("ready", (value: unknown) => {
      if (!isRecord(value) || typeof value.playerId !== "string" || !this.saved)
        return;
      this.saved.playerId = value.playerId;
      if (
        typeof value.tickMs === "number" &&
        Number.isInteger(value.tickMs) &&
        value.tickMs >= TICK_MS_RANGE.min &&
        value.tickMs <= TICK_MS_RANGE.max
      )
        this.roomTickMs = value.tickMs;
      if (typeof value.inviteCode === "string")
        this.saved.roomCode = value.inviteCode;
      this.persist();
      this.callbacks.onReady?.(value.playerId, this.saved.roomCode);
    });
    room.onMessage("event", (value: unknown) => {
      if (
        !isMultiplayerEvent(value) ||
        value.roomId !== room.roomId ||
        value.deploymentId !== this.options.manifest.deploymentId ||
        value.sequence <= this.lastEventSequence
      )
        return;
      this.lastEventSequence = value.sequence;
      this.callbacks.onEvent?.(value);
    });
    room.onMessage("command.result", (value: unknown) => {
      if (!isTurnCommandResult(value) || !this.saved) return;
      this.saved.pending = this.saved.pending.filter(
        (command) => command.commandId !== value.commandId,
      );
      this.persist();
      this.callbacks.onCommandResult?.(value);
    });
    room.onMessage("input.error", (value: unknown) => {
      if (isRecord(value) && typeof value.message === "string")
        this.error(new OhMyGameError("request_failed", value.message));
    });
    room.onDrop(() => {
      this.stopHosting();
      this.stopInput();
      this.aloneSince = undefined;
      this.current = undefined;
      this.fromService = undefined;
      this.lockstep?.runner.reset();
      this.owner?.reset();
      this.setStatus("reconnecting");
    });
    room.onReconnect(() => {
      if (!this.saved) return;
      // SDK 在发送 onReconnect 后旋转其代号。
      queueMicrotask(() => {
        if (this.room !== room || !this.saved) return;
        this.saved.reconnectionToken = room.reconnectionToken;
        this.inputId = 0;
        this.prediction?.reset();
        this.persist();
        this.setStatus("connected");
        // 与加入后一样，服务会自行发送座位和房间。
        this.awaitingSnapshot = true;
        this.startPinging();
      });
    });
    room.onError((_code, message) =>
      this.error(
        new OhMyGameError("request_failed", message ?? "The multiplayer room reported an error."),
      ),
    );
    room.onLeave((code, reason) => {
      if (this.room !== room) return;
      this.stopHosting();
      this.stopInput();
      this.stopMerge();
      this.room = undefined;
      this.current = undefined;
      this.fromService = undefined;
      this.lockstep?.runner.reset();
      this.owner?.reset();
      this.mesh?.close();
      if (code === 1000 || code >= 4000) {
        this.saved = undefined;
        this.persist();
      }
      this.setStatus("closed");
      if (reason) this.error(new OhMyGameError("connection_closed", reason));
      else if (code === 4002)
        this.error(new OhMyGameError("connection_closed", "The multiplayer service closed the connection. Join again to keep playing."));
    });
  }
  private receiveSnapshot(value: unknown): void {
    const config = this.options.manifest;
    if (
      !isMultiplayerSnapshot(value) ||
      value.roomId !== this.room?.roomId ||
      value.gameId !== config.gameId ||
      value.deploymentId !== config.deploymentId ||
      value.mode !== config.mode
    ) {
      // 默默忽略它会让游戏连结到没有显示空间的地方，就像游戏保存的 SDK 比它的服务老一样。每一个连接报告一次。
      if (!this.reportedUnreadable) {
        this.reportedUnreadable = true;
        this.error(
          new OhMyGameError(
            "invalid_response",
            "The multiplayer service sent a room update this game cannot read. The game's OhMyGame SDK may not match its multiplayer service.",
          ),
        );
      }
      return;
    }
    if (value.sequence < (this.fromService?.sequence ?? -1)) return;
    this.awaitingSnapshot = false;
    // 服务运行的实时房间会发出其滴答上的快照。
    if (this.pacesToServiceTick() && !this.owner && value.state.phase === "playing") this.tickClock.arrived();
    this.fromService = value;
    this.updatePeers();
    const first = !this.current;
    // 当这个玩家为房间运行一圈时，他们自己的滴答比任何服务发送回的滴答要新，大约是一次往返，所以游戏会不断显示这些。这包括他们刚刚结束的一轮规则，迟到的滴答似乎不会重新打开。
    const shown = this.current?.state.phase;
    if (!first && value.state.phase === "playing" && this.hostingRoom && this.hostLoop?.phase === shown && (shown === "playing" || shown === "finished")) return;
    if (this.lockstep && value.state.phase === "playing") {
      // 房间不保持游戏，而锁步圆形的游戏：这页自己的运行有它。
      const round = this.lockstep.runner.shown;
      if (round) this.showLockstep(round);
    } else if (this.owner && value.state.phase === "playing") {
      // 也同时当一个主人公回合的演奏：玩家的状态和共享数据都是自己来的。
      this.showOwner();
    } else if (this.prediction && value.state.phase === "playing") {
      this.prediction.confirm(value);
      this.showPredicted();
    } else {
      this.current = value;
      this.callbacks.onSnapshot?.(value);
    }
    if (first)
      for (const command of this.saved?.pending ?? [])
        this.room?.send("command", command);
  }
  /**
   * 实时勾选为自前一个快照以来的变化。当它被跟踪时，应用到快照中。否则，页面会要求完整一个，一次，并会下降变化直到到达。
   */
  private receiveDelta(value: unknown): void {
    const base = this.fromService;
    if (!isSnapshotDelta(value) || value.roomId !== this.room?.roomId) return;
    if (base && value.base === base.sequence) {
      let state: MultiplayerSnapshot["state"] | undefined;
      try {
        state = applyStateChanges(base.state, value.changes);
      } catch {
        state = undefined;
      }
      if (state) {
        const { acks: _acks, ...rest } = base;
        this.receiveSnapshot({ ...rest, sequence: value.sequence, serverTime: value.serverTime, state, ...(value.acks ? { acks: value.acks } : {}) });
        return;
      }
    }
    if (value.sequence <= (base?.sequence ?? -1) || this.awaitingSnapshot) return;
    this.awaitingSnapshot = true;
    this.room.send("snapshot.request");
  }
  private joinOptions(options: {
    displayName?: string;
    roomCode?: string;
  }): JoinRoomOptions {
    const { gameId, deploymentId } = this.options.manifest;
    return { gameId, deploymentId, protocolVersion: MULTIPLAYER_PROTOCOL_VERSION, ...options };
  }
  private async token(): Promise<string> {
    const policy = this.options.manifest.authPolicy;
    const account =
      policy === "anonymous" ? undefined : await this.options.identity?.getToken();
    if (account) return account;
    if (policy === "account-required")
      throw new OhMyGameError("sign_in_required", "Sign in with your OhMyGame account before joining.");
    return this.guest.getToken();
  }
  private async resolveRoom(roomCode: string): Promise<string> {
    const response = await this.request("/v1/rooms/resolve", {
      method: "POST",
      body: JSON.stringify({
        ...this.joinOptions({}),
        roomCode: roomCode.trim(),
      }),
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.client.auth.token}`,
      },
    });
    const value: unknown = await response.json();
    if (!isRecord(value) || typeof value.roomId !== "string")
      throw new OhMyGameError("invalid_response", "Invalid room invitation.");
    return value.roomId;
  }
  private request(path: string, options?: RequestInit): Promise<Response> {
    return serviceRequest(this.endpoint(), path, options);
  }
  // HTTP 呼叫到房间连接的地方，所以它们到达相同的服务。
  private endpoint(): string {
    const { secure, hostname, port } = this.client.settings;
    return `${secure ? "https" : "http"}://${hostname}${port ? `:${port}` : ""}`;
  }
  private persist(): void {
    try {
      if (this.saved)
        this.storage?.setItem(this.storageKey, JSON.stringify(this.saved));
      else this.storage?.removeItem(this.storageKey);
    } catch {
      /* 私人浏览可以禁用存储。 */
    }
  }
  private setStatus(status: MultiplayerConnectionStatus): void {
    if (!this.disposed) {
      this.connectionStatus = status;
      this.callbacks.onStatus?.(status);
    }
  }
  private error(error: OhMyGameError): void {
    if (!this.disposed) this.callbacks.onError?.(error);
  }
}

/** 科利修斯或浏览器的错误会将其消息保存在稳定的代码下。 */
function toOhMyGameError(cause: unknown, code: OhMyGameErrorCode): OhMyGameError {
  if (isOhMyGameError(cause)) return cause;
  if (isRecord(cause) && cause.code === MULTIPLAYER_PROTOCOL_UNSUPPORTED_CODE) code = "protocol_unsupported";
  return new OhMyGameError(code, cause instanceof Error ? cause.message : String(cause), { cause });
}

/**
 * Colyseus默认发送带有证书的匹配，浏览器在单独的连接上保留有和没有证书的请求：加入后打开第二个 TLS 连接，大部分是离服务很远的第二秒。
 * 服务从不读饼干，所以在客人和数据请求已经打开的连接上，配对会没有它们。
 */
/**
 * 要求浏览器在第一次请求前打开连接服务，以获得 SDK 发送时没有证书的请求。如果很快没有使用，浏览器可能会再次关闭；然后第一个请求会打开自己的，如没有它一样。Name。
 */
function preconnect(url: string): void {
  if (typeof document === "undefined" || !document.head) return;
  const origin = new URL(url).origin;
  for (const link of document.head.querySelectorAll<HTMLLinkElement>('link[rel="preconnect"]'))
    if (link.href.replace(/\/$/, "") === origin && link.crossOrigin === "anonymous") return;
  const link = document.createElement("link");
  link.rel = "preconnect";
  link.href = origin;
  link.crossOrigin = "anonymous";
  document.head.append(link);
}
function colyseusClient(serverUrl: string): ColyseusClient {
  const client = new ColyseusClient(serverUrl);
  client.http.options.credentials = "omit";
  return client;
}
export type MultiplayerOptions = Omit<MultiplayerClientOptions, "manifest" | "identity" | "allowLocalhost">;

/**
 * 一个玩家房间连接的客户端，从init返回的游戏中获取。Game是 defineGame 的规则类型，该规则类型为 client.moves。游戏没有多人部署时，丢 not_configured。
 */
export function createMultiplayerClient<Game = unknown>(
  game: OhMyGame,
  callbacks?: MultiplayerClientCallbacks,
  options: MultiplayerOptions & { rules?: Game } = {},
): MultiplayerClient<Game> {
  if (!game.multiplayer)
    throw new OhMyGameError("not_configured", "This game has no multiplayer deployment in manifest.json.");
  return new MultiplayerClient<Game>(
    { ...options, manifest: game.multiplayer, identity: game.identity, allowLocalhost: game.allowLocalhost },
    callbacks,
  );
}
