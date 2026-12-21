import { appName } from "../../shared/config/index.js";
import { app, autoUpdater as nativeUpdater } from "electron";
import electronUpdater, { type UpdateInfo } from "electron-updater";
import type { DesktopUpdateErrorCode, DesktopUpdatePhase, DesktopUpdateRetry, DesktopUpdateState, DesktopUpdateStatus } from "../../shared/types/desktop-update.js";

const { autoUpdater } = electronUpdater;

/** `skipped` 表示更新器处于不状态，计划检查可能会干扰。 */
export type DesktopUpdateCheckOutcome = "checked" | "failed" | "skipped";

export class DesktopUpdatePreparationError extends Error {
  constructor(readonly reason: "save" | "shutdown", message: string) {
    super(message);
    this.name = "DesktopUpdatePreparationError";
  }
}

/** 找到的版本比此更旧，在下载前会再次检查。 */
const RELEASE_INFO_MAX_AGE_MS = 30 * 60_000;

/**
 * 计划检查保持一个发现或下载的释放流：一个更新的替换，同一个离开它时是相同的。
 */
function allowsScheduledCheck(status: DesktopUpdateStatus): boolean {
  return status.type === "idle"
    || status.type === "up-to-date"
    || status.type === "available"
    || status.type === "ready"
    || (status.type === "error" && status.phase === "check");
}

export class DesktopUpdater {
  #state: DesktopUpdateState;
  #listeners = new Set<(state: DesktopUpdateState) => void>();
  #installing = false;
  #checking: Promise<DesktopUpdateCheckOutcome> | undefined;
  #automaticChecking = false;
  #automaticCheckFailed = false;
  #operation: DesktopUpdatePhase = "check";
  #automatic = false;
  /** 从点击到传输结束，包括在其之前的新鲜度检查。 */
  #downloadRequested = false;
  /** 电子更新器正在转移它最后发现的释放。 */
  #transferring = false;
  /** 当电子更新器最后一次发现释放时； downloadUpdate () 使用该释放。 */
  #foundAt = 0;
  /**
   * macOS：交给 Squirrel.Mac 进行下载以退出。一旦完成， MacUpdater 将安装此运行中每晚 quitAndInstall ( ) 一次发布，因此更新的下载无法替换。
   */
  #squirrel: "none" | "staging" | "staged" = "none";
  /** 预定检查时出错，保存到知道是哪个检查时。 */
  #heldErrors: { error: unknown; operation: DesktopUpdatePhase; version?: string }[] = [];

