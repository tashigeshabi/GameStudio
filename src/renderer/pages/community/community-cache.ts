import type { CommunityGame } from "@/shared/contracts/contracts.js";
import type { CommunityProfile } from "@/shared/contracts/publish-v1.js";
import type { AuthState } from "@/renderer/features/auth/auth.js";
import { DEFAULT_COMMUNITY_FILTERS, type CommunityFilters } from "./community-filters.js";

/**
 * 社区页上上次加载此窗口。返回一页，或者打开一个在一页上看到的游戏，立即显示这个内容。它属于一个查看器：喜欢和所有者隐藏的作品不会转到另一个账户或一个签名的窗口。
 */
let viewer: string | undefined;
const games = new Map<string, CommunityGame>();
let listIds: string[] | undefined;
let listLoadedAt: number | undefined;
// 概况的总称是它现在的上市游戏喜欢，加上任何超出它们的价值，所以喜欢和删除的游戏不记账而更改。
const profiles = new Map<string, { author: CommunityProfile["author"]; otherLikes: number; ids: string[] }>();
let listFilters: CommunityFilters = { ...DEFAULT_COMMUNITY_FILTERS };
const scrollPositions = new Map<string, number>();

export function communityViewer(state: AuthState): string {
  return state.status === "signed-in" ? `user:${state.user.id}` : "visitor";
}

function forViewer(current: string): void {
  if (viewer === current) return;
  viewer = current;
  games.clear();
  listIds = undefined;
  listLoadedAt = undefined;
  profiles.clear();
}

function keep(list: CommunityGame[]): string[] {
  for (const game of list) games.set(game.id, game);
  return list.map((game) => game.id);
}

function read<T extends CommunityGame>(ids: string[]): T[] {
  return ids.flatMap((id) => {
    const game = games.get(id);
    return game ? [game as T] : [];
  });
}

export function cachedGames(current: string): CommunityGame[] | undefined {
  forViewer(current);
  return listIds && read(listIds);
}

export function keepGames(current: string, list: CommunityGame[]): void {
  forViewer(current);
  listIds = keep(list);
  listLoadedAt = Date.now();
}

/** 读到的列表在页面重新读取之前保持新内容的时间有多长。 */
export const COMMUNITY_REFRESH_AFTER_MS = 60_000;

/** 列表是否在 COMMUNITY_REFRESH_AFTER_MS 内被读取，因此一个页面可以显示它而不再次询问。 */
export function gamesFresh(current: string, now = Date.now()): boolean {
  forViewer(current);
  return listLoadedAt !== undefined && now - listLoadedAt < COMMUNITY_REFRESH_AFTER_MS;
}

/** 游戏从细节，列表或配置，以最后读取为准。 */
export function cachedGame(current: string, gameId: string): CommunityGame | undefined {
  forViewer(current);
  return games.get(gameId);
}

/** 服务前的相关游戏答案：没有此游戏的列表。 */
export function cachedRelatedGames(current: string, gameId: string, limit: number): CommunityGame[] {
  forViewer(current);
  return listIds ? read(listIds.filter((id) => id !== gameId).slice(0, limit)) : [];
}

export function keepGame(current: string, ...list: CommunityGame[]): void {
  forViewer(current);
  keep(list);
}

export function cachedProfile(current: string, authorId: string): CommunityProfile | undefined {
  forViewer(current);
  const profile = profiles.get(authorId);
  if (!profile) return undefined;
  const list = read<CommunityProfile["games"][number]>(profile.ids);
  return { author: profile.author, totalLikes: profile.otherLikes + likes(list), games: list };
}

export function keepProfile(current: string, profile: CommunityProfile): void {
  forViewer(current);
  profiles.set(profile.author.id, {
    author: profile.author,
    otherLikes: profile.totalLikes - likes(profile.games),
    ids: keep(profile.games),
  });
}

function likes(list: CommunityGame[]): number {
  return list.reduce((sum, game) => sum + (game.stats?.likeCount ?? 0), 0);
}

/** 一个页面上的更改，比如一个类似或编辑，所以其他的也显示。 */
export function updateCachedGame(current: string, gameId: string, change: Partial<CommunityGame>): void {
  forViewer(current);
  const game = games.get(gameId);
  if (game) games.set(gameId, { ...game, ...change });
}

export function forgetCachedGame(gameId: string): void {
  games.delete(gameId);
  listIds = listIds?.filter((id) => id !== gameId);
  for (const profile of profiles.values()) profile.ids = profile.ids.filter((id) => id !== gameId);
}

/** 列表的搜索，排序和时间过滤器，在窗口打开时保留。 */
export function cachedListFilters(): CommunityFilters {
  return listFilters;
}

export function keepListFilters(filters: CommunityFilters): void {
  listFilters = filters;
}

export function cachedScrollTop(key: string): number {
  return scrollPositions.get(key) ?? 0;
}

export function keepScrollTop(key: string, top: number): void {
  scrollPositions.set(key, top);
}

/** 测试用的。 */
export function resetCommunityCache(): void {
  viewer = undefined;
  games.clear();
  listIds = undefined;
  listLoadedAt = undefined;
  profiles.clear();
  listFilters = { ...DEFAULT_COMMUNITY_FILTERS };
  scrollPositions.clear();
}
