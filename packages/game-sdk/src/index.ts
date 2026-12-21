// 多人游戏使用独立入口 @ohmygame/game-sdk/multiplayer，未使用该功能的游戏无需加载房间客户端。此处不得导入 multiplayer-client。
import { browserAccountEnvironment, OhMyGameAccount, type AccountEnvironment, type GameAuth } from "./account.js";
import { isGameAccountConfig } from "./account-protocol.js";
import { OhMyGameError } from "./errors.js";
import { browserStorage, type IdentityProvider } from "./identity.js";
import { CloudLeaderboard, cloudPlayer, CloudStorage, type GameLeaderboard, type GameStorage } from "./cloud.js";
import { isCloudConfig, type CloudConfig } from "./cloud-protocol.js";
import {
  isMultiplayerManifestConfig,
  isRecord,
  type MultiplayerManifestConfig,
} from "./multiplayer-protocol.js";

export { isOhMyGameError, OhMyGameError, type OhMyGameErrorCode } from "./errors.js";
export type { GameAuth } from "./account.js";
export type { GameLeaderboard, GameStorage } from "./cloud.js";
export {
  isCloudConfig,
  LEADERBOARD_PAGE_MAX,
  SAVE_MAX_BYTES,
  SAVE_MAX_KEYS,
  SCORE_SUBMITS_PER_MINUTE,
  type CloudConfig,
  type LeaderboardEntry,
  type LeaderboardOrder,
  type PlayerScore,
  type ScoreResult,
} from "./cloud-protocol.js";
export {
  gameTokenAudience,
  isGameAccountConfig,
  type GameAccountConfig,
  type OhMyGamePlayer,
} from "./account-protocol.js";
export { GuestIdentity, type GuestIdentityOptions, type IdentityProvider } from "./identity.js";
export {
  defineGame,
  defineRealtimeGame,
  type ClientAction,
  type ClientInput,
  type ClientMoves,
  type PlayerAction,
  type RealtimeGameContext,
  type RealtimeGameDefinition,
  type GameContext,
  type GameDefinition,
  type GameResult,
  type MoveContext,
  type MoveDefinition,
  type MoveFunction,
  type MoveOptions,
} from "./define-game.js";

export interface InitOptions {
  /**
   * 游戏的明细表，或加载何处。默认在页面旁边的 manifest.json， OhMyGame 写和发布检查。
   */
  manifest?: { multiplayer?: unknown; account?: unknown; cloud?: unknown } | string | URL;
  /**
   * 玩家是哪个游戏服务，代替 game.auth 中的 OhMyGame 账户。没有这两个，允许客人使用的部署。
   */
  identity?: IdentityProvider;
  /** 仅用于回转开发，从未用于发布部署。 */
  allowLocalhost?: boolean;
  /** @internal 浏览器站台进行测试。 */
  accountEnvironment?: AccountEnvironment;
  /** @internal 在浏览器中保存保存的地方；测试通过自己的。 */
  storage?: Storage;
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
  /** @internal 玩家身份从init，用于 SDK 自己的模块。 */
  readonly identity?: IdentityProvider;
  /** @internal 是否允许回转部署。 */
  readonly allowLocalhost?: boolean;
}

/** 读取游戏的配置一次；每个 SDK 特性都从它返回的内容开始。 */
export async function init(options: InitOptions = {}): Promise<OhMyGame> {
  const manifest = typeof options.manifest === "object" && !(options.manifest instanceof URL)
    ? options.manifest
    : await loadManifest(options.manifest);
  const declared = manifest.multiplayer;
  if (declared !== undefined && !isMultiplayerManifestConfig(declared, { allowLocalhost: options.allowLocalhost }))
    throw new OhMyGameError(
      "not_configured",
      options.allowLocalhost || !isMultiplayerManifestConfig(declared, { allowLocalhost: true })
        ? "The multiplayer deployment in manifest.json is invalid."
        : "This multiplayer deployment runs on this computer only. Pass allowLocalhost: true for local playtests.",
    );
  const account = manifest.account;
  if (account !== undefined && !isGameAccountConfig(account, { allowLocalhost: options.allowLocalhost }))
    throw new OhMyGameError("not_configured", "The account settings in manifest.json are invalid.");
  const cloud = manifest.cloud;
  if (cloud !== undefined && !isCloudConfig(cloud, { allowLocalhost: options.allowLocalhost }))
    throw new OhMyGameError("not_configured", "The cloud settings in manifest.json are invalid.");
  const auth = new OhMyGameAccount(account, options.accountEnvironment ?? browserAccountEnvironment());
  // 在登录弹出中，内置将结果交回，窗口关闭；游戏不得从那里开始。
  if ((await auth.start()) === "popup") return new Promise<OhMyGame>(() => {});
  const identity = options.identity ?? (auth.available ? auth : undefined);
  const storage = options.storage ?? browserStorage();
  const player = cloud ? cloudPlayer(cloud, identity, auth, storage) : undefined;
  return {
    multiplayer: declared as MultiplayerManifestConfig | undefined,
    auth,
    storage: new CloudStorage(cloud, player, storage, cloud?.gameId ?? "local"),
    leaderboard: new CloudLeaderboard(cloud, player),
    ...(cloud ? { cloud } : {}),
    identity,
    allowLocalhost: options.allowLocalhost,
  };
}

async function loadManifest(location?: string | URL): Promise<{ multiplayer?: unknown; account?: unknown; cloud?: unknown }> {
  const url = location === undefined
    ? new URL("./manifest.json", typeof document === "undefined" ? undefined : document.baseURI)
    : new URL(location, typeof document === "undefined" ? undefined : document.baseURI);
  let value: unknown;
  try {
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) throw new Error(`manifest.json returned ${response.status}.`);
    value = await response.json();
  } catch (cause) {
    throw new OhMyGameError("not_configured", `Could not load ${url.pathname}. Copy public/manifest.json into the build output.`, { cause });
  }
  if (!isRecord(value)) throw new OhMyGameError("not_configured", "manifest.json must contain a JSON object.");
  return value;
}
