/**
 * 从 defineGame 和 defineRealtimeGame 运行规则：房间自己的命令，以及将规则转换为适配器的编译器房间呼叫。游戏服务使用它，游戏主机的浏览器也使用它。免费的节点 APIs。
 */
import {
  isRealtimeGameDefinition,
  type GameContext,
  type PlayerAction,
  type GameDefinition,
  type MoveContext,
  type MoveDefinition,
  type MoveOptions,
  type RealtimeGameContext,
  type RealtimeGameDefinition,
} from "./define-game.js";
import {
  DEFAULT_TICK_MS,
  isRecord,
  MULTIPLAYER_MAX_CLIENTS,
  MULTIPLAYER_MIN_CLIENTS,
  TICK_MS_RANGE,
  type MultiplayerGameAdapter,
  type MultiplayerGameState,
  type MultiplayerMode,
  type TurnCommand,
} from "./multiplayer-protocol.js";

/** 规矩是房间叫他们。 */
export type GameAdapter = MultiplayerGameAdapter<MultiplayerGameState, TurnCommand>;

export const TURN_SECONDS = 60;

/** 实时适配器的勾选以毫秒表示：其自有，或默认。 */
export function tickMsOf(adapter: { tickMs?: number }): number {
  return adapter.tickMs ?? DEFAULT_TICK_MS;
}
/** 除非勾选是服务可以运行的整数毫秒，否则就扔出。 */
export function checkTickMs(tickMs: number): void {
  if (!Number.isInteger(tickMs) || tickMs < TICK_MS_RANGE.min || tickMs > TICK_MS_RANGE.max)
    throw new Error(`tickMs must be a whole number from ${TICK_MS_RANGE.min} to ${TICK_MS_RANGE.max}.`);
}

export function nextTurn(state: MultiplayerGameState, now = Date.now()): void {
  const index = state.players.findIndex(
    (player) => player.playerId === state.currentPlayerId,
  );
  state.currentPlayerId =
    state.players[(index + 1) % state.players.length]?.playerId ?? "";
  state.turnDeadline = now + TURN_SECONDS * 1000;
}

/** 结束与这些获胜者的比赛：一，数人为一队，或无平局。 */
export function finishMatch(state: MultiplayerGameState, winners: readonly string[]): void {
  state.phase = "finished";
  state.winnerPlayerIds = [...winners];
  state.winnerPlayerId = winners.length === 1 ? winners[0]! : "";
}

/**
 * 房间自己的命令：主人公开始，一旦比赛完成就重启，关闭和删除玩家。
 * 房间通过 onRoundStart 设置每轮。
 * 规则以此为基础，并自行处理他们的游戏命令；任何其他命令都被拒绝。
 * 取消赛后剩下的少于 players.min 的比赛没有获胜者。
 */
export function createRoomAdapter(
  mode: MultiplayerMode,
  players: { min: number; max: number } = { min: MULTIPLAYER_MIN_CLIENTS, max: MULTIPLAYER_MAX_CLIENTS },
  clock: () => number = Date.now,
): MultiplayerGameAdapter<MultiplayerGameState, TurnCommand> {
  return {
    mode,
    players,
    initialState: () => ({
      phase: "lobby",
      ownerId: "",
      currentPlayerId: "",
      winnerPlayerId: "",
      turnDeadline: 0,
      players: [],
    }),
    validateCommand(state, playerId, command) {
      if (state.phase === "closed") throw new Error("The room is closed.");
      if (command.type === "close" || command.type === "kick") {
        if (state.ownerId !== playerId)
          throw new Error("Only the room owner can manage this room.");
        if (
          command.type === "kick" &&
          (!state.players.some(
            (p) => p.playerId === command.payload?.playerId,
          ) ||
            command.payload?.playerId === playerId)
        )
          throw new Error("Choose another player to remove.");
      } else if (command.type === "start" || command.type === "restart") {
        // 房间检查玩家与适配器座位的比数。
        if (state.ownerId !== playerId)
          throw new Error("Only the room owner can start the match.");
        if (command.type === "start" && state.phase !== "lobby")
          throw new Error("The match has already started.");
        if (command.type === "restart" && state.phase !== "finished")
          throw new Error("Finish this match before starting another.");
      } else throw new Error("This game does not support that action.");
    },
    applyCommand(state, _playerId, command) {
      const next = structuredClone(state);
      if (command.type === "close") next.phase = "closed";
      else if (command.type === "kick") {
        const id = command.payload!.playerId!;
        if (next.currentPlayerId === id) nextTurn(next);
        next.players = next.players.filter((p) => p.playerId !== id);
        if (next.phase === "playing" && next.players.length < players.min) finishMatch(next, []);
      } else if (command.type === "start" || command.type === "restart") {
        next.phase = "playing";
        next.winnerPlayerId = "";
        delete next.winnerPlayerIds;
        next.currentPlayerId = next.players[0]!.playerId;
        next.turnDeadline = clock() + TURN_SECONDS * 1000;
      }
      return next;
    },
  };
}

