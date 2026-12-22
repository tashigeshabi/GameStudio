import { language } from "@/renderer/i18n.js";

export const ASSET_SORTS = ["newest", "oldest", "largest", "smallest", "name"] as const;
export type AssetSort = (typeof ASSET_SORTS)[number];
export type AssetPeriod = "all" | "today" | "week" | "month";

/** 排序和时间过滤器读取：画布素材为 `createdAt`，或项目文件为 `modifiedAt`。 */
interface DatedAsset {
  path: string;
  size: number;
  assetId?: string;
  createdAt?: string;
  modifiedAt?: string;
}

const DAY = 24 * 60 * 60 * 1000;
const names = new Intl.Collator(language, { numeric: true, sensitivity: "base" });

function assetTime(asset: DatedAsset): number | undefined {
  const time = Date.parse(asset.createdAt ?? asset.modifiedAt ?? "");
  return Number.isFinite(time) ? time : undefined;
}

function compareAssets(left: DatedAsset, right: DatedAsset, sort: AssetSort): number {
  if (sort === "largest") return right.size - left.size;
  if (sort === "smallest") return left.size - right.size;
  if (sort === "name") return names.compare(left.path.split("/").at(-1)!, right.path.split("/").at(-1)!);
  const leftTime = assetTime(left);
  const rightTime = assetTime(right);
  // 不明日期的素材在两端均停留。
  if (leftTime === undefined || rightTime === undefined) return Number(leftTime === undefined) - Number(rightTime === undefined);
  return sort === "newest" ? rightTime - leftTime : leftTime - rightTime;
}

/** 排序副本。等价素材会保持一个顺序，因此列表重载时不会换牌。 */
export function sortAssets<T extends DatedAsset>(assets: readonly T[], sort: AssetSort): T[] {
  return [...assets].sort((left, right) => compareAssets(left, right, sort) || (left.assetId ?? left.path).localeCompare(right.assetId ?? right.path));
}

/** 不明日期的素材在每一期间之外，但“全部”除外。 */
export function inAssetPeriod(asset: DatedAsset, period: AssetPeriod = "all", now = Date.now()): boolean {
  if (period === "all") return true;
  const time = assetTime(asset);
  if (time === undefined) return false;
  return time >= (period === "today" ? new Date(now).setHours(0, 0, 0, 0) : now - (period === "week" ? 7 : 30) * DAY);
}

/** 月日为瓦，与年非此。 */
export function assetShortDate(asset: DatedAsset, now = Date.now()): string | undefined {
  const time = assetTime(asset);
  if (time === undefined) return undefined;
  const year = new Date(time).getFullYear() === new Date(now).getFullYear() ? undefined : "numeric";
  return new Intl.DateTimeFormat(language, { year, month: "short", day: "numeric" }).format(time);
}

/** 素材细节的日期和时间。 */
export function assetDateTime(asset: DatedAsset): string | undefined {
  const time = assetTime(asset);
  return time === undefined ? undefined : new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" }).format(time);
}
