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
export const CLOUD_NAME_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;
/** 玩家可能保存的键最多，仅存于一局。 */
export const SAVE_MAX_KEYS = 32;
/** 最大的储蓄，以它的 JSON 字节表示。 */
export const SAVE_MAX_BYTES = 64 * 1024;
/** 得分者每分钟可以服从一场比赛。 */
export const SCORE_SUBMITS_PER_MINUTE = 10;
/** 最先行板条目一个请求返回。 */
export const LEADERBOARD_PAGE_MAX = 100;

/**
 * 领队板游戏服务从匹配结果中写出自己，如为内置规则的 match.wins，玩家可以阅读，但不能服从。
 */
export const MATCH_BOARD_PREFIX = "match.";
/**
 * 错误代码在拒绝宾客代号本身时合并- 宾客的答案，因此客户端可以从被拒绝的账户代号中得知它。只有这样，宾客才没有东西可以带。
 */
export const GUEST_TOKEN_REFUSED = "guest_token_refused";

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
export type SaveSummary = Omit<SaveRecord, "value"> & { bytes: number };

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

export function isCloudConfig(value: unknown, options: { allowLocalhost?: boolean } = {}): value is CloudConfig {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const { serverUrl, gameId, ...rest } = value as Record<string, unknown>;
  if (Object.keys(rest).length || typeof serverUrl !== "string" || typeof gameId !== "string") return false;
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(gameId)) return false;
  try {
    const url = new URL(serverUrl);
    const local = options.allowLocalhost === true && url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    return (url.protocol === "https:" || local) && !url.username && !url.password && url.pathname === "/" && !url.search && !url.hash;
  } catch {
    return false;
  }
}
