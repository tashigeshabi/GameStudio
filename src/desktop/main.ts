import { appName } from "@/shared/config/index.js";
import { ElectronBrowserDriver } from "./windows/browser-driver.js";
import { randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { createReadStream, mkdirSync, readFileSync } from "node:fs";
import { rmdir } from "node:fs/promises";
import { Readable } from "node:stream";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, nativeTheme, Notification, powerSaveBlocker, session, shell, Tray } from "electron";
import { clipboardFilePaths, loadClipboardFiles } from "./ipc/file-clipboard.js";
import { installExternalMcpLauncher, markExternalMcpApp } from "./services/external-mcp-install.js";
import { DaemonSupervisor } from "./ipc/daemon-supervisor.js";
import { isOAuthAuthorizationUrl, OAuthCallbackFlow } from "./services/oauth.js";
import { setGlobalDispatcher } from "undici/index.js";
import { SYSTEM_PROXY_TARGET } from "@/shared/types/network-settings.js";
import { createNetworkDispatcher } from "@/daemon/services/proxy.js";
import { electronProxyConfig, prepareDesktopNetwork, proxyCredentials } from "./services/network.js";
import { gameSignInIssuer } from "./windows/game-sign-in.js";
import { loadEnvironmentFiles } from "@/daemon/config/environment.js";
import { readUsageData, updateUsageData } from "./usage-data.cjs";
import { GpuCrashCounter, isGpuCrash, readGpuFallback, setGpuFallback } from "./services/gpu-fallback.js";
import { ignoreBrokenStdio } from "./ipc/stdio.js";
import { RotatingLogFile } from "./services/log-file.js";
import { createLogRedactor } from "@/shared/utils/log-redaction.js";
import { desktopDiagnosticsArchive } from "./services/diagnostics-export.js";
import { saveServiceDownload, serviceDownloadPath } from "./services/service-download.js";
import { recordConsole, recordUncaughtErrors, rendererConsoleLines, runtimeStateLine, updateFailureLine } from "./services/console-log.js";
import { createDesktopWindow, isValidPlaytestViewport, waitForRenderer } from "./window.js";
import { applicationMenuTemplate, isApplicationMenuLabels, windowContextMenuTemplate } from "./menus/application-menu.js";
import { openInBrowser } from "./windows/open-in-browser.js";
import { DesktopUpdatePreparationError, DesktopUpdater } from "./updater/updater.js";
import { DesktopUpdateCheckScheduler } from "./updater/update-check-scheduler.js";
import { ElectronPlaytestDriver } from "./windows/playtest-driver.js";
import { GameRecorder, type GameRecordingFile } from "./windows/game-recorder.js";
import { GAME_RECORDING_MAX_SECONDS, gameRecordingFileName, type GameRecordingSaved, type GameRecordingState } from "@/shared/contracts/game-recording.js";
import { WebGamePlayerWindows, type WebGamePlayerTarget } from "./windows/web-game-player.js";
import { CommunityGameWindows } from "./windows/community-game-windows.js";
import { BrowserViews } from "./windows/browser-views.js";
import { isBrowserMenuLabels, isBrowserUrl, type ProjectBrowser } from "@/shared/contracts/browser.js";
import { BackgroundRunning } from "./services/background-running.js";
import { RendererCloseRequest } from "./windows/renderer-close.js";
import { RendererCrashRecovery } from "./windows/renderer-crash.js";
import { AgentNotifications, trayBadgeBitmap, waitingDotBitmap } from "./services/agent-notifications.js";
import { NotificationPermission } from "./services/notification-permission.js";
import type { AgentNoticesResponse } from "@/shared/agent/agent-notices.js";
import { parseAgentNotificationPreferences, parseAgentNotificationTarget, parseAgentResultRead, type AgentNotificationTarget } from "@/shared/agent/agent-notifications.js";
import { PROJECT_FILE_EDITORS, PROJECT_FILE_OPEN_MODES, type ProjectFileEditor, type ProjectFileOpenMode } from "@/shared/contracts/contracts.js";
import { isAccountRuntimeId } from "@/shared/agent/agent-runtimes.js";
import type { PlaytestWatchState } from "@/shared/preview/playtest.js";
import type { WebGamePlayerRequest, WebGamePreviewLayout } from "@/shared/preview/web-game-player.js";
import { isPreviewColorFilter } from "@/shared/preview/preview-filter.js";

ignoreBrokenStdio();

const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(moduleDirectory, "../..");
loadEnvironmentFiles(repositoryRoot, app.isPackaged ? "production" : "development");
const developmentRendererUrl = process.env.OHMYGAME_RENDERER_URL ?? "http://127.0.0.1:43120";
const useBuiltRenderer = app.isPackaged || process.argv.includes("--built-renderer");
let daemon: DaemonSupervisor | undefined;
const logDirectory = app.getPath("logs");
const redactLog = createLogRedactor();
const mainLog = new RotatingLogFile({ directory: logDirectory, name: "main", redact: redactLog });
const daemonLog = new RotatingLogFile({ directory: logDirectory, name: "daemon", redact: redactLog });
recordConsole(mainLog);
recordUncaughtErrors(mainLog);
mainLog.line(`${appName} ${app.getVersion()} starting on ${process.platform} ${process.arch}`);
// Windows 只显示安装者启动菜单快捷键的app ID， electron-builder.yml 中的 `appId` 的通知。
if (process.platform === "win32") app.setAppUserModelId("com.gamestudio.desktop");
let mainWindow: BrowserWindow | undefined;
let backgroundRunning: BackgroundRunning | undefined;
let backgroundTray: Tray | undefined;
/** 托盘图标没有徽章，一旦无物等待或未读即恢复。 */
let trayIcon: Electron.NativeImage | undefined;
let menuLabels: Record<string, string> = {};

function refreshTrayMenu(): void {
  if (!backgroundTray || backgroundTray.isDestroyed()) return;
  backgroundTray.setContextMenu(Menu.buildFromTemplate([
    { label: menuLabels.openApp ?? `Open ${appName}`, click: () => { void showMainWindow(); } },
    { label: menuLabels.quit ?? "Exit", click: () => app.quit() },
  ]));
}

async function createBackgroundTray(): Promise<Tray> {
  // 包装的可执行文件带有应用的图标；不需要单独的素材路径。
  const icon = await app.getFileIcon(process.execPath, { size: "small" });
  if (icon.isEmpty()) throw new Error("Could not load the background tray icon");
  trayIcon = icon;
  badgedTrayIcon = undefined;
  trayBadgeUnavailable = false;
  const tray = new Tray(icon);
  try {
    tray.setToolTip(appName);
    tray.on("click", () => { void showMainWindow(); });
    backgroundTray = tray;
    refreshTrayMenu();
    // 通知可能已经到达托盘存在之前；携带他们的徽章过来。
    if (process.platform === "win32") updateBadges();
    return tray;
  } catch (cause) {
    tray.destroy();
    throw cause;
  }
}

async function showMainWindow(): Promise<void> {
  if (!daemon || !startupComplete || quitting) return;
  try {
    if (!mainWindow || mainWindow.isDestroyed()) await openMainWindow();
    if (mainWindow?.isMinimized()) mainWindow.restore();
    mainWindow?.show();
    mainWindow?.focus();
  } catch (cause) {
    console.error(cause);
    dialog.showErrorBox(`${appName} could not open a window`, cause instanceof Error ? cause.message : String(cause));
  }
}
/** 账号服务发布游戏签入，来自守护进程的环境。 */
let gameSignIn: string | undefined;
function handle(channel: string, listener: Parameters<typeof ipcMain.handle>[1]): void {
  ipcMain.handle(channel, listener);
}
const rendererPage = (page: string) => useBuiltRenderer
  ? pathToFileURL(path.join(moduleDirectory, "../renderer", page)).href
  : new URL(page, `${developmentRendererUrl}/`).href;
