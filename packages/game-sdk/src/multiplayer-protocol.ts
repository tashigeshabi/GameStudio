
export type MultiplayerMode = "turn-based" | "realtime";
export type MultiplayerAuthPolicy =
  "anonymous" | "guest-or-account" | "account-required";
/**
 * 邀请-或公开：主人公创建房间；在等待时列出，任何持有其 ID 或邀请代码的人加入到比赛开始前。邀请-只：从未列出，加入则采用邀请代码。滴滴只是实时：玩家加入一个房间，有自由座位，或者一个新的房间，而不创建或启动，可以加入一个正在进行中的回合。
 * 它没有房间主人，"公共"是邀请-或-公共的旧名，仍然在节省的部署中读；注册它可以进行邀请-或-公共部署。
 */
export type MultiplayerRoomPolicy =
  "invite-or-public" | "public" | "invite-only" | "drop-in";

export interface MultiplayerManifestConfig {
  enabled: true;
  mode: MultiplayerMode;
  gameId: string;
  deploymentId: string;
  /**
   * 此部署格式的版本。房间会从 MULTIPLAYER_PROTOCOL_VERSION 单独谈判协议。
   */
  protocolVersion: 1;
  serverUrl: string;
  authPolicy: MultiplayerAuthPolicy;
  roomPolicy: MultiplayerRoomPolicy;
  maxClients: number;
  reconnectSeconds: number;
  /** 规定，这次部署的登记服务，按名称。 */
  adapterId: string;
  /**
   * 锁定步和所有者部署只：服务发送帧时以毫秒计的勾选，因为它从来不加载游戏规则。
   */
  tickMs?: number;
}

/** 明确引用运行时间；作者Web Games 自行制作适配器。 */
export interface PublishedMultiplayerManifest {
  version: 1;
  runtime: "multiplayer-example";
  multiplayer: MultiplayerManifestConfig;
}
export function isPublishedMultiplayerManifest(
  value: unknown,
): value is PublishedMultiplayerManifest {
  return (
    isRecord(value) &&
    Object.keys(value).length === 3 &&
    value.version === 1 &&
    value.runtime === "multiplayer-example" &&
    isMultiplayerManifestConfig(value.multiplayer)
  );
}

const identifier = {
  type: "string",
  pattern: "^[A-Za-z0-9_-]{1,100}$",
} as const;
/** 实时规则的勾选，选择无。服务会报告每个房间在玩家加入时的自己的勾选。 */
export const DEFAULT_TICK_MS = 50;
/** 最快和最慢的勾勾实时规则可能选择，以毫秒计。 */
export const TICK_MS_RANGE = { min: 20, max: 1000 } as const;
/** 最大的实时输入，以它的 JSON 的字符表示。 */
export const REALTIME_INPUT_MAX_LENGTH = 512;

/**
 * 当服务无法打开另一个房间时会发出匹配错误；快速播放重试。Colyseus使用代码作为 HTTP 状态，所以它会停留在这个范围内。
 */
export const MULTIPLAYER_ROOM_LIMIT_CODE = 503;

/**
 * SDK 的最新房间协议，加入时以 protocolVersion 发送。游戏保留它们所建的 client.js，因此服务必须不断对已出版的游戏发送的每个版本进行发言。
 */
export const MULTIPLAYER_PROTOCOL_VERSION = 1;
/**
 * 房间协议此服务会说话。新版本将最大值提升并保持分钟，因此使用旧 SDK 构建的游戏会继续连接；分钟只会在没有发布游戏时升起。
 */
export const MULTIPLAYER_PROTOCOL_VERSIONS = { min: 1, max: MULTIPLAYER_PROTOCOL_VERSION } as const;
/**
 * 当服务不说客户端版本时发送匹配错误。Colyseus 使用代码作为 HTTP 状态：426 升级要求。
 */
export const MULTIPLAYER_PROTOCOL_UNSUPPORTED_CODE = 426;

/**
 * 一个房间对客户说话的版本：双方最新对话。
 * 客户端发送最新版本为 protocolVersion，当它仍然能说出较老的，其最老版本为 minProtocolVersion；在谈判前客户端发送的只有 protocolVersion。
 * 共享时未定义。
 * 服务报告结果为 protocolVersion 在"准备"中；在谈判前发送一个服务不发送，并会讲第1版。
 */
export function negotiateProtocolVersion(
  options: { protocolVersion?: unknown; minProtocolVersion?: unknown },
  supported: { min: number; max: number } = MULTIPLAYER_PROTOCOL_VERSIONS,
): number | undefined {
  const newest = options.protocolVersion;
  const oldest = options.minProtocolVersion ?? newest;
  if (!Number.isInteger(newest) || !Number.isInteger(oldest) || (oldest as number) > (newest as number))
    return undefined;
  const version = Math.min(newest as number, supported.max);
  return version >= Math.max(oldest as number, supported.min) ? version : undefined;
}

