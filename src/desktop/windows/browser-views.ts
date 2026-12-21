import { randomUUID } from "node:crypto";
import {
  Menu,
  WebContentsView,
  clipboard,
  session,
  type BaseWindow,
  type BrowserWindow,
  type ContextMenuParams,
  type Input,
  type MenuItemConstructorOptions,
  type Session,
  type WebContents,
} from "electron";
import {
  BROWSER_MAX_TABS,
  isBrowserUrl,
  type BrowserCommand,
  type BrowserMenuLabels,
  type BrowserState,
  type BrowserTab,
  type ProjectBrowser,
} from "../../shared/contracts/browser.js";
import type { WebGamePreviewLayout } from "../../shared/preview/web-game-player.js";
import { installZoomShortcuts } from "../menus/application-menu.js";

/** 页面共享此会话，除了应用和游戏预览，并保持整个重启。 */
export const BROWSER_PARTITION = "persist:ohmygame-browser";

/** 页面可能要求什么，没有提示；其他一切都被拒绝。 */
const ALLOWED_PERMISSIONS = new Set([
  "clipboard-sanitized-write",
  "fullscreen",
  "pointerLock",
]);

interface Tab {
  id: string;
  /** 当标签首次显示页面时创建；新tab页面上的标签没有。 */
  view?: WebContentsView;
  /** 显示标签后加载的页面，或是上次加载的页面。 */
  url: string;
  title: string;
  favicon?: string;
  error?: string;
}

interface Editor extends WebGamePreviewLayout {
  id: string;
  window: BrowserWindow;
  ready?: boolean;
}

interface Project {
  selectionRevision: number;
  labels: BrowserMenuLabels;
  tabs: Tab[];
  popups: Set<BrowserWindow>;
  active?: string;
  editor?: Editor;
  parent?: BaseWindow;
  fullscreen?: boolean;
}

export interface BrowserViewsOptions {
  onState: (state: BrowserState) => void;
  onCommand: (projectId: string, command: BrowserCommand) => void;
  /** 打开另一个应用中要的链接，如 mailto： */
  openExternal: (url: string) => void;
  partition?: string;
}

/**
 * 浏览器面板的页面，按项目排列。每个标签都是在面板上放置的本地视图，如游戏预览；只有活动标签显示。
 */
export class BrowserViews {
  readonly #projects = new Map<string, Project>();
  #session?: Session;

  constructor(private readonly options: BrowserViewsOptions) {}

  attached(projectId: string): boolean {
    const editor = this.#projects.get(projectId)?.editor;
    return !!editor?.ready && !editor.window.isDestroyed();
  }

  ready(projectId: string, attachment: string): void {
    const editor = this.#projects.get(projectId)?.editor;
    if (editor?.id === attachment) editor.ready = true;
  }

  /** 智能体使用人物的标签，页码相同，并签名会话。 */
  page(projectId: string, tabId: string): WebContents {
    const tab = this.#requireTab(this.#require(projectId), tabId);
    if (!tab.view || tab.view.webContents.isDestroyed()) throw new Error("This tab has no page");
    return tab.view.webContents;
  }

  pageVisible(projectId: string, tabId: string): boolean {
    const project = this.#projects.get(projectId);
    const tab = project?.tabs.find((entry) => entry.id === tabId);
    return project?.active === tabId && !!tab?.view?.getVisible();
  }

  /** 即使在人员调换时和在智能体检查之间也会有所改变。 */
  selectionRevision(projectId: string): number | undefined {
    return this.#projects.get(projectId)?.selectionRevision;
  }

