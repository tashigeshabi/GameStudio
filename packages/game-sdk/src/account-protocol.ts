// 游戏， OhMyGame 账户服务以及游戏服务之间的合同，用于在其中签名玩家。 docs/game-sign-in.md 描述了账户服务提供的终点。
import { isRecord } from "./multiplayer-protocol.js";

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
export function gameTokenAudience(gameId: string): string {
  return `ohmygame:game:${gameId}`;
}

function isOrigin(value: unknown, allowLocalhost: boolean): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    return (url.protocol === "https:" || (allowLocalhost && loopback && url.protocol === "http:")) &&
      url.origin === value.replace(/\/$/, "");
  } catch {
    return false;
  }
}

export function isGameAccountConfig(
  value: unknown,
  options: { allowLocalhost?: boolean } = {},
): value is GameAccountConfig {
  if (!isRecord(value) || Object.keys(value).some((key) => key !== "issuer" && key !== "hostOrigins")) return false;
  const local = options.allowLocalhost === true;
  if (typeof value.issuer !== "string") return false;
  try {
    const issuer = new URL(value.issuer);
    if (!isOrigin(issuer.origin, local) || issuer.username || issuer.password || issuer.search || issuer.hash) return false;
  } catch {
    return false;
  }
  return value.hostOrigins === undefined ||
    (Array.isArray(value.hostOrigins) && value.hostOrigins.length <= 8 && value.hostOrigins.every((origin) => isOrigin(origin, local)));
}

export function isOhMyGamePlayer(value: unknown): value is OhMyGamePlayer {
  return isRecord(value) &&
    typeof value.id === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(value.id) &&
    typeof value.name === "string" && value.name.length <= 100;
}
