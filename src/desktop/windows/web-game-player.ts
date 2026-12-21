import { previewPagePath, previewPageUrl } from "../../shared/preview/preview-page.js";
import { join } from "node:path";
import { app, BrowserWindow, dialog, WebContentsView, screen, type BaseWindow, type DownloadItem, type Input, type WebContents } from "electron";
import type { PreviewColorFilter } from "../../shared/preview/preview-filter.js";
import type { WebGamePlayerRequest, WebGamePlayerState, WebGamePreviewLayout } from "../../shared/preview/web-game-player.js";
import { webGamePlayerUrl } from "../../shared/preview/web-game-player.js";
import { GAME_SIGN_IN_WINDOW_OPTIONS, guardGameSignInWindow, isGameSignInRequest, isLocalSignInPage } from "./game-sign-in.js";
import { openInBrowser } from "./open-in-browser.js";
import { installZoomShortcuts } from "../menus/application-menu.js";

interface EditorAttachment extends WebGamePreviewLayout {
  id: string;
  window: BrowserWindow;
  requestedPath: string;
}
interface Game {
  ready: Promise<void>;
  navigation: Promise<void>;
  view?: WebContentsView;
  parent?: BaseWindow;
  editor?: EditorAttachment;
  window?: BrowserWindow;
  opening?: Promise<void>;
  origin?: string;
  client?: string;
  title?: string;
  lastUrl?: string;
  crashed?: boolean;
  error?: string;
  fullscreen?: boolean;
  recording?: boolean;
  stopSaving?: () => void;
}

export interface WebGamePlayerTarget {
  url: string;
  title: string;
}

function playWindowTitle(game: Game): string {
  return `${game.recording ? "\u25CF " : ""}${game.title} - Play`;
}

/** Cmd/Ctrl +Shift+R，游戏不太可能想要，因为浏览器保留它进行重新加载。 */
export function isGameRecordingShortcut(input: Pick<Input, "type" | "key" | "control" | "meta" | "shift" | "alt" | "isAutoRepeat">): boolean {
  return input.type === "keyDown" && !input.isAutoRepeat && input.key.toLowerCase() === "r" && input.shift && !input.alt && (input.control || input.meta);
}

/** 每个项目一个人类游戏；预览和游戏移动相同的本土视图。 */
export class WebGamePlayerWindows {
  readonly #games = new Map<string, Game>();
  /** 个人选择的每个项目的过滤器，为游戏保存，尚未开始。 */
  readonly #filters = new Map<string, PreviewColorFilter>();

  constructor(
    private readonly onState: (state: WebGamePlayerState) => void,
    private readonly hostUrl: string,
    /** 此人按下了游戏焦点的录音快捷键。 */
    private readonly onRecordShortcut?: (projectId: string) => void,
  ) {}

  state(projectId: string): WebGamePlayerState {
    const game = this.#games.get(projectId);
    return { projectId, open: !!(game?.window || game?.opening), client: game?.client, error: game?.error };
  }