const gameRecorder = new GameRecorder({
  hostUrl: rendererPage("game-recorder.html"),
  preloadPath: path.join(moduleDirectory, "game-recorder-preload.cjs"),
  save: saveGameRecording,
  onSaving: (id) => {
    // 智能体的录音没有公布，一个人可以阻止一个仍在开始的录音。
    if (gameRecordings.has(id) || gameRecordingStarts.has(id)) publishGameRecording({ projectId: id, status: "saving" });
  },
});
const agentPlaytests = new ElectronPlaytestDriver((state) => {
  mainWindow?.webContents.send("ohmygame:agent-playtest-state", state);
}, undefined, gameRecorder);
const communityGames = new CommunityGameWindows(
  (gameId, open) => mainWindow?.webContents.send("ohmygame:community-game-window-changed", gameId, open),
  () => gameSignIn,
);
const webGamePlayers = new WebGamePlayerWindows((state) => {
  mainWindow?.webContents.send("ohmygame:web-game-player-state", state);
}, rendererPage("web-game-host.html"), (projectId) => {
  if (gameRecorder.isRecording(projectId)) gameRecorder.stop(projectId);
  else void startGameRecording(projectId).catch((cause: unknown) => {
    publishGameRecording({ projectId, status: "idle", error: cause instanceof Error ? cause.message : String(cause) });
  });
});
const browserViews = new BrowserViews({
  onState: (state) => mainWindow?.webContents.send("ohmygame:browser-state", state),
  onCommand: (projectId, command) => mainWindow?.webContents.send("ohmygame:browser-command", projectId, command),
  openExternal: (url) => void shell.openExternal(url).catch(() => {}),
});
const agentBrowser = new ElectronBrowserDriver(browserViews, (projectId) => {
  mainWindow?.show();
  mainWindow?.webContents.send("ohmygame:browser-command", projectId, "reveal");
});
/** 人民录音，按项目；智能体属于其播放测试会。 */
const gameRecordings = new Map<string, GameRecordingState>();
const gameRecordingStarts = new Set<string>();
let quitting = false;
// 启动会打开主窗口本身；在此之前，一个 macOS `activate` (在应用重新启动时发出，更新后 e.g .)发现服务仍然在启动。
let startupComplete = false;
let quitPending = false;
let restartPending = false;
let rendererClose: RendererCloseRequest | undefined;
let shutdown: Promise<void> | undefined;
let updater: DesktopUpdater | undefined;
/** 设定 GPU 进程持续崩溃时；软件渲染在下一次发射时占据其位置。 */
const gpuFallbackFile = path.join(app.getPath("userData"), "gpu-fallback.json");
const gpuCrashes = new GpuCrashCounter(gpuFallbackFile);
if (gpuCrashes.startedWithFallback) app.disableHardwareAcceleration();
let gpuRestartPending = false;
app.on("child-process-gone", (_event, details) => {
  if (!isGpuCrash(details) || gpuRestartPending) return;
  mainLog.line(`GPU process gone: ${details.reason}${details.exitCode !== undefined ? ` (exit ${details.exitCode})` : ""}`);
  try {
    if (!gpuCrashes.recordGpuCrash()) return;
  } catch (cause) {
    // 倒转的旗帜无法保存；重启只会重复坠机。
    mainLog.line(`Could not save the software-rendering fallback: ${cause instanceof Error ? cause.message : String(cause)}`);
    return;
  }
  mainLog.line("The GPU process kept crashing; restarting with software rendering.");
  gpuRestartPending = true;
  // 坠机发生在发射后几秒钟内，很可能是在守护进程准备好之前，所以要求在这里重启，而不是关闭路径。
  app.relaunch();
  app.quit();
});
let updateChecks: DesktopUpdateCheckScheduler | undefined;
const oauth = new OAuthCallbackFlow(() => mainWindow?.webContents.send("ohmygame:auth-callback"));
/** 点击通知打开的对白，一直保留到主窗口接收为止。 */
let notificationTarget: AgentNotificationTarget | undefined;
const notificationPermission = new NotificationPermission({
  platform: process.platform,
  packaged: app.isPackaged,
  openExternal: (url) => shell.openExternal(url),
  log: (message) => console.warn(message),
});
const agentNotifications = new AgentNotifications({
  notices: async (after) => {
    if (!daemon) return undefined;
    const { url, token } = daemon.runtime;
    const response = await fetch(`${url}/agent-notices?after=${after}`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(5_000),
    });
    return response.ok ? await response.json() as AgentNoticesResponse : undefined;
  },
  focused: () => Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && mainWindow.isFocused()),
  permission: () => notificationPermission.status(),
  show: (options, onClick) => {
    if (!Notification.isSupported()) return undefined;
    const notification = new Notification(options);
    notification.on("click", onClick);
    // macOS 拒绝一个未签名的app的通知书，例如 Electron 正在开发中。
    notification.on("failed", (_event, error) => console.warn(`Could not show a notification: ${error}`));
    // 接受不被显示：系统在设置不允许标语时仍然会放弃它。
    notification.on("show", () => console.log("Notification accepted by the system"));
    notification.show();
    return notification;
  },
  showWaiting: (count, description) => {
    waiting = { count, description };
    updateBadges();
  },
  showUnread: (count, description) => {
    unread = { count, description };
    updateBadges();
  },
  requestAttention: () => {
    if (process.platform === "darwin") app.dock?.bounce("informational");
    else if (mainWindow && !mainWindow.isDestroyed()) mainWindow.flashFrame(true);
  },
  log: (message) => console.log(message),
  open: (target) => {
    notificationTarget = target;
    if (!mainWindow || mainWindow.isDestroyed()) {
      // 新窗口一旦加载页面就带走目标。
      if (daemon && startupComplete && !quitting) openMainWindow().catch((error) => console.error(error));
      return;
    }
    mainWindow.webContents.send("ohmygame:notification-target");
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  },
});

/** 等待用户的是什么完成未读，保持了徽章步入每一个表面。 */
let waiting = { count: 0, description: "" };
let unread = { count: 0, description: "" };
let waitingOverlay: Electron.NativeImage | undefined;
let badgedTrayIcon: Electron.NativeImage | undefined;
/** 当托盘图标无法取用徽章时登录一次；工具提示仍然带有计数。 */
let trayBadgeUnavailable = false;

function badgeCount(): number {
  return waiting.count + unread.count;
}

function badgeDescription(): string {
  return [waiting, unread].filter((part) => part.count).map((part) => `${part.description} (${part.count})`).join(" · ");
}

/** 发布等待和未读的计数到该平台的表面。 */
function updateBadges(): void {
  if (process.platform !== "win32") {
    app.setBadgeCount(badgeCount());
    return;
  }
  // Windows 任务栏按钮不带计数，一旦窗口藏到托盘上，覆盖就会消失。
  showWaitingOverlay();
  if (!backgroundTray || backgroundTray.isDestroyed() || !trayIcon) return;
  if (!badgeCount()) {
    backgroundTray.setImage(trayIcon);
    backgroundTray.setToolTip(appName);
    return;
  }
  if (!badgedTrayIcon) {
    // `getSize()` 在 DIPs 中，可以在分数 DPI 上圆形；解码表示式的 PNG 在1级上给出精确的像素。
    const scales = trayIcon.getScaleFactors();
    const scaleFactor = scales.length ? Math.max(...scales) : 1;
    const base = trayIcon.toBitmap({ scaleFactor });
    const size = nativeImage.createFromBuffer(trayIcon.toPNG({ scaleFactor })).getSize();
    const pixels = trayBadgeBitmap(base, size);
    if (!pixels) {
      if (!trayBadgeUnavailable) {
        trayBadgeUnavailable = true;
        mainLog.line(`The tray icon bitmap is ${base.length} bytes for a ${size.width}×${size.height} icon at ${scaleFactor}; showing it without a badge.`);
      }
    } else {
      badgedTrayIcon = nativeImage.createFromBitmap(pixels, { ...size, scaleFactor });
    }
  }
  backgroundTray.setImage(badgedTrayIcon ?? trayIcon);
  backgroundTray.setToolTip(`${appName} (${badgeDescription()})`);
}

