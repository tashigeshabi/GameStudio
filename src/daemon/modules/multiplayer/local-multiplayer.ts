import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import type { createMultiplayerServer, GameAdapter } from "@ohmygame/server";
import { LOCKSTEP_ADAPTER_ID, MULTIPLAYER_MAX_CLIENTS, OWNER_ADAPTER_ID, sameMultiplayerConfig, type MultiplayerManifestConfig } from "@ohmygame/game-sdk/protocol";
import { describePlayerRange } from "@ohmygame/server/adapters";
import { checkTickMs, createRoomAdapter, tickMsOf } from "@ohmygame/game-sdk/rules";
import { BUILT_IN_ADAPTER_IDS, createBuiltInAdapters, type BuiltInAdapterId } from "@ohmygame/games";
import { HOST_ADAPTER_ID } from "@ohmygame/game-sdk/host";

/**
 * 自定义：游戏在 server/rules.ts 中自有规则，从 defineGame 或 defineRealtimeGame 中。
 * 他们运行在玩家的浏览器中，就像游戏发布后一样，服务只保留房间。
 * 实时规则，让每个人看到整个状态运行在锁定步（adapterId "锁定步"）的每个浏览器中；其他规则运行在玩家的，主机的（"主机"）上。所有人：没有规则文件；每个页面运行自己的玩家，服务会通过状态。
 */
export type LocalGameAdapterId = BuiltInAdapterId | "custom" | "owner";
/** 如何配置当地部署，就是看它的规则。 */
type RulesShape = Pick<GameAdapter, "mode" | "players" | "tickMs" | "playerView">;
export interface LocalMultiplayerOptions {
  maxClients?: number;
  /** 玩家加入运行回合而不创建房间。实时规则；漫游默认为它。 */
  dropIn?: boolean;
  /**
   * 自定义不包含 playerView 的实时规则运行在锁步中，除非这是 false，如同在锁步存在之前设置的游戏一样，它会保留它的宿主直到再次被设置。
   */
  lockstep?: boolean;
  /** 仅拥有者：玩家的状态在毫秒内出场的次数多多，默认为100次。 */
  tickMs?: number;
}

/** 生成的游戏在更大的房间有规则和负载测试之前，保持小的状态。 */
export const LOCAL_MULTIPLAYER_MIN_CLIENTS = 2;
export const LOCAL_MULTIPLAYER_MAX_CLIENTS = 8;
const LOCAL_MULTIPLAYER_DEFAULT_CLIENTS = 4;
/** 一个固定地址保持 OhMyGame 重启后写入游戏的 URL 有效。 */
export const LOCAL_MULTIPLAYER_PORT = 43139;
const LOCAL_ADAPTER_IDS: readonly string[] = [...BUILT_IN_ADAPTER_IDS, HOST_ADAPTER_ID, LOCKSTEP_ADAPTER_ID, OWNER_ADAPTER_ID];
/** 拥有者的房间经常通过声明，除非游戏另有要求。 */
const OWNER_DEFAULT_TICK_MS = 100;
/** 内部规则是当地服务登记册；每次部署时都有习惯规则。 */
const BUILT_IN_ADAPTERS = createBuiltInAdapters();

/** 首选的端口在自由时，否则任何端口，如第二个 OhMyGame 持有端口时。 */
async function availablePort(preferred: number): Promise<number> {
  if (preferred === 0) return 0;
  return await new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(0));
    probe.listen(preferred, "127.0.0.1", () => probe.close(() => resolve(preferred)));
  });
}

/** 本地的上限缩小到席位规则支持，所以gomoku总是2。 */
function localPlayerRange({ players }: RulesShape) {
  return {
    min: Math.max(LOCAL_MULTIPLAYER_MIN_CLIENTS, players.min),
    max: Math.min(LOCAL_MULTIPLAYER_MAX_CLIENTS, players.max),
  };
}

/**
 * 本地游戏在其中签名玩家并保存保存和领导牌：本地服务的测试账号和内存商店，写到 manifest.json 上，是"账"和"云"。
 */
export interface LocalGameServices {
  account: { issuer: string };
  cloud: { serverUrl: string; gameId: string };
}

/** 本地游戏测试者拥有的守护进程服务，没有公共注册端点。 */
export class LocalMultiplayerRuntime {
  private service?: ReturnType<typeof createMultiplayerServer>;
  private starting?: Promise<void>;

  constructor(private readonly preferredPort = LOCAL_MULTIPLAYER_PORT) {}