  state(projectId: string): BrowserState {
    const project = this.#projects.get(projectId);
    return {
      projectId,
      tabs: project?.tabs.map((tab) => this.#tabState(tab)) ?? [],
      ...(project?.active ? { active: project.active } : {}),
    };
  }

  attach(
    projectId: string,
    attachment: string,
    window: BrowserWindow,
    layout: WebGamePreviewLayout,
    saved: ProjectBrowser,
    labels: BrowserMenuLabels,
  ): BrowserState {
    let project = this.#projects.get(projectId);
    if (!project) {
      const tabs = saved.tabs
        .filter((tab) => !tab.url || isBrowserUrl(tab.url))
        .slice(0, BROWSER_MAX_TABS)
        .map((tab): Tab => ({
          id: tab.id || randomUUID(),
          url: tab.url,
          title: tab.title,
        }));
      project = {
        selectionRevision: 0,
        labels,
        tabs,
        popups: new Set(),
        active: tabs.some((tab) => tab.id === saved.active)
          ? saved.active
          : tabs[0]?.id,
      };
      this.#projects.set(projectId, project);
    }
    project.labels = labels;
    project.editor = { ...layout, id: attachment, window };
    this.#show(projectId, project);
    return this.state(projectId);
  }

  layout(
    projectId: string,
    attachment: string,
    layout: WebGamePreviewLayout,
  ): void {
    const project = this.#projects.get(projectId);
    if (!project?.editor || project.editor.id !== attachment) return;
    Object.assign(project.editor, layout);
    this.#place(project);
  }

  detach(projectId: string, attachment: string): void {
    const project = this.#projects.get(projectId);
    if (!project?.editor || project.editor.id !== attachment) return;
    this.#projects.delete(projectId);
    for (const tab of project.tabs) this.#closeView(project, tab);
    for (const popup of project.popups)
      if (!popup.isDestroyed()) popup.destroy();
  }

  /** 拥有的渲染器或窗口已消失，包括跳过 React 清理的重载。 */
  dispose(): void {
    for (const [id, project] of this.#projects) {
      if (project.editor) this.detach(id, project.editor.id);
    }
  }

  synchronize(): void {
    for (const project of this.#projects.values()) this.#place(project);
  }

  async capture(projectId: string): Promise<Uint8Array> {
    const view = this.#activeTab(this.#projects.get(projectId))?.view;
    if (!view || view.webContents.isDestroyed())
      throw new Error("No page is open.");
    return (await view.webContents.capturePage()).toJPEG(85);
  }

  open(projectId: string, url = ""): BrowserState {
    const project = this.#require(projectId);
    if (url && !isBrowserUrl(url))
      throw new Error("The browser opens web pages only.");
    if (project.tabs.length + project.popups.size >= BROWSER_MAX_TABS)
      throw new Error(`A project can have at most ${BROWSER_MAX_TABS} tabs.`);
    const tab: Tab = { id: randomUUID(), url, title: "" };
    project.tabs.push(tab);
    project.selectionRevision++;
    project.active = tab.id;
    this.#show(projectId, project);
    return this.state(projectId);
  }

  navigate(projectId: string, tabId: string, url: string): void {
    if (!isBrowserUrl(url))
      throw new Error("The browser opens web pages only.");
    const project = this.#require(projectId);
    const tab = this.#requireTab(project, tabId);
    tab.url = url;
    tab.error = undefined;
    if (tab.view) void tab.view.webContents.loadURL(url).catch(() => {});
    else if (project.active === tabId) this.#show(projectId, project);
    this.#publish(projectId);
  }

  select(projectId: string, tabId: string): void {
    const project = this.#require(projectId);
    this.#requireTab(project, tabId);
    if (project.active !== tabId) project.selectionRevision++;
    project.active = tabId;
    this.#show(projectId, project);
  }

  close(projectId: string, tabId: string): void {
    const project = this.#require(projectId);
    const index = project.tabs.findIndex((tab) => tab.id === tabId);
    if (index < 0) return;
    const [tab] = project.tabs.splice(index, 1);
    this.#closeView(project, tab!);
    if (project.active === tabId) {
      project.selectionRevision++;
      project.active = (project.tabs[index] ?? project.tabs[index - 1])?.id;
    }
    this.#show(projectId, project);
  }

  back(projectId: string, tabId: string): void {
    const history = this.#requireTab(this.#require(projectId), tabId).view
      ?.webContents.navigationHistory;
    if (history?.canGoBack()) history.goBack();
  }

  forward(projectId: string, tabId: string): void {
    const history = this.#requireTab(this.#require(projectId), tabId).view
      ?.webContents.navigationHistory;
    if (history?.canGoForward()) history.goForward();
  }

  reload(projectId: string, tabId: string, stop = false): void {
    const project = this.#require(projectId);
    const tab = this.#requireTab(project, tabId);
    if (!tab.view) return;
    if (stop) tab.view.webContents.stop();
    else {
      tab.error = undefined;
      tab.view.webContents.reload();
    }
  }

  /** 在刷新已加载标签前清除共享的网站会话。 */
  async clearData(): Promise<void> {
    const browser = this.#browserSession();
    const results = await Promise.allSettled([
      browser.clearStorageData(),
      browser.clearCache(),
      browser.clearAuthCache(),
    ]);
    for (const [projectId, project] of this.#projects) {
      for (const tab of project.tabs) {
        if (tab.view && !tab.view.webContents.isDestroyed()) this.reload(projectId, tab.id);
      }
    }
    const failure = results.find((result) => result.status === "rejected");
    if (failure) throw failure.reason;
  }

  #require(projectId: string): Project {
    const project = this.#projects.get(projectId);
    if (!project) throw new Error("The browser isn't open in this project.");
    return project;
  }

  #requireTab(project: Project, tabId: string): Tab {
    const tab = project.tabs.find((entry) => entry.id === tabId);
    if (!tab) throw new Error("That tab is closed.");
    return tab;
  }

