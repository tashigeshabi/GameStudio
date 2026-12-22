import { createContext, type ReactNode, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { t } from "@/renderer/i18n.js";

/** Windows 在此不绘制自己的标题栏：该应用设置窗口对其内容的控制。 */
export function hasWindowsWindowControls(): boolean {
  return window.ohMyGameDesktop?.platform === "win32" && !!window.ohMyGameDesktop.windowControls;
}

/** 将应用菜单放入应用的语言。语言更改后会重新加载页面，然后再次发送。 */
export function sendApplicationMenuLabels(): void {
  void window.ohMyGameDesktop?.windowMenu?.setLabels(t("windowMenu", { returnObjects: true })).catch(() => undefined);
}

// 一种本土模式使得它以外的一切变得惰性，包括窗口按钮。
export const WindowControlsModal = createContext<((dialog: HTMLDialogElement | null) => void) | undefined>(undefined);

export function DesktopWindowFrame({ children }: { children: ReactNode }) {
  const [modal, setModal] = useState<HTMLDialogElement | null>(null);
  if (!hasWindowsWindowControls()) return children;

  return <div className="desktop-window-frame">
    <WindowControlsModal.Provider value={setModal}>
      <div className="desktop-window-content">{children}</div>
    </WindowControlsModal.Provider>
    <DesktopWindowControls modal={modal} />
  </div>;
}

// 窗口的控制，位于内容的右上角。页面的行会留在原位，并开始于窗口的顶端；控制不占用空间。
function DesktopWindowControls({ modal }: { modal: HTMLDialogElement | null }) {
  const controls = window.ohMyGameDesktop!.windowControls!;
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    let active = true;
    void controls.state().then((state) => {
      if (active) setMaximized(state.maximized);
    }, () => undefined);
    const stop = controls.onState((state) => setMaximized(state.maximized));
    return () => {
      active = false;
      stop();
    };
  }, [controls]);

  const buttons = <div className="desktop-window-controls">
    <button type="button" aria-label={t("windowControls.minimize")} title={t("windowControls.minimize")}
      onClick={() => void controls.minimize().catch(() => undefined)}>
      <svg className="desktop-window-glyph" viewBox="0 0 10 10" aria-hidden="true"><path d="M.5 5.5h9" /></svg>
    </button>
    <button type="button" aria-label={maximized ? t("windowControls.restore") : t("windowControls.maximize")}
      title={maximized ? t("windowControls.restore") : t("windowControls.maximize")}
      onClick={() => void controls.toggleMaximize().catch(() => undefined)}>
      {maximized
        ? <svg className="desktop-window-glyph" viewBox="0 0 10 10" aria-hidden="true"><path d="M2.5 2.5v-2h7v7h-2" /><rect x=".5" y="2.5" width="7" height="7" /></svg>
        : <svg className="desktop-window-glyph" viewBox="0 0 10 10" aria-hidden="true"><rect x=".5" y=".5" width="9" height="9" /></svg>}
    </button>
    <button type="button" className="desktop-window-close" aria-label={t("windowControls.close")}
      title={t("windowControls.close")} onClick={() => void controls.close().catch(() => undefined)}>
      <svg className="desktop-window-glyph" viewBox="0 0 10 10" aria-hidden="true"><path d="m1 1 8 8m0-8-8 8" /></svg>
    </button>
  </div>;
  return modal ? createPortal(buttons, modal) : buttons;
}