const ROOM_COMMANDS = new Set<TurnCommand["type"]>(["start", "restart", "close", "kick"]);

function random(): number {
  return globalThis.crypto.getRandomValues(new Uint32Array(1))[0]! / 2 ** 32;
}
/**
 * 下一轮锁步回合的随机数（multberry32）： state.seed 占据序列的位置，因此每个运行规则的页面都从同一状态中抽取相同的规则。
 */
function seededRandom(state: MultiplayerGameState): number {
  let t = (state.seed! + 0x6d2b79f5) >>> 0;
  state.seed = t;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
}

function seatAfter(state: MultiplayerGameState, playerId: string): string {
  const index = state.players.findIndex((player) => player.playerId === playerId);
  return state.players[(index + 1) % state.players.length]?.playerId ?? "";
}

function context(state: MultiplayerGameState, now: number): GameContext {
  // 锁步轮的状态带有种子，其规则从中吸取。
  const draw = typeof state.seed === "number" ? () => seededRandom(state) : random;
  return {
    players: state.players.map((player) => player.playerId),
    ownerId: state.ownerId,
    currentPlayer: state.currentPlayerId,
    random: draw,
    shuffle(items) {
      const copy = [...items];
      for (let index = copy.length - 1; index > 0; index--) {
        const other = Math.floor(draw() * (index + 1));
        [copy[index], copy[other]] = [copy[other]!, copy[index]!];
      }
      return copy;
    },
    now: () => now,
  };
}

/** 游戏必须保留纯数据：保存，发送给玩家，重启后恢复。 */
function plainGame(value: unknown, source: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`${source} must return an object.`);
  try {
    return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
  } catch {
    throw new Error(`${source} must return plain data.`);
  }
}

function checkPlayers({ min, max }: { min: number; max: number }): void {
  if (!Number.isInteger(min) || !Number.isInteger(max) || min < 1 || max < min || max > MULTIPLAYER_MAX_CLIENTS)
    throw new Error(`players must be whole numbers from 1 to ${MULTIPLAYER_MAX_CLIENTS}, with min no more than max.`);
}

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
export function compileGame<G extends object, Moves extends Record<string, MoveDefinition<G>>>(
  definition: GameDefinition<G, Moves>,
  options?: CompileOptions,
): GameAdapter;
export function compileGame<G extends object, Input extends object, Action extends object>(
  definition: RealtimeGameDefinition<G, Input, Action>,
  options?: CompileOptions,
): GameAdapter;
export function compileGame(
  definition: GameDefinition<object, Record<string, MoveDefinition<object>>> | RealtimeGameDefinition<object, object, object>,
  options?: CompileOptions,
): GameAdapter;
export function compileGame(
  definition: GameDefinition<object, Record<string, MoveDefinition<object>>> | RealtimeGameDefinition<object, object, object>,
  { clock = Date.now }: CompileOptions = {},
): GameAdapter {
  return isRealtimeGameDefinition(definition) ? compileRealtimeGame(definition, clock) : compileTurnGame(definition, clock);
}