/** Windows 没有计算任务栏按钮，所以主窗口按钮上的点标记上有些东西等待。 */
function showWaitingOverlay(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  waitingOverlay ??= nativeImage.createFromBitmap(waitingDotBitmap(), { width: 16, height: 16 });
  const count = badgeCount();
  mainWindow.setOverlayIcon(count ? waitingOverlay : null, count ? badgeDescription() : "");
}

/** 删除告诉 `ohmygame-mcp` 应用已经运行的记录。 */
let clearExternalMcpApp: (() => Promise<void>) | undefined;

async function stopServices(): Promise<void> {
  updateChecks?.stop();
  agentNotifications.stop();
  webGamePlayers.close();
  communityGames.closeAll();
  agentBrowser.close();
  browserViews.dispose();
  agentPlaytests.close();
  gameRecorder.close();
  await Promise.all([daemon?.stop(), oauth.cancel()]);
  await clearExternalMcpApp?.().catch(() => undefined);
  await Promise.all([daemonLog.close(), mainLog.close()]);
}

/** 编辑器拥有保存对话框。让它运行到被关上为止。 */
async function editorShutdownRefusal(): Promise<string | undefined> {
  let editor: string | undefined;
  try {
    editor = await daemon?.prepareEditorShutdown();
  } catch (cause) {
    // 挂载服务仍必须可收回，包括通过安全模式的重新启动。
    const answer = await dialog.showMessageBox({
      type: "warning",
      message: menuLabels.editorCheckFailed ?? "The background service did not respond. Stopping it may discard unsaved editor changes.",
      buttons: [menuLabels.cancel ?? "Cancel", menuLabels.stopService ?? "Stop service"],
      defaultId: 0, cancelId: 0,
    });
    if (answer.response !== 0) return;
    return cause instanceof Error ? cause.message : String(cause);
  }
  if (editor) {
    const message = menuLabels.closeNativeEditor ?? "Save your changes in the editor and close it, then try again.";
    await dialog.showMessageBox({ type: "info", message, detail: editor });
    return message;
  }
}

function prepareShutdown(forUpdate = false): Promise<void> {
  shutdown ??= (async () => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isCrashed()) {
      try {
        await rendererClose?.request();
      } catch (cause) {
        if (forUpdate) throw new DesktopUpdatePreparationError("save", cause instanceof Error ? cause.message : String(cause));
        throw cause;
      }
    }
    try {
      const refusal = await editorShutdownRefusal();
      if (refusal !== undefined) throw new Error(refusal);
    } catch (cause) {
      // 保存成功，但退出被拒绝。在窗口中恢复编辑。
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("ohmygame:cancel-close", undefined);
      if (forUpdate) throw new DesktopUpdatePreparationError("save", cause instanceof Error ? cause.message : String(cause));
      throw cause;
    }
    quitting = true;
    try {
      await stopServices();
    } catch (cause) {
      console.error("Could not stop desktop services", cause);
      if (forUpdate) {
        quitting = false;
        throw new DesktopUpdatePreparationError("shutdown", cause instanceof Error ? cause.message : String(cause));
      }
    }
  })().catch((cause) => { shutdown = undefined; throw cause; });
  return shutdown;
}

ipcMain.on("ohmygame:ready-to-close", (event, id: unknown, error: unknown) => {
  if (!mainWindow || event.sender !== mainWindow.webContents || typeof id !== "number" ||
      (error !== undefined && typeof error !== "string")) return;
  rendererClose?.complete(id, error);
});

async function openProjectFile(filePath: string, mode: ProjectFileOpenMode): Promise<void> {
  if (mode === "reveal") {
    shell.showItemInFolder(filePath);
    return;
  }
  if (mode === "default") {
    const error = await shell.openPath(filePath);
    if (error) throw new Error(error);
    return;
  }
  if (process.platform === "darwin") {
    const application = mode === "vscode" ? "Visual Studio Code" : mode === "zed" ? "Zed" : "TextEdit";
    await executeFile("/usr/bin/open", ["-a", application, filePath]);
    return;
  }
  if (mode === "text-editor") {
    if (process.platform !== "win32") throw new Error("A system text editor is not available on this platform");
    await executeFile("notepad.exe", [filePath]);
    return;
  }
  const target = new URL(`${mode}://file`);
  target.pathname = filePath.replaceAll("\\", "/");
  await shell.openExternal(target.toString());
}

function executeFile(command: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(command, args, (error) => error ? reject(error) : resolve());
  });
}

