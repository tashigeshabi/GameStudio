import { BrowserWindow, nativeTheme, screen } from "electron";
import { openInBrowser } from "./windows/open-in-browser.js";
import { installZoomShortcuts } from "./menus/application-menu.js";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { DaemonRuntime } from "./ipc/daemon-process.js";
import { pluginFrameNavigationAllowed } from "../shared/plugins/plugin-ui-protocol.js";
import { embedNavigationAllowed, embedOrigin } from "../shared/utils/library-embeds.js";
import { GAME_SIGN_IN_WINDOW_OPTIONS, guardGameSignInWindow, isGameSignInRequest } from "./windows/game-sign-in.js";

const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(moduleDirectory, "../..");

interface CreateWindowOptions {
  runtime: DaemonRuntime;
  preloadPath: string;
  rendererUrl?: string;
  rendererFile?: string;
  rendererHash?: string;
  sidebarVibrancy?: boolean;
  /** 在 Windows 上的应用中绘制窗口的控制，以取代本地所有权栏。 */
  integratedWindowControls?: boolean;
  contentSize?: { width: number; height: number };
  aspectRatio?: number;
  /** 保持窗口控制，并拖动到游戏表面外。 */
  nativeTitleBar?: boolean;
  minWidth?: number;
  minHeight?: number;
  /** 从来没有显示或听到，并保持渲染的同时隐藏，这样它可以被捕获。 */
  hidden?: boolean;
  /**
   * 账户服务的 HTTPS 基础 URL。发布在此窗口设置的游戏，然后可以在弹出时打开其登录页面；参见 game-sign-in.ts。
   */
  gameSignInIssuer?: string;
  /** 在渲染器加载前运行，因此页面可以提前到达窗口。 */
  beforeLoad?: (window: BrowserWindow) => void;
}

export function isValidPlaytestViewport(value: unknown): value is { width: number; height: number } {
  if (!value || typeof value !== "object") return false;
  const viewport = value as { width?: unknown; height?: unknown };
  return Number.isInteger(viewport.width) && Number.isInteger(viewport.height) &&
    Number(viewport.width) >= 240 && Number(viewport.width) <= 8192 &&
    Number(viewport.height) >= 240 && Number(viewport.height) <= 8192;
}

function defaultWindowBounds(minWidth = 960, minHeight = 640) {
  const workArea = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const width = Math.min(1200, Math.floor(workArea.width * 0.9));
  const height = Math.min(780, Math.floor(workArea.height * 0.88));
  return {
    width,
    height,
    minWidth: Math.min(minWidth, width),
    minHeight: Math.min(minHeight, height),
    x: workArea.x + Math.round((workArea.width - width) / 2),
    y: workArea.y + Math.round((workArea.height - height) / 2),
  };
}