  #activeTab(project: Project | undefined): Tab | undefined {
    return project?.tabs.find((tab) => tab.id === project.active);
  }

  /** 如果尚未加载活动标签页，则只显示它。 */
  #show(projectId: string, project: Project): void {
    const active = this.#activeTab(project);
    if (active && !active.view && active.url)
      this.#createView(projectId, project, active);
    this.#place(project);
    this.#publish(projectId);
  }

  #browserSession(): Session {
    if (this.#session) return this.#session;
    const browser = session.fromPartition(
      this.options.partition ?? BROWSER_PARTITION,
    );
    // 关闭嵌入式浏览器的网站，可看到Chrome的确是。
    browser.setUserAgent(
      browser
        .getUserAgent()
        .replace(/\s(?:Electron|gamestudio|GameStudio|ohmygame|OhMyGame)\/\S+/g, ""),
    );
    browser.setPermissionRequestHandler((_contents, permission, callback) =>
      callback(ALLOWED_PERMISSIONS.has(permission)),
    );
    browser.setPermissionCheckHandler((_contents, permission) =>
      ALLOWED_PERMISSIONS.has(permission),
    );
    this.#session = browser;
    return browser;
  }

  #createView(projectId: string, project: Project, tab: Tab): void {
    const view = new WebContentsView({
      webPreferences: {
        session: this.#browserSession(),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    tab.view = view;
    view.setBackgroundColor("#ffffff");
    const contents = view.webContents;
    installZoomShortcuts(contents);
    const publish = () => {
      if (this.#projects.get(projectId) === project) this.#publish(projectId);
    };
    const openLink = (url: string) => {
      if (isBrowserUrl(url)) {
        if (
          this.#projects.get(projectId) === project &&
          project.tabs.length + project.popups.size < BROWSER_MAX_TABS
        )
          this.open(projectId, url);
      } else if (/^(mailto|tel):/i.test(url)) this.options.openExternal(url);
    };
    const guardNavigation = (page: WebContents) => {
      page.on("will-navigate", (event) => {
        if (isBrowserUrl(event.url)) return;
        event.preventDefault();
        if (/^(mailto|tel):/i.test(event.url))
          this.options.openExternal(event.url);
      });
      page.on("will-redirect", (event, url) => {
        if (!isBrowserUrl(url)) event.preventDefault();
      });
    };
    guardNavigation(contents);
    contents.setWindowOpenHandler((details) => {
      // 登录的弹出保留其打开器，但共享相同的 URL 政策和查看预算。
      if (
        details.disposition === "new-window" &&
        isBrowserUrl(details.url) &&
        project.tabs.length + project.popups.size < BROWSER_MAX_TABS
      )
        return {
          action: "allow",
          overrideBrowserWindowOptions: {
            width: 520,
            height: 680,
            autoHideMenuBar: true,
            webPreferences: {
              sandbox: true,
              contextIsolation: true,
              nodeIntegration: false,
            },
          },
        };
      openLink(details.url);
      return { action: "deny" };
    });
    contents.on("did-create-window", (popup) => {
      if (this.#projects.get(projectId) !== project) {
        popup.destroy();
        return;
      }
      project.popups.add(popup);
      installZoomShortcuts(popup.webContents);
      popup.once("closed", () => project.popups.delete(popup));
      guardNavigation(popup.webContents);
      popup.webContents.setWindowOpenHandler(({ url }) => {
        openLink(url);
        return { action: "deny" };
      });
    });
    contents.on("did-start-loading", () => {
      tab.error = undefined;
      publish();
    });
    contents.on("did-stop-loading", publish);
    contents.on("did-navigate", (_event, url) => {
      tab.url = url;
      publish();
    });
    contents.on("did-navigate-in-page", (_event, url, isMainFrame) => {
      if (isMainFrame) {
        tab.url = url;
        publish();
      }
    });
    contents.on("page-title-updated", (_event, title) => {
      tab.title = title;
      publish();
    });
    contents.on("page-favicon-updated", (_event, icons) => {
      tab.favicon = icons.find(isBrowserUrl);
      publish();
    });
    contents.on(
      "did-fail-load",
      (_event, code, description, url, isMainFrame) => {
        // -3 是浏览页面或取消的人。
        if (!isMainFrame || code === -3) return;
        tab.error = description || `The page didn't load (${code}).`;
        if (url) tab.url = url;
        publish();
      },
    );
    contents.on("render-process-gone", () => {
      tab.error = "The page stopped. Reload it to try again.";
      publish();
    });
    contents.on("enter-html-full-screen", () => {
      project.fullscreen = true;
      this.#place(project);
    });
    contents.on("leave-html-full-screen", () => {
      project.fullscreen = false;
      this.#place(project);
    });
    contents.on("before-input-event", (event, input) => {
      const command = browserShortcut(input);
      if (!command) return;
      event.preventDefault();
      if (command === "reload") contents.reload();
      else if (command === "back") {
        if (contents.navigationHistory.canGoBack())
          contents.navigationHistory.goBack();
      } else if (command === "forward") {
        if (contents.navigationHistory.canGoForward())
          contents.navigationHistory.goForward();
      } else if (command === "close-tab") this.close(projectId, tab.id);
      else this.options.onCommand(projectId, command);
    });
    contents.on("context-menu", (_event, params) => {
      Menu.buildFromTemplate(
        contextMenu(params, contents, project.labels, (url) => {
          if (
            this.#projects.get(projectId) === project &&
            project.tabs.length < BROWSER_MAX_TABS
          )
            this.open(projectId, url);
        }),
      ).popup();
    });
    void contents.loadURL(tab.url).catch(() => {});
  }

  #closeView(project: Project, tab: Tab): void {
    const view = tab.view;
    if (!view) return;
    tab.view = undefined;
    if (project.parent && !project.parent.isDestroyed())
      project.parent.contentView.removeChildView(view);
    if (!view.webContents.isDestroyed())
      view.webContents.close({ waitForBeforeUnload: false });
  }

  #place(project: Project): void {
    const parent = project.editor?.window;
    if (project.parent !== parent) {
      if (project.parent && !project.parent.isDestroyed())
        for (const tab of project.tabs)
          if (tab.view) project.parent.contentView.removeChildView(tab.view);
      project.parent = parent;
    }
    const active = this.#activeTab(project);
    for (const tab of project.tabs) {
      const view = tab.view;
      if (!view || view.webContents.isDestroyed()) continue;
      let visible = false;
      if (tab === active && parent && !parent.isDestroyed() && project.editor) {
        if (!parent.contentView.children.includes(view))
          parent.contentView.addChildView(view);
        const [width, height] = parent.getContentSize();
        if (project.fullscreen) {
          view.setBounds({ x: 0, y: 0, width, height });
          visible = parent.isVisible() && !parent.isMinimized();
        } else {
          const zoom = parent.webContents.getZoomFactor();
          const input = project.editor.bounds;
          const x = Math.max(0, Math.min(width, Math.round(input.x * zoom)));
          const y = Math.max(0, Math.min(height, Math.round(input.y * zoom)));
          view.setBounds({
            x,
            y,
            width: Math.max(
              0,
              Math.min(width - x, Math.round(input.width * zoom)),
            ),
            height: Math.max(
              0,
              Math.min(height - y, Math.round(input.height * zoom)),
            ),
          });
          visible =
            project.editor.visible &&
            input.width > 0 &&
            input.height > 0 &&
            parent.isVisible() &&
            !parent.isMinimized() &&
            !tab.error;
        }
      }
      view.setVisible(visible);
      // 隐藏标签中的页面会像背景标签一样运行，但保持安静。
      view.webContents.setAudioMuted(!visible);
    }
  }

  #tabState(tab: Tab): BrowserTab {
    const contents =
      tab.view && !tab.view.webContents.isDestroyed()
        ? tab.view.webContents
        : undefined;
    return {
      id: tab.id,
      url: tab.url,
      title: tab.title,
      loading: contents?.isLoading() ?? false,
      canGoBack: contents?.navigationHistory.canGoBack() ?? false,
      canGoForward: contents?.navigationHistory.canGoForward() ?? false,
      ...(tab.favicon ? { favicon: tab.favicon } : {}),
      ...(tab.error ? { error: tab.error } : {}),
    };
  }

  #publish(projectId: string): void {
    this.options.onState(this.state(projectId));
  }
}