handle("ohmygame:open-auth-url", async (_event, url: unknown) => {
  if (typeof url !== "string" || !isOAuthAuthorizationUrl(url)) throw new Error("Invalid OAuth authorization URL");
  await shell.openExternal(url);
});
handle("ohmygame:take-auth-callback", () => oauth.takeCallback());
handle("ohmygame:auth-callback-url", () => oauth.callbackUrl());
handle("ohmygame:cancel-auth", () => oauth.cancel());
handle("ohmygame:clipboard-files", async (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid clipboard source");
  const paths = await clipboardFilePaths(clipboard);
  const files = await loadClipboardFiles(paths);
  if (paths.length && !files.length) throw new Error("The copied folder does not contain any files.");
  return files;
});
handle("ohmygame:paste-native", (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid clipboard source");
  event.sender.paste();
});
handle("ohmygame:set-appearance", (event, appearance: unknown) => {
  const senderWindow = BrowserWindow.fromWebContents(event.sender);
  if (!senderWindow || senderWindow.isDestroyed()) throw new Error("Invalid appearance source");
  if (appearance !== "system" && appearance !== "light" && appearance !== "dark") {
    throw new Error("Invalid appearance");
  }
  nativeTheme.themeSource = appearance;
});
if (process.platform === "win32") {
  handle("ohmygame:window-control", (event, action: unknown) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) {
      throw new Error("Invalid window control source");
    }
    if (action === "minimize") mainWindow.minimize();
    else if (action === "toggle-maximize") {
      if (mainWindow.isMaximized()) mainWindow.unmaximize();
      else mainWindow.maximize();
    } else if (action === "close") mainWindow.close();
    else throw new Error("Invalid window control");
  });
  handle("ohmygame:window-state", (event) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) {
      throw new Error("Invalid window state source");
    }
    return { maximized: mainWindow.isMaximized() };
  });
}
handle("ohmygame:set-application-menu-labels", (event, labels: unknown) => {
  if (!mainWindow || event.sender !== mainWindow.webContents || !isApplicationMenuLabels(labels)) {
    throw new Error("Invalid application menu labels");
  }
  menuLabels = labels;
  Menu.setApplicationMenu(Menu.buildFromTemplate(applicationMenuTemplate(labels, process.platform)));
  refreshTrayMenu();
});
handle("ohmygame:browse-plugin-directory", async (event, pluginId: unknown) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid browse source");
  if (!validPluginId(pluginId) || !daemon) throw new Error("Invalid plugin");
  const response = await fetch(`${daemon.runtime.url}/plugins/${encodeURIComponent(pluginId)}/directory`, {
    headers: { authorization: `Bearer ${daemon.runtime.token}` },
  });
  if (!response.ok) throw new Error("Plugin directory is not available");
  const result = await response.json() as { path?: unknown };
  if (typeof result.path !== "string" || !path.isAbsolute(result.path)) throw new Error("Invalid plugin directory");
  const error = await shell.openPath(result.path);
  if (error) throw new Error(error);
});
handle("ohmygame:browse-account-directory", async (event, runtime: unknown, profileId: unknown) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid browse source");
  if (!isAccountRuntimeId(runtime) || !validRouteId(profileId) || !daemon) throw new Error("Invalid account");
  const response = await fetch(`${daemon.runtime.url}/agent-runtimes/${runtime}/profiles/${encodeURIComponent(profileId)}/directory`, {
    headers: { authorization: `Bearer ${daemon.runtime.token}` },
  });
  if (!response.ok) throw new Error("Account directory is not available");
  const result = await response.json() as { path?: unknown };
  if (typeof result.path !== "string" || !path.isAbsolute(result.path)) throw new Error("Invalid account directory");
  const error = await shell.openPath(result.path);
  if (error) throw new Error(error);
});
// 能够在这里打开项目文件的代码编辑器：那些拿走了链接计划，这就是他们在每个平台上安装的方法。
handle("ohmygame:installed-editors", (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid editor source");
  return (Object.keys(PROJECT_FILE_EDITORS) as ProjectFileEditor[])
    .filter((editor) => app.getApplicationNameForProtocol(`${editor}://`) !== "");
});
handle("ohmygame:open-project-file", async (event, projectId: unknown, filePath: unknown, mode: unknown = "default") => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid file open source");
  if (!validRouteId(projectId) || typeof filePath !== "string" || !filePath || filePath.length > 1_000 ||
    typeof mode !== "string" || !PROJECT_FILE_OPEN_MODES.includes(mode as ProjectFileOpenMode) || !daemon) {
    throw new Error("Invalid project file");
  }
  const response = await fetch(`${daemon.runtime.url}/projects/${encodeURIComponent(projectId)}/files/location?path=${encodeURIComponent(filePath)}`, {
    headers: { authorization: `Bearer ${daemon.runtime.token}` },
  });
  if (!response.ok) throw new Error("Project file is not available");
  const result = await response.json() as { path?: unknown };
  if (typeof result.path !== "string" || !path.isAbsolute(result.path)) throw new Error("Invalid project file path");
  await openProjectFile(result.path, mode as ProjectFileOpenMode);
});
handle("ohmygame:reveal-plugin-skill", async (event, pluginId: unknown, skillId: unknown) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid browse source");
  if (!validPluginId(pluginId) || typeof skillId !== "string" || !skillId || skillId.length > 1_000 || !daemon) {
    throw new Error("Invalid Plugin Skill");
  }
  const response = await fetch(`${daemon.runtime.url}/plugins/${encodeURIComponent(pluginId)}/skill-file?id=${encodeURIComponent(skillId)}`, {
    headers: { authorization: `Bearer ${daemon.runtime.token}` },
  });
  if (!response.ok) throw new Error("Plugin Skill is not available");
  const result = await response.json() as { path?: unknown };
  if (typeof result.path !== "string" || !path.isAbsolute(result.path)) throw new Error("Invalid Plugin Skill path");
  shell.showItemInFolder(result.path);
});
// 一个已安装的 Skill 目录，守护进程会解析并检查。
handle("ohmygame:reveal-skill", async (event, scope: unknown, name: unknown, projectId: unknown) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid browse source");
  if ((scope !== "global" && scope !== "project") || typeof name !== "string" || !/^[a-z0-9-]{1,64}$/.test(name)
    || (projectId !== undefined && (typeof projectId !== "string" || !projectId || projectId.length > 200)) || !daemon) {
    throw new Error("Invalid Skill");
  }
  const query = typeof projectId === "string" ? `?project=${encodeURIComponent(projectId)}` : "";
  const response = await fetch(`${daemon.runtime.url}/skills/${scope}/${name}/folder${query}`, {
    headers: { authorization: `Bearer ${daemon.runtime.token}` },
  });
  if (!response.ok) throw new Error("Skill is not available");
  const result = await response.json() as { path?: unknown };
  if (typeof result.path !== "string" || !path.isAbsolute(result.path)) throw new Error("Invalid Skill path");
  shell.showItemInFolder(result.path);
});
// 从 GameStudio 中删除项目。守护进程将项目的文件移动到它自己的存储处，并说出位置；它们从那里到回收站，因此从不删除个人的制作。
handle("ohmygame:remove-project", async (event, projectId: unknown) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid project source");
  if (!validRouteId(projectId) || !daemon) throw new Error("Invalid project");
  const response = await fetch(`${daemon.runtime.url}/projects/${encodeURIComponent(projectId)}?keep=1`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${daemon.runtime.token}` },
  });
  if (!response.ok) {
    const body = await response.json().catch(() => undefined) as { error?: unknown; editor?: string } | undefined;
    if (response.status === 409 && body?.editor && menuLabels.closeNativeEditor)
      throw new Error(`${body.editor} — ${menuLabels.closeNativeEditor}`);
    throw new Error(typeof body?.error === "string" ? body.error : "The project could not be removed");
  }
  const result = await response.json() as { movedTo?: unknown };
  if (result.movedTo === undefined) return;
  if (typeof result.movedTo !== "string" || !path.isAbsolute(result.movedTo)) throw new Error("Invalid removed project folder");
  try {
    await shell.trashItem(result.movedTo);
  } catch {
    throw new Error(`The project was removed, but its files could not be moved to the Trash. They are in ${result.movedTo}`);
  }
  await rmdir(path.dirname(result.movedTo)).catch(() => {});
});
handle("ohmygame:read-usage-data", () => readUsageData());
handle("ohmygame:update-usage-data", (event, enabled: unknown, initialize: unknown) => {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents ||
      event.senderFrame !== mainWindow.webContents.mainFrame ||
      typeof enabled !== "boolean" || typeof initialize !== "boolean") {
    throw new Error("Invalid usage data request");
  }
  return updateUsageData(enabled, initialize);
});
handle("ohmygame:open-logs-directory", async (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid logs folder source");
  mkdirSync(logDirectory, { recursive: true, mode: 0o700 });
  const error = await shell.openPath(logDirectory);
  if (error) throw new Error(error);
});
handle("ohmygame:export-diagnostics", async (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid diagnostics source");
  return desktopDiagnosticsArchive({ logDirectory, logs: [mainLog, daemonLog], service: () => daemon?.state(), redact: redactLog });
});
// 项目文件或网页构建从服务直接到磁盘；窗口从不持有。
handle("ohmygame:save-service-download", async (event, route: unknown, version: unknown, fileName: unknown) => {
  const window = mainWindow;
  const servicePath = serviceDownloadPath(route);
  if (!window || event.sender !== window.webContents || !servicePath || typeof fileName !== "string" ||
      (version !== undefined && typeof version !== "string")) throw new Error("Invalid download request");
  return saveServiceDownload({
    runtime: daemon?.state().runtime,
    path: servicePath,
    version,
    fileName,
    chooseFile: async (name) => {
      const result = await dialog.showSaveDialog(window, { defaultPath: path.join(app.getPath("downloads"), name) });
      return result.canceled ? undefined : result.filePath;
    },
  });
});
handle("ohmygame:select-plugin-directory", async (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid directory selection source");
  const result = await dialog.showOpenDialog(mainWindow, { properties: ["openDirectory"] });
  return result.canceled ? undefined : result.filePaths[0];
});
handle("ohmygame:select-project-directory", async (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid directory selection source");
  const result = await dialog.showOpenDialog(mainWindow, {
    title: "Select project workspace",
    buttonLabel: "Use this folder",
    properties: ["openDirectory", "createDirectory"],
  });
  const selected = result.canceled ? undefined : result.filePaths[0];
  return selected;
});
handle("ohmygame:capture-page", async (event, rectangle: unknown) => {
  const window = mainWindow && event.sender === mainWindow.webContents ? mainWindow : undefined;
  if (!window) throw new Error("Invalid capture source");
  const bounds = captureBounds(rectangle, window.getContentBounds());
  return window.webContents.capturePage(bounds).then((image) => image.toPNG());
});
handle("ohmygame:agent-playtest-state", (event): PlaytestWatchState => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid Agent playtest source");
  return agentPlaytests.watchState();
});
handle("ohmygame:set-agent-playtest-visible", (event, visible: unknown): PlaytestWatchState => {
  if (!mainWindow || event.sender !== mainWindow.webContents || typeof visible !== "boolean") {
    throw new Error("Invalid Agent playtest visibility");
  }
  return agentPlaytests.setVisible(visible);
});
handle("ohmygame:web-game-player-state", (event, projectId: unknown) => {
  requirePlayerSource(event.sender, projectId);
  return webGamePlayers.state(projectId);
});
handle("ohmygame:attach-web-game-preview", (event, projectId: unknown, attachment: unknown, url: unknown, layout: unknown) => {
  requirePlayerSource(event.sender, projectId);
  if (!validRouteId(attachment) || typeof url !== "string" || url.length > 4_000) throw new Error("Invalid game preview target");
  return webGamePlayers.attach(projectId, attachment, mainWindow!, url, requirePreviewLayout(layout), () => resolvePlayerTarget(projectId));
});
handle("ohmygame:layout-web-game-preview", (event, projectId: unknown, attachment: unknown, layout: unknown) => {
  requirePlayerSource(event.sender, projectId);
  if (!validRouteId(attachment)) throw new Error("Invalid game preview attachment");
  webGamePlayers.layout(projectId, attachment, requirePreviewLayout(layout));
});
handle("ohmygame:detach-web-game-preview", (event, projectId: unknown, attachment: unknown) => {
  requirePlayerSource(event.sender, projectId);
  if (!validRouteId(attachment)) throw new Error("Invalid game preview attachment");
  webGamePlayers.detach(projectId, attachment);
});
handle("ohmygame:capture-web-game-preview", (event, projectId: unknown) => {
  requirePlayerSource(event.sender, projectId);
  return webGamePlayers.capture(projectId);
});
handle("ohmygame:clear-browser-data", (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame)
    throw new Error("Invalid browser data source");
  return browserViews.clearData();
});
handle("ohmygame:attach-browser", (event, projectId: unknown, attachment: unknown, layout: unknown, saved: unknown, labels: unknown) => {
  requirePlayerSource(event.sender, projectId);
  if (!validRouteId(attachment) || !isBrowserMenuLabels(labels)) throw new Error("Invalid browser attachment");
  return browserViews.attach(projectId, attachment, mainWindow!, requirePreviewLayout(layout), requireSavedBrowser(saved), labels);
});
handle("ohmygame:layout-browser", (event, projectId: unknown, attachment: unknown, layout: unknown) => {
  requirePlayerSource(event.sender, projectId);
  if (!validRouteId(attachment)) throw new Error("Invalid browser attachment");
  browserViews.layout(projectId, attachment, requirePreviewLayout(layout));
});
handle("ohmygame:browser-ready", (event, projectId: unknown, attachment: unknown) => {
  requirePlayerSource(event.sender, projectId);
  if (!validRouteId(attachment)) throw new Error("Invalid browser attachment");
  browserViews.ready(projectId, attachment);
});
handle("ohmygame:detach-browser", (event, projectId: unknown, attachment: unknown) => {
  requirePlayerSource(event.sender, projectId);
  if (!validRouteId(attachment)) throw new Error("Invalid browser attachment");
  browserViews.detach(projectId, attachment);
});
handle("ohmygame:capture-browser", (event, projectId: unknown) => {
  requirePlayerSource(event.sender, projectId);
  return browserViews.capture(projectId);
});
handle("ohmygame:browser-open", (event, projectId: unknown, url: unknown) => {
  requirePlayerSource(event.sender, projectId);
  if (url !== undefined && typeof url !== "string") throw new Error("Invalid browser address");
  return browserViews.open(projectId, url);
});
handle("ohmygame:browser-tab", (event, projectId: unknown, tabId: unknown, action: unknown, value: unknown) => {
  requirePlayerSource(event.sender, projectId);
  if (!validRouteId(tabId)) throw new Error("Invalid browser tab");
  if (action === "navigate") {
    if (typeof value !== "string") throw new Error("Invalid browser address");
    return browserViews.navigate(projectId, tabId, value);
  }
  if (action === "select") return browserViews.select(projectId, tabId);
  if (action === "close") return browserViews.close(projectId, tabId);
  if (action === "back") return browserViews.back(projectId, tabId);
  if (action === "forward") return browserViews.forward(projectId, tabId);
  if (action === "reload") return browserViews.reload(projectId, tabId, value === true);
  throw new Error("Invalid browser action");
});
handle("ohmygame:filter-web-game-player", (event, projectId: unknown, filter: unknown) => {
  requirePlayerSource(event.sender, projectId);
  if (filter !== null && !isPreviewColorFilter(filter)) throw new Error("Invalid game filter");
  webGamePlayers.setFilter(projectId, filter ?? undefined);
});
handle("ohmygame:open-web-game-player", (event, projectId: unknown, request: unknown) => {
  requirePlayerSource(event.sender, projectId);
  const input = request as Partial<WebGamePlayerRequest> | null;
  if (!input || typeof input.path !== "string" || input.path.length > 2_000 || !isValidPlaytestViewport(input.viewport)) {
    throw new Error("Invalid game player target");
  }
  return webGamePlayers.open(projectId, input as WebGamePlayerRequest, () => resolvePlayerTarget(projectId));
});
handle("ohmygame:close-web-game-player", (event, projectId: unknown) => {
  requirePlayerSource(event.sender, projectId);
  webGamePlayers.closeProject(projectId);
});
handle("ohmygame:refresh-web-game-player", (event, projectId: unknown, reload: unknown = false) => {
  requirePlayerSource(event.sender, projectId);
  if (typeof reload !== "boolean") throw new Error("Invalid game player refresh");
  return webGamePlayers.refresh(projectId, () => resolvePlayerTarget(projectId), reload);
});
handle("ohmygame:start-game-recording", (event, projectId: unknown) => {
  requirePlayerSource(event.sender, projectId);
  return startGameRecording(projectId);
});
handle("ohmygame:stop-game-recording", (event, projectId: unknown) => {
  requirePlayerSource(event.sender, projectId);
  gameRecorder.stop(projectId);
});
handle("ohmygame:game-recording-state", (event, projectId: unknown) => {
  requirePlayerSource(event.sender, projectId);
  return gameRecordings.get(projectId) ?? { projectId, status: "idle" };
});
handle("ohmygame:runtime-state", (event) => {
  if (!BrowserWindow.fromWebContents(event.sender) || !daemon) throw new Error("Invalid background service source");
  return daemon.state();
});
handle("ohmygame:restart-runtime", async (event, options: unknown) => {
  if (!mainWindow || event.sender !== mainWindow.webContents || !daemon || quitting) throw new Error("Invalid background service source");
  if ((await editorShutdownRefusal()) !== undefined) return daemon.state();
  return daemon.restart({ safeMode: (options as { safeMode?: unknown } | undefined)?.safeMode === true });
});

async function startGameRecording(projectId: string): Promise<void> {
  // 按钮和快捷键都可以在第一个开始前同时询问。
  if (gameRecordingStarts.has(projectId)) return;
  gameRecordingStarts.add(projectId);
  let outcome: Promise<GameRecordingSaved>;
  try {
    const { contents, title } = await webGamePlayers.recordingTarget(projectId);
    // 过滤器在第一个帧被捕获之前关闭。
    await webGamePlayers.setRecording(projectId, true);
    ({ outcome } = await gameRecorder.start(projectId, contents, { title, maxSeconds: GAME_RECORDING_MAX_SECONDS, projectId }));
  } catch (cause) {
    void webGamePlayers.setRecording(projectId, false);
    if (gameRecordings.has(projectId)) publishGameRecording({ projectId, status: "idle" });
    throw cause;
  } finally {
    gameRecordingStarts.delete(projectId);
  }
  if (gameRecordings.get(projectId)?.status !== "saving") {
    publishGameRecording({ projectId, status: "recording", startedAt: Date.now(), maxSeconds: GAME_RECORDING_MAX_SECONDS });
  }
  void outcome.then(
    (saved) => publishGameRecording({ projectId, status: "idle", saved }),
    (cause: unknown) => publishGameRecording({ projectId, status: "idle", error: cause instanceof Error ? cause.message : String(cause) }),
  ).finally(() => void webGamePlayers.setRecording(projectId, false));
}

function publishGameRecording(state: GameRecordingState): void {
  if (state.status === "idle") gameRecordings.delete(state.projectId);
  else gameRecordings.set(state.projectId, state);
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("ohmygame:game-recording-state", state);
}

/** 录音会传到它所记录的项目的媒体，在那里三分机可以将其剪掉。 */
async function saveGameRecording(file: GameRecordingFile, projectId: string): Promise<GameRecordingSaved> {
  if (!daemon) throw new Error("The game service is unavailable.");
  const name = gameRecordingFileName(file.title, new Date(), file.extension);
  const query = new URLSearchParams({ name, mediaType: file.mediaType });
  const response = await fetch(`${daemon.runtime.url}/projects/${encodeURIComponent(projectId)}/media?${query}`, {
    method: "POST",
    headers: { authorization: `Bearer ${daemon.runtime.token}`, "content-type": "application/octet-stream" },
    body: Readable.toWeb(createReadStream(file.path)) as ReadableStream,
    duplex: "half",
  } as RequestInit);
  const saved = await response.json().catch(() => undefined) as { path?: string; error?: string; message?: string } | undefined;
  if (!response.ok || !saved?.path) throw new Error(saved?.message ?? saved?.error ?? "The recording could not be saved to the project.");
  return { path: saved.path, name: saved.path.split("/").at(-1) ?? name, duration: file.duration, bytes: file.bytes };
}

function requirePlayerSource(sender: Electron.WebContents, projectId: unknown): asserts projectId is string {
  if (!mainWindow || sender !== mainWindow.webContents || !validRouteId(projectId) || !daemon) {
    throw new Error("Invalid game player source");
  }
}

/** 一个项目保存了标签，从面板中；只有它们的地址和标题被使用。 */
function requireSavedBrowser(value: unknown): ProjectBrowser {
  const saved = value as Partial<ProjectBrowser> | null;
  if (!saved || !Array.isArray(saved.tabs) || saved.tabs.length > 100) throw new Error("Invalid browser tabs");
  const tabs = saved.tabs.flatMap((tab) => tab && validRouteId(tab.id) && typeof tab.url === "string" && typeof tab.title === "string" && (!tab.url || isBrowserUrl(tab.url))
    ? [{ id: tab.id, url: tab.url, title: tab.title.slice(0, 500) }] : []);
  return { tabs, ...(typeof saved.active === "string" ? { active: saved.active } : {}), visits: [] };
}

function requirePreviewLayout(value: unknown): WebGamePreviewLayout {
  const layout = value as Partial<WebGamePreviewLayout> | null;
  const bounds = layout?.bounds;
  if (!bounds || typeof layout.visible !== "boolean" ||
      ![bounds.x, bounds.y, bounds.width, bounds.height].every((entry) => Number.isFinite(entry) && entry >= 0 && entry <= 32_768)) {
    throw new Error("Invalid game preview bounds");
  }
  return layout as WebGamePreviewLayout;
}

async function resolvePlayerTarget(projectId: string): Promise<WebGamePlayerTarget> {
  if (!daemon) throw new Error("The game service is unavailable.");
  const headers = { authorization: `Bearer ${daemon.runtime.token}` };
  const projectUrl = `${daemon.runtime.url}/projects/${encodeURIComponent(projectId)}`;
  const current = await fetch(projectUrl, { headers });
  const project = await current.json() as { error?: string; message?: string };
  if (!current.ok) throw new Error(project.message ?? project.error ?? "The project could not be loaded.");
  const version = current.headers.get("x-workspace-version") ?? "0";
  const response = await fetch(`${projectUrl}/preview?reuse=1`, {
    method: "POST", headers: { ...headers, "x-workspace-version": version },
  });
  const result = await response.json() as { url?: string; title?: string; error?: string; message?: string };
  if (!response.ok || !result.url || !result.title) throw new Error(result.message ?? result.error ?? "The game server could not start.");
  return { url: result.url, title: result.title };
}

// 自己窗口中的社区游戏；渲染器将游戏及其公布的地址命名，窗口可能显示而别无其他。
handle("ohmygame:community-game-window", async (event, action: unknown, gameId: unknown, playUrl: unknown, title: unknown) => {
  if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame)
    throw new Error("Invalid game window source");
  if (!validRouteId(gameId)) throw new Error("Invalid game");
  if (action === "open") await communityGames.open(gameId, playUrl, title, mainWindow);
  else if (action === "isOpen") return communityGames.isOpen(gameId);
  else if (action === "close") communityGames.close(gameId);
  else throw new Error("Invalid game window action");
  return true;
});

handle("ohmygame:notification-preferences", (event, value: unknown) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid notification source");
  const preferences = parseAgentNotificationPreferences(value);
  if (!preferences) throw new Error("Invalid notification preferences");
  agentNotifications.setPreferences(preferences);
});
handle("ohmygame:notification-view", (event, value: unknown) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid notification source");
  const view = parseAgentNotificationTarget(value);
  if (view === undefined) throw new Error("Invalid conversation");
  agentNotifications.setView(view);
});
handle("ohmygame:notification-result-read", (event, value: unknown) => {
  if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) {
    throw new Error("Invalid notification source");
  }
  const result = parseAgentResultRead(value);
  if (!result) throw new Error("Invalid result cursor");
  agentNotifications.markResultRead(result);
});
handle("ohmygame:take-notification-target", (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid notification source");
  const target = notificationTarget;
  notificationTarget = undefined;
  return target;
});
handle("ohmygame:notification-permission", (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid notification source");
  return notificationPermission.status();
});
handle("ohmygame:request-notification-permission", (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid notification source");
  return notificationPermission.request();
});
handle("ohmygame:notification-prompt-sent", (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid notification source");
  return notificationPermission.requestOncePerLaunch();
});
handle("ohmygame:open-notification-settings", (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid notification source");
  return notificationPermission.openSettings();
});
handle("ohmygame:update-state", () => updater?.state() ?? null);
handle("ohmygame:check-for-update", () => (updateChecks ? updateChecks.manual() : updater?.check()));
handle("ohmygame:download-update", () => updater?.download());
handle("ohmygame:install-update", () => updater?.install());
// 设置 – 常规：主窗口显示智能体工作时，且当事人不想睡觉。
let keepAwakeBlocker: number | undefined;
function setKeepAwake(enabled: boolean): void {
  if (enabled && keepAwakeBlocker === undefined) keepAwakeBlocker = powerSaveBlocker.start("prevent-app-suspension");
  else if (!enabled && keepAwakeBlocker !== undefined) {
    powerSaveBlocker.stop(keepAwakeBlocker);
    keepAwakeBlocker = undefined;
  }
}
handle("ohmygame:set-keep-awake", (event, enabled: unknown) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid keep-awake source");
  setKeepAwake(enabled === true);
});
handle("ohmygame:focus-window", (event) => {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) throw new Error("Invalid focus source");
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
});
handle("ohmygame:set-automatic-updates", (event, enabled: unknown) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid update source");
  if (typeof enabled !== "boolean") throw new Error("Invalid automatic update setting");
  updater?.setAutomatic(enabled);
});
handle("ohmygame:restart-app", (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid restart source");
  if (quitting) return;
  restartPending = true;
  app.quit();
});

handle("ohmygame:background-running", async (event, enabled?: unknown) => {
  if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame)
    throw new Error("Invalid background-running source");
  if (process.platform !== "darwin" && process.platform !== "win32") throw new Error("Background running is unavailable on this platform");
  if (!backgroundRunning) throw new Error("Background running is not ready");
  if (enabled === undefined) return backgroundRunning.read();
  if (typeof enabled !== "boolean") throw new Error("Invalid background-running setting");
  const value = await backgroundRunning.set(enabled);
  // 关闭后完成的设置更改不能留下无法到达的隐藏窗口。
  if (!value && mainWindow && !mainWindow.isVisible()) await showMainWindow();
  return value;
});

// 设置 → 一般： GPU 重复崩溃后返回到软件渲染。
handle("ohmygame:gpu-fallback", (event, disabled: unknown) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Invalid GPU fallback source");
  if (disabled === undefined) return { disabled: readGpuFallback(gpuFallbackFile) };
  if (typeof disabled !== "boolean") throw new Error("Invalid GPU fallback setting");
  setGpuFallback(gpuFallbackFile, disabled);
  return { disabled: readGpuFallback(gpuFallbackFile) };
});

// 关闭选入时保留每个平台的默认值，明确退出总是关闭。
app.on("window-all-closed", () => {
  if (process.platform !== "darwin" && !backgroundRunning?.enabled) app.quit();
});
app.on("activate", () => { void showMainWindow(); });
app.on("second-instance", () => { void showMainWindow(); });
app.on("will-quit", () => backgroundRunning?.dispose());
app.on("before-quit", (event) => {
  if (quitting || !daemon) return;
  event.preventDefault();
  if (quitPending) return;
  quitPending = true;
  void prepareShutdown().then(() => {
    if (restartPending) app.relaunch();
    app.quit();
  }).catch(() => { quitPending = false; restartPending = false; void showMainWindow(); });
});

try {
  await app.whenReady();
  // 英文直到主窗口的渲染器发送应用的语言。
  Menu.setApplicationMenu(Menu.buildFromTemplate(applicationMenuTemplate({}, process.platform)));
  nativeTheme.themeSource = "system";
  const rendererOrigin = useBuiltRenderer ? "null" : new URL(developmentRendererUrl).origin;
  const dataDirectory = process.env.OHMYGAME_DATA_DIR ?? path.join(app.getPath("userData"), "data");
  if (process.platform === "darwin" || process.platform === "win32") {
    backgroundRunning = new BackgroundRunning(
      path.join(dataDirectory, "background-running.json"),
      process.platform === "win32" ? createBackgroundTray : undefined,
    );
    await backgroundRunning.initialize().catch((cause) => console.warn("Background running is unavailable", cause));
  }
  const systemProxySession = session.fromPartition("ohmygame-system-proxy", { cache: false });
  await systemProxySession.setProxy({ mode: "system" });
  const network = await prepareDesktopNetwork({
    dataDirectory,
    environment: app.isPackaged ? await packagedEnvironment() : { ...process.env },
    resolveProxy: (url) => systemProxySession.resolveProxy(url),
  });
  gameSignIn = gameSignInIssuer(network.environment);
  // 主机使用相同的本地绕道；为守护进程政策解析保留原始环境。
  setGlobalDispatcher(createNetworkDispatcher(network.active));
  let activeNetwork = network.active;
  let proxyConfig = electronProxyConfig(activeNetwork);
  const updaterSession = session.fromPartition("electron-updater", { cache: false });
  const startupSessions = [session.defaultSession, updaterSession];
  const refreshUpdaterProxy = async (): Promise<void> => {
    await systemProxySession.forceReloadProxyConfig();
    const refreshed = await prepareDesktopNetwork({
      dataDirectory,
      environment: app.isPackaged ? await packagedEnvironment() : { ...process.env },
      resolveProxy: (url) => systemProxySession.resolveProxy(url),
    });
    const refreshedProxyConfig = electronProxyConfig(refreshed.active);
    await updaterSession.setProxy(refreshedProxyConfig);
    activeNetwork = refreshed.active;
    proxyConfig = refreshedProxyConfig;
  };
  app.on("login", (event, _contents, _request, authInfo, callback) => {
    if (!authInfo.isProxy) return;
    const credentials = proxyCredentials(activeNetwork, authInfo.host, authInfo.port);
    if (!credentials) return;
    event.preventDefault();
    callback(credentials.username, credentials.password);
  });
  app.on("session-created", (createdSession) => {
    void createdSession.setProxy(proxyConfig).catch((error) => console.warn("Could not configure session proxy", error));
  });
  await Promise.all(startupSessions.map((startupSession) => startupSession.setProxy(proxyConfig)));
  // 缺少的发射装置只留下外部智能体无法连接；应用仍然启动。
  const externalMcpLauncher = await installExternalMcpLauncher({
    binDirectory: path.join(app.getPath("userData"), "bin"),
    executable: process.execPath,
    entry: path.join(moduleDirectory, "external-mcp-main.js"),
    dataDirectory,
    ...(app.isPackaged ? {} : { appPath: repositoryRoot }),
  }).catch((error) => { console.warn(`Could not install the ${appName} MCP launcher`, error); return undefined; });
  clearExternalMcpApp = await markExternalMcpApp(dataDirectory).catch(() => undefined);
  daemon = new DaemonSupervisor({
    // `--safe-mode` 以没有插件运行开始，对于一个中断应用的插件。
    safeMode: process.argv.includes("--safe-mode"),
    daemonEntry: path.join(moduleDirectory, "../daemon/server.js"),
    dataDirectory,
    token: randomBytes(32).toString("base64url"),
    allowedOrigins: [rendererOrigin],
    // `file://` 页发送源 `null`，但 CSP 仅与 `file:` 匹配。
    pluginFrameAncestors: [useBuiltRenderer ? "file:" : rendererOrigin],
    piAgentDirectory: process.env.PI_CODING_AGENT_DIR ?? path.join(app.getPath("userData"), "pi-agent"),
    pluginUiDirectory: app.isPackaged ? path.join(process.resourcesPath, "plugin-ui") : undefined,
    preinstalledPluginsDirectory: app.isPackaged
      ? path.join(process.resourcesPath, "preinstalled-plugins")
      : path.join(repositoryRoot, ".runtime", "preinstalled-plugins"),
    examplesDirectory: app.isPackaged
      ? path.join(process.resourcesPath, "examples")
      : path.join(repositoryRoot, "resources", "examples"),
    ...(externalMcpLauncher ? { externalMcpLauncher } : {}),
    externalSkillDirectory: app.isPackaged
      ? path.join(process.resourcesPath, "integrations", "skills", "ohmygame-studio")
      : path.join(repositoryRoot, "integrations", "skills", "ohmygame-studio"),
    runtimeBin: app.isPackaged
      ? process.platform === "win32"
        ? path.join(process.resourcesPath, "runtime", "node")
        : path.join(process.resourcesPath, "runtime", "node", "bin")
      : undefined,
    environment: network.environment,
    resolveSystemProxy: async () => {
      // 一个单独的系统配置会话保持检测独立于手动应用代理。
      await systemProxySession.forceReloadProxyConfig();
      return systemProxySession.resolveProxy(SYSTEM_PROXY_TARGET);
    },
    development: !useBuiltRenderer,
    healthTimeoutMs: 60_000,
    log: daemonLog,
    logDirectory,
    handlePlaytestRequest: (request, signal) => agentPlaytests.request(request, signal),
    handleBrowserRequest: (request, signal) => agentBrowser.request(request, signal),
    onState: (state) => {
      mainLog.line(runtimeStateLine(state));
      if (state.status !== "ready") {
        webGamePlayers.close();
        agentPlaytests.close();
        gameRecorder.close();
      }
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) window.webContents.send("ohmygame:runtime-state", state);
      }
    },
  });
  await daemon.start();
  agentNotifications.start();
  updater = new DesktopUpdater(app.getVersion(), () => prepareShutdown(true), refreshUpdaterProxy);

  if (!useBuiltRenderer) await waitForRenderer(developmentRendererUrl);
  updater.subscribe((state) => mainWindow?.webContents.send("ohmygame:update-state", state));
  // 同样的失败随着更新状态的所有其他变化再次发布。
  let updateFailure: string | undefined;
  updater.subscribe((state) => {
    const failure = updateFailureLine(state);
    if (failure && failure !== updateFailure) mainLog.line(failure);
    updateFailure = failure;
  });
  await openMainWindow();
  startupComplete = true;
  if (app.isPackaged) {
    updateChecks = new DesktopUpdateCheckScheduler(updater);
    updateChecks.start();
  }
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(error);
  if (app.isReady()) dialog.showErrorBox(`${appName} could not start`, message);
  await stopServices();
  app.exit(1);
}

