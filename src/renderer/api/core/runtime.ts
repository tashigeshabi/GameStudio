import type { DesktopRuntimeService, ServiceDownloadResult } from "@/shared/contracts/desktop-runtime.js";
import type { ProjectFileOpenMode, ProjectFileEditor } from "@/shared/contracts/contracts.js";
import type { AccountRuntimeId } from "@/shared/agent/agent-runtimes.js";
import type { SkillScope } from "@/shared/agent/skills.js";
import type { DesktopClipboardFile } from "@/shared/utils/file-transfer.js";
import type { WebGamePlayerBridge } from "@/shared/preview/web-game-player.js";
import type { DesktopBrowserBridge } from "@/shared/contracts/browser.js";
import type { PlaytestWatchState } from "@/shared/preview/playtest.js";
import type { AgentNotificationPreferences, AgentNotificationTarget, AgentResultRead, AgentNotificationPermission } from "@/shared/agent/agent-notifications.js";
import type { DesktopUpdateState } from "@/shared/types/desktop-update.js";
import { workspaceVersion, assertWorkspaceVersion } from "@/renderer/features/workspace/workspace-version.js";
import { runtimeConnection } from "@/renderer/features/desktop/runtime-connection.js";
import { t } from "@/renderer/i18n.js";

const API_BASE = "/api";

interface DesktopRuntime {
  /** 本地服务的访问地址，后续用于拼接 API 路径。例如，apiUrl("/projects")
   * 会把它和 "/projects" 组合成完整请求地址。
   */
  daemonUrl: string;
  /** 用于访问本地服务的授权令牌，后续用于请求头中。 */
  token: string;
}

