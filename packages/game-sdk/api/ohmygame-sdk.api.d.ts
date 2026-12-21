// client.d.ts
export * from "./index.js";
export * from "./multiplayer-protocol.js";

// multiplayer.d.ts
export * from "./multiplayer-client.js";

// index.d.ts
import { type GameAuth } from "./account.js";
import { type IdentityProvider } from "./identity.js";
import { type GameLeaderboard, type GameStorage } from "./cloud.js";
import { type CloudConfig } from "./cloud-protocol.js";
import { type MultiplayerManifestConfig } from "./multiplayer-protocol.js";
export { isOhMyGameError, OhMyGameError, type OhMyGameErrorCode } from "./errors.js";
export type { GameAuth } from "./account.js";
export type { GameLeaderboard, GameStorage } from "./cloud.js";
export { isCloudConfig, LEADERBOARD_PAGE_MAX, SAVE_MAX_BYTES, SAVE_MAX_KEYS, SCORE_SUBMITS_PER_MINUTE, type CloudConfig, type LeaderboardEntry, type LeaderboardOrder, type PlayerScore, type ScoreResult, } from "./cloud-protocol.js";
export { gameTokenAudience, isGameAccountConfig, type GameAccountConfig, type OhMyGamePlayer, } from "./account-protocol.js";
export { GuestIdentity, type GuestIdentityOptions, type IdentityProvider } from "./identity.js";
export { defineGame, defineRealtimeGame, type ClientAction, type ClientInput, type ClientMoves, type PlayerAction, type RealtimeGameContext, type RealtimeGameDefinition, type GameContext, type GameDefinition, type GameResult, type MoveContext, type MoveDefinition, type MoveFunction, type MoveOptions, } from "./define-game.js";
export interface InitOptions {
    /**
     * 游戏的明细表，或加载何处。默认在页面旁边的 manifest.json， OhMyGame 写和发布检查。
     */
    manifest?: {
        multiplayer?: unknown;
        account?: unknown;
        cloud?: unknown;
    } | string | URL;
    /**
     * 玩家是哪个游戏服务，代替 game.auth 中的 OhMyGame 账户。没有这两个，允许客人使用的部署。
     */
    identity?: IdentityProvider;
    /** 仅用于回转开发，从未用于发布部署。 */
    allowLocalhost?: boolean;
}
/**
 * 游戏的配置，每个 SDK 特性都从此开始，对于房间，从 @ohmygame/game-sdk/multiplayer 传到 createMultiplayerClient。
 */
export interface OhMyGame {
    /** 游戏的多人部署，或单人游戏的 undefined。 */
    readonly multiplayer?: MultiplayerManifestConfig;
    /** 玩家的 OhMyGame 账户，签名在发布给 OhMyGame 的游戏中可以使用。 */
    readonly auth: GameAuth;
    /** 玩家的保存：在这个浏览器中，在游戏有游戏时，在游戏服务上。 */
    readonly storage: GameStorage;
    /** 游戏服务中的领队板； leaderboard.available 是 false，没有一面。 */
    readonly leaderboard: GameLeaderboard;
    /** 保存和领导板的游戏服务，来自 manifest.json 的"云"。 */
    readonly cloud?: CloudConfig;
}
/** 读取游戏的配置一次；每个 SDK 特性都从它返回的内容开始。 */
export declare function init(options?: InitOptions): Promise<OhMyGame>;

// errors.d.ts
/**
 * 游戏可以分支的稳定原因。消息是给人，可能会改变；代码只获得新成员。
 */
export type OhMyGameErrorCode = 
/** 游戏没有为这个功能部署，或者其外观无效。 */
"not_configured"
/** 传递给 SDK 的选项超出其允许的范围。 */
 | "invalid_option"
/** 部署需要 OhMyGame 账户，没有玩家签名。 */
 | "sign_in_required"
/** 电话需要一个连接的房间。 */
 | "not_connected"
/** 连接已经打开或打开了此客户端。 */
 | "busy"
/** 电话不适用于这一部署的房间政策。 */
 | "unsupported"
/** 服务没有及时答复。 */
 | "timeout"
/** 服务已达房间限制；稍后再试。 */
 | "room_limit"
/** 服务拒绝了一项请求，例如一份过期的邀请。 */
 | "request_failed"
/** 无法到达服务，如玩家离线时。 */
 | "offline"
/** 玩家保留了服务允许的多少，如他们的保存数量或保存的大小。 */
 | "quota_exceeded"
/** 玩家发出太多的请求，如分数；一分钟后重试。 */
 | "rate_limited"
/** 数据自读后有所变化，或者在另一顺序中排行榜。 */
 | "conflict"
/**
 * 游戏和多人服务共享没有协议版本：消息说要更新的是哪一边。
 */
 | "protocol_unsupported"
/** 服务以 SDK 不明白的东西回答。 */
 | "invalid_response"
/** 房间关闭或服务结束连接。 */
 | "connection_closed"
/** 换了这个电话，不然客户就被处理掉。 */
 | "cancelled";
export declare class OhMyGameError extends Error {
    readonly code: OhMyGameErrorCode;
    readonly name = "OhMyGameError";
    constructor(code: OhMyGameErrorCode, message: string, options?: {
        cause?: unknown;
    });
}
export declare function isOhMyGameError(value: unknown, code?: OhMyGameErrorCode): value is OhMyGameError;

// identity.d.ts
/**
 * 玩家是谁，作为游戏服务的无记名符号，当没有玩家时，例如签入前，提供商返回 undefined。
 */
export interface IdentityProvider {
    getToken(): Promise<string | undefined>;
}
export interface GuestIdentityOptions {
    serverUrl: string;
    /** 默认为 localStorage，因此一个浏览器在标签和访问之间会保留一个客人。 */
    storage?: Storage;
}
/**
 * 游戏服务发行的嘉宾：没有账号，在浏览器存储中保存到到期为止。 SDK 在部署允许嘉宾时会回到它。
 */
export declare class GuestIdentity implements IdentityProvider {
    private readonly options;
    private readonly storage?;
    private readonly key;
    private issuing?;
    constructor(options: GuestIdentityOptions);
    getToken(): Promise<string>;
    private issue;
}

// account.d.ts
import { type OhMyGamePlayer } from "./account-protocol.js";
import type { IdentityProvider } from "./identity.js";
/** 本游戏中玩家的 OhMyGame 账户： game.auth 来自init。 */
export interface GameAuth extends IdentityProvider {
    /** 玩家是否可以在： true 中签名，发布到 OhMyGame 的游戏中， false 在当地架构中。 */
    readonly available: boolean;
    /** 签入的玩家，或作为嘉宾玩时的 undefined。 */
    readonly player: OhMyGamePlayer | undefined;
    /**
     * 将玩家签入并与其解决。
     * 在已有玩家的 OhMyGame 页内，此功能不需要窗口。
     * 否则它会在弹出中打开 OhMyGame 的登录；弹出被封堵的地方，如在许多电话上，页面会去登录并返回，init()完成签名。
     * 将不支持的投放到本地建筑中，当玩家关闭窗口时取消。
     */
    signIn(): Promise<OhMyGamePlayer>;
    /** 游戏服务的一个当前游戏代号，在即将到期时续订； undefined 给客人。 */
    getToken(): Promise<string | undefined>;
    /**
     * 将玩家从游戏中签出在这个浏览器中，在每一个标签中，他们都会再次作为客人玩。嵌入的 OhMyGame 页面不再将游戏交给它的玩家，直到玩家再次签名。它不会把它们签出 OhMyGame。
     */
    signOut(): Promise<void>;
    /**
     * 玩家登录、退出、改名、会话过期或在其他标签页改变登录状态时，调用 listener 并传入当前玩家。返回可取消监听的函数。
     */
    onAuthChange(listener: (player: OhMyGamePlayer | undefined) => void): () => void;
}

// account-protocol.d.ts
/** 已出版的游戏在游戏中标注玩家，由 OhMyGame 出版公司写到 manifest.json 作为"账号"。 */
export interface GameAccountConfig {
    /** OhMyGame 账户服务，如 https://api.ohmygame.ai. */
    issuer: string;
    /**
     * 可能嵌入游戏并交给签名玩家的页面，如 OhMyGame 的游戏页面。默认为发行者的源头。
     */
    hostOrigins?: string[];
}
/** 玩家一个游戏代号： OhMyGame 账户 ID 和要显示的名称。 */
export interface OhMyGamePlayer {
    id: string;
    name: string;
}
/** 游戏代号的观众：它签下玩家的游戏之一。 */
export declare function gameTokenAudience(gameId: string): string;
export declare function isGameAccountConfig(value: unknown, options?: {
    allowLocalhost?: boolean;
}): value is GameAccountConfig;
export declare function isOhMyGamePlayer(value: unknown): value is OhMyGamePlayer;

