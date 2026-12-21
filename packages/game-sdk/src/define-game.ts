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

// 每个移动名称都属于自己的参数类型，因此记录不能共享一个。
export type MoveDefinition<G> = MoveFunction<G, any> | MoveOptions<G, any>;

/** 胜者空着，来画一幅图。 */
export interface GameResult {
  winners: string[];
  draw?: boolean;
}

export interface GameDefinition<G extends object, Moves extends Record<string, MoveDefinition<G>>> {
  /** 设置规则支持位置。匹配开始一次，至少分钟的玩家连接到。 */
  players: { min: number; max: number };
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
  legalMoves?(G: G, ctx: GameContext, playerId: string): { move: keyof Moves & string; args?: object }[];
}

/** 检查规则的形状，并按其类型返回。 */
export function defineGame<G extends object, Moves extends Record<string, MoveDefinition<G>>>(
  definition: GameDefinition<G, Moves>,
): GameDefinition<G, Moves> {
  return definition;
}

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
  players: { min: number; max: number };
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
  tick(
    G: G,
    ctx: RealtimeGameContext,
    inputs: Readonly<Record<string, Input>>,
    dt: number,
    actions: readonly PlayerAction<Action>[],
  ): G | void;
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
export function defineRealtimeGame<G extends object, Input extends object, Action extends object = never>(
  definition: RealtimeGameDefinition<G, Input, Action>,
): RealtimeGameDefinition<G, Input, Action> {
  return definition;
}

/** 规则是否是来自 defineRealtimeGame 的实时规则。 */
export function isRealtimeGameDefinition(value: unknown): value is RealtimeGameDefinition<object, object, object> {
  return typeof value === "object" && value !== null && typeof (value as { tick?: unknown }).tick === "function";
}

/** 输入 client.sendInput 用于游戏：其规则的输入函数返回什么。 */
export type ClientInput<Game> = Game extends { input(value: never, playerId: never): infer Input extends object }
  ? Input
  : Record<string, unknown>;

/** client.sendAction 对游戏的动作：其规则的动作函数返回什么。 */
export type ClientAction<Game> = Game extends { action?(value: never, playerId: never): infer Action extends object }
  ? Action
  : Record<string, unknown>;

// 移动是函数或{运行}；其第三个参数是移动的参数。
type MoveArgs<M> = M extends { run: (G: never, ctx: never, args: infer A) => unknown }
  ? A
  : M extends (G: never, ctx: never, args: infer A) => unknown
    ? A
    : never;

/** client.moves 游戏：每动作一个函数，取该动作的参数。 */
export type ClientMoves<Game> = Game extends { moves: infer Moves extends object }
  ? {
      [K in keyof Moves & string]: unknown extends MoveArgs<Moves[K]>
        ? (args?: Record<string, unknown>) => string
        : {} extends MoveArgs<Moves[K]>
          ? (args?: MoveArgs<Moves[K]>) => string
          : (args: MoveArgs<Moves[K]>) => string;
    }
  : Record<string, (args?: Record<string, unknown>) => string>;
