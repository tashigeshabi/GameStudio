import { useEffect, useLayoutEffect, useRef, useState, type DependencyList, type RefObject } from "react";
import type { DesktopWebGamePreviewBridge, WebGamePlayerBridge, WebGamePreviewLayout } from "@/shared/preview/web-game-player.js";

/** 被按下菜单的静态状态可以维持多久才能进入游戏。 */
const STILL_REUSE_MS = 1500;
/** 风景要等多久才能藏起来。 */
const STILL_WAIT_MS = 500;

/** 土著观点坐落在 DOM 内容之上，所以剪辑后隐藏在覆盖层之下。 */
export function desktopPreviewLayout(element: HTMLElement, visible: boolean): WebGamePreviewLayout {
  const rect = element.getBoundingClientRect();
  let left = Math.max(0, rect.left), top = Math.max(0, rect.top);
  let right = Math.min(window.innerWidth, rect.right), bottom = Math.min(window.innerHeight, rect.bottom);
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const style = getComputedStyle(parent);
    const bounds = parent.getBoundingClientRect();
    if (/(auto|scroll|hidden|clip)/.test(style.overflowX)) { left = Math.max(left, bounds.left); right = Math.min(right, bounds.right); }
    if (/(auto|scroll|hidden|clip)/.test(style.overflowY)) { top = Math.max(top, bounds.top); bottom = Math.min(bottom, bounds.bottom); }
  }
  visible = visible && element.isConnected && right > left && bottom > top;
  if (visible) {
    for (const overlay of document.querySelectorAll<HTMLElement>('[aria-modal="true"], [role="dialog"], [role="menu"], [role="listbox"], [role="alert"], [data-native-preview-overlay]')) {
      const bounds = overlay.getBoundingClientRect();
      if (bounds.width <= 0 || bounds.height <= 0 || getComputedStyle(overlay).visibility === "hidden") continue;
      if (overlay.getAttribute("aria-modal") === "true" || (bounds.left < right && bounds.right > left && bounds.top < bottom && bounds.bottom > top)) {
        visible = false;
        break;
      }
    }
  }
  return { bounds: { x: Math.max(0, left), y: Math.max(0, top), width: Math.max(0, right - left), height: Math.max(0, bottom - top) }, visible };
}

/** 当地人将一个面板放在自己身上，要求它做什么。 */
export interface NativeViewHandle {
  /** 面板是否想要现在显示的视图，在菜单和剪辑被考虑之前。 */
  wanted(): boolean;
  /** 视图中目前框架为 JPEG。 */
  capture(): Promise<Uint8Array>;
  layout(layout: WebGamePreviewLayout): Promise<void>;
  detach(): Promise<void>;
}

/**
 * 保留 `element` 上的本地视图：剪切到它滚动的是什么，隐藏在菜单和对话框下，并保持一个静止的状态，当依赖关系改变或面板消失时， `synchronize` 将它重新显示。
 */
