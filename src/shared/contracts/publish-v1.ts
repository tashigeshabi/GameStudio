import type { PublicationState } from "./contracts.js";

export const PUBLISH_GAME_TITLE_MAX_LENGTH = 200;
export const PUBLISH_ARTIFACT_MAX_BYTES = 100 * 1024 * 1024;
export const PUBLISH_GAME_COVER_PATH = "__ohmygame/cover.webp";

export type PublishListingStatus = "listed" | "unlisted";

/** 在一个文件或目录中，在包装前，它以字节表示大小。 */
export interface PublishContentsEntry {
  path: string;
  bytes: number;
}

/** 出版游戏会包装，不建就读。 */
export interface PublishContents {
  /**
   * `files`：游戏自己的文件，如其出版。 `build`：一个有构建脚本的游戏，从其最后的建设。 `pending`：只有建成后，才知道哪些出版。
   */
  source: "files" | "build" | "pending";
  bytes: number;
  files: number;
  /** 顶级目录和文件，最大第一。 */
  folders: PublishContentsEntry[];
  /** 最大的档案。 */
  largest: PublishContentsEntry[];
}

export interface CommunityAuthor {
  id: string;
  displayName: string;
  avatarUrl?: string;
}

export interface PublishGame {
  id: string;
  publisherId: string;
  title: string;
  description: string;
  /** 游戏页面地址中的当前名称。名称前从 Cloud 版本中缺少。 */
  name?: string;
  /** 裸体游戏，用于嵌入，共享 `pageUrl` 换。 */
  playUrl: string;
  /** 送玩家到的页面：与网站玩家围绕的游戏。 */
  pageUrl?: string;
  currentDeploymentId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PublishDeployment {
  id: string;
  gameId: string;
  artifactSha256: string;
  versionUrl: string;
  coverUrl?: string;
  publishedAt: string;
}

interface PublishCommunityListingBase {
  gameId: string;
  updatedAt: string;
}

export type PublishCommunityListing = PublishCommunityListingBase & (
  | { status: "listed"; listedAt: string }
  | { status: "unlisted"; listedAt: null }
);

export interface PublishCommunityGame {
  id: string;
  title: string;
  description: string;
  deploymentId: string;
  name?: string;
  playUrl: string;
  pageUrl?: string;
  coverUrl?: string;
  publishedAt: string;
  author: CommunityAuthor;
  firstListedAt?: string;
  stats?: CommunityGameStats;
  listingStatus?: PublishListingStatus;
}

export interface CommunityGamesQuery {
  limit?: number;
  excludeGameId?: string;
}

export interface CommunityGameStats {
  /** 自游戏计数后，游戏的输入请求成功。 */
  viewCount: number;
  likeCount: number;
  liked?: boolean;
  /** 评论没有删除，如回复和旧的云服务都省略了。 */
  commentCount?: number;
}

export const COMMUNITY_COMMENT_MAX_LENGTH = 500;

export interface CommunityComment {
  id: string;
  /** 纯文本：显示为文本，绝不显示为 HTML。 */
  body: string;
  createdAt: string;
  /** 其写时评论者如是。 */
  author: CommunityAuthor;
}

export interface CommunityCommentPage {
  /** 最新一档。 */
  comments: CommunityComment[];
  /** 读旧评论；最后一页没有。 */
  nextCursor?: string;
}

export interface CreateCommunityCommentResult {
  comment: CommunityComment;
  commentCount: number;
}

export interface ManagedCommunityGame extends PublishCommunityGame {
  listingStatus: PublishListingStatus;
  updatedAt: string;
}

export interface CommunityProfile {
  author: CommunityAuthor;
  games: ManagedCommunityGame[];
  totalLikes: number;
}

export interface CreatePublishGameRequest {
  title: string;
  description?: string;
}

export type UpdatePublishGameRequest = CreatePublishGameRequest;

export interface CreatePublishDeploymentMetadata {
  artifactSha256: string;
  artifactBytes: number;
}

export interface SetPublishListingRequest {
  status: PublishListingStatus;
}

export interface SetGameNameRequest {
  name: string;
}

export interface GameNameAvailability {
  /** 所存名称：修剪和小写。 */
  name: string;
  available: boolean;
  reason?: "invalid" | "reserved" | "taken";
}

/** 小写字母，数字和内连字符，3到32个字符；云也保留一些名字。 */
export const GAME_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/;
export const GAME_NAME_MAX_LENGTH = 32;

export function normalizeGameName(value: string): string {
  return value.trim().toLowerCase();
}

/** 要共享的地址：游戏的页面，或来自云无页的赤色游戏。 */
export function gameShareUrl(game: { playUrl: string; pageUrl?: string }): string {
  return game.pageUrl ?? game.playUrl;
}

/** 游戏的作品保存了多少。 */
export function publicationOf(game: Pick<PublishCommunityGame, "id" | "deploymentId" | "playUrl" | "publishedAt" | "title" | "description" | "name" | "pageUrl">): PublicationState {
  return {
    gameId: game.id,
    deploymentId: game.deploymentId,
    playUrl: game.playUrl,
    publishedAt: game.publishedAt,
    title: game.title,
    description: game.description,
    ...(game.name ? { name: game.name } : {}),
    ...(game.pageUrl ? { pageUrl: game.pageUrl } : {}),
  };
}

/** 游戏的新页名，如云回音重命名。 */
export interface GameRename {
  gameId: string;
  name?: string;
  pageUrl?: string;
}

/** 游戏是否在网站有其页面，<site>/g/<name>，而不是仅仅其裸露的游戏地址。 */
export function hasGamePage(game: { name?: string; pageUrl?: string }): boolean {
  return Boolean(game.name && game.pageUrl?.endsWith(`/g/${game.name}`));
}

/** 一本有游戏新版网页名称的出版物，如果它仍然是游戏的。 */
export function withRename(publication: PublicationState, renamed: GameRename): PublicationState {
  if (publication.gameId !== renamed.gameId) return publication;
  return { ...publication, ...(renamed.name ? { name: renamed.name } : {}), ...(renamed.pageUrl ? { pageUrl: renamed.pageUrl } : {}) };
}

/** 人读时的地址： ohmygame.ai / g/zombie 为 https://www.ohmygame.ai/g/zombie. */
export function readableUrl(url: string): string {
  return url.replace(/^https:\/\/(www\.)?/, "").replace(/\/$/, "");
}

export interface CreatePublishDeploymentResult {
  deployment: PublishDeployment;
  game: PublishGame;
}


export type PublishErrorCode =
  | "authentication_required"
  | "visitor_invalid"
  | "rate_limited"
  | "origin_not_allowed"
  | "unavailable"
  | "not_found"
  | "validation_failed"
  | "conflict"
  | "idempotency_conflict"
  | "artifact_invalid"
  | "artifact_too_large"
  | "name_invalid"
  | "name_reserved"
  | "name_taken"
  | "internal_error";

export interface PublishApiError {
  error: {
    code: PublishErrorCode;
    message: string;
    requestId: string;
  };
}