// cloud.d.ts
import { type LeaderboardEntry, type LeaderboardOrder, type PlayerScore, type ScoreResult } from "./cloud-protocol.js";
/**
 * 保存跟随玩家的功能。当游戏有一个（manifest.json 中的“ 云”） 时，每个游戏先在浏览器中写登陆，再在游戏服务上写：当服务可以再次到达时，发送了离线保存。没有服务，或者在本地的构建中，则保存在浏览器中。
 */
export interface GameStorage {
    /** 是否保存到游戏服务； false 当它们停留在这个浏览器中时。 */
    readonly cloud: boolean;
    /**
     * 键下保存，或 undefined。当服务可以到达时读取其副本，否则就读取此浏览器的副本。保存此浏览器尚未发送到服务之上。
     */
    get<T = unknown>(key: string): Promise<T | undefined>;
    /**
     * 将值，最多为 SAVE_MAX_BYTES 的 plain JSON 保存在键下。一旦它保存在本浏览器中，并且当它能够到达时，就会在服务上解析；离线后发送。当玩家保存过多的保存或太大时，拒绝使用 quota_exceeded。
     */
    set(key: string, value: unknown): Promise<void>;
    remove(key: string): Promise<void>;
    /** 玩家所持的钥匙。 */
    keys(): Promise<string[]>;
    /** 在服务无法到达时发送保存。 SDK 也可以在浏览器返回在线时这样做。 */
    sync(): Promise<void>;
}
/**
 * 游戏服务中的领队板。只有报名的玩家公开出现；客人的分数会为他们保留，我告诉他们会放在哪里。
 */
export interface GameLeaderboard {
    /** 游戏是否拥有游戏服务；没有使用 not_configured 的每个呼叫拒绝一个。 */
    readonly available: boolean;
    /**
     * 提交分数，并用玩家在棋盘上的最好成绩解决。
     * 董事会保持其第一分的顺序："desc"(默认)排名较高，"asc"排名较低，如是一段时间。
     * 后期的分数可能留下顺序；命名另一个顺序与冲突相悖。
     * 以 rate_limited 拒绝，在一分钟内得分10分后。
     */
    submit(board: string, score: number, options?: {
        order?: LeaderboardOrder;
    }): Promise<ScoreResult>;
    /** 公开条目，最好先：默认为10个，最多为 LEADERBOARD_PAGE_MAX。 */
    top(board: string, options?: {
        limit?: number;
        offset?: number;
    }): Promise<LeaderboardEntry[]>;
    /** 玩家的最好成绩和级别，或在其首发分数前的 undefined。 */
    me(board: string): Promise<PlayerScore | undefined>;
}

// cloud-protocol.d.ts
/**
 * 云存档及排行榜的页面与服务端共用协议。路由见 docs/cloud-saves.md。保持此模块无依赖，便于服务端导入。
 */
/** 游戏中保存云保存和领导板的地方： manifest.json 's "cloud"。 */
export interface CloudConfig {
    /** 游戏服务 HTTPS 基础 URL。 */
    serverUrl: string;
    /** 游戏的 ID 在那个服务上；对于发行给 OhMyGame 的游戏，它的 OhMyGame 游戏 ID。 */
    gameId: string;
}
/** 保存键盘名称或头板名称：字母，数字，点，破折号及下划线。 */
export declare const CLOUD_NAME_PATTERN: RegExp;
/** 玩家可能保存的键最多，仅存于一局。 */
export declare const SAVE_MAX_KEYS = 32;
/** 最大的储蓄，以它的 JSON 字节表示。 */
export declare const SAVE_MAX_BYTES: number;
/** 得分者每分钟可以服从一场比赛。 */
export declare const SCORE_SUBMITS_PER_MINUTE = 10;
/** 最先行板条目一个请求返回。 */
export declare const LEADERBOARD_PAGE_MAX = 100;
/**
 * 领队板游戏服务从匹配结果中写出自己，如为内置规则的 match.wins，玩家可以阅读，但不能服从。
 */
export declare const MATCH_BOARD_PREFIX = "match.";
/**
 * 错误代码在拒绝宾客代号本身时合并- 宾客的答案，因此客户端可以从被拒绝的账户代号中得知它。只有这样，宾客才没有东西可以带。
 */
export declare const GUEST_TOKEN_REFUSED = "guest_token_refused";
/** "desc"：分数较高者排在首位，如积分。"asc"：分数较低者排在首位，如在一段时间内。 */
export type LeaderboardOrder = "desc" | "asc";
export interface SaveRecord {
    key: string;
    value: unknown;
    /** 每写增加；以 ifVersion 的形式发回，拒绝为较新写者撰写。 */
    version: number;
    /** 时代以来的几秒，由服务钟。 */
    updatedAt: number;
}
/** 保存没有它的值，因为键列表返回它。 */
export type SaveSummary = Omit<SaveRecord, "value"> & {
    bytes: number;
};
export interface LeaderboardEntry {
    rank: number;
    /** 玩家的 OhMyGame 账户 ID，只有签入的玩家出现在公共板上。 */
    playerId: string;
    name: string;
    score: number;
    /** 当玩家设定此分时，自纪元后以毫秒计。 */
    at: number;
}
/**
 * 玩家在棋盘上自己最出色的成绩，只为他们保留客人的分数：公开为 false，排名为得分在签约玩家中的位置。
 */
export interface PlayerScore {
    score: number;
    at: number;
    rank: number;
    public: boolean;
}
/** 所提交的分数的答案。 */
export interface ScoreResult extends PlayerScore {
    /** 此分数是否取代了玩家之前的最佳分数。 */
    improved: boolean;
}
/** 编辑服务发送时除了消息外还有错误。 */
export type CloudErrorCode = "quota_exceeded" | "rate_limited" | "conflict" | "not_found" | "invalid_request" | "not_authorized" | typeof GUEST_TOKEN_REFUSED;
export declare function isCloudConfig(value: unknown, options?: {
    allowLocalhost?: boolean;
}): value is CloudConfig;

// define-game.d.ts
/**
 * 游戏规则为普通功能：回合规则与 defineGame，实时规则与 defineRealtimeGame。服务运行它们；客户端只发送一个动作或输入。这里的一切都是没有依赖性的，所以游戏的规则文件可以在服务上导入，其页面可以导入类型。
 */
export interface GameContext {
    /** 已按顺序排列。 */
    readonly players: readonly string[];
    readonly ownerId: string;
    /** 轮到谁了。 */
    readonly currentPlayer: string;
    /** 在 [0，1] 中随机编号。使用它而不是 Math.random。 */
    random(): number;
    /** 洗牌副本，使用随机（）。 */
    shuffle<T>(items: readonly T[]): T[];
    /** 服务时钟以毫秒计，使用它代替 Date.now。 */
    now(): number;
}
export interface MoveContext extends GameContext {
    /** 玩家这样做。 */
    readonly playerId: string;
    /** 下一个是谁，没有电话，轮次就转到下一个座位。 */
    setCurrentPlayer(playerId: string): void;
}
/**
 * 更改 G 的位置或返回新一个。丢出一个错误来拒绝移动；它的消息会到达玩家。
 */
