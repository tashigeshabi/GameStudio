export const MODELS_CHANGED_EVENT = "ohmygame-models-changed";

// 每个渲染器一个频道，这样发送者就不会接收到自己的广播。
let channel: BroadcastChannel | undefined;
let subscribers = 0;
function modelChannel() {
  if (window.BroadcastChannel) channel ??= new window.BroadcastChannel(MODELS_CHANGED_EVENT);
  return channel;
}
function closeUnusedChannel() {
  if (subscribers) return;
  channel?.close();
  channel = undefined;
}
export function notifyAgentModelsChanged(): void {
  window.dispatchEvent(new Event(MODELS_CHANGED_EVENT));
  modelChannel()?.postMessage(null);
  closeUnusedChannel();
}

/** 遵循在此渲染器或另一个窗口中所做的模型修改。 */
export function subscribeAgentModelsChanged(listener: () => void): () => void {
  subscribers++;
  modelChannel()?.addEventListener("message", listener);
  window.addEventListener(MODELS_CHANGED_EVENT, listener);
  return () => {
    channel?.removeEventListener("message", listener);
    subscribers--;
    closeUnusedChannel();
    window.removeEventListener(MODELS_CHANGED_EVENT, listener);
  };
}

/** 云配额和 CLI 证书可以在此应用之外更改。在设置页面可见时检查它们。 */
export function followProviderSettings(load: () => Promise<void>) {
  let timer: number | undefined;
  let active = true, running = false, dirty = false;
  const refresh = async () => {
    dirty = true;
    if (running) return;
    running = true;
    try {
      while (active && dirty && !document.hidden) {
        dirty = false;
        await load();
      }
    } finally { running = false; }
  };
  const visibility = () => {
    window.clearInterval(timer);
    if (!document.hidden) {
      timer = window.setInterval(refresh, 30_000);
      void refresh();
    }
  };
  const unsubscribe = subscribeAgentModelsChanged(refresh);
  window.addEventListener("focus", refresh);
  document.addEventListener("visibilitychange", visibility);
  visibility();
  return () => {
    active = false;
    window.clearInterval(timer);
    unsubscribe();
    window.removeEventListener("focus", refresh);
    document.removeEventListener("visibilitychange", visibility);
  };
}
