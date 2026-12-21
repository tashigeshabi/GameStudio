/**
 * 玩游戏自己的规则，从 defineGame 或 defineRealtimeGame 开始，内存：没有服务，没有浏览器和网络。
 * 规则通过同一个适配器运行，请求处理一个房间使用，用一个钟表进行测试动作并播种随机数字，因此每个运行一个测试的每次都玩同一个游戏。
 * 使用它来检查动作被接受并按原意拒绝，轮次，结果，超时，勾勾，以及每个玩家可能看到的东西。
 */
import type { GameDefinition, MoveDefinition, RealtimeGameDefinition } from "./define-game.js";
import { runHostRequest, type HostRequest } from "./host.js";
import type { MultiplayerGameState, RealtimeAction, RealtimeInput, TurnCommand } from "./multiplayer-protocol.js";
import { compileGame, tickMsOf, type GameAdapter } from "./rules.js";

/** 完成的投篮回合在开始另一场比赛之前显示其结果的时间有多长，如在服务上。 */
export const SIMULATED_ROUND_RESTART_MS = 3000;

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

/** 要求房间制定规则，但不需要附加适用的内容。 */
type SimulatedRequest = HostRequest extends infer Request ? Request extends HostRequest ? Omit<Request, "requestId" | "state" | "now"> : never : never;

type AnyRules = GameDefinition<object, Record<string, MoveDefinition<object>>> | RealtimeGameDefinition<object, object, object>;

/**
 * 播放规则的房间。规则或房间拒绝的每一种方法都会随玩家得到的信息一起扔出错误，然后离开房间。
 */
export class SimulatedRoom {
  private readonly adapter: GameAdapter;
  private readonly realtime: boolean;
  private readonly tickMs: number;
  private readonly dropIn: boolean;
  private readonly maxClients: number;
  private readonly seed: number;
  private clock: number;
  private current: MultiplayerGameState;
  private readonly inputs = new Map<string, { input: RealtimeInput; at: number }>();
  private actions: { playerId: string; action: RealtimeAction }[] = [];
  private commands = 0;
  /** 最后一轮比赛结束后，准备重新开机。 */
  private finishedAt?: number;
  /** 时间向下个实时滴答前进。 */
  private pending = 0;

  constructor(rules: AnyRules, options: SimulateRoomOptions) {
    this.clock = options.now ?? 0;
    this.adapter = compileGame(rules, { clock: () => this.clock });
    this.realtime = this.adapter.mode === "realtime";
    this.tickMs = tickMsOf(this.adapter);
    this.dropIn = options.dropIn ?? false;
    this.maxClients = options.maxClients ?? this.adapter.players.max;
    this.seed = options.seed ?? 1;
    if (!Number.isInteger(this.seed)) throw new Error("seed must be a whole number.");
    if (!Number.isInteger(this.maxClients) || this.maxClients < 1 || this.maxClients > this.adapter.players.max)
      throw new Error(`maxClients must be a whole number from 1 to the rules' ${this.adapter.players.max} players.`);
    if (!options.players.length) throw new Error("A room needs at least one player.");
    this.current = this.adapter.initialState();
    for (const playerId of options.players) this.join(playerId);
  }

  /** 游戏作为规则保存，未过滤：G。 */
  get game(): Record<string, unknown> | undefined {
    return this.current.game === undefined ? undefined : structuredClone(this.current.game);
  }
  /** 全室状态玩家接收，没有应用任何玩家的视角。 */
  get state(): MultiplayerGameState {
    const state = structuredClone(this.current);
    delete state.seed;
    return state;
  }
  get phase(): MultiplayerGameState["phase"] {
    return this.current.phase;
  }
  /** 轮到它的玩家，反过来又按规则行事。 */
  get currentPlayer(): string {
    return this.current.currentPlayerId;
  }
  get owner(): string {
    return this.current.ownerId;
  }
  /** 完成的比赛的获胜者；空的，用于一个图或它播放时。 */
  get winners(): string[] {
    if (this.current.winnerPlayerIds) return [...this.current.winnerPlayerIds];
    return this.current.winnerPlayerId ? [this.current.winnerPlayerId] : [];
  }
  /** 将玩家按顺序排列，是否连接。 */
  get players(): string[] {
    return this.current.players.map((player) => player.playerId);
  }
  get connected(): string[] {
    return this.current.players.filter((player) => player.connected).map((player) => player.playerId);
  }
  /** 房间的钟在毫秒。 */
  get now(): number {
    return this.clock;
  }