export type MoveFunction<G, Args> = (G: G, ctx: MoveContext, args: Args) => G | void;
export interface MoveOptions<G, Args> {
    run: MoveFunction<G, Args>;
    /**
     * "当前"(默认)：只有轮次的玩家，然后轮次。"所有者"：只有房间所有者，随时都可以。"任何"：任何坐着的玩家，随时都可以。
     */
    by?: "current" | "owner" | "any";
    /** 游戏结束后也接受；当被接受时，游戏继续。 */
    afterEnd?: boolean;
}
export type MoveDefinition<G> = MoveFunction<G, any> | MoveOptions<G, any>;
/** 胜者空着，来画一幅图。 */
export interface GameResult {
    winners: string[];
    draw?: boolean;
}
export interface GameDefinition<G extends object, Moves extends Record<string, MoveDefinition<G>>> {
    /** 设置规则支持位置。匹配开始一次，至少分钟的玩家连接到。 */
    players: {
        min: number;
        max: number;
    };
    /**
     * 当所有者开始匹配时，游戏。之前是当所有者开始另一个匹配时，完成的匹配的游戏，因此一个分数可以结转；第一个是 undefined。
     */
    setup(ctx: GameContext, previous?: G): G;
    moves: Moves;
    /** 在每个被接受的动作后检查过，结果结束比赛。 */
    endIf?(G: G, ctx: GameContext): GameResult | undefined;
    /** 一个玩家可能看到的，比如自己的手。 playerId 是 undefined 的旁观者。 */
    playerView?(G: G, ctx: GameContext, playerId: string | undefined): object;
    /** 秒数是玩家的，默认为60。 */
    turnSeconds?: number;
    /**
     * 当当前玩家的时间耗尽时运行， ctx.playerId 的玩家会耗尽时间； endIf 之后运行，比如让他们输掉。改变 G 的位置或返回一个新的位置。没有它，或者它选择没有 ctx.setCurrentPlayer 的，轮次会通过到下一个座位。
     */
    timeout?(G: G, ctx: MoveContext): G | void;
    /** 用于测试和自动测试；服务尚未调用。 */
    legalMoves?(G: G, ctx: GameContext, playerId: string): {
        move: keyof Moves & string;
        args?: object;
    }[];
}
/** 检查规则的形状，并按其类型返回。 */
export declare function defineGame<G extends object, Moves extends Record<string, MoveDefinition<G>>>(definition: GameDefinition<G, Moves>): GameDefinition<G, Moves>;
/** 实时规则见每个勾选：玩家，以及服务随机性和时钟。 */
export interface RealtimeGameContext {
    /** 将玩家按顺序排列，是否连接。 */
    readonly players: readonly string[];
    /** 已空置连接的玩家。 */
    readonly connected: readonly string[];
    /** 房主；空在滴滴房间。 */
    readonly ownerId: string;
    /**
     * 在[0] 1中随机编号，用它代替 Math.random：在一个锁步室中，每个玩家的浏览器运行规则，必须绘制相同的数字。
     */
    random(): number;
    shuffle<T>(items: readonly T[]): T[];
    /** 勾选时间以毫秒计。出于同样的原因，使用它代替 Date.now。 */
    now(): number;
}
/** 一个玩家的动作，正如滴答读到的。 */
export interface PlayerAction<Action> {
    playerId: string;
    action: Action;
}
/**
 * 实时规则：服务呼叫按固定的速率与每个玩家的最新输入，无论是否有人按下任何内容。
 * 玩家在5个滴答后停止发送输入退出，所以保留任何应该持续，如蛇头的动作，以G表示。
 * 一次发生的事情，比如射击或跳跃，是动作：勾选对每个动作都读一次。
 */
export interface RealtimeGameDefinition<G extends object, Input extends object, Action extends object = never> {
    /** 设置规则支持位置。回合开始一次，至少分钟的玩家连接到。 */
    players: {
        min: number;
        max: number;
    };
    /** 滴答之间为毫秒，20到1000。默认为50。 */
    tickMs?: number;
    /**
     * 回合开始时的游戏：主人公开始或重启比赛，或一个滴入室开始或重启回合。之前是完成回合的比赛，当有回合时，因此得分可以结转。
     */
    setup(ctx: RealtimeGameContext, previous?: G): G;
    /**
     * 读取玩家发送的输入，如 { dir："up"}，并按已读的形状勾选返回。扔出一个错误以拒绝它；它的消息会到达玩家。
     */
    input(value: Record<string, unknown>, playerId: string): Input;
    /**
     * 读取玩家用 sendAction 发送的动作，如 { fire： true }，并返回时读取的形状勾选。丢出一个错误以拒绝它；其消息到达玩家。没有它，游戏就不会有任何动作。
     */
    action?(value: Record<string, unknown>, playerId: string): Action;
    /**
     * 将游戏提前 dt 秒。更改 G 的位置或返回一个新的。动作会按其到达的顺序，保留自上次勾选以来的每个动作；下一勾选将不再看到它们。
     */
    tick(G: G, ctx: RealtimeGameContext, inputs: Readonly<Record<string, Input>>, dt: number, actions: readonly PlayerAction<Action>[]): G | void;
    /** 玩家在一回合跑步时会坐到一个位置，就像在滴滴的房间。 */
    join?(G: G, ctx: RealtimeGameContext, playerId: string): G | void;
    /** 玩家在一回合比赛中放弃座位：他们离开了一个空投房间或被移除。 */
    leave?(G: G, ctx: RealtimeGameContext, playerId: string): G | void;
    /** 每次勾选后检查。结果结束回合；进入后再开始另一个房间。 */
    endIf?(G: G, ctx: RealtimeGameContext): GameResult | undefined;
    /** 玩家可能看到的 playerId 是 undefined 的旁观者。 */
    playerView?(G: G, ctx: RealtimeGameContext, playerId: string | undefined): object;
}
/** 检查实时规则的形状，并按其类型返回。 */
export declare function defineRealtimeGame<G extends object, Input extends object, Action extends object = never>(definition: RealtimeGameDefinition<G, Input, Action>): RealtimeGameDefinition<G, Input, Action>;
/** 规则是否是来自 defineRealtimeGame 的实时规则。 */
export declare function isRealtimeGameDefinition(value: unknown): value is RealtimeGameDefinition<object, object, object>;
/** 输入 client.sendInput 用于游戏：其规则的输入函数返回什么。 */
export type ClientInput<Game> = Game extends {
    input(value: never, playerId: never): infer Input extends object;
} ? Input : Record<string, unknown>;
/** client.sendAction 对游戏的动作：其规则的动作函数返回什么。 */
export type ClientAction<Game> = Game extends {
    action?(value: never, playerId: never): infer Action extends object;
} ? Action : Record<string, unknown>;
type MoveArgs<M> = M extends {
    run: (G: never, ctx: never, args: infer A) => unknown;
} ? A : M extends (G: never, ctx: never, args: infer A) => unknown ? A : never;
/** client.moves 游戏：每动作一个函数，取该动作的参数。 */
export type ClientMoves<Game> = Game extends {
    moves: infer Moves extends object;
} ? {
    [K in keyof Moves & string]: unknown extends MoveArgs<Moves[K]> ? (args?: Record<string, unknown>) => string : {} extends MoveArgs<Moves[K]> ? (args?: MoveArgs<Moves[K]>) => string : (args: MoveArgs<Moves[K]>) => string;
} : Record<string, (args?: Record<string, unknown>) => string>;
export {};

// host.d.ts
/**
 * 规则玩家的浏览器运行到房间：游戏自 defineGame 或 defineRealtimeGame 的规则，游戏服务从未运行过。
 * 服务保留房间——座位，阶段，顺序，重联和保存状态——并要求主机玩家应用规则；它只接受游戏的部分答案。 docs/multiplayer.md 描述了交换。
 */
import { type MultiplayerGameState, type RealtimeAction, type RealtimeInput, type TurnCommand } from "./multiplayer-protocol.js";
import { type GameAdapter } from "./rules.js";
/** 其规则运行在玩家浏览器上的部署的 adapterId。 */
export declare const HOST_ADAPTER_ID = "host";
/** 主机播放器可能发送的最大消息，以它的 JSON 字节表示。 */
export declare const HOST_MESSAGE_MAX_BYTES: number;
/** 服务在另一玩家主机之前等待托管玩家的时间有多长。 */
export declare const HOST_REPLY_MS = 5000;
/** 服务要求主机玩家向状态申请什么。 */
export type HostRequest = {
    requestId: string;
    /** 室之州，未有过滤。 */
    state: MultiplayerGameState;
    now: number;
} & ({
    kind: "command";
    playerId: string;
    command: TurnCommand;
} | {
    kind: "join" | "leave";
    playerId: string;
}
/** 圆开始；完成是前面的圆，当有一个。 */
 | {
    kind: "round";
    finished?: MultiplayerGameState;
} | {
    kind: "timeout";
});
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
export declare function hasPlayerView(rules: unknown): boolean;
/** 每个座位，一个旁观者，都能看到什么状态。 */
export declare function hostViews(adapter: GameAdapter, state: MultiplayerGameState): HostViews;
/** 适用一个要求与规则，服务如果运行它们。 */
export declare function runHostRequest(adapter: GameAdapter, request: HostRequest, playerView: boolean): HostReply;
/**
 * 房间在主机玩家回答后进行状态。
 * 服务保留了它拥有的东西：座位及其连接，主人，以及它自己设定的玩家在工作期间的任何阶段，例如关闭房间。
 * 从玩家开始，它采取游戏，位置，轮次，在座席中截止和获胜。基数是所携带的请求状态；一个实时勾选没有，仅在一回合比赛时更改阶段。
 */
