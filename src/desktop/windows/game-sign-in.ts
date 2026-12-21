import type { BrowserWindow, BrowserWindowConstructorOptions } from "electron";
import { openInBrowser } from "./open-in-browser.js";

/**
 * 桌面应用中发布的游戏通过弹出方式将其玩家标记为浏览器（docs/game-sign-in.md）。
 * 应用只打开账户服务在自己窗口的登录页面，因此游戏不能打开任意的应用窗口，其他链接仍然会进入系统浏览器。
 * 弹出必须保持游戏框中的孩子：游戏通过 window.opener 听到它回声。
 */

/** SDK 打开的窗口名称和路径，在 packages/game-sdk/src/account.ts. */
export const GAME_SIGN_IN_WINDOW_NAME = "ohmygame-sign-in";
const AUTHORIZE_PATH = "/v1/game-auth/authorize";

/**
 * 账号服务发布游戏签入：守护进程为他们的名单做出相同的选择，并且只超过 HTTPS。
 */
export function gameSignInIssuer(environment: NodeJS.ProcessEnv): string | undefined {
  const value = environment.OHMYGAME_ACCOUNT_ISSUER ?? environment.CLOUD_API_URL ?? environment.PUBLISH_API_URL;
  if (!value) return undefined;
  try {
    const url = new URL(value.replace(/\/+$/, ""));
    return url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash
      ? url.href.replace(/\/+$/, "")
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 页面是否属于 OhMyGame 本地游戏服务的本地测试登录，本地预览和播放测试中为账户服务。它运行于此计算机，因此它可以打开和导航外部页面可能不包含的地方。
 */
export function isLocalSignInPage(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") &&
      ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) &&
      !url.username && !url.password && url.pathname.startsWith("/v1/game-auth/");
  } catch {
    return false;
  }
}

/** 是否在 SDK 的登录窗口中询问账户服务的登录页。 */
export function isGameSignInRequest(
  details: { url: string; frameName: string },
  issuer: string | undefined,
): boolean {
  if (details.frameName !== GAME_SIGN_IN_WINDOW_NAME) return false;
  if (isLocalSignInPage(details.url)) return true;
  if (!issuer) return false;
  try {
    const url = new URL(details.url);
    const expected = new URL(`${issuer}${AUTHORIZE_PATH}`);
    return url.origin === expected.origin && url.pathname === expected.pathname && !url.username && !url.password;
  } catch {
    return false;
  }
}

/** 普通网页窗口：没有预装或应用访问，像浏览器弹出。 */
export const GAME_SIGN_IN_WINDOW_OPTIONS: BrowserWindowConstructorOptions = {
  width: 480,
  height: 680,
  minWidth: 360,
  minHeight: 480,
  autoHideMenuBar: true,
  webPreferences: {
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
  },
};

/**
 * 签名通过其他网站，如身份提供者，返回游戏的页面，这样窗口就可以访问任意的 HTTPS 页面，它不再打开窗口；他们的链接会到系统浏览器。
 */
export function guardGameSignInWindow(child: BrowserWindow): void {
  const contents = child.webContents;
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) void openInBrowser(url);
    return { action: "deny" };
  });
  // 本地测试签入返回 plain HTTP 到此计算机上的游戏。
  const secureOnly = (event: { preventDefault(): void }, url: string) => {
    if (!/^https:\/\//i.test(url) && !isLocalPage(url)) event.preventDefault();
  };
  contents.on("will-navigate", secureOnly);
  contents.on("will-redirect", secureOnly);
}

function isLocalPage(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  } catch {
    return false;
  }
}