type Shortcut = BrowserCommand | "reload" | "back" | "forward" | "close-tab";

/** 浏览器按键显示一个有焦点的页面不会得到：重新加载，前后转，新建和关闭标签，地址。 */
export function browserShortcut(
  input: Pick<Input, "type" | "key" | "control" | "meta" | "shift" | "alt">,
): Shortcut | undefined {
  if (input.type !== "keyDown") return undefined;
  const mac = process.platform === "darwin";
  const command = mac ? input.meta : input.control;
  const key = input.key.toLowerCase();
  if (key === "f5" && !command && !input.alt) return "reload";
  if (input.alt && !command && !input.shift && !mac) {
    if (key === "arrowleft") return "back";
    if (key === "arrowright") return "forward";
  }
  if (!command || input.alt) return undefined;
  if (input.shift) return undefined;
  if (key === "r") return "reload";
  if (key === "l") return "focus-address";
  if (key === "t") return "new-tab";
  if (key === "w") return "close-tab";
  if (key === "[") return "back";
  if (key === "]") return "forward";
  return undefined;
}

function contextMenu(
  params: ContextMenuParams,
  contents: WebContents,
  labels: BrowserMenuLabels,
  openTab: (url: string) => void,
): MenuItemConstructorOptions[] {
  const items: MenuItemConstructorOptions[] = [];
  if (params.linkURL && isBrowserUrl(params.linkURL)) {
    items.push(
      { label: labels.openLinkInNewTab, click: () => openTab(params.linkURL) },
      {
        label: labels.copyLink,
        click: () => clipboard.writeText(params.linkURL),
      },
      { type: "separator" },
    );
  }
  if (params.isEditable)
    items.push(
      { role: "cut" },
      { role: "copy" },
      { role: "paste" },
      { role: "selectAll" },
      { type: "separator" },
    );
  else if (params.selectionText)
    items.push({ role: "copy" }, { type: "separator" });
  items.push(
    {
      label: labels.back,
      enabled: contents.navigationHistory.canGoBack(),
      click: () => contents.navigationHistory.goBack(),
    },
    {
      label: labels.forward,
      enabled: contents.navigationHistory.canGoForward(),
      click: () => contents.navigationHistory.goForward(),
    },
    { label: labels.reload, click: () => contents.reload() },
    { type: "separator" },
    {
      label: labels.inspect,
      click: () => contents.inspectElement(params.x, params.y),
    },
  );
  return items;
}