  /** 玩家得到的游戏内容：他们的 playerView，或G没有1。 undefined 是一个旁观者。 */
  view(playerId?: string): Record<string, unknown> | undefined {
    const shown = this.adapter.viewFor ? this.adapter.viewFor(this.current, playerId) : this.current;
    return shown.game === undefined ? undefined : structuredClone(shown.game);
  }

  /** 主人开始比赛，一个客房自己开始比赛。 */
  start(by = this.current.ownerId): this {
    return this.command(by, { type: "start" });
  }
  /** 主人一旦完成，就开始另一场比赛。 */
  restart(by = this.current.ownerId): this {
    return this.command(by, { type: "restart" });
  }
  /** 主人公删除玩家。 */
  kick(by: string, playerId: string): this {
    return this.command(by, { type: "kick", payload: { playerId } });
  }

  /** 玩家会按 client.moves [名](args)发送时，进行回合规则的移动。 */
  move(playerId: string, name: string, args: Record<string, unknown> = {}): this {
    if (this.realtime) throw new Error("Realtime rules take input and actions, not moves.");
    return this.command(playerId, { type: "action", payload: { ...args, action: name } });
  }

  /** 玩家对实时规则的最新输入，如 client.sendInput 发送，算数到他们错过了5个勾点为止。 */
  input(playerId: string, value: RealtimeInput): this {
    this.requireRealtime("input");
    this.requireConnected(playerId);
    this.adapter.validateInput?.(value, playerId);
    this.inputs.set(playerId, { input: structuredClone(value), at: this.clock });
    return this;
  }

  /** client.sendAction 发送时，一次性操作到实时规则；下勾点读一次。 */
  action(playerId: string, value: RealtimeAction): this {
    this.requireRealtime("actions");
    this.requireConnected(playerId);
    if (!this.adapter.validateAction) throw new Error("This game takes no actions.");
    this.adapter.validateAction(value, playerId);
    this.actions.push({ playerId, action: structuredClone(value) });
    return this;
  }

  /** 运行实时规则对于这么多的勾，移动时钟 1 个勾。 */
  tick(count = 1): this {
    this.requireRealtime("ticks");
    if (!Number.isInteger(count) || count < 0) throw new Error("tick takes a whole number of ticks.");
    for (let index = 0; index < count; index++) {
      this.clock += this.tickMs;
      this.step();
      this.restartRound();
    }
    return this;
  }

  /**
   * 移动时钟：每个轮次时规则会超时，每轮次时时间会经过，实时规则会按适当时间勾选，然后在暂停后完成的下注回合重新开始。
   */
  advance(ms: number): this {
    if (!Number.isFinite(ms) || ms < 0) throw new Error("advance takes milliseconds of zero or more.");
    if (this.realtime) {
      this.pending += ms;
      const ticks = Math.floor(this.pending / this.tickMs);
      this.pending -= ticks * this.tickMs;
      this.tick(ticks);
      this.clock += this.pending;
      this.pending = 0;
      this.restartRound();
      return this;
    }
    const end = this.clock + ms;
    while (this.current.phase === "playing" && this.current.turnDeadline <= end) {
      this.clock = Math.max(this.clock, this.current.turnDeadline);
      this.apply({ kind: "timeout" });
    }
    this.clock = end;
    this.restartRound();
    return this;
  }