/** 为什么一个客户端和服务端没有共享协议版本，因为错误都显示。 */
export function describeProtocolMismatch(
  options: { protocolVersion?: unknown },
  supported: { min: number; max: number } = MULTIPLAYER_PROTOCOL_VERSIONS,
): string {
  const range = supported.min === supported.max ? `version ${supported.min}` : `versions ${supported.min} to ${supported.max}`;
  const sent = options.protocolVersion;
  if (!Number.isInteger(sent)) return `The game sent no valid multiplayer protocol version; the service speaks ${range}.`;
  return (sent as number) < supported.min
    ? `This game speaks multiplayer protocol version ${String(sent)}, which the service no longer supports (it speaks ${range}). Update the game.`
    : `This game speaks multiplayer protocol version ${String(sent)}, which the service does not support yet (it speaks ${range}). Update the service.`;
}
export const MULTIPLAYER_MIN_CLIENTS = 2;
export const MULTIPLAYER_MAX_CLIENTS = 32;

/**
 * 实时部署的 adapterId 规则每个玩家的浏览器运行相同（锁步）：每个人输入的服务编号框架并传递到上，每页都用相同的随机数字来步数相同的规则。 docs/multiplayer.md 描述了它。
 */
export const LOCKSTEP_ADAPTER_ID = "lockstep";
/**
 * 每位玩家的页面运行自己游戏部分并服务传递到（所有者）的实时部署的 adapterId：每个玩家状态，共享数据服务一次更改一个请求，以及消息。 docs/multiplayer.md 描述。
 */
export const OWNER_ADAPTER_ID = "owner";
/** 玩家状态最长的可能是在主人公室，作为 JSON。 */
export const OWNER_STATE_MAX_LENGTH = 4096;
/** 拥有者房间或任何房间的一条信息中最长的共享值可能是 JSON。 */
export const OWNER_VALUE_MAX_LENGTH = 1024;
/**
 * 最多的信息（emit）每秒一个玩家可能发送；服务会将其余的信息放下，它会远远低于每秒10条信息，然后一个回合式的房间会关闭连接，为命令留下空间。
 */
export const ROOM_MESSAGES_PER_SECOND = 5;
/** 拥有者的房间所保存的最共享的价值观。 */
export const OWNER_SHARED_MAX_KEYS = 256;
/** 共同请求可能作出的最改动。 */
export const OWNER_SHARED_MAX_CHANGES = 8;

export const MULTIPLAYER_MANIFEST_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "enabled",
    "mode",
    "gameId",
    "deploymentId",
    "protocolVersion",
    "serverUrl",
    "authPolicy",
    "roomPolicy",
    "maxClients",
    "reconnectSeconds",
    "adapterId",
  ],
  properties: {
    enabled: { const: true },
    mode: { enum: ["turn-based", "realtime"] },
    gameId: identifier,
    deploymentId: identifier,
    protocolVersion: { const: 1 },
    serverUrl: { type: "string", pattern: "^https://[^/?#@\\s]+/?$" },
    authPolicy: { enum: ["anonymous", "guest-or-account", "account-required"] },
    roomPolicy: { enum: ["invite-or-public", "public", "invite-only", "drop-in"] },
    maxClients: { type: "integer", minimum: MULTIPLAYER_MIN_CLIENTS, maximum: MULTIPLAYER_MAX_CLIENTS },
    reconnectSeconds: { type: "integer", minimum: 0, maximum: 3600 },
    adapterId: identifier,
    tickMs: { type: "integer", minimum: 20, maximum: 1000 },
  },
} as const;

/** 显示的图案所使用的关键词；浏览器 SDK 中没有图案库。 */
interface ManifestFieldRule {
  readonly const?: unknown;
  readonly enum?: readonly unknown[];
  readonly type?: "string" | "integer";
  readonly pattern?: string;
  readonly minimum?: number;
  readonly maximum?: number;
}

function matchesManifestSchema(
  schema: { readonly required: readonly string[]; readonly properties: Readonly<Record<string, ManifestFieldRule>> },
  value: unknown,
): boolean {
  if (!isRecord(value)) return false;
  if (!schema.required.every((key) => Object.hasOwn(value, key))) return false;
  return Object.entries(value).every(([key, field]) => {
    if (!Object.hasOwn(schema.properties, key)) return false;
    const rule = schema.properties[key]!;
    if ("const" in rule) return field === rule.const;
    if (rule.enum) return rule.enum.includes(field);
    if (rule.type === "string")
      return typeof field === "string" && (!rule.pattern || new RegExp(rule.pattern).test(field));
    return Number.isInteger(field) && (field as number) >= (rule.minimum ?? -Infinity) && (field as number) <= (rule.maximum ?? Infinity);
  });
}