export function useNativeViewPlacement(element: RefObject<HTMLElement | null>, handle: NativeViewHandle, dependencies: DependencyList): { still: string | undefined; synchronize: RefObject<() => void> } {
  const [still, setStill] = useState<string>();
  const view = useRef(handle);
  view.current = handle;
  const synchronize = useRef<() => void>(() => {});
  // 现在仍然显示的，所以它替换的一款被一次性释放：在一个渲染物中两套会让效果的清理只看到最后的，而漏掉第一个。
  const shownStill = useRef<string | undefined>(undefined);
  const showStill = (url: string | undefined) => {
    if (shownStill.current === url) return;
    if (shownStill.current) URL.revokeObjectURL(shownStill.current);
    shownStill.current = url;
    setStill(url);
  };

  useLayoutEffect(() => {
    // 清理属于此附件，即使是在一个渲染交换器项目之后。
    const detach = view.current.detach;
    let animation = 0;
    let last = "";
    let shown = false;
    // 本地视图只能隐藏完整，所以当菜单或对话框覆盖时，游戏的静态会站入而非空板。静态会被人们按下打开菜单的任何内容，所以在菜单出现时就已经准备好了，一旦静态画完后，视图就会隐藏起来。
    let early: { at: number; still: Promise<string | undefined> } | undefined;
    let disposed = false;
    const discard = (still: Promise<string | undefined>) => { void still.then((url) => { if (url) URL.revokeObjectURL(url); }); };
    const takeStill = async () => {
      const jpeg = await view.current.capture().catch(() => undefined);
      if (!jpeg?.length) return undefined;
      const url = URL.createObjectURL(new Blob([jpeg as BlobPart], { type: "image/jpeg" }));
      const image = new Image();
      image.src = url;
      await image.decode?.().catch(() => {});
      return url;
    };
    const prepare = (event: Event) => {
      // 只有控件才能打开菜单或对话框；打字不需要静态。
      if (!shown || !(event.target instanceof Element) || element.current?.contains(event.target)) return;
      if (event instanceof KeyboardEvent && event.key !== "Enter" && event.key !== " " && event.key !== "ArrowDown") return;
      const control = event.target.closest('button, [role="button"], [role="menuitem"], [role="combobox"]');
      if (!control) return;
      // 切换或关闭标签隐藏或保存游戏；只有标签条的菜单覆盖它。
      if (control.closest('[role="tablist"]') && !control.hasAttribute("aria-haspopup")) return;
      if (early) discard(early.still);
      early = { at: performance.now(), still: takeStill() };
    };
    const update = () => {
      if (!element.current) return;
      const layout = desktopPreviewLayout(element.current, view.current.wanted());
      const serialized = JSON.stringify(layout);
      if (serialized === last) return;
      last = serialized;
      const send = () => { if (last === serialized) void view.current.layout(layout).catch(() => {}); };
      const covered = shown && !layout.visible && view.current.wanted();
      shown = layout.visible;
      if (layout.visible) showStill(undefined);
      if (!covered) return send();
      const fresh = early && performance.now() - early.at < STILL_REUSE_MS;
      if (early && !fresh) discard(early.still);
      const pending = fresh ? early!.still : takeStill();
      early = undefined;
      // 静态在屏幕上后隐藏视图，显示后的框架。
      const hide = () => requestAnimationFrame(() => requestAnimationFrame(send));
      let late = false;
      const timer = setTimeout(() => { late = true; hide(); }, STILL_WAIT_MS);
      void pending.then((url) => {
        if (late || disposed || last !== serialized) {
          if (url) URL.revokeObjectURL(url);
          return;
        }
        clearTimeout(timer);
        if (url) showStill(url);
        hide();
      });
    };
    const schedule = () => {
      if (animation) return;
      animation = requestAnimationFrame(() => { animation = 0; update(); });
    };
    synchronize.current = update;
    const resize = new ResizeObserver(schedule);
    for (let parent: Element | null = element.current; parent; parent = parent.parentElement) resize.observe(parent);
    const mutations = new MutationObserver(schedule);
    mutations.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["style", "class", "hidden", "aria-hidden", "aria-modal"] });
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);
    document.addEventListener("pointerdown", prepare, true);
    document.addEventListener("keydown", prepare, true);
    update();
    return () => {
      disposed = true;
      if (early) discard(early.still);
      cancelAnimationFrame(animation);
      resize.disconnect();
      mutations.disconnect();
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
      document.removeEventListener("pointerdown", prepare, true);
      document.removeEventListener("keydown", prepare, true);
      synchronize.current = () => {};
      void detach().catch(() => {});
    };
  }, dependencies);

  useEffect(() => () => {
    if (shownStill.current) URL.revokeObjectURL(shownStill.current);
    shownStill.current = undefined;
  }, []);
  return { still, synchronize };
}

export function DesktopGamePreview({ bridge, refresh, projectId, url, reload, visible, onReady }: {
  bridge: DesktopWebGamePreviewBridge; projectId: string; url: string;
  refresh: WebGamePlayerBridge["refresh"];
  reload: number; visible: boolean; onReady: (element: HTMLElement) => void;
}) {
  const element = useRef<HTMLDivElement>(null);
  const [attachment] = useState(() => crypto.randomUUID());
  const [error, setError] = useState<string>();
  const state = useRef({ visible, error, onReady });
  state.current = { visible, error, onReady };
  const previousReload = useRef(reload);
  const { still, synchronize } = useNativeViewPlacement(element, {
    wanted: () => state.current.visible && !state.current.error,
    capture: () => bridge.capture(projectId),
    layout: (layout) => bridge.layout(projectId, attachment, layout),
    detach: () => bridge.detach(projectId, attachment),
  }, [bridge, projectId, attachment]);

  useLayoutEffect(() => {
    if (!element.current) return;
    let disposed = false;
    setError(undefined);
    const layout = desktopPreviewLayout(element.current, state.current.visible);
    // 共享 attachment/retry 处理，并取消旧的 URLs 或挂载的回调。
    void bridge.attach(projectId, attachment, url, layout).then(async () => {
      if (disposed) return;
      if (previousReload.current !== reload) {
        previousReload.current = reload;
        await refresh(projectId, true);
      }
      if (!disposed && element.current) {
        synchronize.current();
        state.current.onReady(element.current);
      }
    }).catch((cause) => { if (!disposed) setError(cause instanceof Error ? cause.message : String(cause)); });
    return () => { disposed = true; };
  }, [bridge, refresh, projectId, attachment, url, reload]);

  useLayoutEffect(() => { synchronize.current(); }, [visible, error]);

  return <div ref={element} className="preview-frame" data-native-game-preview={projectId}>
    {still && !error ? <img className="preview-frame-still" src={still} alt="" /> : null}
    {error ? <div className="preview-status-panel" role="alert">{error}</div> : null}
  </div>;
}