  /** 玩家坐到座位上，或与他们的重新连接。 */
  join(playerId: string): this {
    if (!playerId) throw new Error("A player needs an ID.");
    const seated = this.current.players.find((player) => player.playerId === playerId);
    if (seated) {
      seated.connected = true;
      return this;
    }
    if (this.current.players.length >= this.maxClients) throw new Error("The room is full.");
    if (this.current.phase !== "lobby" && !this.dropIn) throw new Error("This game has already started.");
    const state = structuredClone(this.current);
    state.players.push({ playerId, displayName: playerId, connected: true, x: 5 + (state.players.length * 80) / this.maxClients, y: 5 });
    if (!state.ownerId && !this.dropIn) state.ownerId = playerId;
    this.current = state;
    if (state.phase === "playing") this.apply({ kind: "join", playerId });
    if (this.dropIn && this.current.phase === "lobby" && this.enoughPlayers()) this.startRound();
    return this;
  }

  /**
   * 玩家的连接关闭，在比赛前，在即席间，他们放弃座位；在比赛期间，他们的座位会等待，然后转出超时跳过。
   */
  leave(playerId: string): this {
    const seated = this.current.players.find((player) => player.playerId === playerId);
    if (!seated) throw new Error(`${playerId} is not in the room.`);
    this.inputs.delete(playerId);
    let state = structuredClone(this.current);
    state.players.find((player) => player.playerId === playerId)!.connected = false;
    if (state.phase === "lobby" || this.dropIn) {
      state.players = state.players.filter((player) => player.playerId !== playerId);
      if (state.ownerId === playerId) state.ownerId = state.players[0]?.playerId ?? "";
      if (!state.players.length) state.phase = "closed";
      else if (state.phase === "playing") {
        this.current = state;
        this.apply({ kind: "leave", playerId });
        state = this.current;
        if (this.dropIn && state.phase === "playing" && !this.enoughPlayers()) state = { ...state, phase: "lobby" };
      }
    }
    this.current = state;
    return this;
  }

  private command(playerId: string, command: Omit<TurnCommand, "commandId" | "expectedSequence">): this {
    this.requireConnected(playerId);
    const before = this.current;
    const full: TurnCommand = { commandId: `simulated-${++this.commands}`, expectedSequence: 0, ...command };
    // 房间设置圆形的种子，因此规则的随机数在运行后重复运行。
    if (command.type === "start" || command.type === "restart") this.current = { ...this.current, seed: this.seed };
    try {
      this.apply({ kind: "command", playerId, command: full });
    } catch (cause) {
      this.current = before;
      throw cause;
    }
    if (command.type === "start" || command.type === "restart") this.roundBegan();
    return this;
  }

  private apply(request: SimulatedRequest): void {
    const reply = runHostRequest(this.adapter, { requestId: "simulated", state: this.current, now: this.clock, ...request } as HostRequest, false);
    if (reply.error !== undefined || !reply.state) throw new Error(reply.error ?? "The rules refused the request.");
    this.current = reply.state;
    this.noteFinish();
  }

  private step(): void {
    if (this.current.phase !== "playing" || !this.adapter.step) return;
    // 输入数在玩家错过5个勾点之前，如同服务一样。
    const lifetime = Math.max(250, 5 * this.tickMs);
    for (const [playerId, held] of this.inputs) if (this.clock - held.at > lifetime) this.inputs.delete(playerId);
    const actions = this.actions;
    this.actions = [];
    this.current = this.adapter.step(this.current, this.inputs, this.clock, this.tickMs / 1000, actions);
    this.noteFinish();
  }

  private startRound(finished?: MultiplayerGameState): void {
    const state: MultiplayerGameState = { ...structuredClone(this.current), phase: "playing", winnerPlayerId: "", currentPlayerId: "", seed: this.seed };
    delete state.winnerPlayerIds;
    this.current = state;
    this.apply({ kind: "round", ...(finished ? { finished } : {}) });
    this.roundBegan();
  }

  /** 每轮开始都是干净的：没有输入或动作会随身携带。 */
  private roundBegan(): void {
    this.inputs.clear();
    this.actions = [];
    this.finishedAt = undefined;
  }

  private noteFinish(): void {
    if (this.current.phase === "finished") this.finishedAt ??= this.clock;
  }

  private restartRound(): void {
    if (!this.dropIn || this.current.phase !== "finished" || this.finishedAt === undefined) return;
    if (this.clock - this.finishedAt < SIMULATED_ROUND_RESTART_MS) return;
    if (this.enoughPlayers()) this.startRound(structuredClone(this.current));
    else {
      this.current = { ...this.current, phase: "lobby" };
      this.finishedAt = undefined;
    }
  }