  async attach(projectId: string, attachment: string, editor: BrowserWindow, url: string, layout: WebGamePreviewLayout, resolveTarget: () => Promise<WebGamePlayerTarget>): Promise<void> {
    const game = this.#ensure(projectId, url, resolveTarget);
    const requestedPath = previewPagePath(url);
    const changed = game.editor?.id === attachment && game.editor.requestedPath !== requestedPath;
    const editorAttachment = { ...layout, id: attachment, window: editor, requestedPath };
    game.editor = editorAttachment;
    this.#place(game);
    await game.ready;
    if (this.#games.get(projectId) !== game || game.editor !== editorAttachment) return;
    // 将编辑器重新连接到运行中的 Play 窗口中，不得重设其路径。
    if (new URL(url).origin !== game.origin) {
      const target = await resolveTarget();
      if (this.#games.get(projectId) !== game || game.editor !== editorAttachment) return;
      webGamePlayerUrl(target.url, url);
      const path = changed ? requestedPath : previewPagePath(this.#currentUrl(game));
      game.origin = new URL(target.url).origin;
      await this.#navigate(game, previewPageUrl(webGamePlayerUrl(target.url, path), game.window ? "player" : "editor", game.client));
    } else if (changed && previewPagePath(this.#currentUrl(game)) !== requestedPath) {
      await this.#navigate(game, previewPageUrl(webGamePlayerUrl(game.origin!, url), game.window ? "player" : "editor", game.client));
    }
    this.#place(game);
    this.onState(this.state(projectId));
  }

  layout(projectId: string, attachment: string, layout: WebGamePreviewLayout): void {
    const game = this.#games.get(projectId);
    if (!game?.editor || game.editor.id !== attachment) return;
    Object.assign(game.editor, layout);
    this.#place(game);
  }

  detach(projectId: string, attachment: string): void {
    const game = this.#games.get(projectId);
    if (!game?.editor || game.editor.id !== attachment) return;
    game.editor = undefined;
    if (game.window || game.opening) this.#place(game);
    else this.#dispose(projectId, game);
  }

  async capture(projectId: string): Promise<Uint8Array> {
    const game = this.#games.get(projectId);
    if (!game) throw new Error("The game preview is unavailable.");
    await game.ready;
    await game.navigation;
    if (this.#games.get(projectId) !== game || !game.view || game.crashed) throw new Error("The game preview is unavailable.");
    // 编码屏蔽了主过程，并以此为每个窗口： PNG 为完整的Retina框架需要约200 ms， JPEG 为其中的七分之一左右。
    return (await game.view.webContents.capturePage()).toJPEG(90);
  }

  /** 这个项目的运行游戏的录制应该记录多少。 */
  async recordingTarget(projectId: string): Promise<{ contents: WebContents; title: string }> {
    const game = this.#games.get(projectId);
    if (!game) throw new Error("The game preview is unavailable.");
    await game.ready;
    await game.navigation;
    if (this.#games.get(projectId) !== game || !game.view || game.crashed || game.view.webContents.isDestroyed()) {
      throw new Error("The game preview is unavailable.");
    }
    return { contents: game.view.webContents, title: game.title ?? "" };
  }

  /**
   * Play 窗口没有工具栏，因此其标题是正在录制。记录是对游戏的原样，所以其过滤器同时关闭。
   */
  async setRecording(projectId: string, recording: boolean): Promise<void> {
    const game = this.#games.get(projectId);
    if (!game) return;
    game.recording = recording;
    this.#titlePlayWindow(game);
    await this.#applyFilter(projectId, game);
  }

  /** 人物游戏的颜色过滤器，在预览和游戏中；没有清除它。 */
  setFilter(projectId: string, filter: PreviewColorFilter | undefined): void {
    if (filter) this.#filters.set(projectId, filter);
    else this.#filters.delete(projectId);
    const game = this.#games.get(projectId);
    if (game) void this.#applyFilter(projectId, game);
  }

  async #applyFilter(projectId: string, game: Game): Promise<void> {
    const contents = game.view?.webContents;
    if (!contents || contents.isDestroyed() || game.crashed) return;
    const filter = game.recording ? undefined : this.#filters.get(projectId);
    await contents.executeJavaScript(`window.setFilter?.(${JSON.stringify(filter ?? null)})`).catch(() => {});
  }

  async open(projectId: string, request: WebGamePlayerRequest, resolveTarget: () => Promise<WebGamePlayerTarget>): Promise<void> {
    const game = this.#ensure(projectId, request.path, resolveTarget);
    if (!game.window && !game.opening) {
      game.opening = Promise.resolve().then(async () => {
        await game.ready;
        await game.navigation;
        if (this.#games.get(projectId) !== game) throw new Error("Game launch was cancelled.");
        // 退出 HTML fullscreen/pointer 锁，而此视图仍然属于它的旧窗口。
        await this.#source(game, "player");
        if (this.#games.get(projectId) !== game) throw new Error("Game launch was cancelled.");
        const display = game.editor && !game.editor.window.isDestroyed()
          ? screen.getDisplayMatching(game.editor.window.getBounds())
          : screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
        const scale = Math.min(1, display.workAreaSize.width * 0.85 / request.viewport.width, display.workAreaSize.height * 0.85 / request.viewport.height);
        const width = Math.max(1, Math.floor(request.viewport.width * scale));
        const height = Math.max(1, Math.floor(request.viewport.height * scale));
        const window = new BrowserWindow({
          width, height,
          useContentSize: true, minWidth: Math.min(240, width), minHeight: Math.min(240, height),
          show: false, title: playWindowTitle(game), autoHideMenuBar: true,
          backgroundColor: "#000000",
          webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
        });
        game.window = window;
        window.on("resize", () => this.#place(game));
        window.on("minimize", () => this.#place(game));
        window.on("restore", () => this.#place(game));
        // 在本地窗口关闭前进行脱机；其游戏在Preview中存活。
        window.on("close", (event) => {
          if (game.fullscreen && this.#games.get(projectId) === game) {
            event.preventDefault();
            void this.#source(game, "editor").then(() => {
              game.fullscreen = false;
              if (!window.isDestroyed()) window.close();
            });
          } else this.#return(projectId, game, window);
        });
        game.fullscreen = false;
        this.#place(game);
      }).catch((error) => {
        if (!game.editor) this.#dispose(projectId, game);
        throw error;
      }).finally(() => {
        game.opening = undefined;
        this.onState(this.state(projectId));
      });
      this.onState(this.state(projectId));
    }
    await game.opening;
    const window = game.window;
    if (!window || window.isDestroyed()) throw new Error("The game window was closed.");
    if (window.isMinimized()) window.restore();
    window.show();
    this.#place(game);
    window.focus();
    game.view?.webContents.focus();
    await game.view?.webContents.executeJavaScript("document.querySelector('iframe')?.focus()");
  }

  async refresh(projectId: string, resolveTarget: () => Promise<WebGamePlayerTarget>, reload = false): Promise<void> {
    const game = this.#games.get(projectId);
    if (!game) return;
    await game.ready;
    await game.navigation.catch(() => {});
    if (this.#games.get(projectId) !== game) return;
    const target = await resolveTarget();
    if (this.#games.get(projectId) !== game) return;
    const current = this.#currentUrl(game);
    const base = new URL(target.url);
    if (!reload && !game.crashed && new URL(current).origin === base.origin) return;
    const url = previewPageUrl(webGamePlayerUrl(base.href, previewPagePath(current)), game.window ? "player" : "editor", game.client);
    game.origin = new URL(url).origin;
    await this.#navigate(game, url);
    this.onState(this.state(projectId));
  }

  closeProject(projectId: string): void {
    const game = this.#games.get(projectId);
    if (game?.window) game.window.close();
    else if (game?.opening) this.#dispose(projectId, game);
  }

  synchronize(): void {
    for (const game of this.#games.values()) this.#place(game);
  }

  close(): void {
    for (const [projectId, game] of this.#games) this.#dispose(projectId, game);
  }

  #ensure(projectId: string, requestedUrl: string, resolveTarget: () => Promise<WebGamePlayerTarget>): Game {
    const existing = this.#games.get(projectId);
    if (existing) return existing;
    const game: Game = { ready: Promise.resolve(), navigation: Promise.resolve() };
    this.#games.set(projectId, game);
    game.ready = Promise.resolve().then(async () => {
      try {
        const target = await resolveTarget();
        if (this.#games.get(projectId) !== game) throw new Error("Game launch was cancelled.");
        const requested = new URL(requestedUrl, target.url);
        const url = previewPageUrl(webGamePlayerUrl(target.url, requested.href), game.editor ? "editor" : "player", requested.searchParams.get("__ohmygame_client") ?? undefined);
        game.origin = new URL(url).origin;
        game.client = new URL(url).searchParams.get("__ohmygame_client")!;
        game.title = target.title;
        const view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
        game.view = view;
        view.setBackgroundColor("#000000");
        const contents = view.webContents;
        installZoomShortcuts(contents);
        // 游戏会保存玩家通过它所玩窗口的对话框所做的内容。 Electron 自己的保存对话框没有窗口用于视图下载，因此它从未出现。
        const save = (_event: unknown, item: DownloadItem, source: WebContents) => {
          if (source !== contents) return;
          const options = { defaultPath: join(app.getPath("downloads"), item.getFilename()) };
          const window = game.parent && !game.parent.isDestroyed() ? game.parent : undefined;
          const path = window ? dialog.showSaveDialogSync(window, options) : dialog.showSaveDialogSync(options);
          if (path) item.setSavePath(path);
          else item.cancel();
        };
        contents.session.on("will-download", save);
        game.stopSaving = () => contents.session.off("will-download", save);
        contents.setWindowOpenHandler((details) => {
          // 游戏的本地测试登录在自己的窗口打开，就像 OhMyGame 登录登录在一次发布时一样。
          if (isGameSignInRequest(details, undefined) && isLocalSignInPage(details.url))
            return { action: "allow", overrideBrowserWindowOptions: GAME_SIGN_IN_WINDOW_OPTIONS };
          if (/^https?:\/\//.test(details.url)) void openInBrowser(details.url);
          return { action: "deny" };
        });
        contents.on("did-create-window", (child) => guardGameSignInWindow(child));
        // 没有弹出，本地测试签注就拿游戏的框在那里和后面。
        const allowed = (destination: string) => new URL(destination).origin === game.origin || isLocalSignInPage(destination);
        contents.on("will-frame-navigate", (event) => {
          if (event.isMainFrame || !allowed(event.url)) event.preventDefault();
        });
        contents.on("will-redirect", (event, destination, _inPlace, isMainFrame) => {
          if (isMainFrame || !allowed(destination)) event.preventDefault();
        });
        contents.on("render-process-gone", () => {
          if (this.#games.get(projectId) !== game) return;
          game.crashed = true;
          game.fullscreen = false;
          game.error = "The game process stopped. Refresh the preview to restart it.";
          this.onState(this.state(projectId));
        });
        contents.on("enter-html-full-screen", () => {
          const window = game.parent;
          if (!window || window.isDestroyed() || game.fullscreen) return;
          // Electron 恢复了窗口原有的原生全屏状态。
          game.fullscreen = true;
          this.#place(game);
        });
        contents.on("leave-html-full-screen", () => {
          game.fullscreen = false;
          this.#place(game);
        });
        contents.on("before-input-event", (event, input) => {
          if (!isGameRecordingShortcut(input)) return;
          event.preventDefault();
          this.onRecordShortcut?.(projectId);
        });
        const rememberRoute = () => {
          const frame = this.#frame(game);
          if (frame) game.lastUrl = frame.url;
        };
        contents.on("did-frame-navigate", rememberRoute);
        contents.on("did-navigate-in-page", rememberRoute);
        this.#place(game);
        await contents.loadURL(this.hostUrl);
        await this.#applyFilter(projectId, game);
        await this.#load(game, url);
        if (this.#games.get(projectId) !== game) throw new Error("Game launch was cancelled.");
      } catch (error) {
        this.#dispose(projectId, game);
        throw error;
      }
    });
    return game;
  }

  #currentUrl(game: Game): string {
    return this.#frame(game)?.url ?? game.lastUrl!;
  }

  #frame(game: Game) {
    try {
      return game.view?.webContents.mainFrame.frames.find((frame) => new URL(frame.url).origin === game.origin);
    } catch { return undefined; }
  }

  async #load(game: Game, url: string): Promise<void> {
    if (game.crashed) {
      await game.view!.webContents.loadURL(this.hostUrl);
      game.crashed = false;
      // 新的主机页面开始时没有过滤器。
      const projectId = [...this.#games].find(([, item]) => item === game)?.[0];
      if (projectId) await this.#applyFilter(projectId, game);
    }
    game.lastUrl = url;
    await game.view!.webContents.executeJavaScript(`window.loadGame(${JSON.stringify(url)})`);
  }

  #navigate(game: Game, url: string): Promise<void> {
    const next = game.navigation.catch(() => {}).then(() => {
      if (!game.view || game.view.webContents.isDestroyed()) throw new Error("The game preview is unavailable.");
      return this.#load(game, url).then(() => {
        game.error = undefined;
        return this.#source(game, game.window ? "player" : "editor");
      });
    });
    game.navigation = next;
    return next;
  }

  async #source(game: Game, source: "editor" | "player"): Promise<void> {
    try {
      const frame = this.#frame(game);
      await frame?.executeJavaScript(`(async () => { document.exitPointerLock(); if (document.fullscreenElement) await document.exitFullscreen(); window.dispatchEvent(new CustomEvent('ohmygame:preview-source', { detail: ${JSON.stringify(source)} })); })()`);
    } catch { /* 导航或崩溃的游戏在刷新后会报告其上下文。 */ }
  }

  #place(game: Game): void {
    if (!game.view || game.view.webContents.isDestroyed()) return;
    const parent = game.window ?? game.editor?.window;
    if (game.parent !== parent) {
      if (game.parent && !game.parent.isDestroyed()) game.parent.contentView.removeChildView(game.view);
      game.parent = parent;
      if (parent && !parent.isDestroyed()) parent.contentView.addChildView(game.view);
    }
    let visible = false;
    if (parent && !parent.isDestroyed()) {
      const [width, height] = parent.getContentSize();
      if (game.window || game.fullscreen) {
        game.view.setBounds({ x: 0, y: 0, width, height });
        visible = parent.isVisible() && !parent.isMinimized();
      } else if (game.editor) {
        const zoom = game.editor.window.webContents.getZoomFactor();
        const input = game.editor.bounds;
        const x = Math.max(0, Math.min(width, Math.round(input.x * zoom)));
        const y = Math.max(0, Math.min(height, Math.round(input.y * zoom)));
        game.view.setBounds({ x, y, width: Math.max(0, Math.min(width - x, Math.round(input.width * zoom))), height: Math.max(0, Math.min(height - y, Math.round(input.height * zoom))) });
        visible = game.editor.visible && input.width > 0 && input.height > 0 && parent.isVisible() && !parent.isMinimized();
      }
    }
    game.view.setVisible(visible);
    game.view.webContents.setAudioMuted(!visible);
  }

  #titlePlayWindow(game: Game): void {
    if (game.window && !game.window.isDestroyed()) game.window.setTitle(playWindowTitle(game));
  }

  #return(projectId: string, game: Game, window: BaseWindow): void {
    if (this.#games.get(projectId) !== game || game.window !== window) return;
    game.fullscreen = false;
    game.window = undefined;
    if (game.editor) {
      this.#place(game);
      void this.#source(game, "editor");
      this.onState({ ...this.state(projectId), open: false });
    } else this.#dispose(projectId, game);
  }

  #dispose(projectId: string, game: Game): void {
    if (this.#games.get(projectId) !== game) return;
    this.#games.delete(projectId);
    game.fullscreen = false;
    game.stopSaving?.();
    if (game.view) {
      if (game.parent && !game.parent.isDestroyed()) game.parent.contentView.removeChildView(game.view);
      if (!game.view.webContents.isDestroyed()) game.view.webContents.close({ waitForBeforeUnload: false });
    }
    game.window?.destroy();
    this.onState(this.state(projectId));
  }
}