export declare function mergeHostState(host: MultiplayerGameState, room: MultiplayerGameState, base?: MultiplayerGameState): MultiplayerGameState;
/**
 * 拨打每毫秒。在浏览器中，计时器运行在工人中：浏览器将隐藏的页面的计时器慢到大约每秒一次，这样会拖慢整个房间，而主机则查看另一个标签或窗口。倒回到页面的计时器上。
 */
export declare function startTicker(ms: number, tick: () => void): () => void;
/**
 * 实时循环一个主机玩家浏览器运行：每勾选一次，它会用玩家最新的输入和自上次勾选以来的动作来步入规则，并发送新状态。
 * 主机玩家自己的输入直接进入循环，显示让他们的游戏一次抽取每个勾选，而不是在经过服务后进行。
 */
export declare class HostLoop {
    private readonly adapter;
    private readonly tickMs;
    private readonly playerView;
    private readonly send;
    private readonly show?;
    private state?;
    private readonly inputs;
    private actions;
    private stopTicker?;
    /** 下一时下钩应。 */
    private due;
    constructor(adapter: GameAdapter, tickMs: number, playerView: boolean, send: (state: MultiplayerGameState, views?: HostViews) => void, show?: (state: MultiplayerGameState) => void);
    /** 循环状态的阶段，在一回合比赛时，先于服务状态进行。 */
    get phase(): MultiplayerGameState["phase"] | undefined;
    start(state: MultiplayerGameState): void;
    /** 房间没有这个玩家的规则而改变，例如一个座位被取走。 */
    sync(state: MultiplayerGameState): void;
    input(playerId: string, input: RealtimeInput): void;
    action(playerId: string, action: RealtimeAction): void;
    stop(): void;
    private tick;
}

// multiplayer-client.d.ts
import { type OwnerSharedChange, type MultiplayerEvent, type MultiplayerManifestConfig, type MultiplayerSnapshot, type PublicMultiplayerRoom, type TurnCommand, type TurnCommandResult } from "./multiplayer-protocol.js";
import { OhMyGameError } from "./errors.js";
import { type IdentityProvider } from "./identity.js";
import type { ClientAction, ClientInput, ClientMoves } from "./define-game.js";
import type { OhMyGame } from "./index.js";
import { type PeerOptions, type PeerStatus } from "./peers.js";
export { Smoother, type SmoothingMode, type SmoothingOptions } from "./smoothing.js";
export type MultiplayerConnectionStatus = "idle" | "connecting" | "connected" | "reconnecting" | "closed" | "error";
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
 * Colyseus拥有瞬态重联；此包装器增加了刷新和重启恢复。Games是 defineGame 的规则类型，该规则类型为 client.moves。
 */
export declare class MultiplayerClient<Game = unknown> {
    private readonly options;
    private readonly callbacks;
    /**
     * 发送游戏规则的一个动作，例如 client.moves.play ({牌})。返回 onCommandResult 报告的命令 ID。关键“ 动作” 被保留。
     */
    readonly moves: ClientMoves<Game>;
    private readonly client;
    private readonly storage?;
    private readonly guest;
    private readonly storageKey;
    private room?;
    private saved?;
    private current?;
    /** 服务的最新快照，一个主机玩家自己的勾勾所建立。 */
    private fromService?;
    private lastEventSequence;
    /** 整个快照是否在路上，所以一个滴答的改变不适合等待。 */
    private awaitingSnapshot;
    /** 连接是否已经报告过快照，它无法读取。 */
    private reportedUnreadable;
    private generation;
    private busy;
    private disposed;
    private inputId;
    private latestInput?;
    /** 房间的滴答，从服务；输入出不快。 */
    private roomTickMs;
    /** 服务滴答的下降，所以输入和所有者状态到达它之前。 */
    private readonly tickClock;
    private readonly inputPacer;
    private pingTimer?;
    /** 上次发送的页面输入，因此在下一个勾选发送前可以进行更改。 */
    private sentInput?;
    /** 早期发送左：几秒，所以一个可以改变每个帧的输入不能使消息翻倍。 */
    private earlySends;
    private earlySendsAt;
    /** 拥有者房间：本页已发送信息，编号为 IDs。 */
    private messageCount;
    /** 在当前第二位发送消息，以反对 ROOM_MESSAGES_PER_SECOND。 */
    private messagesSent;
    private displayName?;
    private mergeTimer?;
    private aloneSince?;
    private merging;
    private connectionStatus;
    /** 编译的规则，用于在玩家浏览器上运行其规则的部署。 */
    private readonly hostRules?;
    private hostLoop?;
    private hostingRoom;
    /** 与其它玩家同步运行规则，用于锁定步部署。 */
    private readonly lockstep?;
    /** 这个玩家是回合的一部分，用于一个所有者部署。 */
    private readonly owner?;
    /** 拥有p2p的拥有房间：连接直接到其他玩家的页面。 */
    private readonly mesh?;
    /** 消息已经通过发送者和 ID 传递到 onMessage，因此从另一个路径中丢弃一份副本。 */
    private readonly delivered;
    /** 这个玩家在服务勾选前自己显示的动作读取，当页面通过规则服务运行时。 */
    private readonly prediction?;
    /** 把客户的房间从页面的玩偶桥上移走。 */
    private readonly withdrawPlaytest;
    constructor(options: MultiplayerClientOptions, callbacks?: MultiplayerClientCallbacks);
    /**
     * 房间的滴答数以毫秒计，如服务员在玩家加入时报告：实时房间的快照，以及所有者房间的玩家的状态，最多到达一次，传到一个平滑器上作为 intervalMs。
     */
    get tickMs(): number;
    /**
     * 拥有p2p的拥有者房间：对方玩家本页面尝试直接接触，通过 playerId："连接"，"打开"(状态和消息也直接到那里)，或"失败"(仅通过服务；在稍后再次尝试)。空无p2p。
     */
    get peers(): Record<string, PeerStatus>;
    get status(): MultiplayerConnectionStatus;
    get roomId(): string | undefined;
    get playerId(): string | undefined;
    get roomCode(): string | undefined;
    /**
     * onSnapshot 上一个报告的房间。在锁步回合中，这会在服务前运行，所以玩家自己输入的显示会同时出现，而其他玩家的部分则可能是猜测下一个框架可能正确。
     */
    get snapshot(): MultiplayerSnapshot | undefined;
    /**
     * 最新发送服务框的房间，没有猜测：在锁步的圆形中，它以大约一次往返的路程跟踪快照，并且从未被纠正，因此从中绘制其他玩家显示他们有点晚，但没有跳跃。
     * 有了预言的动作，这是服务的最新快照。
     * 否则就是快照。
     */
    get confirmed(): MultiplayerSnapshot | undefined;
    /**
     * 播放测试从这页读到什么：这个玩家是谁，连接，以及这个页面显示的房间。 confirmedSequence 是服务的最新更新本页。
     */
    private playtestState;
    /** 此玩家的浏览器是否为房间执行游戏规则。 */
    get hosting(): boolean;
    createRoom(options?: {
        displayName?: string;
    }): Promise<void>;
    /**
     * 投放部署只：加入最完整房间，可免费坐，或每间房间满后打开新房间，在错误到达游戏前，其房间限制的服务会经过几次重试。
     */
    quickPlay(options?: {
        displayName?: string;
    }): Promise<void>;
    joinRoom(options?: {
        displayName?: string;
        roomCode?: string;
        roomId?: string;
    }): Promise<void>;
    reconnect(): Promise<boolean>;
    sendCommand(type: TurnCommand["type"], payload?: TurnCommand["payload"]): string;
    /**
     * 发送玩家在实时游戏中正在做的事情，形状为规则读取，如{x，y}为方向。
     * 安全地调用每个帧：最新输入大约每服务勾选一次，在计时前到达服务，并在游戏不停的调用时继续出局，所以一个被扣键保持新鲜。
     * 一种改变的输入，如刚按下的键，一次就出，最多几次一秒。
     * 更快的发送只会被丢弃，洪水会关闭连接。
     * 扔 invalid_option，用于输入非普通 JSON 最多为 REALTIME_INPUT_MAX_LENGTH 字符的输入，或使用保留键 inputId。
     */
    sendInput(input: ClientInput<Game>): void;
    /** 现在是否允许提前发送；重新填充 EARLY_SENDS_PER_SECOND，最多为 EARLY_SENDS_BURST。 */
    private earlySend;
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
    setState(state: Record<string, unknown>): void;
    /**
     * 拥有者房间：更改 snapshot.state.game.shared，每个玩家共享的数据，如食物或一扇门。
     * 所有更改都适用或不适用：每个都可能要求其键子持有期望值或缺席值（expectAbsent），因此当两个玩家采取相同的做法时，只有第一个得到。
     * 当服务应用时解决 true， false 其它。
     */
    updateShared(changes: OwnerSharedChange[]): Promise<boolean>;
    /**
     * 向房间里的每一位其他玩家发送一次性信息，通过 onMessage 传递给他们：一个模具，一个快速短语或一个即时检查，在任何房间和比赛开始前。
     * 在房主房间里，它还携带着这页上只看到的东西，如碰撞。
     * 消息从未达到规则，也没有被保存：离开的玩家错过了。
     * 在规则室，最重要的是锁步室，页面在不同时刻接收，用动作，输入或动作来改变游戏，从不发信息。
     * 返回 false，当房间没有连接；扔出 rate_limited 过 ROOM_MESSAGES_PER_SECOND。
     */
    emit(message: Record<string, unknown>): boolean;
    /** 拥有者房间：以这些胜者结束回合；第一页说决定。 */
    finishRound(winners: string[]): void;
    /** 传一个信息一次，无论哪条路先带给它。 */
    private deliverMessage;
    /** 直接连接到房间的连接玩家，并放下离开的人。 */
    private updatePeers;
    /** 显示主人公圆：房间的座位和相位，包含每个玩家的状态和共享数据。 */
    private showOwner;
    sendAction(action: ClientAction<Game>): boolean;
    private flushInput;
    /**
     * 从服务运行的规则中预知此玩家：从 defineRealtimeGame 即时规则，或编译的实时适配器。规则与 playerView 不预知，因为页面没有看到他们所步过的全状态。
     */
    private predictionFor;
    /** 显示此玩家在室内最新座位和阶段的预言动作。 */
    private showPredicted;
    /** 锁步跑者对圆圈的处理方式：显示，并报告服务。 */
    private lockstepHooks;
    /** 在室内最新座位和阶段上显示锁步轮的状态。 */
    private showLockstep;
    /**
     * 这个播放器在主持回合时为房间运行的环路：他们自己的输入和行动直接进入，因为服务只会将它们传回，在回合之间，他们去服务，这解释了它拒绝它们的原因。
     */
    private localLoop;
    /**
     * 一次显示此玩家自身循环的一勾，因为一旦勾选完成行程，服务就会：房间的部分来自服务，游戏的规律，在这个玩家的视角中。
     */
    private showHosted;
    /**
     * 快球只将玩家送抵后放置，因此两个玩家最终可以单独单独进入不同房间，例如，一个玩家返回一个被搁置的座位后。
     * 一个人呆着的投玩家会移动到最繁忙的房间，那里有其他人，还有一个免费的座位。
     * 检查时很紧张，因此两个孤独的玩家很少在同一时刻移动；当他们同时移动时，快游戏的室创建锁仍然能把他们聚集在一起。
     */
    private scheduleMerge;
    private stopMerge;
    private alone;
    private checkMerge;
    private stopInput;
    /**
     * 服务勾选的会议室读取页面发送的每分一秒，服务运行的实时房间和所有者房间，时间寄给：页面测量其往返。主机的循环和锁步框保留自己的时间。
     */
    private pacesToServiceTick;
    private startPinging;
    publicRooms(): Promise<PublicMultiplayerRoom[]>;
    leave(): Promise<void>;
    /** 离开时没有报告连接关闭，以便搬到另一个房间。 */
    private leaveRoom;
    dispose(): void;
    private connect;
    /** 接受或放弃运行规则的房间，当服务问。 */
    private setHosting;
    private stopHosting;
    private bindHost;
    private bind;
    private receiveSnapshot;
    /**
     * 实时勾选为自前一个快照以来的变化。当它被跟踪时，应用到快照中。否则，页面会要求完整一个，一次，并会下降变化直到到达。
     */
    private receiveDelta;
    private joinOptions;
    private token;
    private resolveRoom;
    private request;
    private endpoint;
    private persist;
    private setStatus;
    private error;
}
export type MultiplayerOptions = Omit<MultiplayerClientOptions, "manifest" | "identity" | "allowLocalhost">;
/**
 * 一个玩家房间连接的客户端，从init返回的游戏中获取。Game是 defineGame 的规则类型，该规则类型为 client.moves。游戏没有多人部署时，丢 not_configured。
 */
