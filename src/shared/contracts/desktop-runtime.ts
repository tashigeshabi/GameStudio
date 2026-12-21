export interface DaemonRuntime {
  url: string;
  token: string;
  /** 插件页从哪里服务；它们的帧不能离开它。 */
  pluginUiUrl?: string;
}

export interface DesktopRuntimeState {
  status: "starting" | "ready" | "recovering" | "error" | "stopped";
  generation: number;
  recovered: boolean;
  runtime?: DaemonRuntime;
  error?: string;
  /** 开始于没有运行插件，从一个打破应用恢复。 */
  safeMode?: boolean;
}

export interface DesktopRuntimeService {
  state(): Promise<DesktopRuntimeState>;
  /** 重新恢复服务； `safeMode` 启动时没有插件运行，通常没有插件。 */
  restart(options?: { safeMode?: boolean }): Promise<DesktopRuntimeState>;
  onState(listener: (state: DesktopRuntimeState) => void): () => void;
}

/** 如何保存背景服务构建的文件，如项目存档，结束了。 */
export type ServiceDownloadResult =
  | { status: "saved" }
  | { status: "canceled" }
  /** 服务回答错误：其状态和身体，请窗口解释。 */
  | { status: "refused"; code: number; body: unknown };