async function openMainWindow(): Promise<void> {
  if (!daemon) throw new Error("The daemon is not running");
  // beforeLoad 在第一个等待前运行，所以第二个激活时看到 mainWindow 已经设置。
  await createDesktopWindow({
    runtime: daemon.runtime,
    preloadPath: path.join(moduleDirectory, "preload.cjs"),
    rendererUrl: useBuiltRenderer ? undefined : developmentRendererUrl,
    rendererFile: useBuiltRenderer ? path.join(moduleDirectory, "../renderer/index.html") : undefined,
    sidebarVibrancy: true,
    integratedWindowControls: true,
    gameSignInIssuer: gameSignIn,
    beforeLoad: (window) => {
      mainWindow = window;
      if (process.platform === "win32") showWaitingOverlay();
      window.webContents.on("console-message", (details) => {
        for (const line of rendererConsoleLines(details)) mainLog.line(line);
      });
      window.webContents.on("did-start-navigation", (_event, _url, inPlace, mainFrame) => {
        if (mainFrame && !inPlace) browserViews.dispose();
      });
      const crashRecovery = new RendererCrashRecovery();
      let allowClose = false;
      window.webContents.on("render-process-gone", (_event, details) => {
        // 页面已经消失，所以坐在那里的土著视图已经没有了可以支撑的了。
        browserViews.dispose();
        webGamePlayers.close();
        if (quitting || window.isDestroyed() || window.webContents.isDestroyed()) return;
        const action = crashRecovery.record(details.reason);
        if (action === "ignore") return;
        mainLog.line(`Main window renderer stopped (${details.reason}, exit code ${details.exitCode}).`);
        if (action === "reload") {
          mainLog.line("Reloading main window after renderer exit.");
          window.webContents.reload();
          return;
        }
        mainLog.line("Main window renderer stopped repeatedly; asking before reloading.");
        void dialog.showMessageBox(window, {
          type: "error",
          title: appName,
          message: `The ${appName} window stopped unexpectedly.`,
          detail: `Reason: ${details.reason} (exit code ${details.exitCode}). Reload to try again, or close the window.`,
          buttons: ["Reload", "Close"],
          defaultId: 0,
          cancelId: 1,
        }).then(({ response }) => {
          if (quitting || window.isDestroyed()) return;
          if (response === 0 && !window.webContents.isDestroyed()) {
            crashRecovery.reset();
            window.webContents.reload();
          } else {
            allowClose = true;
            window.close();
          }
        }).catch(() => {});
      });
      // Electron 显示没有自己的菜单，因此文本无法复制或带回链接地址。
      window.webContents.on("context-menu", (_event, params) => {
        const items = windowContextMenuTemplate(params, menuLabels, {
          openLink: (url) => void openInBrowser(url),
          copy: (text) => clipboard.writeText(text),
        });
        if (items.length) Menu.buildFromTemplate(items).popup({ window });
      });
      window.on("show", () => {
        webGamePlayers.synchronize();
        browserViews.synchronize();
        updateChecks?.onFocus();
      });
      if (process.platform === "win32") {
        const sendWindowState = () => {
          if (!window.isDestroyed()) window.webContents.send("ohmygame:window-state", { maximized: window.isMaximized() });
        };
        window.on("maximize", sendWindowState);
        window.on("unmaximize", sendWindowState);
      }
      window.on("focus", () => {
        updateChecks?.onFocus();
        if (process.platform !== "darwin") window.flashFrame(false);
        agentNotifications.focusChanged();
      });
      window.on("hide", () => { webGamePlayers.synchronize(); browserViews.synchronize(); });
      window.on("minimize", () => { webGamePlayers.synchronize(); browserViews.synchronize(); });
      window.on("restore", () => { webGamePlayers.synchronize(); browserViews.synchronize(); });
      window.on("resize", () => { webGamePlayers.synchronize(); browserViews.synchronize(); });
      const close = new RendererCloseRequest(
        (id) => window.webContents.send("ohmygame:prepare-close", id),
        (id, error) => { if (!window.isDestroyed()) window.webContents.send("ohmygame:cancel-close", id, error); },
      );
      rendererClose = close;
      window.on("close", (event) => {
        if (quitting || allowClose || window.webContents.isCrashed()) return;
        event.preventDefault();
        if (backgroundRunning?.enabled && !quitPending) {
          // 隐藏使渲染器及其工作区保持生命力；不要进入其关闭状态。
          window.hide();
          agentNotifications.focusChanged();
          return;
        }
        void close.request().then(() => {
          if (quitPending || quitting || allowClose || window.isDestroyed()) return;
          allowClose = true;
          window.close();
        }).catch(() => {});
      });
      window.once("closed", () => {
        if (mainWindow === window) {
          mainWindow = undefined;
          rendererClose = undefined;
          agentNotifications.setView(null);
          setKeepAwake(false);
        }
        webGamePlayers.close();
        communityGames.closeAll();
        browserViews.dispose();
      });
    },
  });
}