export declare function createMultiplayerClient<Game = unknown>(game: OhMyGame, callbacks?: MultiplayerClientCallbacks, options?: MultiplayerOptions & {
    rules?: Game;
}): MultiplayerClient<Game>;

// multiplayer-protocol.d.ts
export type MultiplayerMode = "turn-based" | "realtime";
export type MultiplayerAuthPolicy = "anonymous" | "guest-or-account" | "account-required";
/**
 * 邀请-或公开：主人公创建房间；在等待时列出，任何持有其 ID 或邀请代码的人加入到比赛开始前。邀请-只：从未列出，加入则采用邀请代码。滴滴只是实时：玩家加入一个房间，有自由座位，或者一个新的房间，而不创建或启动，可以加入一个正在进行中的回合。
 * 它没有房间主人，"公共"是邀请-或-公共的旧名，仍然在节省的部署中读；注册它可以进行邀请-或-公共部署。
 */
export type MultiplayerRoomPolicy = "invite-or-public" | "public" | "invite-only" | "drop-in";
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
export declare function isPublishedMultiplayerManifest(value: unknown): value is PublishedMultiplayerManifest;
/** 实时规则的勾选，选择无。服务会报告每个房间在玩家加入时的自己的勾选。 */
export declare const DEFAULT_TICK_MS = 50;
/** 最快和最慢的勾勾实时规则可能选择，以毫秒计。 */
export declare const TICK_MS_RANGE: {
    readonly min: 20;
    readonly max: 1000;
};
/** 最大的实时输入，以它的 JSON 的字符表示。 */
export declare const REALTIME_INPUT_MAX_LENGTH = 512;
/**
 * 当服务无法打开另一个房间时会发出匹配错误；快速播放重试。Colyseus使用代码作为 HTTP 状态，所以它会停留在这个范围内。
 */
export declare const MULTIPLAYER_ROOM_LIMIT_CODE = 503;
/**
 * SDK 的最新房间协议，加入时以 protocolVersion 发送。游戏保留它们所建的 client.js，因此服务必须不断对已出版的游戏发送的每个版本进行发言。
 */
export declare const MULTIPLAYER_PROTOCOL_VERSION = 1;
/**
 * 房间协议此服务会说话。新版本将最大值提升并保持分钟，因此使用旧 SDK 构建的游戏会继续连接；分钟只会在没有发布游戏时升起。
 */
export declare const MULTIPLAYER_PROTOCOL_VERSIONS: {
    readonly min: 1;
    readonly max: 1;
};
/**
 * 当服务不说客户端版本时发送匹配错误。Colyseus 使用代码作为 HTTP 状态：426 升级要求。
 */
export declare const MULTIPLAYER_PROTOCOL_UNSUPPORTED_CODE = 426;
/**
 * 一个房间对客户说话的版本：双方最新对话。
 * 客户端发送最新版本为 protocolVersion，当它仍然能说出较老的，其最老版本为 minProtocolVersion；在谈判前客户端发送的只有 protocolVersion。
 * 共享时未定义。
 * 服务报告结果为 protocolVersion 在"准备"中；在谈判前发送一个服务不发送，并会讲第1版。
 */
