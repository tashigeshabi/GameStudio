import type { AgentModelRef } from "@/shared/contracts/contracts.js";

/** 上次使用的模型：如果它有一个，它的思维水平，以及是否快速模式已经启用。 */
export interface RecentModel extends AgentModelRef {
  level?: string;
  fastMode?: true;
}

const RECENT_MODELS_KEY = "ohmygame:recent-models";
const RECENT_MODELS_LIMIT = 8;

/** 采摘者最近选择的模型，最新，每个都最后使用级别。 */
export function loadRecentModels(storage: Pick<Storage, "getItem"> | undefined = globalThis.localStorage): RecentModel[] {
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(RECENT_MODELS_KEY) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((item): RecentModel[] => {
      if (!item || typeof item.provider !== "string" || typeof item.id !== "string") return [];
      return [{ provider: item.provider, id: item.id, ...(typeof item.level === "string" ? { level: item.level } : {}), ...(item.fastMode === true ? { fastMode: true as const } : {}) }];
    }).slice(0, RECENT_MODELS_LIMIT);
  } catch {
    return [];
  }
}

/** 将每个模型依次移动到前方，所以最后给定的模型先结束。 */
export function rememberModels(
  entries: RecentModel[],
  storage: Pick<Storage, "getItem" | "setItem"> | undefined = globalThis.localStorage,
): void {
  let recents = loadRecentModels(storage);
  for (const entry of entries) {
    recents = [entry, ...recents.filter((item) => item.provider !== entry.provider || item.id !== entry.id)].slice(0, RECENT_MODELS_LIMIT);
  }
  try { storage?.setItem(RECENT_MODELS_KEY, JSON.stringify(recents)); } catch { /* 存储全或封：最近是方便。 */ }
}