function compileTurnGame<G extends object, Moves extends Record<string, MoveDefinition<G>>>(
  definition: GameDefinition<G, Moves>,
  clock: () => number,
): GameAdapter {
  const moves: Record<string, MoveDefinition<G>> = definition.moves;
  checkPlayers(definition.players);
  const { min, max } = definition.players;
  const turnMs = (definition.turnSeconds ?? TURN_SECONDS) * 1000;
  if (!Number.isFinite(turnMs) || turnMs <= 0) throw new Error("turnSeconds must be positive.");
  const room = createRoomAdapter("turn-based", { min, max }, clock);
  // 房间验证，然后应用相同的命令；一个动作运行一次，所以它的随机抽取稳住。
  const validated = new WeakMap<TurnCommand, MultiplayerGameState>();

  function play(state: MultiplayerGameState, playerId: string, command: TurnCommand): MultiplayerGameState {
    const { action, ...args } = command.payload ?? {};
    const entry = typeof action === "string" && Object.hasOwn(moves, action) ? moves[action] : undefined;
    if (!entry) throw new Error("This game has no such move.");
    const move: MoveOptions<G, unknown> = typeof entry === "function" ? { run: entry } : entry;
    const by = move.by ?? "current";
    if (state.phase === "finished" ? !move.afterEnd : state.phase !== "playing")
      throw new Error(state.phase === "finished" ? "The match has ended." : "The match has not started.");
    if (!state.players.some((player) => player.playerId === playerId)) throw new Error("Only seated players can move.");
    if (by === "owner" && playerId !== state.ownerId) throw new Error("Only the room owner can do that.");
    if (by === "current" && playerId !== state.currentPlayerId) throw new Error("It is another player's turn.");
    const now = clock();
    const next = structuredClone(state);
    let chosen: string | undefined;
    const ctx: MoveContext = {
      ...context(next, now),
      playerId,
      setCurrentPlayer(id) {
        if (!next.players.some((player) => player.playerId === id)) throw new Error("setCurrentPlayer needs a seated player.");
        chosen = id;
      },
    };
    const draft = structuredClone(next.game ?? {}) as G;
    const returned = move.run(draft, ctx, args);
    next.game = plainGame(returned === undefined ? draft : returned, `The ${action} move`);
    const result = definition.endIf?.(next.game as G, context(next, now));
    if (result) finishMatch(next, result.winners);
    else {
      next.phase = "playing";
      next.winnerPlayerId = "";
      delete next.winnerPlayerIds;
      next.currentPlayerId = chosen ?? (by === "current" ? seatAfter(next, playerId) : next.currentPlayerId);
      next.turnDeadline = now + turnMs;
    }
    return next;
  }

  return {
    mode: "turn-based",
    players: { min, max },
    initialState: room.initialState,
    validateCommand(state, playerId, command) {
      if (ROOM_COMMANDS.has(command.type)) return room.validateCommand(state, playerId, command);
      if (command.type !== "action") throw new Error("This game only accepts its moves.");
      validated.set(command, play(state, playerId, command));
    },
    applyCommand(state, playerId, command) {
      if (!ROOM_COMMANDS.has(command.type)) return validated.get(command) ?? play(state, playerId, command);
      const next = room.applyCommand(state, playerId, command);
      const now = clock();
      if (command.type === "kick" && state.phase === "playing") {
        // 被移除的玩家的转局以全转转转通过；规则现在可以决定比赛。
        if (next.currentPlayerId !== state.currentPlayerId) next.turnDeadline = now + turnMs;
        const result = definition.endIf?.(next.game as G, context(next, now));
        if (result) finishMatch(next, result.winners);
      }
      return next;
    },
    // 房间在开始和重启后调用，在重启时完成的比赛。
    onRoundStart(state, now, finished) {
      const next = structuredClone(state);
      const previous = finished?.game === undefined ? undefined : (structuredClone(finished.game) as G);
      next.game = plainGame(definition.setup(context(next, now), previous), "setup");
      next.turnDeadline = now + turnMs;
      return next;
    },
    onTurnTimeout(state, now) {
      const next = structuredClone(state);
      const late = next.currentPlayerId;
      let chosen: string | undefined;
      if (definition.timeout && next.game !== undefined) {
        // 规则决定错过的轮次费用；服务仍然是时间授权。
        const ctx: MoveContext = {
          ...context(next, now),
          playerId: late,
          setCurrentPlayer(id) {
            if (!next.players.some((player) => player.playerId === id)) throw new Error("setCurrentPlayer needs a seated player.");
            chosen = id;
          },
        };
        const draft = structuredClone(next.game) as G;
        const returned = definition.timeout(draft, ctx);
        next.game = plainGame(returned === undefined ? draft : returned, "timeout");
        const result = definition.endIf?.(next.game as G, context(next, now));
        if (result) {
          finishMatch(next, result.winners);
          return next;
        }
      }
      next.currentPlayerId = chosen ?? seatAfter(next, late);
      next.turnDeadline = now + turnMs;
      return next;
    },
    viewFor(state, playerId) {
      if (!definition.playerView || state.game === undefined) return state;
      return {
        ...state,
        game: plainGame(definition.playerView(state.game as G, context(state, clock()), playerId), "playerView"),
      };
    },
  };
}