export declare function negotiateProtocolVersion(options: {
    protocolVersion?: unknown;
    minProtocolVersion?: unknown;
}, supported?: {
    min: number;
    max: number;
}): number | undefined;
/** 为什么一个客户端和服务端没有共享协议版本，因为错误都显示。 */
export declare function describeProtocolMismatch(options: {
    protocolVersion?: unknown;
}, supported?: {
    min: number;
    max: number;
}): string;
export declare const MULTIPLAYER_MIN_CLIENTS = 2;
export declare const MULTIPLAYER_MAX_CLIENTS = 32;
/**
 * 实时部署的 adapterId 规则每个玩家的浏览器运行相同（锁步）：每个人输入的服务编号框架并传递到上，每页都用相同的随机数字来步数相同的规则。 docs/multiplayer.md 描述了它。
 */
export declare const LOCKSTEP_ADAPTER_ID = "lockstep";
/**
 * 每位玩家的页面运行自己游戏部分并服务传递到（所有者）的实时部署的 adapterId：每个玩家状态，共享数据服务一次更改一个请求，以及消息。 docs/multiplayer.md 描述。
 */
export declare const OWNER_ADAPTER_ID = "owner";
/** 玩家状态最长的可能是在主人公室，作为 JSON。 */
export declare const OWNER_STATE_MAX_LENGTH = 4096;
/** 拥有者房间或任何房间的一条信息中最长的共享值可能是 JSON。 */
export declare const OWNER_VALUE_MAX_LENGTH = 1024;
/**
 * 最多的信息（emit）每秒一个玩家可能发送；服务会将其余的信息放下，它会远远低于每秒10条信息，然后一个回合式的房间会关闭连接，为命令留下空间。
 */
export declare const ROOM_MESSAGES_PER_SECOND = 5;
/** 拥有者的房间所保存的最共享的价值观。 */
export declare const OWNER_SHARED_MAX_KEYS = 256;
/** 共同请求可能作出的最改动。 */
export declare const OWNER_SHARED_MAX_CHANGES = 8;
export declare const MULTIPLAYER_MANIFEST_SCHEMA: {
    readonly type: "object";
    readonly additionalProperties: false;
    readonly required: readonly ["enabled", "mode", "gameId", "deploymentId", "protocolVersion", "serverUrl", "authPolicy", "roomPolicy", "maxClients", "reconnectSeconds", "adapterId"];
    readonly properties: {
        readonly enabled: {
            readonly const: true;
        };
        readonly mode: {
            readonly enum: readonly ["turn-based", "realtime"];
        };
        readonly gameId: {
            readonly type: "string";
            readonly pattern: "^[A-Za-z0-9_-]{1,100}$";
        };
        readonly deploymentId: {
            readonly type: "string";
            readonly pattern: "^[A-Za-z0-9_-]{1,100}$";
        };
        readonly protocolVersion: {
            readonly const: 1;
        };
        readonly serverUrl: {
            readonly type: "string";
            readonly pattern: "^https://[^/?#@\\s]+/?$";
        };
        readonly authPolicy: {
            readonly enum: readonly ["anonymous", "guest-or-account", "account-required"];
        };
        readonly roomPolicy: {
            readonly enum: readonly ["invite-or-public", "public", "invite-only", "drop-in"];
        };
        readonly maxClients: {
            readonly type: "integer";
            readonly minimum: 2;
            readonly maximum: 32;
        };
        readonly reconnectSeconds: {
            readonly type: "integer";
            readonly minimum: 0;
            readonly maximum: 3600;
        };
        readonly adapterId: {
            readonly type: "string";
            readonly pattern: "^[A-Za-z0-9_-]{1,100}$";
        };
        readonly tickMs: {
            readonly type: "integer";
            readonly minimum: 20;
            readonly maximum: 1000;
        };
    };
};
export declare function isMultiplayerManifestConfig(value: unknown, options?: {
    allowLocalhost?: boolean;
}): value is MultiplayerManifestConfig;
export declare function multiplayerRoomType(config: Pick<MultiplayerManifestConfig, "gameId" | "deploymentId">): string;
export declare function sameMultiplayerConfig(left: MultiplayerManifestConfig, right: MultiplayerManifestConfig): boolean;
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
    payload?: {
        playerId?: string;
        [key: string]: unknown;
    };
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
export declare const REALTIME_ACTIONS_PER_TICK = 8;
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
    players: {
        min: number;
        max: number;
    };
    initialState(): State;
    validateCommand(state: State, playerId: string, command: Command): void;
    applyCommand(state: State, playerId: string, command: Command): State;
    onDisconnect?(state: State, playerId: string): void;
    onTurnTimeout?(state: State, now: number): State;
    /**
     * 实时：将世界推进1 勾点 dt 秒。输入会保留每个席位的最新输入，并且仍然是新鲜的；停止发送的玩家会退出。
     */
    step?(state: State, inputs: ReadonlyMap<string, {
        input: RealtimeInput;
        at: number;
    }>, now: number, dt: number, actions: readonly {
        playerId: string;
        action: RealtimeAction;
    }[]): State;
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
export type MultiplayerEventType = "room.ready" | "member.joined" | "member.left" | "state.updated" | "turn.changed" | "room.finished" | "room.closed" | "protocol.error";
export type MultiplayerErrorCode = "invalid_command" | "not_your_turn" | "sequence_conflict" | "room_full" | "deployment_mismatch" | "protocol_mismatch" | "not_authorized" | "room_closed" | "rate_limited";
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
    error?: {
        code: MultiplayerErrorCode;
        message: string;
    };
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
export declare function isTurnCommand(value: unknown): value is TurnCommand;
/** 游戏在 SDK 数字之前，通过 sendInput 输入。 */
export declare function isRealtimeInput(value: unknown): value is RealtimeInput;
/** 一条在前往服务时输入的信息：游戏中输入 SDK 的 inputId 增加。 */
/** 游戏传递到 sendAction 时的动作，以及游戏前往服务时的动作。 */
export declare function isRealtimeAction(value: unknown): value is RealtimeAction;
export declare function isRealtimeInputMessage(value: unknown): value is RealtimeInput & {
    inputId: number;
};
export declare function isMultiplayerEvent(value: unknown): value is MultiplayerEvent;
export declare function isTurnCommandResult(value: unknown): value is TurnCommandResult;
export declare function isMultiplayerSnapshot(value: unknown): value is MultiplayerSnapshot;
export declare function normalizeDisplayName(value: unknown): string;
export declare function isRecord(value: unknown): value is Record<string, unknown>;
export declare function isSequence(value: unknown): value is number;
/** 每个页面在锁步圆的同一框中适用的座位变化。 */
export type LockstepEvent = {
    type: "join";
    player: MultiplayerPlayer;
} | {
    type: "leave";
    playerId: string;
} | {
    type: "connected";
    playerId: string;
    connected: boolean;
};
/** 锁步轮的一勾：每页都适用什么，以便步规则。 */
export interface LockstepFrame {
    round: number;
    /** 第一轮1分，然后每分1分。 */
    frame: number;
    /** 每个玩家输入规则读取此勾选。 */
    inputs: Record<string, RealtimeInput>;
    /** 服务接收顺序为行动。 */
    actions?: {
        playerId: string;
        action: RealtimeAction;
    }[];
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
export declare function isLockstepEarlyInput(value: unknown): value is LockstepEarlyInput;
export declare function isLockstepInput(value: unknown): value is LockstepInput;
/**
 * 页面需要从现在的位置运行一个锁步回合：当一个回合开始时发送给每个人，并在一个回合期间到达或重新连接的玩家。
 */
export interface LockstepSync {
    round: number;
    tickMs: number;
    /** 开始的回合：室州有种子，钟，最后一轮的比赛。 */
    start: {
        state: MultiplayerGameState;
        startedAt: number;
        previous?: Record<string, unknown>;
    };
    /** 后面的回合状态，一个页面报告的，从开始开始，而不是开始。 */
    checkpoint?: {
        frame: number;
        state: MultiplayerGameState;
    };
    /** 检查点后或启动后的每一帧。 */
    frames: LockstepFrame[];
}
/** 页面中一个框后锁步轮的状态：一个检查点，或圆末。 */
export interface LockstepReport {
    round: number;
    frame: number;
    state: MultiplayerGameState;
}
export declare function isLockstepFrame(value: unknown): value is LockstepFrame;
export declare function isLockstepSync(value: unknown): value is LockstepSync;
export declare function isLockstepReport(value: unknown): value is LockstepReport;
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
export declare const P2P_SIGNAL_MAX_LENGTH = 8192;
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
    changes: {
        key: string;
        value?: unknown;
    }[];
}
export declare function isOwnerState(value: unknown): value is Record<string, unknown>;
export declare function isOwnerPatch(value: unknown): value is OwnerPatch;
export declare function isOwnerSharedChange(value: unknown): value is OwnerSharedChange;
export declare function isOwnerMessage(value: unknown): value is Record<string, unknown>;
export declare function isOwnerEmit(value: unknown): value is OwnerEmit;
export declare function isOwnerMessageEvent(value: unknown): value is OwnerMessageEvent;
export declare function isP2PSignal(value: unknown): value is P2PSignal;
export declare function isOwnerFrame(value: unknown): value is OwnerFrame;
export declare function isOwnerSync(value: unknown): value is OwnerSync;
export declare function isOwnerSharedUpdate(value: unknown): value is OwnerSharedUpdate;
/**
 * 平面 JSON 平等，正如 JSON.stringify 会看到它（键持有 undefined 的数作为缺位），没有构建任意字符串：服务将共享值与变化预期值进行比较，实时房间的全状态与每勾选最后一个值比较。
 */