export async function createDesktopWindow(options: CreateWindowOptions): Promise<BrowserWindow> {
  const rendererTarget = options.rendererUrl
    ? new URL(options.rendererUrl).href
    : options.rendererFile
      ? pathToFileURL(path.resolve(options.rendererFile)).href
      : undefined;
  if (!rendererTarget) throw new Error("A renderer URL or file is required");
  const loadTarget = options.rendererHash ? `${rendererTarget}${options.rendererHash}` : rendererTarget;

  const platformWindowOptions = process.platform === "darwin" && !options.nativeTitleBar
    ? {
        titleBarStyle: "hiddenInset" as const,
        ...(options.sidebarVibrancy ? {
          // 按钮的圆圈在这个框内开始2px，所以y：13将其中心放在42px标题栏的中间（21px），x：13将相同的15px留在左边，如上它们。
          trafficLightPosition: { x: 13, y: 13 },
          backgroundColor: "#00000000",
          transparent: true,
          vibrancy: "sidebar" as const,
          visualEffectState: "active" as const,
        } : {}),
      }
    : process.platform === "win32" && options.integratedWindowControls
      ? { titleBarStyle: "hidden" as const }
    : {};
  const window = new BrowserWindow({
    icon: path.resolve(repositoryRoot, "build/icon.ico"),
    ...(options.contentSize ? {
      ...options.contentSize,
      minWidth: options.minWidth ?? 960,
      minHeight: options.minHeight ?? 640,
      useContentSize: true,
    } : defaultWindowBounds(options.minWidth, options.minHeight)),
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#171717" : "#ffffff",
    show: false,
    ...platformWindowOptions,
    webPreferences: {
      preload: path.resolve(options.preloadPath),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      ...(options.hidden ? { backgroundThrottling: false } : {}),
    },
  });
  if (options.aspectRatio) window.setAspectRatio(options.aspectRatio);
  // 预装要求的是守护进程地址和符号，而不是从其命令行读取，同一用户的其他进程可以读取这些地址和符号。
  // 只有此窗口中的渲染器页面收到它们，而不是嵌入其中的帧或窗口被重定向到的页面。
  // 关闭窗口时，页面仍然询问被销毁，读取其 webContents 将会丢出。
  window.webContents.ipc.on("ohmygame:desktop-runtime", (event) => {
    const frame = event.senderFrame;
    event.returnValue = frame && !window.isDestroyed() && frame === window.webContents.mainFrame && isRendererPage(frame.url, rendererTarget)
      ? { url: options.runtime.url, token: options.runtime.token }
      : null;
  });

  window.webContents.setWindowOpenHandler((details) => {
    if (isGameSignInRequest(details, options.gameSignInIssuer))
      return { action: "allow", overrideBrowserWindowOptions: { ...GAME_SIGN_IN_WINDOW_OPTIONS, parent: window } };
    if (isExternalUrl(details.url)) void openInBrowser(details.url);
    return { action: "deny" };
  });
  window.webContents.on("did-create-window", (child) => guardGameSignInWindow(child));
  installZoomShortcuts(window.webContents);
  window.webContents.on("will-navigate", (event, url) => {
    if (!isRendererPage(url, rendererTarget)) event.preventDefault();
  });
  // 图书馆嵌入的页面，如源的3D查看器，会留在自己的网站：通过链接或服务器重定向到框架内其他地方，被拒绝，其新窗口链接会像任何页面一样在浏览器中打开。
  // 这让一个被命名的网站在应用内部不会成为另一个网站；它不会审查该网站所显示的内容，而是由源代码的插件选择的。
  // 框架没有预装或守护进程标志。
  // 渲染器在加载前会给每个来源命名；只有窗口自己的页面可以。
  const embedded = new Set<string>();
  // 每个帧的当前导航开始的地方，所以一个方向转向被扣到站点，它甚至被设计在帧的第一个负载上。
  const navigationStarts = new Map<number, string>();
  window.webContents.ipc.handle("ohmygame:library-embed", (event, url: unknown) => {
    const frame = event.senderFrame;
    const origin = typeof url === "string" ? embedOrigin(url) : undefined;
    if (!frame || frame !== window.webContents.mainFrame || !isRendererPage(frame.url, rendererTarget) || !origin)
      throw new Error("The Library can only embed an https page");
    embedded.add(origin);
  });
  window.webContents.on("will-frame-navigate", (event) => {
    if (event.isMainFrame || !event.frame) return;
    if (!embedNavigationAllowed(event.frame.url, event.url, embedded)) event.preventDefault();
  });
  window.webContents.on("did-start-navigation", (event) => {
    if (event.isMainFrame || event.isSameDocument || !event.frame) return;
    navigationStarts.set(event.frame.frameTreeNodeId, event.url);
  });
  window.webContents.on("will-redirect", (event) => {
    if (event.isMainFrame || !event.frame) return;
    const start = navigationStarts.get(event.frame.frameTreeNodeId) ?? event.frame.url;
    if (!embedNavigationAllowed(event.frame.url, event.url, embedded) || !embedNavigationAllowed(start, event.url, embedded))
      event.preventDefault();
  });
  // 插件页面的框架会留在自己的插件文件中。
  const pluginUiUrl = options.runtime.pluginUiUrl;
  if (pluginUiUrl)
    window.webContents.on("will-frame-navigate", (event) => {
      if (event.isMainFrame || !event.frame) return;
      if (!pluginFrameNavigationAllowed(event.frame.url, event.url, pluginUiUrl)) event.preventDefault();
    });
  // 隐藏窗口，如智能体玩家的游戏测试，将游戏运行在视线之外，因此也不得被听到。
  if (options.hidden) window.webContents.setAudioMuted(true);
  else window.once("ready-to-show", () => window.show());
  options.beforeLoad?.(window);

  await window.loadURL(loadTarget);

  return window;
}

function isRendererPage(value: string, rendererTarget: string): boolean {
  try {
    const url = new URL(value);
    url.hash = "";
    return url.href === rendererTarget;
  } catch {
    return false;
  }
}

/** 网页，或系统邮件应用的电子邮件地址打开。 */
function isExternalUrl(value: string): boolean {
  try {
    const protocol = new URL(value).protocol;
    return protocol === "http:" || protocol === "https:" || protocol === "mailto:";
  } catch {
    return false;
  }
}

export async function waitForRenderer(url: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(500) });
      if (response.ok) return;
    } catch {
      // Vite 可能还在开始。
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Renderer did not become ready within ${timeoutMs}ms`);
}
