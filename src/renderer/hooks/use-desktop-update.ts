import { useSyncExternalStore } from "react";
import type { DesktopUpdateState } from "@/shared/types/desktop-update.js";
import { t } from "@/renderer/i18n.js";

// 桌面更新器的订阅一次，由侧边栏和About共享，因此两者都显示相同的状态，桥只被问一次。
let current: DesktopUpdateState | null = null;
let unsubscribe: (() => void) | undefined;
const listeners = new Set<() => void>();

function publish(state: DesktopUpdateState | null): void {
  current = state;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const updates = window.ohMyGameDesktop?.updates;
  if (updates && !unsubscribe) {
    let disposed = false;
    // 在第一个查询答案之前到达的事件比它更新。
    let pushed = false;
    const stop = updates.onState((state) => {
      pushed = true;
      publish(state);
    });
    unsubscribe = () => {
      disposed = true;
      stop();
    };
    void updates
      .state()
      .then((state) => {
        if (!disposed && !pushed) publish(state);
      })
      .catch(() => undefined);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    unsubscribe?.();
    unsubscribe = undefined;
    current = null;
  };
}

/** 桌面应用的更新状态，或浏览器中的 null，直到更新者回答。 */
export function useDesktopUpdate(): DesktopUpdateState | null {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => null,
  );
}

/** macOS 上，应用在更新时消失，自己回来。 */
export function installingText(): string {
  return window.ohMyGameDesktop?.platform === "darwin" ? t("settings.about.installingMac") : t("settings.about.installing");
}