export declare function sameJson(left: unknown, right: unknown): boolean;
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
export declare function isSnapshotDelta(value: unknown): value is SnapshotDelta;
/**
 * 将一个 JSON 状态变为另一个状态的改变，正如 JSON 所看到的。
 * 记录按键和同长数组指数，如房间座位，按指数比较。
 * 一个长度变化的阵列是发送整块的，一个其物品变化会比它更长的阵列，例如蛇的身体移动一个细胞。
 */
export declare function stateChanges(before: unknown, after: unknown): StateChange[];
/**
 * 应用的更改状态。只有沿已更改路径的对象会被复制；其余部分与 `state` 共享，保留原样。
 */
export declare function applyStateChanges<T>(state: T, changes: readonly StateChange[]): T;

// peers.d.ts
export type PeerStatus = "connecting" | "open" | "failed";
/** 公共 STUN 服务器，该服务器告诉一页其公开地址；两者均来自中国大陆。 */
export declare const DEFAULT_ICE_SERVERS: RTCIceServer[];
/** 玩家较多的房间没有连接到任何：每个页面都会互相连接。 */
export declare const P2P_MAX_PLAYERS = 8;
/** 连接在放弃之前需要多长时间才能打开。 */
export declare const P2P_CONNECT_TIMEOUT_MS = 15000;
/** 放弃了献礼版之后多久又尝试了一次。 */
export declare const P2P_RETRY_MS = 60000;
export interface PeerOptions {
    iceServers?: RTCIceServer[];
}
export interface PeerHooks {
    /** 通过服务向另一个玩家发送连接设置。 */
    signal(to: string, data: Record<string, unknown>): void;
    playerId(): string | undefined;
    /** 直接从玩家那里得到的状态包。 */
    state(from: string, packet: unknown): void;
    /** 直接从玩家那里得到的信息包。 */
    message(from: string, packet: unknown): void;
}
export declare class PeerMesh {
    private readonly hooks;
    private readonly peers;
    /** 玩家的连接被放弃，当献祭页面可能再次尝试。 */
    private readonly failed;
    private wanted;
    private readonly factory?;
    private readonly iceServers;
    constructor(hooks: PeerHooks, options?: PeerOptions);
    /** 此浏览器是否可以直接连接。 */
    get available(): boolean;
    /** 对方的玩家本页试图直接接触，以及如何进行。 */
    status(): Record<string, PeerStatus>;
    /** 国家或信息现在是否直接到达任何人手中。 */
    get open(): boolean;
    /** 现在房间里的玩家：连接到新来的，丢掉那些不见了。 */
    update(players: readonly string[]): void;
    /** 连接设置通过服务发送的另外一个玩家。 */
    receive(from: string, data: unknown): Promise<void>;
    /** 向每个直接接触到的玩家发送状态包。 */
    sendState(packet: unknown): void;
    /** 向每个直接接触到的玩家发送消息包。 */
    sendMessage(packet: unknown): void;
    close(): void;
    private send;
    private offer;
    private create;
    private deliver;
    private addIncoming;
    /** 放弃连接；提供页面在 P2P_RETRY_MS 之后再次尝试。 */
    private fail;
    private drop;
}

// rules.d.ts
/**
 * 从 defineGame 和 defineRealtimeGame 运行规则：房间自己的命令，以及将规则转换为适配器的编译器房间呼叫。游戏服务使用它，游戏主机的浏览器也使用它。免费的节点 APIs。
 */
import { type GameDefinition, type MoveDefinition, type RealtimeGameDefinition } from "./define-game.js";
import { type MultiplayerGameAdapter, type MultiplayerGameState, type MultiplayerMode, type TurnCommand } from "./multiplayer-protocol.js";
/** 规矩是房间叫他们。 */
export type GameAdapter = MultiplayerGameAdapter<MultiplayerGameState, TurnCommand>;
export declare const TURN_SECONDS = 60;
/** 实时适配器的勾选以毫秒表示：其自有，或默认。 */
export declare function tickMsOf(adapter: {
    tickMs?: number;
}): number;
/** 除非勾选是服务可以运行的整数毫秒，否则就扔出。 */
export declare function checkTickMs(tickMs: number): void;
export declare function nextTurn(state: MultiplayerGameState, now?: any): void;
/** 结束与这些获胜者的比赛：一，数人为一队，或无平局。 */
export declare function finishMatch(state: MultiplayerGameState, winners: readonly string[]): void;
/**
 * 房间自己的命令：主人公开始，一旦比赛完成就重启，关闭和删除玩家。
 * 房间通过 onRoundStart 设置每轮。
 * 规则以此为基础，并自行处理他们的游戏命令；任何其他命令都被拒绝。
 * 取消赛后剩下的少于 players.min 的比赛没有获胜者。
 */
export declare function createRoomAdapter(mode: MultiplayerMode, players?: {
    min: number;
    max: number;
}, clock?: () => number): MultiplayerGameAdapter<MultiplayerGameState, TurnCommand>;
/** compileGame 如何在室外运行规则，比如在测试中。 */
export interface CompileOptions {
    /**
     * 时钟移动、超时和查看值在房间不通过时以毫秒表示。默认为 Date.now； simulateRoom 则通过它自己的时间。
     */
    clock?: () => number;
}
/**
 * 将规则从 defineGame 或 defineRealtimeGame 转换为适配器运行的房间，房间保留自己的大厅，启动，重启，关闭和踢动命令；因为回合规则所有其他命令都是由 payload.action 命名的动作，实时规则读取每个玩家的输入。
 */
export declare function compileGame<G extends object, Moves extends Record<string, MoveDefinition<G>>>(definition: GameDefinition<G, Moves>, options?: CompileOptions): GameAdapter;
export declare function compileGame<G extends object, Input extends object, Action extends object>(definition: RealtimeGameDefinition<G, Input, Action>, options?: CompileOptions): GameAdapter;
export declare function compileGame(definition: GameDefinition<object, Record<string, MoveDefinition<object>>> | RealtimeGameDefinition<object, object, object>, options?: CompileOptions): GameAdapter;

// smoothing.d.ts
/**
 * 在房间两次状态更新之间平滑绘制其他玩家，避免收到坐标后直接跳到新位置。Smoother 用字符串（如 playerId）索引各对象的近期状态，并计算当前应绘制的值。
 *
 * - "interpolate"（默认）在 `delayMs` 毫秒前的相邻两次更新之间插值。若更新延迟，则沿最后的移动方向外推，最多 `maxExtrapolateMs` 毫秒。
 * - "extrapolate" 沿最近一次移动方向向前预测，最多 `maxExtrapolateMs` 毫秒，再平滑移向预测位置。延迟较低，但玩家停止或转向时会越过目标再回调。
 * - "damped" 平滑接近最新位置，不会越过目标，对移动物体约有 `smoothMs` 毫秒的延迟。
 *
 * 仅对数值字段做平滑处理，每次更新都应提供对应字段，如 { x, y }。计算只在页面端进行，不增加服务端开销。
 */