async function packagedEnvironment(): Promise<NodeJS.ProcessEnv> {
  const environment = { ...process.env };
  // 重建生成一个本地二进制，它不能从 app.asar 内部运行。
  environment.ESBUILD_BINARY_PATH ??= packagedEsbuildBinary();
  const config = JSON.parse(readFileSync(path.join(process.resourcesPath, "desktop-config.json"), "utf8")) as {
    cloudApiUrl?: unknown;
    publishApiUrl?: unknown;
    gameServiceUrl?: unknown;
  };
  // 出版的游戏可到达房间，云储蓄和本服务上的领头板。
  if (!environment.OHMYGAME_GAME_SERVICE_URL && !environment.MULTIPLAYER_PUBLISH_SERVER_URL && typeof config.gameServiceUrl === "string" && config.gameServiceUrl)
    environment.OHMYGAME_GAME_SERVICE_URL = config.gameServiceUrl;
  if (!environment.CLOUD_API_URL && !environment.PUBLISH_API_URL) {
    const cloudApiUrl = typeof config.cloudApiUrl === "string" && config.cloudApiUrl
      ? config.cloudApiUrl
      : typeof config.publishApiUrl === "string" && config.publishApiUrl ? config.publishApiUrl : undefined;
    if (cloudApiUrl) {
      environment.CLOUD_API_URL = cloudApiUrl;
    }
  }
  return environment;
}

