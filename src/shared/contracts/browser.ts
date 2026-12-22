import type { WebGamePreviewLayout } from "@/shared/preview/web-game-player.js";

export const PLUGIN_BROWSER_LIMIT = 5;
export const PLUGIN_BROWSER_WINDOW_MS = 10_000;

// 内置浏览器：一个项目的标签，显示在桌面应用的浏览器面板中。页面除了应用和游戏预览之外，还分享自己的一个持续会话，所以签入会持续跨项目并重启。

/** 一个标签作为桌面应用报告它。一个没有 URL 的标签显示新tab 页面。 */
export interface BrowserTab {
  id: string;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  /** 页面图标，作为页面本身给出的 URL。 */
  favicon?: string;
  /** 为什么这页没有装，当它没有。 */
  error?: string;
}

export interface BrowserState {
  projectId: string;
  tabs: BrowserTab[];
  active?: string;
}

/** 标签会一直覆盖重启的。 */
export interface SavedBrowserTab {
  id: string;
  url: string;
  title: string;
}

/** 此人在一个项目中访问的一个新网站。 */
export interface BrowserVisit {
  url: string;
  title: string;
  count: number;
  /** 最后一次访问的 ISO 时间。 */
  last: string;
}

/** 一个项目的浏览器，保存在应用的数据中，从未保存在项目目录中。 */
export interface ProjectBrowser {
  tabs: SavedBrowserTab[];
  active?: string;
  visits: BrowserVisit[];
}

export interface BrowserShortcut {
  title: string;
  url: string;
}

export const BROWSER_SEARCH_ENGINES = [
  "bing",
  "google",
  "baidu",
  "duckduckgo",
] as const;
export type BrowserSearchEngine = (typeof BROWSER_SEARCH_ENGINES)[number];

/** 浏览器设置每个项目共享。 */
export interface BrowserSettings {
  shortcuts: BrowserShortcut[];
  searchEngine: BrowserSearchEngine;
  hiddenPluginShortcuts: string[];
}

/** 插件添加到新tab页面的快捷键。 */
export interface PluginBrowserShortcut extends BrowserShortcut {
  plugin: string;
  pluginTitle: string;
}

export const BROWSER_MAX_TABS = 20;
export const BROWSER_MAX_SHORTCUTS = 24;
export const BROWSER_MAX_HIDDEN_PLUGIN_SHORTCUTS = 200;
export const BROWSER_MAX_VISITS = 200;
export const BROWSER_MAX_URL_LENGTH = 4_000;

const SEARCH_URLS: Record<BrowserSearchEngine, string> = {
  bing: "https://www.bing.com/search?q=",
  google: "https://www.google.com/search?q=",
  baidu: "https://www.baidu.com/s?wd=",
  duckduckgo: "https://duckduckgo.com/?q=",
};

/** 浏览器是否可以打开 URL：仅网页。 */
export function isBrowserUrl(value: string): boolean {
  if (value.length > BROWSER_MAX_URL_LENGTH) return false;
  try {
    const url = new URL(value);
    return (
      (url.protocol === "https:" || url.protocol === "http:") &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

/**
 * 所输入的地址框会打开什么： URL 的原样，一个主机（`example.com`， `localhost:5173`） 超过 https，或 http 的本地地址框，以及其它的搜索。
 */
export function browserAddress(
  input: string,
  engine: BrowserSearchEngine,
): string {
  const text = input.trim();
  if (!text) return "";
  if (/^https?:\/\//i.test(text))
    return isBrowserUrl(text) ? new URL(text).href : searchUrl(text, engine);
  if (!/\s/.test(text)) {
    const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(text);
    const host =
      /^([a-z0-9-]+\.)+[a-z]{2,}(:\d+)?(\/.*)?$/i.test(text) ||
      /^(\d{1,3}\.){3}\d{1,3}(:\d+)?(\/.*)?$/.test(text);
    if (local || host) {
      const url = `${local ? "http" : "https"}://${text}`;
      if (isBrowserUrl(url)) return new URL(url).href;
    }
  }
  return searchUrl(text, engine);
}

function searchUrl(text: string, engine: BrowserSearchEngine): string {
  return `${SEARCH_URLS[engine]}${encodeURIComponent(text)}`;
}

/** 桌面应用的浏览器面板侧面。 */
export interface DesktopBrowserBridge {
  clearData(): Promise<void>;
  /** 在面板中显示一个项目的浏览器，第一次打开其保存的标签。 */
  attach(
    projectId: string,
    attachment: string,
    layout: WebGamePreviewLayout,
    saved: ProjectBrowser,
    labels: BrowserMenuLabels,
  ): Promise<BrowserState>;
  /** 渲染器已完成恢复标签，正在监听更改。 */
  ready(projectId: string, attachment: string): Promise<void>;
  layout(
    projectId: string,
    attachment: string,
    layout: WebGamePreviewLayout,
  ): Promise<void>;
  /** 面板不见了；项目的标签贴近了。 */
  detach(projectId: string, attachment: string): Promise<void>;
  /** 活动页面当前框架为 JPEG，以在菜单覆盖时站立。 */
  capture(projectId: string): Promise<Uint8Array>;
  /** 在新标签页上打开一个标签，而不包含 URL；新标签成为活动标签。 */
  open(projectId: string, url?: string): Promise<BrowserState>;
  navigate(projectId: string, tabId: string, url: string): Promise<void>;
  select(projectId: string, tabId: string): Promise<void>;
  close(projectId: string, tabId: string): Promise<void>;
  back(projectId: string, tabId: string): Promise<void>;
  forward(projectId: string, tabId: string): Promise<void>;
  /** 重新加载，或停止仍在加载的页面。 */
  reload(projectId: string, tabId: string, stop?: boolean): Promise<void>;
  onState(listener: (state: BrowserState) => void): () => void;
  /** 个人在页面有焦点时按下浏览器快捷键。 */
  onCommand(
    listener: (projectId: string, command: BrowserCommand) => void,
  ): () => void;
}

/** 页面的上下文菜单，以应用语言写成。 */
export interface BrowserMenuLabels {
  openLinkInNewTab: string;
  copyLink: string;
  back: string;
  forward: string;
  reload: string;
  inspect: string;
}

export function isBrowserMenuLabels(
  value: unknown,
): value is BrowserMenuLabels {
  if (typeof value !== "object" || value === null) return false;
  const labels = value as Record<string, unknown>;
  return (
    [
      "openLinkInNewTab",
      "copyLink",
      "back",
      "forward",
      "reload",
      "inspect",
    ] as const
  ).every(
    (key) =>
      typeof labels[key] === "string" && (labels[key] as string).length <= 100,
  );
}

/** 将焦点手放在面板上的页面快捷键。 */
export type BrowserCommand = "focus-address" | "new-tab" | "reveal";
