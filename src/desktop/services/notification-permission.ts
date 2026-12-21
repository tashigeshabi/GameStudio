import type { AgentNotificationPermission } from "../../shared/agent/agent-notifications.js";

const USER_NOTIFICATIONS = "/System/Library/Frameworks/UserNotifications.framework/UserNotifications";
const FOUNDATION = "/System/Library/Frameworks/Foundation.framework/Foundation";
/** `UNAuthorizationOptionBadge | UNAuthorizationOptionSound | UNAuthorizationOptionAlert`. */
const BADGE_SOUND_ALERT = 7;
const SETTINGS_TIMEOUT_MS = 5_000;
const MAC_SETTINGS_URL = "x-apple.systempreferences:com.apple.Notifications-Settings.extension";
const WINDOWS_SETTINGS_URL = "ms-settings:notifications";

/** `UNNotificationSettings` 报告什么？ */
export interface MacNotificationSettings {
  authorizationStatus: number;
  alertStyle: number;
}

/** `UNUserNotificationCenter` 部分的应用使用。 */
export interface MacNotificationCenter {
  bundleId: string | null;
  settings(): Promise<MacNotificationSettings>;
  /** 在用户未作出决定时显示系统提示；解决是否允许通知的问题。 */
  requestAuthorization(): Promise<boolean>;
}

/**
 * 系统通知权限。 Electron 既不能读，也不能在 macOS 上请求，因此通过objc-js调用 `UNUserNotificationCenter`，这是应用中唯一一个能做到的模块。
 */
export class NotificationPermission {
  #center: Promise<MacNotificationCenter | undefined> | undefined;
  #askedThisLaunch = false;

  constructor(private readonly options: {
    platform: NodeJS.Platform;
    /** 只有一个软件包的应用有自己的权限；开发构建共享 Electron 's。 */
    packaged: boolean;
    openExternal: (url: string) => Promise<void>;
    loadCenter?: () => Promise<MacNotificationCenter>;
    log?: (message: string) => void;
  }) {}

  async status(): Promise<AgentNotificationPermission> {
    if (this.options.platform !== "darwin") return "unknown";
    const center = await this.#loadCenter();
    if (!center) return "unavailable";
    try {
      return permissionFromSettings(await center.settings());
    } catch (error) {
      this.options.log?.(`Could not read the notification permission: ${error}`);
      return "unavailable";
    }
  }

  /** 如果用户尚未决定，显示系统提示。系统最多会显示到他们选择为止。 */
  async request(): Promise<AgentNotificationPermission> {
    const status = await this.status();
    if (status !== "not-determined") return status;
    try {
      await (await this.#loadCenter())?.requestAuthorization();
    } catch (error) {
      this.options.log?.(`Could not request notification permission: ${error}`);
    }
    return this.status();
  }

  /** 每次发射一次，用户发送一个提示时询问；下一次发射时再次询问一个关闭的提示。 */
  async requestOncePerLaunch(): Promise<AgentNotificationPermission> {
    if (this.#askedThisLaunch) return this.status();
    this.#askedThisLaunch = true;
    return this.request();
  }

  async openSettings(): Promise<void> {
    if (this.options.platform === "win32") return this.options.openExternal(WINDOWS_SETTINGS_URL);
    if (this.options.platform !== "darwin") return;
    const bundleId = (await this.#loadCenter())?.bundleId;
    await this.options.openExternal(bundleId ? `${MAC_SETTINGS_URL}?id=${encodeURIComponent(bundleId)}` : MAC_SETTINGS_URL);
  }

  #loadCenter(): Promise<MacNotificationCenter | undefined> {
    if (!this.options.packaged) return Promise.resolve(undefined);
    this.#center ??= (this.options.loadCenter ?? loadMacNotificationCenter)().catch((error: unknown) => {
      this.options.log?.(`Could not load the macOS notification center: ${error}`);
      return undefined;
    });
    return this.#center;
  }
}

/** 将 `UNAuthorizationStatus` 和 `UNAlertStyle` 映射到设置页面显示的内容。 */
export function permissionFromSettings(settings: MacNotificationSettings): AgentNotificationPermission {
  switch (settings.authorizationStatus) {
    case 0: return "not-determined";
    case 1: return "denied";
    // 临时：悄悄地交付，直到用户保持或关闭。
    case 3: return "quiet";
    // 授权或麻风；无警示风格意味着没有横幅。
    default: return settings.alertStyle === 0 ? "quiet" : "allowed";
  }
}

/** objc-js称此模块为制作；它只安装在 macOS 上。 */
interface ObjcBridge {
  NobjcLibrary: new (path: string) => Record<string, ObjcObject>;
  typedBlock: <T extends (...args: never[]) => void>(signature: { returns: string; args: string[] }, fn: T) => T;
}

type ObjcObject = Record<string, (...args: unknown[]) => ObjcObject & { toString(): string }>;

async function loadMacNotificationCenter(): Promise<MacNotificationCenter> {
  // 一个变量使 TypeScript 无法在不安装它的系统上解析模块。
  const specifier = "objc-js";
  const { NobjcLibrary, typedBlock } = await import(specifier) as ObjcBridge;
  const center = new NobjcLibrary(USER_NOTIFICATIONS).UNUserNotificationCenter!.currentNotificationCenter!();
  const bundleId = new NobjcLibrary(FOUNDATION).NSBundle!.mainBundle!().bundleIdentifier!();
  return {
    bundleId: bundleId ? bundleId.toString() : null,
    settings: () => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("No answer from the notification center")), SETTINGS_TIMEOUT_MS);
      center.getNotificationSettingsWithCompletionHandler$!(typedBlock({ returns: "v", args: ["@"] }, (settings: ObjcObject) => {
        clearTimeout(timer);
        resolve({
          authorizationStatus: Number(settings.authorizationStatus!()),
          alertStyle: Number(settings.alertStyle!()),
        });
      }));
    }),
    // 无超时：系统提示等待用户。
    requestAuthorization: () => new Promise((resolve, reject) => {
      center.requestAuthorizationWithOptions$completionHandler$!(BADGE_SOUND_ALERT, typedBlock({ returns: "v", args: ["B", "@"] }, (granted: boolean, error: ObjcObject | null) => {
        if (error) reject(new Error(error.localizedDescription!().toString()));
        else resolve(Boolean(granted));
      }));
    }),
  };
}