  constructor(
    currentVersion: string,
    private readonly onInstall: () => Promise<void> | void,
    private readonly beforeDownload: () => Promise<void> | void = () => {},
  ) {
    this.#state = { currentVersion, status: { type: "idle" } };
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.autoRunAppAfterInstall = true;
    autoUpdater.allowPrerelease = true;
    autoUpdater.channel = "latest";
    autoUpdater.on("checking-for-update", () => {
      if (this.#busy()) return;
      this.#operation = "check";
      if (this.#automaticChecking) return;
      this.#set({ type: "checking" });
    });
    autoUpdater.on("update-not-available", () => {
      if (this.#busy()) return;
      this.#state = { ...this.#state, availableRelease: undefined };
      this.#set({ type: "up-to-date" });
    });
    autoUpdater.on("update-available", (info) => {
      // 重复传输或安装的检查不得重新加贴标签。
      if (this.#busy()) return;
      this.#foundAt = Date.now();
      const status = this.#state.status;
      this.#rememberRelease(info);
      if (status.type === "ready" && status.version === info.version) return;
      this.#set({ type: "available", version: info.version });
      if (this.#automatic) void this.download();
    });
    autoUpdater.on("download-progress", (progress) => {
      const current = this.#state.status;
      const version = current.type === "available" || current.type === "downloading" ? current.version : this.#state.availableRelease?.version;
      if (!version) return;
      this.#operation = "download";
      this.#set({ type: "downloading", version, percent: Math.max(0, Math.min(100, Math.round(progress.percent))) });
    });
    autoUpdater.on("update-downloaded", (info) => {
      this.#rememberRelease(info);
      this.#set({ type: "ready", version: info.version });
      // MacUpdater 将下载到 Squirrel.Mac 之后，当它安装在退出时。
      if (process.platform === "darwin" && autoUpdater.autoInstallOnAppQuit && this.#squirrel === "none") this.#squirrel = "staging";
    });
    if (process.platform === "darwin") {
      nativeUpdater.on("update-downloaded", () => { this.#squirrel = "staged"; });
      // 一次失败的交接失败下载，然后可以重试或替换。
      nativeUpdater.on("error", (error) => {
        if (this.#squirrel !== "staging") return;
        this.#squirrel = "none";
        this.#setError(error, "download", "download", this.#state.availableRelease?.version);
      });
    }
    autoUpdater.on("error", (error) => {
      const failure = { error, operation: this.#operation, version: this.#state.availableRelease?.version };
      // 预定的检查会用自己的错误拒绝；一旦结束，其它任何内容都会被应用。
      if (this.#automaticChecking) this.#heldErrors.push(failure);
      else this.#fail(failure);
    });
  }

  state(): DesktopUpdateState {
    return this.#state;
  }

  subscribe(listener: (state: DesktopUpdateState) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /**
   * 设置 → 一般 → 自动更新：后台找到的发布下载，当应用退出时安装。关闭时，每一步都会等待到个人。
   */
  setAutomatic(enabled: boolean): void {
    this.#automatic = enabled;
    this.#syncInstallOnQuit();
    if (enabled && this.#state.status.type === "available") void this.download();
  }

  async check(automatic = false): Promise<DesktopUpdateCheckOutcome> {
    if (!app.isPackaged) {
      this.#set({ type: "up-to-date" });
      return "checked";
    }
    if (this.#busy() || (automatic && !allowsScheduledCheck(this.#state.status))) return "skipped";
    return this.#runCheck(automatic);
  }

  async download(): Promise<void> {
    if (this.#downloadRequested || this.#busy() || !this.#downloadableVersion()) return;
    this.#downloadRequested = true;
    let version: string | undefined;
    try {
      await this.#refreshStaleRelease();
      version = this.#downloadableVersion();
      if (!version) return;
      this.#operation = "download";
      this.#transferring = true;
      await this.beforeDownload();
      await autoUpdater.downloadUpdate();
    } catch (error) {
      this.#fail({ error, operation: "download", version });
    } finally {
      this.#transferring = false;
      this.#downloadRequested = false;
    }
  }

  async install(): Promise<void> {
    const status = this.#state.status;
    const version = status.type === "ready"
      ? status.version
      : status.type === "error" && status.retry === "install" ? status.version : undefined;
    if (!version || this.#installing) return;
    this.#installing = true;
    this.#operation = "prepare";
    this.#set({ type: "installing", version });
    try {
      await this.onInstall();
      this.#operation = "install";
      if (process.platform === "win32") {
        // 仅在 Electron 接受退出并开始关闭其进程后，才能启动 NSIS。
        app.once("will-quit", () => autoUpdater.quitAndInstall(false));
        app.quit();
      } else {
        autoUpdater.quitAndInstall(false);
      }
    } catch (error) {
      this.#installing = false;
      this.#setError(error, "prepare", "install", version);
    }
  }

  #runCheck(automatic: boolean): Promise<DesktopUpdateCheckOutcome> {
    if (this.#checking) return Promise.resolve("skipped");
    const run = async (): Promise<DesktopUpdateCheckOutcome> => {
      this.#automaticChecking = automatic;
      this.#automaticCheckFailed = false;
      this.#operation = "check";
      let checkError: unknown;
      try {
        await autoUpdater.checkForUpdates();
      } catch (error) {
        checkError = error;
        if (automatic) this.#automaticCheckFailed = true;
        else this.#setError(error, "check", "check");
      } finally {
        this.#checking = undefined;
        this.#automaticChecking = false;
      }
      const held = this.#heldErrors.filter((failure) => failure.error !== checkError);
      this.#heldErrors = [];
      for (const failure of held) this.#fail(failure);
      const automaticCheckFailed = automatic && this.#automaticCheckFailed;
      this.#automaticCheckFailed = false;
      if (automaticCheckFailed) return "failed";
      const status = this.#state.status;
      return status.type === "error" && status.phase === "check" ? "failed" : "checked";
    };
    this.#checking = run();
    return this.#checking;
  }

  /**
   * downloadUpdate () 获取上次找到的发布电子更新器。当这时，或检查还在运行中，请先再看一遍，这样下载是最新的发布。失败的视图会保留已经找到的发布。
   */
  async #refreshStaleRelease(): Promise<void> {
    if (this.#checking) {
      await this.#checking;
      return;
    }
    if (!app.isPackaged || Date.now() - this.#foundAt < RELEASE_INFO_MAX_AGE_MS) return;
    await this.#runCheck(true);
  }

  #downloadableVersion(): string | undefined {
    const status = this.#state.status;
    return status.type === "available"
      ? status.version
      : status.type === "error" && status.retry === "download" ? status.version : undefined;
  }

  /**
   * 传输或安装拥有更新直到完成或失败，而交给 Squirrel.Mac 的释放则拥有其余运行。
   */
  #busy(): boolean {
    const type = this.#state.status.type;
    return this.#transferring || this.#installing || this.#squirrel !== "none" || type === "downloading" || type === "installing";
  }

  #fail({ error, operation, version }: { error: unknown; operation: DesktopUpdatePhase; version?: string }): void {
    // 交接后发布为 Squirrel.Mac：后期下载步骤仅失败了未来的下载缓存，且上方有串装失败报告本身。
    if (operation === "download" && this.#squirrel !== "none") return;
    this.#installing = false;
    this.#setError(error, operation, retryFor(operation), version);
  }

  /**
   * 仅在完整下载等待时安装退出。下载更新的发布会清除电子更新器的待发安装器，所以退出中转不能尝试运行它所替换的安装。
   */
  #syncInstallOnQuit(): void {
    const type = this.#state.status.type;
    autoUpdater.autoInstallOnAppQuit = this.#automatic && (type === "ready" || type === "installing");
  }

  #set(status: DesktopUpdateState["status"]): void {
    this.#state = { ...this.#state, status };
    this.#syncInstallOnQuit();
    for (const listener of this.#listeners) listener(this.#state);
  }

  #rememberRelease(info: Pick<UpdateInfo, "version" | "releaseNotes">): void {
    const notes = typeof info.releaseNotes === "string"
      ? info.releaseNotes
      : info.releaseNotes?.find((entry) => entry.version === info.version)?.note;
    const previous = this.#state.availableRelease;
    this.#state = { ...this.#state, availableRelease: {
      version: info.version,
      notes: notes?.trim() || (previous?.version === info.version ? previous.notes : ""),
    } };
  }

  #setError(error: unknown, phase: DesktopUpdatePhase, retry: DesktopUpdateRetry, version?: string): void {
    this.#set(updateFailure(error, phase, retry, version));
  }
}

export function updateFailure(
  error: unknown,
  phase: DesktopUpdatePhase,
  retry: DesktopUpdateRetry,
  version?: string,
): Extract<DesktopUpdateState["status"], { type: "error" }> {
  const detail = safeDetail(error);
  const lower = detail.toLowerCase();
  let code: DesktopUpdateErrorCode = "unknown";
  let title = "Update could not be completed";
  let message = `${appName} is still available at the current version. Try again or copy the details if the problem continues.`;

  if (matches(lower, "read-only volume", "apptranslocation")) {
    // 一个没有随Finder一起移动的下载的应用从只读的 macOS 副本中运行。
    code = "location";
    title = `Move ${appName} to Applications to update`;
    message = `macOS is running ${appName} from a read-only copy, so the update can't replace it. Quit ${appName}, drag it into Applications in Finder, open it from there and update again.`;
  } else if (error instanceof DesktopUpdatePreparationError && error.reason === "save") {
    code = "save";
    title = "Your work could not be saved";
    message = "The update did not start. Return to the workspace, resolve the save issue, then try again.";
  } else if (error instanceof DesktopUpdatePreparationError && error.reason === "shutdown") {
    code = "shutdown";
    title = "A background service did not stop";
    message = `The update did not start because ${appName} could not close safely. Try again after the current task finishes.`;
  } else if (matches(lower, "sha512", "checksum", "signature", "corrupt", "integrity")) {
    code = "verification";
    title = "The downloaded update could not be verified";
    message = "The update file may be incomplete or modified. Download it again; the current version was not changed.";
  } else if (matches(lower, "enospc", "not enough space", "no space left", "disk full")) {
    code = "storage";
    title = "There is not enough disk space";
    message = "Free some space on the system drive, then try the update again. Your projects and conversations are unchanged.";
  } else if (matches(lower, "eacces", "eperm", "access denied", "permission", "not permitted")) {
    code = "permission";
    title = "Windows blocked access to the update files";
    message = `Close other ${appName} windows and try again. If it still fails, security software or administrator permissions may be blocking the installer.`;
  } else if (matches(
    lower,
    "enotfound",
    "eai_again",
    "econn",
    "err_name_not_resolved",
    "err_internet_disconnected",
    "err_network_changed",
    "err_connection_",
    "err_timed_out",
    "err_address_unreachable",
    "err_proxy_connection_failed",
    "err_tunnel_connection_failed",
    "err_cert_",
    "getaddrinfo",
    "host not found",
    "network",
    "internet",
    "timeout",
    "timed out",
    "http status",
    "status code",
  )) {
    code = "network";
    title = phase === "check" ? "Could not check for updates" : "The update download was interrupted";
    message = "Check the network or proxy settings, then try again. The current version is still available.";
  } else if (phase === "install") {
    code = "installer";
    title = "The update installer could not start";
    message = `The downloaded update is still available. Close other ${appName} windows and try again.`;
  }

  return { type: "error", phase, code, title, message, detail, retry, ...(version ? { version } : {}), dataSafe: true };
}

function retryFor(phase: DesktopUpdatePhase): DesktopUpdateRetry {
  return phase === "check" ? "check" : phase === "download" ? "download" : "install";
}

function safeDetail(error: unknown): string {
  const raw = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return raw
    .replace(/(https?:\/\/[^\s?]+)\?[^\s]+/gi, "$1?[redacted]")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .slice(0, 2_000);
}

function matches(value: string, ...needles: string[]): boolean {
  return needles.some((needle) => value.includes(needle));
}
