import type {
  LibrarySourceItem,
  LibrarySourceResults,
  LibrarySourceSearchRequest,
} from "@/shared/contracts/contracts.js";
import { searchLibrarySource } from "@/renderer/api/api.js";

/** 当一个源的表单不表示（`cacheSeconds`）时，再次显示一个源的浏览时间有多长。 */
export const SOURCE_CACHE_SECONDS = 10 * 60;
/** 浏览保留，最近使用；结果可能带声音，因此没有。 */
export const SOURCE_BROWSES_KEPT = 20;

/** 浏览插件的来源，并加载所有页。 */
export interface SourceBrowse {
  items: LibrarySourceItem[];
  next?: string | undefined;
  /** 当复求时。 */
  expires: number;
  /** 标签左侧时页滚动的位置。 */
  scrollTop?: number;
}

/** 搜索一个来源，在项目中素材显示它。 */
type SourceSearch = Omit<LibrarySourceSearchRequest, "cursor"> & { projectId: string };

// 对于页面的这一会话，一个源的浏览（没有搜索单词，按类型）在其标签出现时会回来，或者库页面，而不是再次询问插件，它可能会根据限制来计算请求或得出新的结果。
// 寻与语总问。
// 仅显示的被保存，从未写到任何地方。
const browses = new Map<string, SourceBrowse>();
const searching = new Map<string, Promise<LibrarySourceResults>>();

// 这三个地图都以自有项目和源头开始键。
const searchKey = ({ projectId, source, media, collection, query }: SourceSearch) =>
  JSON.stringify([projectId, source, media ?? null, collection ?? null, query]);
const isBrowse = (request: SourceSearch) => request.query === "";

/** 浏览显示在前面，还没有停止；从来没有用文字搜索。 */
export function cachedSourceBrowse(
  request: SourceSearch,
  now = Date.now(),
): SourceBrowse | undefined {
  if (!isBrowse(request)) return undefined;
  const key = searchKey(request);
  const browse = browses.get(key);
  if (!browse) return undefined;
  browses.delete(key);
  if (now >= browse.expires) return undefined;
  browses.set(key, browse);
  return browse;
}

/**
 * 搜索的第一页，从插件中；为 `cacheSeconds` 保留浏览。在运行时左侧的标签不会停止它，而同时询问的标签会等待同样的请求。
 */
export function runSourceSearch(
  request: SourceSearch,
  cacheSeconds = SOURCE_CACHE_SECONDS,
): Promise<LibrarySourceResults> {
  const key = searchKey(request);
  const running = searching.get(key);
  if (running) return running;
  const { projectId, ...asked } = request;
  const search = searchLibrarySource(projectId, asked)
    .then((results) => {
      if (searching.get(key) === search && isBrowse(request) && cacheSeconds > 0)
        keep(key, {
          items: results.items,
          next: results.next,
          expires: Date.now() + cacheSeconds * 1000,
        });
      return results;
    })
    .finally(() => { if (searching.get(key) === search) searching.delete(key); });
  searching.set(key, search);
  return search;
}

/** 将后页的结果或滚动位置添加到一个保持浏览中。 */
export function updateSourceBrowse(
  request: SourceSearch,
  change: Partial<Omit<SourceBrowse, "expires">>,
): void {
  if (!isBrowse(request)) return;
  const key = searchKey(request);
  const browse = browses.get(key);
  if (browse) browses.set(key, { ...browse, ...change });
}

/** 丢弃此项目的浏览，等待搜索和过滤，当其源头消失时。 */
export function forgetSourceSearches(projectId: string, keep: (source: string) => boolean): void {
  for (const map of [browses, searching, sourceMedia]) {
    for (const key of map.keys()) {
      const [project, source] = JSON.parse(key) as [string, string];
      if (project === projectId && !keep(source)) map.delete(key);
    }
  }
}

/** 项目源选项卡中最后选择的媒体或收藏类型。 */
export const sourceMedia = new Map<string, string>();
export const sourceMediaKey = (projectId: string, source: string) => JSON.stringify([projectId, source]);

function keep(key: string, browse: SourceBrowse): void {
  browses.delete(key);
  browses.set(key, browse);
  for (const oldest of browses.keys()) {
    if (browses.size <= SOURCE_BROWSES_KEPT) break;
    browses.delete(oldest);
  }
}