  /** rulesFile 是游戏的 server/rules.ts，它需要：它被加载来检查，并读取其模式和座位。 */
  async configure(
    gameId: string,
    adapterId: LocalGameAdapterId,
    options: LocalMultiplayerOptions = {},
    rulesFile?: string,
  ): Promise<MultiplayerManifestConfig> {
    let rules: RulesShape | undefined;
    if (adapterId === "custom") {
      if (!rulesFile)
        throw new Error("Write server/rules.ts first: defineGame for turn-based rules or defineRealtimeGame for realtime rules, exported as default.");
      // 只有规则的形状：它们运行在玩家的浏览器中，从不运行在 OhMyGame 中。
      const { inspectGameRules } = await import("@ohmygame/server");
      rules = await inspectGameRules(rulesFile);
    }
    // 主人公房没有规则：任意座位数量，实时，在比赛时间滴滴。
    const owned: GameAdapter | undefined = adapterId === "owner"
      ? { ...createRoomAdapter("realtime", { min: 1, max: MULTIPLAYER_MAX_CLIENTS }), owner: true, tickMs: options.tickMs ?? OWNER_DEFAULT_TICK_MS }
      : undefined;
    if (owned) checkTickMs(owned.tickMs!);
    const adapter: RulesShape | undefined = rules ?? owned ?? BUILT_IN_ADAPTERS[adapterId as BuiltInAdapterId];
    if (!adapter) throw new Error(`Unknown rules: ${adapterId}.`);
    const { mode } = adapter;
    // 漫游是共享的游玩场所，因此玩家会顺道来玩，除非游戏要求私人房间。
    const dropIn = options.dropIn ?? adapterId === "roam";
    if (dropIn && mode !== "realtime")
      throw new Error("Drop-in rooms need realtime rules: arena, roam or custom rules from defineRealtimeGame. Turn-based games use rooms with invitations.");
    const range = localPlayerRange(adapter);
    if (range.min > range.max)
      throw new Error(`These rules need ${describePlayerRange(adapter.players)} players; local rooms hold ${LOCAL_MULTIPLAYER_MIN_CLIENTS} to ${LOCAL_MULTIPLAYER_MAX_CLIENTS}.`);
    const maxClients = options.maxClients ?? Math.min(Math.max(LOCAL_MULTIPLAYER_DEFAULT_CLIENTS, range.min), range.max);
    if (!Number.isInteger(maxClients) || maxClients < range.min || maxClients > range.max)
      throw new Error(`Local ${adapterId} rooms hold ${describePlayerRange(range)} players.`);
    await this.ensureService();
    // 每个浏览器都可以在无人观看时同步运行实时规则。
    const lockstep = adapterId === "custom" && mode === "realtime" && !adapter.playerView && options.lockstep !== false;
    const tickMs = lockstep || owned ? tickMsOf(adapter) : undefined;
    const config: MultiplayerManifestConfig = {
      enabled: true,
      mode,
      gameId,
      // 部署是不可改变的，因此每个房间大小和政策都是自己的部署。定制规则可能在回合制和实时之间转换，这需要另一种部署。
      deploymentId: `local-${lockstep ? `lockstep-${tickMs}ms` : owned ? `owner-${tickMs}ms` : adapterId === "custom" ? `host-${mode}` : adapterId}-${maxClients}p${dropIn ? "-dropin" : ""}-v1`,
      protocolVersion: 1,
      serverUrl: `http://127.0.0.1:${this.service!.port}`,
      authPolicy: "anonymous",
      roomPolicy: dropIn ? "drop-in" : "invite-or-public",
      maxClients,
      // 关闭标签的游玩者不需要长期持有座位；回合制座位等待。
      reconnectSeconds: dropIn ? 15 : 120,
      // 游戏本身的规则在玩家浏览器中运行；服务从不加载。
      adapterId: lockstep ? LOCKSTEP_ADAPTER_ID : owned ? OWNER_ADAPTER_ID : adapterId === "custom" ? HOST_ADAPTER_ID : adapterId,
      ...(tickMs === undefined ? {} : { tickMs }),
    };
    this.service!.registerLocalDeployment(config);
    return config;
  }

  /**
   * 在 OhMyGame 重启后，重新注册游戏本地部署，在服务现在的地址，并重新从 rulesFile 上载它自己的规则。除了为游戏编写的部署外，其他任何其它的都留给了您。
   */
  async restore(gameId: string, config: MultiplayerManifestConfig, rulesFile?: string): Promise<MultiplayerManifestConfig | undefined> {
    if (config.gameId !== gameId || !config.deploymentId.startsWith("local-") || !LOCAL_ADAPTER_IDS.includes(config.adapterId ?? "")) return undefined;
    const adapterId = config.adapterId === HOST_ADAPTER_ID || config.adapterId === LOCKSTEP_ADAPTER_ID ? "custom" : (config.adapterId as LocalGameAdapterId);
    const restored = await this.configure(gameId, adapterId, {
      maxClients: config.maxClients,
      dropIn: config.roomPolicy === "drop-in",
      // 部署会保持它如何运行规则；再次设置游戏可能会改变它。
      lockstep: config.adapterId === LOCKSTEP_ADAPTER_ID,
      ...(config.adapterId === OWNER_ADAPTER_ID && config.tickMs !== undefined ? { tickMs: config.tickMs } : {}),
    }, rulesFile);
    return sameMultiplayerConfig({ ...config, serverUrl: restored.serverUrl }, restored) ? restored : undefined;
  }

  /**
   * 本地服务的测试账户，为游戏保存和领导板，必要时开始服务，它们持续到 OhMyGame 退出，如房间。
   */
  async gameServices(gameId: string): Promise<LocalGameServices> {
    const base = await this.ensureService();
    return { account: { issuer: base }, cloud: { serverUrl: `${base}/`, gameId } };
  }

  /** 启动共享本地服务一次；解决地址。 */
  private async ensureService(): Promise<string> {
    if (!this.starting) {
      this.starting = (async () => {
        const { createMultiplayerServer, MemoryGameDataStore } = await import("@ohmygame/server");
        this.service = createMultiplayerServer({
          deployments: [],
          adapters: BUILT_IN_ADAPTERS,
          auth: { guestSecret: randomBytes(32).toString("hex") },
          databasePath: ":memory:",
          host: "127.0.0.1",
          port: await availablePort(this.preferredPort),
          allowLocalhost: true,
          logger: false,
          // 本地游戏在测试玩家中签名，并在这里保持保存和分数，作为记忆。
          gameData: { store: new MemoryGameDataStore() },
          localAccounts: true,
        });
        await this.service.start();
      })().catch(async (cause) => {
        await this.service?.stop();
        this.service = undefined;
        this.starting = undefined;
        throw cause;
      });
    }
    await this.starting;
    return `http://127.0.0.1:${this.service!.port}`;
  }

  async close(): Promise<void> {
    await this.starting?.catch(() => {});
    await this.service?.stop();
    this.service = undefined;
    this.starting = undefined;
  }
}