function captureBounds(value: unknown, content: Electron.Rectangle): Electron.Rectangle {
  if (!value || typeof value !== "object") throw new Error("Invalid capture bounds");
  const candidate = value as Partial<Electron.Rectangle>;
  const numbers = [candidate.x, candidate.y, candidate.width, candidate.height];
  if (!numbers.every((number) => typeof number === "number" && Number.isFinite(number))) {
    throw new Error("Invalid capture bounds");
  }
  const bounds = {
    x: Math.max(0, Math.round(candidate.x!)),
    y: Math.max(0, Math.round(candidate.y!)),
    width: Math.round(candidate.width!),
    height: Math.round(candidate.height!),
  };
  if (bounds.width < 1 || bounds.height < 1 || bounds.width > 4096 || bounds.height > 4096 ||
      bounds.x + bounds.width > content.width || bounds.y + bounds.height > content.height) {
    throw new Error("Invalid capture bounds");
  }
  return bounds;
}

/** `publisher/name`，编码为路线。 */
function validPluginId(value: unknown): value is string {
  return typeof value === "string" && /^[^/]{1,200}\/[^/]{1,200}$/.test(value);
}

function validRouteId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 200 && !value.includes("/");
}

function packagedEsbuildBinary(): string {
  // 解决 Esbuild 自己的目录中的平台包，esbuild 就是这样，因为当另一个依赖性带来不同的 esbuild 版本时，包装可能会嵌入它。
  const esbuildPackage = createRequire(import.meta.url).resolve("esbuild/package.json");
  const platformPackage = createRequire(esbuildPackage).resolve(`@esbuild/${process.platform}-${process.arch}/package.json`);
  const packageDirectory = path.dirname(platformPackage)
    .replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`);
  return path.join(packageDirectory, process.platform === "win32" ? "esbuild.exe" : path.join("bin", "esbuild"));
}