function realtimeContext(state: MultiplayerGameState, now: number): RealtimeGameContext {
  const { players, ownerId, random, shuffle } = context(state, now);
  return {
    players,
    connected: state.players.filter((player) => player.connected).map((player) => player.playerId),
    ownerId,
    random,
    shuffle,
    now: () => now,
  };
}

/**
 * 实时规则运行在房间的勾选上，每回合从设置开始，房间自己的命令与任何规则一样有效；游戏的玩家只能通过他们的输入来行动。
 */
function compileRealtimeGame<G extends object, Input extends object, Action extends object>(
  definition: RealtimeGameDefinition<G, Input, Action>,
  clock: () => number,
): GameAdapter {
  checkPlayers(definition.players);
  if (definition.tickMs !== undefined) checkTickMs(definition.tickMs);
  if (typeof definition.input !== "function") throw new Error("Realtime rules need an input function that reads each player's input.");
  const readAction = definition.action;
  if (readAction !== undefined && typeof readAction !== "function") throw new Error("action must be a function that reads one action.");
  const room = createRoomAdapter("realtime", definition.players, clock);
  /** 在游戏副本上运行规则的功能之一，如果结果为纯数据，则保留结果。 */
  const update = (
    state: MultiplayerGameState,
    now: number,
    source: string,
    run: (G: G, ctx: RealtimeGameContext) => G | void,
  ): MultiplayerGameState => {
    const next = structuredClone(state);
    const ctx = realtimeContext(next, now);
    const draft = structuredClone(next.game ?? {}) as G;
    const returned = run(draft, ctx);
    next.game = plainGame(returned === undefined ? draft : returned, source);
    const result = definition.endIf?.(next.game as G, ctx);
    if (result) finishMatch(next, result.winners);
    return next;
  };
  const begin = (state: MultiplayerGameState, now: number, finished?: MultiplayerGameState): MultiplayerGameState => {
    const next = structuredClone(state);
    const previous = finished?.game === undefined ? undefined : (structuredClone(finished.game) as G);
    next.game = plainGame(definition.setup(realtimeContext(next, now), previous), "setup");
    return next;
  };
  const running = (state: MultiplayerGameState) => state.phase === "playing" && state.game !== undefined;
  return {
    ...room,
    tickMs: definition.tickMs,
    playerView: definition.playerView !== undefined,
    validateInput(input, playerId) {
      definition.input(input, playerId);
    },
    ...(readAction
      ? {
          validateAction(action: Record<string, unknown>, playerId: string) {
            readAction(action, playerId);
          },
        }
      : {}),
    step(state, inputs, now, dt, actions) {
      if (!running(state)) return state;
      const read: Record<string, Input> = {};
      for (const [playerId, { input }] of inputs) {
        try {
          read[playerId] = definition.input(input, playerId);
        } catch {
          /* 拒绝为此玩家输入规则的输入会被忽略。 */
        }
      }
      const acted: PlayerAction<Action>[] = [];
      // 房间只在规则读取时排队动作。
      for (const { playerId, action } of readAction ? actions : []) {
        try {
          acted.push({ playerId, action: readAction!(action, playerId) });
        } catch {
          /* 房间到达时检查过，现已拒绝行动。 */
        }
      }
      return update(state, now, "tick", (G, ctx) => definition.tick(G, ctx, read, dt, acted));
    },
    applyCommand(state, playerId, command) {
      const next = room.applyCommand(state, playerId, command);
      const now = clock();
      const removed = command.type === "kick" ? command.payload?.playerId : undefined;
      if (removed && running(next) && definition.leave)
        return update(next, now, "leave", (G, ctx) => definition.leave!(G, ctx, removed));
      return next;
    },
    onRoundStart: (state, now, finished) => begin(state, now, finished),
    onPlayerJoin(state, playerId, now) {
      if (!running(state) || !definition.join) return state;
      return update(state, now, "join", (G, ctx) => definition.join!(G, ctx, playerId));
    },
    onPlayerLeave(state, playerId, now) {
      if (!running(state) || !definition.leave) return state;
      return update(state, now, "leave", (G, ctx) => definition.leave!(G, ctx, playerId));
    },
    viewFor(state, playerId) {
      if (!definition.playerView || state.game === undefined) return state;
      return {
        ...state,
        game: plainGame(definition.playerView(state.game as G, realtimeContext(state, clock()), playerId), "playerView"),
      };
    },
  };
}
