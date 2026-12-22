import { appName } from "@/shared/config/index.js";
import { BrowserWindow, screen } from "electron";
import {
  GAME_SIGN_IN_WINDOW_OPTIONS,
  guardGameSignInWindow,
  isGameSignInRequest,
} from "./game-sign-in.js";
import { openInBrowser } from "./open-in-browser.js";
import { installZoomShortcuts } from "@/desktop/menus/application-menu.js";

/**
 * 社区游戏人从应用中搬出进入自己的窗口，每场游戏一个，这样他们就可以在浏览时继续玩。
 * 一个窗口显示游戏已发布的页面，其他的则没有：没有预装，沙盒，和在应用播放器的同一会话，所以一个游戏的保存在两个会话之间结转。
 * 它的页面可能不会导航到另一个站点；链接会到系统浏览器，只有账户服务的登录可以打开窗口，如在app中。
 */

/** 发布游戏的地址播放时间为： HTTPS，或从本地出版回转。 */
export function communityPlayUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 2_000) return undefined;
  try {
    const url = new URL(value);
    if (url.username || url.password) return undefined;
    if (url.protocol === "https:") return url.href;
    return url.protocol === "http:" &&
      ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}

/** 窗口的短标题；游戏自己的页面可能更改它。 */
function windowTitle(value: unknown): string {
  return typeof value === "string" && value.trim()
    ? value.trim().slice(0, 200)
    : appName;
}

export class CommunityGameWindows {
  readonly #windows = new Map<string, BrowserWindow>();

  constructor(
    private readonly onChange: (gameId: string, open: boolean) => void,
    /** 账户服务发布游戏签入，一旦网络被知晓。 */
    private readonly signInIssuer: () => string | undefined = () => undefined,
  ) {}

  /** 打开游戏窗口，如果已经打开，则向前移动。 */
  async open(
    gameId: string,
    playUrl: unknown,
    title: unknown,
    near?: BrowserWindow,
  ): Promise<void> {
    const url = communityPlayUrl(playUrl);
    if (!url) throw new Error("Invalid game address");
    const existing = this.#windows.get(gameId);
    if (existing && !existing.isDestroyed()) {
      this.#show(existing);
      return;
    }
    const display =
      near && !near.isDestroyed()
        ? screen.getDisplayMatching(near.getBounds())
        : screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const scale = Math.min(
      1,
      (display.workAreaSize.width * 0.85) / 1280,
      (display.workAreaSize.height * 0.85) / 720,
    );
    const window = new BrowserWindow({
      width: Math.round(1280 * scale),
      height: Math.round(720 * scale),
      useContentSize: true,
      minWidth: 320,
      minHeight: 240,
      show: false,
      title: windowTitle(title),
      autoHideMenuBar: true,
      backgroundColor: "#000000",
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    this.#windows.set(gameId, window);
    this.onChange(gameId, true);
    const contents = window.webContents;
    installZoomShortcuts(contents);
    const origin = new URL(url).origin;
    contents.setWindowOpenHandler((details) => {
      if (isGameSignInRequest(details, this.signInIssuer()))
        return {
          action: "allow",
          overrideBrowserWindowOptions: {
            ...GAME_SIGN_IN_WINDOW_OPTIONS,
            parent: window,
          },
        };
      if (/^https?:\/\//.test(details.url)) void openInBrowser(details.url);
      return { action: "deny" };
    });
    contents.on("did-create-window", (child) => guardGameSignInWindow(child));
    // 游戏留在自己的网站；在浏览器中其它任何打开的地方。
    contents.on("will-navigate", (event, destination) => {
      if (sameOrigin(destination, origin)) return;
      event.preventDefault();
      if (/^https?:\/\//.test(destination)) void openInBrowser(destination);
    });
    contents.on(
      "will-redirect",
      (event, destination, _inPlace, isMainFrame) => {
        if (isMainFrame && !sameOrigin(destination, origin))
          event.preventDefault();
      },
    );
    window.once("ready-to-show", () => this.#show(window));
    window.on("closed", () => {
      if (this.#windows.get(gameId) !== window) return;
      this.#windows.delete(gameId);
      this.onChange(gameId, false);
    });
    try {
      await contents.loadURL(url);
    } catch (error) {
      // 关闭窗口或游戏内部导航可以中断其首个负载。
      if (
        window.isDestroyed() ||
        (error as NodeJS.ErrnoException).code === "ERR_ABORTED"
      )
        return;
      window.destroy();
      throw error;
    }
  }

  isOpen(gameId: string): boolean {
    return this.#windows.has(gameId);
  }

  close(gameId: string): void {
    const window = this.#windows.get(gameId);
    if (window && !window.isDestroyed()) window.close();
  }

  closeAll(): void {
    for (const window of this.#windows.values())
      if (!window.isDestroyed()) window.close();
  }

  #show(window: BrowserWindow): void {
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  }
}

function sameOrigin(value: string, origin: string): boolean {
  try {
    return new URL(value).origin === origin;
  } catch {
    return false;
  }
}