  private enoughPlayers(): boolean {
    return this.connected.length >= this.adapter.players.min;
  }

  private requireConnected(playerId: string): void {
    const seated = this.current.players.find((player) => player.playerId === playerId);
    if (!seated) throw new Error(`${playerId} is not in the room.`);
    if (!seated.connected) throw new Error(`${playerId} is not connected.`);
  }

  private requireRealtime(what: string): void {
    if (!this.realtime) throw new Error(`Turn-based rules take moves, not ${what}.`);
  }
}

/** 测试，作为测试（）登记。 */
export interface RulesTest {
  name: string;
  run: () => void | Promise<void>;
}

/**
 * OhMyGame 的规则测试跑者收集测试：它在加载测试文件之前先设置此功能，然后自行运行。没有它，测试一旦加载文件就会自动运行，所以 `node server/rules.test.ts` 也起作用。
 */
interface RulesTestRegistry {
  tests: RulesTest[];
}
const REGISTRY_KEY = "__OHMYGAME_RULES_TESTS__";

/** 运行中的测试发现的是什么：每个测试的名称，以及它发生时它为什么会失败。 */
export interface RulesTestResult {
  name: string;
  ok: boolean;
  error?: string;
  ms: number;
}

/** 逐一进行测试；失败不会阻止其他测试。 */
export async function runRulesTests(tests: readonly RulesTest[], onStart?: (name: string) => void): Promise<RulesTestResult[]> {
  const results: RulesTestResult[] = [];
  for (const { name, run } of tests) {
    onStart?.(name);
    const started = Date.now();
    try {
      await run();
      results.push({ name, ok: true, ms: Date.now() - started });
    } catch (cause) {
      results.push({ name, ok: false, error: cause instanceof Error ? cause.message : String(cause), ms: Date.now() - started });
    }
  }
  return results;
}

let ownTests: RulesTest[] | undefined;

/**
 * 规则测试：例如用节点：assert来抛掷以失败。 OhMyGame 's multiplayer_rules_test 以这种方式运行游戏的 server/rules.test.ts；在平原节点下，文件一旦加载就自行运行的测试，失败者设置了退出代码。
 */
export function test(name: string, run: () => void | Promise<void>): void {
  if (!name || typeof run !== "function") throw new Error("test takes a name and a function.");
  const registry = (globalThis as { [REGISTRY_KEY]?: RulesTestRegistry })[REGISTRY_KEY];
  if (registry) {
    registry.tests.push({ name, run });
    return;
  }
  if (!ownTests) {
    ownTests = [];
    const tests = ownTests;
    setTimeout(() => {
      void runRulesTests(tests).then((results) => {
        for (const result of results) console.log(`${result.ok ? "ok" : "FAILED"} - ${result.name}${result.error ? `\n  ${result.error}` : ""}`);
        const failed = results.filter((result) => !result.ok).length;
        console.log(`${results.length - failed} passed, ${failed} failed`);
        const scope = globalThis as { process?: { exitCode?: number } };
        if (failed && scope.process) scope.process.exitCode = 1;
      });
    }, 0);
  }
  ownTests.push({ name, run });
}

/**
 * 按指定规则和玩家在内存中模拟房间。例如：
 *
 * const room = simulateRoom(rules, { players: ["a", "b"] }).start();
 * room.move("a", "place", { cell: 4 });
 * assert.throws(() => room.move("a", "place", { cell: 5 }), /another player's turn/);
 * assert.deepEqual(room.view("b").hand, ...);
 */
export function simulateRoom<G extends object, Moves extends Record<string, MoveDefinition<G>>>(
  rules: GameDefinition<G, Moves>,
  options: SimulateRoomOptions,
): SimulatedRoom;
export function simulateRoom<G extends object, Input extends object, Action extends object>(
  rules: RealtimeGameDefinition<G, Input, Action>,
  options: SimulateRoomOptions,
): SimulatedRoom;
export function simulateRoom(rules: AnyRules, options: SimulateRoomOptions): SimulatedRoom {
  return new SimulatedRoom(rules, options);
}
