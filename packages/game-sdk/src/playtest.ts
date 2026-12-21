/**
 * OhMyGame 的 game_use 打开了使用此查询参数的游戏，并将 `globalThis.__OHMYGAME_PLAYTEST__.snapshot()` 读作游戏状态。
 */
export const PLAYTEST_PARAMETER = "ohmygamePlaytest";

interface PlaytestBridge {
  snapshot?: () => unknown;
  [method: string]: unknown;
}

type PlaytestScope = { __OHMYGAME_PLAYTEST__?: unknown; location?: { search?: string } };

/** 此页面是否为 OhMyGame 的播放测试之一。 */
export function inPlaytest(scope: PlaytestScope = globalThis as PlaytestScope): boolean {
  try {
    return new URLSearchParams(scope.location?.search ?? "").get(PLAYTEST_PARAMETER) === "1";
  } catch {
    return false;
  }
}

/**
 * 在播放测试中，将 `snapshot` 添加到页面的播放测试桥上，在没有时创建桥。游戏自己的 `snapshot` 会停留：游戏最清楚它显示的内容。返回它再次带走的东西。
 */
export function offerPlaytestSnapshot(snapshot: () => unknown, scope: PlaytestScope = globalThis as PlaytestScope): () => void {
  if (!inPlaytest(scope)) return () => {};
  const existing = scope.__OHMYGAME_PLAYTEST__;
  if (existing !== undefined && (typeof existing !== "object" || existing === null)) return () => {};
  const bridge = (existing ?? {}) as PlaytestBridge;
  if (typeof bridge.snapshot === "function") return () => {};
  bridge.snapshot = snapshot;
  if (existing === undefined) scope.__OHMYGAME_PLAYTEST__ = bridge;
  return () => {
    if (bridge.snapshot !== snapshot) return;
    delete bridge.snapshot;
    if (scope.__OHMYGAME_PLAYTEST__ === bridge && Object.keys(bridge).length === 0) delete scope.__OHMYGAME_PLAYTEST__;
  };
}
