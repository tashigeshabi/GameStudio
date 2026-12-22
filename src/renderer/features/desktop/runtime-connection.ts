import { useSyncExternalStore } from "react";
import type { DesktopRuntimeState } from "@/shared/contracts/desktop-runtime.js";

const WEB_RUNTIME: DesktopRuntimeState = {
  status: "ready",
  generation: 0,
  recovered: false,
};
/** 订阅者集合 */
const listeners = new Set<() => void>();
/** 当前运行时状态快照；在桌面应用中，它会随着服务的重启而更新。 */
let snapshot: DesktopRuntimeState = WEB_RUNTIME;
/** 运行时状态的最新已知生成号；在桌面应用中，它会随着服务的重启而更新。 */
let readyGeneration = 0;
/** 初始化运行时连接的 Promise；在桌面应用中，它会随着服务的重启而更新。 */
let initialization: Promise<void> | undefined;

/**
 * 连接到桌面应用启动的服务。使用 `followService` false，页面会保留它得到的地址，并且不会跟随服务的重启。
 */
export function initializeRuntimeConnection({ followService = true }: { followService?: boolean } = {}): Promise<void> {
  return initialization ??= initialize(followService);
}

/** 建立运行时连接的初始状态，并可选地开始跟踪桌面服务变化 */
async function initialize(followService: boolean): Promise<void> {
  const desktop = window.ohMyGameDesktop;
  if (!desktop) return;
  snapshot = {
    ...WEB_RUNTIME,
    runtime: { url: desktop.runtime.daemonUrl, token: desktop.runtime.token },
  };
  if (!followService || !desktop.runtimeService) return;
  /** 用来检查查询期间是否已收到状态事件；只有没收到事件时，才用查询结果更新，避免较旧的查询结果覆盖新事件。 */
  let events = 0;
  desktop.runtimeService.onState((state) => {
    events++;
    updateRuntimeConnection(state);
  });
  try {
    const state = await desktop.runtimeService.state();
    if (events === 0) updateRuntimeConnection(state);
  } catch { /* 如果国家请求失败，预装地址仍然可用。 */ }
}

export function updateRuntimeConnection(state: DesktopRuntimeState): void {
  if (state.generation < snapshot.generation) return;
  snapshot = state;
  if (state.status === "ready") readyGeneration = state.generation;
  for (const listener of listeners) listener();
}

export function runtimeConnection(): DesktopRuntimeState {
  return snapshot;
}
export function subscribeRuntimeConnection(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function useRuntimeConnection(): DesktopRuntimeState {
  return useSyncExternalStore(
    subscribeRuntimeConnection,
    runtimeConnection,
    runtimeConnection,
  );
}

/** 恢复后刷新请求，同时保留视图及其未保存的输入。 */
export function useReadyRuntimeGeneration(): number {
  return useSyncExternalStore(subscribeRuntimeConnection, lastReadyGeneration, lastReadyGeneration);
}

function lastReadyGeneration(): number { return readyGeneration; }