export function isMultiplayerManifestConfig(
  value: unknown,
  options: { allowLocalhost?: boolean } = {},
): value is MultiplayerManifestConfig {
  const schema = options.allowLocalhost ? {
    ...MULTIPLAYER_MANIFEST_SCHEMA,
    properties: { ...MULTIPLAYER_MANIFEST_SCHEMA.properties, serverUrl: { type: "string" as const } },
  } : MULTIPLAYER_MANIFEST_SCHEMA;
  if (!matchesManifestSchema(schema, value)) return false;
  const config = value as MultiplayerManifestConfig;
  // 一轮进行中没有座位给出轮次的迟到者。
  if (config.roomPolicy === "drop-in" && config.mode !== "realtime") return false;
  // 只有锁步和主人部署才能指定他们的勾选，他们必须：服务没有规则。
  const ticks = config.adapterId === LOCKSTEP_ADAPTER_ID || config.adapterId === OWNER_ADAPTER_ID;
  if (ticks !== (config.tickMs !== undefined)) return false;
  if (ticks && config.mode !== "realtime") return false;
  try {
    const url = new URL((value as MultiplayerManifestConfig).serverUrl);
    return (
      (url.protocol === "https:" || (options.allowLocalhost === true && url.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) &&
      !!url.hostname &&
      !url.username &&
      !url.password &&
      url.pathname === "/" &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
}

export function multiplayerRoomType(
  config: Pick<MultiplayerManifestConfig, "gameId" | "deploymentId">,
): string {
  return `ohmygame_${config.gameId.length}_${config.gameId}_${config.deploymentId}`;
}

export function sameMultiplayerConfig(
  left: MultiplayerManifestConfig,
  right: MultiplayerManifestConfig,
): boolean {
  return (
    Object.keys(
      MULTIPLAYER_MANIFEST_SCHEMA.properties,
    ) as (keyof MultiplayerManifestConfig)[]
  ).every((key) => left[key] === right[key]);
}

export interface JoinRoomOptions {
  gameId: string;
  deploymentId: string;
  /** 客户口中最新的房间协议，请见 negotiateProtocolVersion。 */
  protocolVersion: number;
  /** 客户端仍然会说话的最老的房间协议； protocolVersion 缺席时。 */
  minProtocolVersion?: number;
  displayName?: string;
  roomCode?: string;
  creationKey?: string;
}
export type CreateRoomOptions = JoinRoomOptions;

export interface TurnCommand {
  commandId: string;
  expectedSequence: number;
  /**
   * 启动、 重新启动、 关闭和踢踢管理房间；动作会带游戏规则的移动。重新启动是所有者一旦完成另一场比赛就开始比赛。
   */
  type: "start" | "restart" | "close" | "kick" | "action";
  payload?: { playerId?: string; [key: string]: unknown };
}
/**
 * 实时游戏中玩家每帧发送的输入，例如方向 { x, y } 或 { x, y, jump: true }。具体结构由游戏规则决定，必须是纯 JSON，长度不超过 REALTIME_INPUT_MAX_LENGTH 个字符。inputId 由 SDK 添加。
 */
export type RealtimeInput = Record<string, unknown>;
/**
 * 玩家在实时游戏中做过一次的事情，例如{ fire： true }：规则以精确的勾选来读取每个动作。Plain JSON 最多为 REALTIME_INPUT_MAX_LENGTH 字符。
 */
export type RealtimeAction = Record<string, unknown>;
/** 玩家可能拥有的最多动作等待下一个勾选；更多的动作被拒绝。 */
export const REALTIME_ACTIONS_PER_TICK = 8;
export interface MultiplayerPlayer {
  playerId: string;
  displayName: string;
  connected: boolean;
  x: number;
  y: number;
}
export interface MultiplayerGameState {
  phase: "lobby" | "playing" | "finished" | "closed";
  ownerId: string;
  currentPlayerId: string;
  winnerPlayerId: string;
  /** 每名胜者，当一个团队或几个玩家一起获胜；空为平局。 */
  winnerPlayerIds?: string[];
  turnDeadline: number;
  players: MultiplayerPlayer[];
  /** 浏览器运行规则的玩家，在运行规则的部署中运行于此（adapterId "宿主"）。 */
  hostPlayerId?: string;
  /** 部署规则适配器拥有和验证的可序列数据。 */
  game?: Record<string, unknown>;
  /**
   * 锁步回合：规则的随机数所在，所以每页都画同样的数。每张画都移动它。
   */
  seed?: number;
}
/**
 * 适配器只运行在服务上；客户端提交意向，从未最终状态。
 * @experimental 服务器规则的低级形式，为操作员自己的服务。Turn-based rules should use defineGame；在实时规则有一条之前，此接口可能会改变。
 */
export interface MultiplayerGameAdapter<State, Command> {
  /** 游戏模式这些规则播放；部署必须声明相同的模式。 */
  mode: MultiplayerMode;
  /** 设置规则支持。部署的 maxClients 必须匹配，并且一个匹配开始至少有分钟连接的玩家。 */
  players: { min: number; max: number };
  initialState(): State;
  validateCommand(state: State, playerId: string, command: Command): void;
  applyCommand(state: State, playerId: string, command: Command): State;
  onDisconnect?(state: State, playerId: string): void;
  onTurnTimeout?(state: State, now: number): State;
  /**
   * 实时：将世界推进1 勾点 dt 秒。输入会保留每个席位的最新输入，并且仍然是新鲜的；停止发送的玩家会退出。
   */
  step?(
    state: State,
    inputs: ReadonlyMap<string, { input: RealtimeInput; at: number }>,
    now: number,
    dt: number,
    actions: readonly { playerId: string; action: RealtimeAction }[],
  ): State;
  /** 仅实时：勾选以毫秒计，20 到 1000。默认为 50。 */
  tickMs?: number;
  /**
   * 以 MATCH_BOARD_PREFIX 命名的领队板，上面有一个保存游戏数据记录每场完成的比赛：每个胜者数上升一个。只有规则服务本身运行它，因为其结果不能伪造。
   */
  matchBoard?: string;
  /**
   * 房间要求玩家浏览器运行规则，至于 adapterId "宿主"：适配器只保留房间自己的命令，由服务设定，而不是规则设定。
   */
  hosted?: boolean;
  /**
   * 玩家浏览器输入的室数框，所有游戏都运行规则（adapterId "锁步"）：适配器只保留房间自己的命令，由服务设定，而不是规则设定。
   */
  lockstep?: boolean;
  /**
   * 每个玩家的页面运行自己的游戏部分，房间会传递给它（adapterId "所有者"）：适配器只保留房间自己的命令。Set by the service。
   */
  owner?: boolean;
  /** 规则显示每个玩家只显示状态的一部分，通过 playerView。 */
  playerView?: boolean;
  /** 实时：当输入没有读取的形状时丢出规则。没有它，任何输入都会通过。 */
  validateInput?(input: RealtimeInput, playerId: string): void;
  /**
   * 实时：当动作没有形状时，规则会被读取。没有它，规则就不会被操作，而房间会拒绝。每个被接受的动作都会被踩到一次，顺序是房间接收的。
   */
  validateAction?(action: RealtimeAction, playerId: string): void;
  /**
   * 玩家可能看到的状态，比如自己的手，而不是其他人'。 playerId 是 undefined，因为连接没有座位，没有它，每个玩家都会看到整个状态。
   */
  viewFor?(state: State, playerId: string | undefined): State;
  /** 设置新座位，包括一个正在中中的空投轮。否则，房间线会增加座位。 */
  onPlayerJoin?(state: State, playerId: string, now: number): State;
  /**
   * 启动时设置一回合：主人公开始或重启比赛，或一个空投房间开始或重启一回合。完成时是刚刚结束的回合状态，当有回合时，规则可以将比分结转到此。
   */
  onRoundStart?(state: State, now: number, finished?: State): State;
  /** 一个座位被放弃，在房间从玩家中移除后：一个投玩家离开，或者一个大厅座位空空。 */
  onPlayerLeave?(state: State, playerId: string, now: number): State;
}
export type MultiplayerEventType =
  | "room.ready"
  | "member.joined"
  | "member.left"
  | "state.updated"
  | "turn.changed"
  | "room.finished"
  | "room.closed"
  | "protocol.error";
export type MultiplayerErrorCode =
  | "invalid_command"
  | "not_your_turn"
  | "sequence_conflict"
  | "room_full"
  | "deployment_mismatch"
  | "protocol_mismatch"
  | "not_authorized"
  | "room_closed"
  | "rate_limited";
export interface MultiplayerEvent<T = unknown> {
  type: MultiplayerEventType;
  roomId: string;
  deploymentId: string;
  sequence: number;
  serverTime: string;
  payload: T;
}
export interface TurnCommandResult {
  commandId: string;
  accepted: boolean;
  sequence: number;
  error?: { code: MultiplayerErrorCode; message: string };
}
export interface MultiplayerSnapshot {
  roomId: string;
  gameId: string;
  deploymentId: string;
  mode: MultiplayerMode;
  sequence: number;
  state: MultiplayerGameState;
  serverTime: string;
  /**
   * 实时服务运行的房间，在它的勾选上：对于 state.players 中的每个座位，最新输入的 inputId 读取的勾选，或-1。预测自己的玩家在此之后重播其输入的页面。
   */
  acks?: number[];
}
export interface PublicMultiplayerRoom {
  roomId: string;
  clients: number;
  maxClients: number;
}

export function isTurnCommand(value: unknown): value is TurnCommand {
  if (!isRecord(value)) return false;
  if (
    Object.keys(value).some(
      (key) =>
        !["commandId", "expectedSequence", "type", "payload"].includes(key),
    )
  )
    return false;
  if (
    typeof value.commandId !== "string" ||
    !/^[A-Za-z0-9_-]{1,100}$/.test(value.commandId) ||
    !isSequence(value.expectedSequence)
  )
    return false;
  if (!["start", "restart", "close", "kick", "action"].includes(String(value.type)))
    return false;
  if (value.type === "action") return isRecord(value.payload);
  if (value.type === "kick")
    return (
      isRecord(value.payload) &&
      Object.keys(value.payload).length === 1 &&
      typeof value.payload.playerId === "string" &&
      value.payload.playerId.length <= 100
    );
  return value.payload === undefined;
}
/** 平面 JSON 数据：没有函数，二进制数据，非无限数字或深筑巢。 */
function isPlainJson(value: unknown, depth = 0): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (depth >= 4) return false;
  if (Array.isArray(value)) return value.every((item) => isPlainJson(item, depth + 1));
  if (!isRecord(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return (prototype === Object.prototype || prototype === null) &&
    Object.values(value).every((item) => isPlainJson(item, depth + 1));
}
/** 游戏在 SDK 数字之前，通过 sendInput 输入。 */
export function isRealtimeInput(value: unknown): value is RealtimeInput {
  return (
    isRecord(value) &&
    !Object.hasOwn(value, "inputId") &&
    isPlainJson(value) &&
    JSON.stringify(value).length <= REALTIME_INPUT_MAX_LENGTH
  );
}
/** 一条在前往服务时输入的信息：游戏中输入 SDK 的 inputId 增加。 */
/** 游戏传递到 sendAction 时的动作，以及游戏前往服务时的动作。 */
export function isRealtimeAction(value: unknown): value is RealtimeAction {
  return isRecord(value) && isPlainJson(value) && JSON.stringify(value).length <= REALTIME_INPUT_MAX_LENGTH;
}
export function isRealtimeInputMessage(value: unknown): value is RealtimeInput & { inputId: number } {
  if (!isRecord(value) || !isSequence(value.inputId)) return false;
  const { inputId: _inputId, ...input } = value;
  return isRealtimeInput(input);
}
export function isMultiplayerEvent(value: unknown): value is MultiplayerEvent {
  return (
    isRecord(value) &&
    [
      "room.ready",
      "member.joined",
      "member.left",
      "state.updated",
      "turn.changed",
      "room.finished",
      "room.closed",
      "protocol.error",
    ].includes(String(value.type)) &&
    typeof value.roomId === "string" &&
    typeof value.deploymentId === "string" &&
    isSequence(value.sequence) &&
    isServerTime(value.serverTime) &&
    "payload" in value
  );
}
export function isTurnCommandResult(
  value: unknown,
): value is TurnCommandResult {
  return (
    isRecord(value) &&
    typeof value.commandId === "string" &&
    typeof value.accepted === "boolean" &&
    isSequence(value.sequence) &&
    (value.accepted
      ? value.error === undefined
      : isRecord(value.error) &&
        [
          "invalid_command",
          "not_your_turn",
          "sequence_conflict",
          "room_full",
          "deployment_mismatch",
          "protocol_mismatch",
          "not_authorized",
          "room_closed",
          "rate_limited",
        ].includes(String(value.error.code)) &&
        typeof value.error.message === "string")
  );
}
export function isMultiplayerSnapshot(
  value: unknown,
): value is MultiplayerSnapshot {
  if (
    !isRecord(value) ||
    typeof value.roomId !== "string" ||
    typeof value.gameId !== "string" ||
    typeof value.deploymentId !== "string" ||
    !["turn-based", "realtime"].includes(String(value.mode)) ||
    !isSequence(value.sequence) ||
    !isServerTime(value.serverTime) ||
    !isRecord(value.state) ||
    (value.acks !== undefined && !isAcks(value.acks))
  )
    return false;
  const state = value.state;
  return (
    ["lobby", "playing", "finished", "closed"].includes(String(state.phase)) &&
    typeof state.ownerId === "string" &&
    typeof state.currentPlayerId === "string" &&
    typeof state.winnerPlayerId === "string" &&
    typeof state.turnDeadline === "number" &&
    Number.isFinite(state.turnDeadline) &&
    (state.game === undefined || isRecord(state.game)) &&
    Array.isArray(state.players) &&
    state.players.length <= 32 &&
    state.players.every(
      (player) =>
        isRecord(player) &&
        typeof player.playerId === "string" &&
        typeof player.displayName === "string" &&
        typeof player.connected === "boolean" &&
        typeof player.x === "number" &&
        Number.isFinite(player.x) &&
        typeof player.y === "number" &&
        Number.isFinite(player.y),
    )
  );
}
export function normalizeDisplayName(value: unknown): string {
  if (typeof value !== "string") return "Guest";
  return (
    value
      .replace(/[\u0000-\u001f\u007f]/g, "")
      .trim()
      .replace(/\s+/g, " ")
      .slice(0, 40) || "Guest"
  );
}
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
export function isSequence(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
function isServerTime(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

/** 每个页面在锁步圆的同一框中适用的座位变化。 */
export type LockstepEvent =
  | { type: "join"; player: MultiplayerPlayer }
  | { type: "leave"; playerId: string }
  | { type: "connected"; playerId: string; connected: boolean };
/** 锁步轮的一勾：每页都适用什么，以便步规则。 */
export interface LockstepFrame {
  round: number;
  /** 第一轮1分，然后每分1分。 */
  frame: number;
  /** 每个玩家输入规则读取此勾选。 */
  inputs: Record<string, RealtimeInput>;
  /** 服务接收顺序为行动。 */
  actions?: { playerId: string; action: RealtimeAction }[];
  /** 自上一个框架以来变化的座位，在勾选之前应用。 */
  events?: LockstepEvent[];
  /** 每个玩家输入的 inputId 首先在这个框中计数。 */
  acks?: Record<string, number>;
}
/**
 * 锁定步骤回合的输入，对于框，页面显示它。服务在该框架中应用，或者在下一张到时太晚，因此，运行在服务前的页面可以立即显示自己的输入。
 */
export interface LockstepInput {
  inputId: number;
  frame: number;
  input: RealtimeInput;
}
/**
 * 另一玩家的输入，在到达服务后立即传递，在它算入的框架之前：帧是服务会算入的地方。Pages guess with it。
 */
export interface LockstepEarlyInput {
  round: number;
  playerId: string;
  inputId: number;
  frame: number;
  input: RealtimeInput;
}
export function isLockstepEarlyInput(value: unknown): value is LockstepEarlyInput {
  return isRecord(value) && isSequence(value.round) && typeof value.playerId === "string" && isSequence(value.inputId) &&
    isSequence(value.frame) && isRealtimeInput(value.input);
}
export function isLockstepInput(value: unknown): value is LockstepInput {
  return isRecord(value) && Object.keys(value).length === 3 && isSequence(value.inputId) && isSequence(value.frame) && isRealtimeInput(value.input);
}
/**
 * 页面需要从现在的位置运行一个锁步回合：当一个回合开始时发送给每个人，并在一个回合期间到达或重新连接的玩家。
 */
export interface LockstepSync {
  round: number;
  tickMs: number;
  /** 开始的回合：室州有种子，钟，最后一轮的比赛。 */
  start: { state: MultiplayerGameState; startedAt: number; previous?: Record<string, unknown> };
  /** 后面的回合状态，一个页面报告的，从开始开始，而不是开始。 */
  checkpoint?: { frame: number; state: MultiplayerGameState };
  /** 检查点后或启动后的每一帧。 */
  frames: LockstepFrame[];
}
/** 页面中一个框后锁步轮的状态：一个检查点，或圆末。 */
export interface LockstepReport {
  round: number;
  frame: number;
  state: MultiplayerGameState;
}
export function isLockstepFrame(value: unknown): value is LockstepFrame {
  return isRecord(value) && isSequence(value.round) && isSequence(value.frame) && isRecord(value.inputs) &&
    (value.actions === undefined || Array.isArray(value.actions)) && (value.events === undefined || Array.isArray(value.events)) &&
    (value.acks === undefined || isRecord(value.acks));
}
export function isLockstepSync(value: unknown): value is LockstepSync {
  return isRecord(value) && isSequence(value.round) && isSequence(value.tickMs) && isRecord(value.start) &&
    isRecord(value.start.state) && typeof value.start.startedAt === "number" && Array.isArray(value.frames) &&
    value.frames.every(isLockstepFrame) && (value.checkpoint === undefined || (isRecord(value.checkpoint) && isSequence(value.checkpoint.frame) && isRecord(value.checkpoint.state)));
}
export function isLockstepReport(value: unknown): value is LockstepReport {
  return isRecord(value) && isSequence(value.round) && isSequence(value.frame) && isRecord(value.state);
}

/** 更改为所有者室中玩家的状态：顶级键设置和键被移除。 */
export interface OwnerPatch {
  set?: Record<string, unknown>;
  delete?: string[];
  /**
   * 状态的版本在其页面上，它计算每个 setState。使玩家状态从该玩家页面保持直线的页面中以哪个版本是新版本为准。
   */
  seq?: number;
}
/** 一滴一滴的主人房：每名玩家的状态自上个游戏后变化，谁离开。 */
export interface OwnerFrame {
  round: number;
  players?: Record<string, OwnerPatch>;
  left?: string[];
}
/** 现今的主人是一个开始或到达的页面。 */
export interface OwnerSync {
  round: number;
  players: Record<string, Record<string, unknown>>;
  shared: Record<string, unknown>;
  /** 每个玩家最新的状态版本服务有。 */
  seqs?: Record<string, number>;
}
/**
 * 页面的一次性消息（owner.emit），页面上有一个 ID 独有的，所以从它直接到达的副本会被丢弃。每一种房间都会传递消息；名称会保留所有者前缀，仅当所有者房间有时，所出版的游戏仍然读取它们。
 */
export interface OwnerEmit {
  id: string;
  message: Record<string, unknown>;
}
/** 服务通过一个 owner.emit 在（owner.message）上。 */
export interface OwnerMessageEvent extends OwnerEmit {
  from: string;
}
/** JSON 1 p2p.signal 中大多数字符可能携带：与候选人一起进行会话描述。 */
export const P2P_SIGNAL_MAX_LENGTH = 8192;
/**
 * 连接设置在一个所有者房间的两个玩家的页面，服务通过未读（p2p.signal）：页面发送{到，数据}，另一个获取{从，数据}。
 */
export interface P2PSignal {
  to: string;
  data: Record<string, unknown>;
}
/**
 * 更改为所有者室共享数据：值集键，没有值删除它。它只在键控当前预期（深 JSON 平等） 时适用，或与 expectAbsent 缺席，因此两个玩家不能同时取同一东西。
 */
export interface OwnerSharedChange {
  key: string;
  value?: unknown;
  expect?: unknown;
  expectAbsent?: boolean;
}
/** 共享会同时改变服务，并且是其请求。 */
export interface OwnerSharedUpdate {
  round: number;
  by: string;
  changes: { key: string; value?: unknown }[];
}

const isValue = (value: unknown, max = OWNER_VALUE_MAX_LENGTH) => isPlainJson(value) && JSON.stringify(value).length <= max;
export function isOwnerState(value: unknown): value is Record<string, unknown> {
  return isRecord(value) && isValue(value, OWNER_STATE_MAX_LENGTH);
}
export function isOwnerPatch(value: unknown): value is OwnerPatch {
  return isRecord(value) && Object.keys(value).every((key) => key === "set" || key === "delete" || key === "seq") &&
    (value.seq === undefined || isSequence(value.seq)) &&
    (value.set === undefined || isOwnerState(value.set)) &&
    (value.delete === undefined || (Array.isArray(value.delete) && value.delete.length <= 64 && value.delete.every((key) => typeof key === "string")));
}
export function isOwnerSharedChange(value: unknown): value is OwnerSharedChange {
  return isRecord(value) && typeof value.key === "string" && value.key.length >= 1 && value.key.length <= 100 &&
    Object.keys(value).every((key) => ["key", "value", "expect", "expectAbsent"].includes(key)) &&
    (value.value === undefined || isValue(value.value)) && (value.expect === undefined || isValue(value.expect)) &&
    (value.expectAbsent === undefined || value.expectAbsent === true);
}
export function isOwnerMessage(value: unknown): value is Record<string, unknown> {
  return isRecord(value) && isValue(value);
}
const isMessageId = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_.:-]{1,40}$/.test(value);
export function isOwnerEmit(value: unknown): value is OwnerEmit {
  return isRecord(value) && Object.keys(value).length === 2 && isMessageId(value.id) && isOwnerMessage(value.message);
}
export function isOwnerMessageEvent(value: unknown): value is OwnerMessageEvent {
  return isRecord(value) && typeof value.from === "string" && isMessageId(value.id) && isOwnerMessage(value.message);
}
export function isP2PSignal(value: unknown): value is P2PSignal {
  return isRecord(value) && typeof value.to === "string" && value.to.length <= 100 && isRecord(value.data) &&
    isPlainJson(value.data) && JSON.stringify(value.data).length <= P2P_SIGNAL_MAX_LENGTH;
}
export function isOwnerFrame(value: unknown): value is OwnerFrame {
  return isRecord(value) && isSequence(value.round) && (value.players === undefined || isRecord(value.players)) &&
    (value.left === undefined || Array.isArray(value.left));
}
export function isOwnerSync(value: unknown): value is OwnerSync {
  return isRecord(value) && isSequence(value.round) && isRecord(value.players) && isRecord(value.shared);
}
export function isOwnerSharedUpdate(value: unknown): value is OwnerSharedUpdate {
  return isRecord(value) && isSequence(value.round) && typeof value.by === "string" && Array.isArray(value.changes);
}
/**
 * 平面 JSON 平等，正如 JSON.stringify 会看到它（键持有 undefined 的数作为缺位），没有构建任意字符串：服务将共享值与变化预期值进行比较，实时房间的全状态与每勾选最后一个值比较。
 */
export function sameJson(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    for (let index = 0; index < left.length; index++) if (!sameJson(left[index], right[index])) return false;
    return true;
  }
  if (!isRecord(left) || !isRecord(right)) return false;
  let keys = 0;
  for (const key in left) {
    if (left[key] === undefined) continue;
    keys++;
    if (!Object.hasOwn(right, key) || !sameJson(left[key], right[key])) return false;
  }
  for (const key in right) if (right[key] !== undefined) keys--;
  return keys === 0;
}

/** 适用更改的地方：房间的键和数组索引下调。 */
export type StatePath = (string | number)[];
/** [path, value] 设置指定路径的值，单独传入 [path] 表示删除该值。空路径表示替换整个状态。 */
export type StateChange = [path: StatePath] | [path: StatePath, value: unknown];

/**
 * 实时勾选的快照是自前作（`base`） 以来的变化，每张连接共享房间的视图。页面应用到它持有的快照，其序列是 `base`，当它持有另一个时，则请求一个完整的快照（`snapshot.request`）。
 */
export interface SnapshotDelta {
  roomId: string;
  sequence: number;
  base: number;
  serverTime: string;
  changes: StateChange[];
  /** 作为 MultiplayerSnapshot.acks，对于此勾选。 */
  acks?: number[];
}

function isAcks(value: unknown): value is number[] {
  return Array.isArray(value) && value.every((ack) => Number.isInteger(ack) && ack >= -1);
}

export function isSnapshotDelta(value: unknown): value is SnapshotDelta {
  return (
    isRecord(value) &&
    typeof value.roomId === "string" &&
    isSequence(value.sequence) &&
    isSequence(value.base) &&
    isServerTime(value.serverTime) &&
    (value.acks === undefined || isAcks(value.acks)) &&
    Array.isArray(value.changes) &&
    value.changes.every(
      (change) =>
        Array.isArray(change) &&
        (change.length === 1 || change.length === 2) &&
        Array.isArray(change[0]) &&
        change[0].every((key: unknown) => typeof key === "string" || (typeof key === "number" && Number.isInteger(key) && key >= 0)),
    )
  );
}

/**
 * 将一个 JSON 状态变为另一个状态的改变，正如 JSON 所看到的。
 * 记录按键和同长数组指数，如房间座位，按指数比较。
 * 一个长度变化的阵列是发送整块的，一个其物品变化会比它更长的阵列，例如蛇的身体移动一个细胞。
 */
export function stateChanges(before: unknown, after: unknown): StateChange[] {
  const changes: StateChange[] = [];
  collectChanges(before, after, [], changes);
  return changes;
}

/** `path` 是一叠，将键推到并弹出；更改复制它。 */
function collectChanges(before: unknown, after: unknown, path: StatePath, changes: StateChange[]): void {
  if (before === after) return;
  if (isRecord(before) && isRecord(after)) {
    for (const key in after) {
      const value = after[key];
      if (value === undefined) continue;
      path.push(key);
      if (before[key] === undefined || !Object.hasOwn(before, key)) changes.push([[...path], value]);
      else collectChanges(before[key], value, path, changes);
      path.pop();
    }
    for (const key in before)
      if (before[key] !== undefined && (after[key] === undefined || !Object.hasOwn(after, key))) changes.push([[...path, key]]);
    return;
  }
  if (Array.isArray(before) && Array.isArray(after) && before.length === after.length) {
    const items: StateChange[] = [];
    for (let index = 0; index < after.length; index++) {
      path.push(index);
      collectChanges(before[index], after[index], path, items);
      path.pop();
    }
    // 哪个更小：项目的变化，或者数组整体。
    if (items.length > 1 && JSON.stringify(after).length < JSON.stringify(items).length) changes.push([[...path], after]);
    else for (const item of items) changes.push(item);
    return;
  }
  if (!sameJson(before, after)) changes.push([[...path], after]);
}

/**
 * 应用的更改状态。只有沿已更改路径的对象会被复制；其余部分与 `state` 共享，保留原样。
 */
export function applyStateChanges<T>(state: T, changes: readonly StateChange[]): T {
  const copied = new WeakSet<object>();
  let root: unknown = state;
  for (const change of changes) {
    const [path] = change;
    if (path.length === 0) {
      root = change.length === 2 ? change[1] : undefined;
      continue;
    }
    root = changeAt(root, path, 0, change, copied);
  }
  return root as T;
}

function changeAt(node: unknown, path: StatePath, depth: number, change: StateChange, copied: WeakSet<object>): unknown {
  const key = path[depth]!;
  const container: Record<string | number, unknown> | unknown[] =
    Array.isArray(node) ? (copied.has(node) ? node : [...node])
    : isRecord(node) ? (copied.has(node) ? node : { ...node })
    : typeof key === "number" ? [] : {};
  copied.add(container);
  const last = depth === path.length - 1;
  const value = last ? change[1] : changeAt((container as Record<string, unknown>)[key], path, depth + 1, change, copied);
  if (last && change.length === 1) {
    if (Array.isArray(container) && typeof key === "number") container.splice(key, 1);
    else delete (container as Record<string, unknown>)[key];
  } else if (key === "__proto__") Object.defineProperty(container, key, { value, writable: true, enumerable: true, configurable: true });
  else (container as Record<string | number, unknown>)[key] = value;
  return container;
}