export type SmoothingMode = "interpolate" | "extrapolate" | "damped";
export interface SmoothingOptions {
    /** 如何在更新之间绘制。默认“ 插件 ”。 */
    mode?: SmoothingMode;
    /**
     * 以毫秒计的更新间隔时间，如房间的勾选： client.tickMs。下面的默认值来自它。默认 50。
     */
    intervalMs?: number;
    /** "插图"：过去画多远。默认 intervalMs：一个更新后面。 */
    delayMs?: number;
    /** "extrapolate"和"damped"：宽放时间常数以毫秒计。Default 50。 */
    smoothMs?: number;
    /** 移动最远经过最新更新。默认 intervalMs。 */
    maxExtrapolateMs?: number;
    /**
     * 跳跃大于此，在字段的单位中，是 teleport，如重生：它被立即绘制，而不是滑过。默认无限（永远不）。
     */
    snapDistance?: number;
    /** 弧度为角的球场，可以缓解短路的圆形。 */
    angles?: readonly string[];
}
type Values = Record<string, number>;
export declare class Smoother {
    private readonly tracks;
    private readonly mode;
    private readonly delayMs;
    private readonly smoothMs;
    private readonly maxExtrapolateMs;
    private readonly snapDistance;
    private readonly angles;
    constructor(options?: SmoothingOptions);
    /**
     * 默认从 `at` ( performance.now ( )) 收到的快照中记录 `key` 的更新，如 { x，y}。更新值与上一个相同，仍然被记录，因此停止的玩家会被绘制。
     */
    push(key: string, values: Readonly<Values>, at?: number): void;
    /** `key` 在 `time` ( performance.now ()默认情况下)，或 undefined 在第一次更新前要绘制的值。 */
    get(key: string, time?: number): Values | undefined;
    /** 忘记 `key`，例如离开的玩家。 */
    delete(key: string): void;
    /** 忘记了 `keys` 中不包含的每个键，比如玩家不再出现在快照中。 */
    retain(keys: Iterable<string>): void;
    private interpolate;
    /** 最新更新随着其最后的移动移动到 `time`，最多超过 maxExtrapolateMs。 */
    private ahead;
    private ease;
}
export {};

// testing.d.ts
/**
 * 玩游戏自己的规则，从 defineGame 或 defineRealtimeGame 开始，内存：没有服务，没有浏览器和网络。
 * 规则通过同一个适配器运行，请求处理一个房间使用，用一个钟表进行测试动作并播种随机数字，因此每个运行一个测试的每次都玩同一个游戏。
 * 使用它来检查动作被接受并按原意拒绝，轮次，结果，超时，勾勾，以及每个玩家可能看到的东西。
 */
import type { GameDefinition, MoveDefinition, RealtimeGameDefinition } from "./define-game.js";
import type { MultiplayerGameState, RealtimeAction, RealtimeInput } from "./multiplayer-protocol.js";
/** 完成的投篮回合在开始另一场比赛之前显示其结果的时间有多长，如在服务上。 */
export declare const SIMULATED_ROUND_RESTART_MS = 3000;
export interface SimulateRoomOptions {
    /** 玩家 IDs 按组合顺序，全部连接，在拥有主人的房间里，第一个拥有它。 */
    players: readonly string[];
    /** 种子 ctx.random 和 ctx.shuffle，所以每次运行都画相同的数字。默认为 1。 */
    seed?: number;
    /** 时钟的起始数为毫秒，如 ctx.now () 读取时，默认为 0。 */
    now?: number;
    /**
     * 投递房间：无人拥有，一回合开始，一旦足够多的玩家连接，玩家加入并离开一个运行的回合，完成的回合自行重启。
     */
    dropIn?: boolean;
    /** 房间的座位，默认规则 players.max。 */
    maxClients?: number;
}
type AnyRules = GameDefinition<object, Record<string, MoveDefinition<object>>> | RealtimeGameDefinition<object, object, object>;
/**
 * 播放规则的房间。规则或房间拒绝的每一种方法都会随玩家得到的信息一起扔出错误，然后离开房间。
 */
export declare class SimulatedRoom {
    private readonly adapter;
    private readonly realtime;
    private readonly tickMs;
    private readonly dropIn;
    private readonly maxClients;
    private readonly seed;
    private clock;
    private current;
    private readonly inputs;
    private actions;
    private commands;
    /** 最后一轮比赛结束后，准备重新开机。 */
    private finishedAt?;
    /** 时间向下个实时滴答前进。 */
    private pending;
    constructor(rules: AnyRules, options: SimulateRoomOptions);
    /** 游戏作为规则保存，未过滤：G。 */
    get game(): Record<string, unknown> | undefined;
    /** 全室状态玩家接收，没有应用任何玩家的视角。 */
    get state(): MultiplayerGameState;
    get phase(): MultiplayerGameState["phase"];
    /** 轮到它的玩家，反过来又按规则行事。 */
    get currentPlayer(): string;
    get owner(): string;
    /** 完成的比赛的获胜者；空的，用于一个图或它播放时。 */
    get winners(): string[];
    /** 将玩家按顺序排列，是否连接。 */
    get players(): string[];
    get connected(): string[];
    /** 房间的钟在毫秒。 */
    get now(): number;
    /** 玩家得到的游戏内容：他们的 playerView，或G没有1。 undefined 是一个旁观者。 */
    view(playerId?: string): Record<string, unknown> | undefined;
    /** 主人开始比赛，一个客房自己开始比赛。 */
    start(by?: any): this;
    /** 主人一旦完成，就开始另一场比赛。 */
    restart(by?: any): this;
    /** 主人公删除玩家。 */
    kick(by: string, playerId: string): this;
    /** 玩家会按 client.moves [名](args)发送时，进行回合规则的移动。 */
    move(playerId: string, name: string, args?: Record<string, unknown>): this;
    /** 玩家对实时规则的最新输入，如 client.sendInput 发送，算数到他们错过了5个勾点为止。 */
    input(playerId: string, value: RealtimeInput): this;
    /** client.sendAction 发送时，一次性操作到实时规则；下勾点读一次。 */
    action(playerId: string, value: RealtimeAction): this;
    /** 运行实时规则对于这么多的勾，移动时钟 1 个勾。 */
    tick(count?: number): this;
    /**
     * 移动时钟：每个轮次时规则会超时，每轮次时时间会经过，实时规则会按适当时间勾选，然后在暂停后完成的下注回合重新开始。
     */
    advance(ms: number): this;
    /** 玩家坐到座位上，或与他们的重新连接。 */
    join(playerId: string): this;
    /**
     * 玩家的连接关闭，在比赛前，在即席间，他们放弃座位；在比赛期间，他们的座位会等待，然后转出超时跳过。
     */
    leave(playerId: string): this;
    private command;
    private apply;
    private step;
    private startRound;
    /** 每轮开始都是干净的：没有输入或动作会随身携带。 */
    private roundBegan;
    private noteFinish;
    private restartRound;
    private enoughPlayers;
    private requireConnected;
    private requireRealtime;
}
/** 测试，作为测试（）登记。 */
export interface RulesTest {
    name: string;
    run: () => void | Promise<void>;
}
/** 运行中的测试发现的是什么：每个测试的名称，以及它发生时它为什么会失败。 */
export interface RulesTestResult {
    name: string;
    ok: boolean;
    error?: string;
    ms: number;
}
/** 逐一进行测试；失败不会阻止其他测试。 */
export declare function runRulesTests(tests: readonly RulesTest[], onStart?: (name: string) => void): Promise<RulesTestResult[]>;
/**
 * 规则测试：例如用节点：assert来抛掷以失败。 OhMyGame 's multiplayer_rules_test 以这种方式运行游戏的 server/rules.test.ts；在平原节点下，文件一旦加载就自行运行的测试，失败者设置了退出代码。
 */
export declare function test(name: string, run: () => void | Promise<void>): void;
/**
 * 按指定规则和玩家在内存中模拟房间。例如：
 *
 * const room = simulateRoom(rules, { players: ["a", "b"] }).start();
 * room.move("a", "place", { cell: 4 });
 * assert.throws(() => room.move("a", "place", { cell: 5 }), /another player's turn/);
 * assert.deepEqual(room.view("b").hand, ...);
 */
export declare function simulateRoom<G extends object, Moves extends Record<string, MoveDefinition<G>>>(rules: GameDefinition<G, Moves>, options: SimulateRoomOptions): SimulatedRoom;
export declare function simulateRoom<G extends object, Input extends object, Action extends object>(rules: RealtimeGameDefinition<G, Input, Action>, options: SimulateRoomOptions): SimulatedRoom;
export {};