declare global {
  interface Window {
    ohMyGameDesktop?: {
      platform: string;
      runtime: DesktopRuntime;
      runtimeService?: DesktopRuntimeService;
      openExternal: (url: string) => Promise<void>;
      /** 命名 https 页面，素材源即将嵌入，然后保留在自己的网站。 */
      allowLibraryEmbed?: (url: string) => Promise<void>;
      /** 社区游戏在自己的窗口，每场游戏1场。 */
      communityGameWindow?: {
        open: (gameId: string, playUrl: string, title: string) => Promise<boolean>;
        isOpen: (gameId: string) => Promise<boolean>;
        close: (gameId: string) => Promise<boolean>;
        onChange: (listener: (gameId: string, open: boolean) => void) => () => void;
      };
      setAppearance: (appearance: "system" | "light" | "dark") => Promise<void>;
      zoom?: { get: () => number; set: (factor: number) => void };
      readUsageData?: () => Promise<boolean>;
      onUsageDataChanged?: (listener: (enabled: boolean) => void) => void;
      updateUsageData?: (enabled: boolean, initialize: boolean) => Promise<boolean>;
      backgroundRunning?: {
        get: () => Promise<boolean>;
        set: (enabled: boolean) => Promise<boolean>;
      };
      /** 重复 GPU 进程崩溃后的软件渲染（Settings → General）。 */
      gpuFallback?: {
        get: () => Promise<{ disabled: boolean }>;
        /** 设定硬件加速是否保持关闭；它在下一次发射时返回。 */
        set: (disabled: boolean) => Promise<{ disabled: boolean }>;
      };
      restartApp?: () => Promise<void>;
      /** 在一个智能体工作期间（Settings – General），暂停系统睡眠。 */
      setKeepAwake?: (enabled: boolean) => Promise<void>;
      /** 将主窗口向前移动，以获取点击对象的通知。 */
      focusWindow?: () => Promise<void>;
      onPrepareClose?: (listener: () => Promise<void>) => () => void;
      onCancelClose?: (listener: (error?: string) => void) => () => void;
      windowMenu?: {
        /** 以应用的语言命名应用菜单的项目。 */
        setLabels: (labels: Record<string, string>) => Promise<void>;
      };
      /** 窗口的控制器，在 Windows 上的渲染器中绘制。 */
      windowControls?: {
        minimize: () => Promise<void>;
        toggleMaximize: () => Promise<void>;
        close: () => Promise<void>;
        state: () => Promise<{ maximized: boolean }>;
        onState: (listener: (state: { maximized: boolean }) => void) => () => void;
      };
      openProjectFile: (projectId: string, filePath: string, mode?: ProjectFileOpenMode) => Promise<void>;
      /** 安装在这里的代码编辑器，其中 `openProjectFile` 可以打开。 */
      installedEditors?: () => Promise<ProjectFileEditor[]>;
      browsePluginDirectory: (pluginId: string) => Promise<void>;
      browseAccountDirectory?: (runtime: AccountRuntimeId, profileId: string) => Promise<void>;
      revealPluginSkill: (pluginId: string, skillId: string) => Promise<void>;
      /** 旧的桌面建筑缺少它。 */
      revealSkill?: (scope: SkillScope, name: string, projectId?: string) => Promise<void>;
      selectPluginDirectory: () => Promise<string | undefined>;
      selectProjectDirectory: () => Promise<string | undefined>;
      /** 磁盘上显示一个已丢弃的文件或目录，或者页面中创建的文件或目录的“ ”。旧桌面构建缺少它。 */
      pathForFile?: (file: File) => string;
      /** 旧桌面构建不写入日志文件。 */
      openLogsDirectory?: () => Promise<void>;
      removeProject?: (projectId: string) => Promise<void>;
      /** 构建没有背景服务的 ZIP 诊断器，因为当它不运行时。 */
      exportDiagnostics?: () => Promise<Uint8Array<ArrayBuffer>>;
      /** 将项目的归档或网页构建从服务直接保存到磁盘；旧的构建缺少它。 */
      saveServiceDownload?: (route: string, version: string | undefined, fileName: string) => Promise<ServiceDownloadResult>;
      clipboard: {
        files: () => Promise<DesktopClipboardFile[]>;
        paste: () => Promise<void>;
      };
      capturePage: (bounds: { x: number; y: number; width: number; height: number }) => Promise<Uint8Array>;
      webGamePlayer?: WebGamePlayerBridge;
      /** 浏览器面板的页面；桌面应用外缺。 */
      browser?: DesktopBrowserBridge;
      agentPlaytests?: {
        state: () => Promise<PlaytestWatchState>;
        setVisible: (visible: boolean) => Promise<PlaytestWatchState>;
        onState: (listener: (state: PlaytestWatchState) => void) => () => void;
      };
      /** 旧的桌面建筑不显示通知。 */
      notifications?: {
        setPreferences: (preferences: AgentNotificationPreferences) => Promise<void>;
        /** 窗口显示的对话，因此它的通知在前面时不显示。 */
        setView: (view: AgentNotificationTarget | null) => Promise<void>;
        markResultRead: (result: AgentResultRead) => Promise<void>;
        /** 一次点击通知打开一次。 */
        takeTarget: () => Promise<AgentNotificationTarget | undefined>;
        onTarget: (listener: () => void) => () => void;
        permission: () => Promise<AgentNotificationPermission>;
        /** 如果用户尚未决定，显示系统提示。 */
        requestPermission: () => Promise<AgentNotificationPermission>;
        /** 每次发射的第一时间需要获得许可。 */
        promptSent: () => Promise<AgentNotificationPermission>;
        openSettings: () => Promise<void>;
      };
      updates: {
        state: () => Promise<DesktopUpdateState | null>;
        check: () => Promise<void>;
        download: () => Promise<void>;
        install: () => Promise<void>;
        /** 下载本身发现发布，并安装在退出时。 */
        setAutomatic?: (enabled: boolean) => Promise<void>;
        onState: (listener: (state: DesktopUpdateState) => void) => () => void;
      };
      auth: {
        callbackUrl: () => Promise<string>;
        cancel: () => Promise<void>;
        openUrl: (url: string) => Promise<void>;
        takeCallback: () => Promise<string | undefined>;
        onCallback: (listener: () => void) => () => void;
      };
    };
  }
}

export function apiUrl(path: string): string {
  const runtime = desktopRuntime();
  return runtime ? `${runtime.daemonUrl}${path}` : `${API_BASE}${path}`;
}

export function projectRuntimeHeaders(projectId: string, version = workspaceVersion(projectId)): HeadersInit {
  assertWorkspaceVersion(projectId, version);
  return { ...runtimeHeaders(), "x-workspace-version": version };
}

export function runtimeHeaders(): HeadersInit {
  const runtime = desktopRuntime();
  return runtime ? { authorization: `Bearer ${runtime.token}` } : {};
}

function desktopRuntime(): DesktopRuntime | undefined {
  const desktop = window.ohMyGameDesktop;
  if (!desktop) return;
  const state = runtimeConnection();
  if (state.status !== "ready") throw new Error(t("api.serviceUnavailableLong"));
  return state.runtime ? { daemonUrl: state.runtime.url, token: state.runtime.token } : desktop.runtime;
}

export function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
}
