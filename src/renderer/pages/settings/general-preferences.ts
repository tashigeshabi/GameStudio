// 设置 → 一般：留在这台计算机上的选择。桌面应用从这里听到它的行为（保持计算机的清醒，更新）。

export type OpenTo = "home" | "last";
export type SendKey = "enter" | "mod-enter";

export interface GeneralPreferences {
  /** 应用打开的地方：家，或者项目在它最后关闭时打开。 */
  openTo: OpenTo;
  /** 输入发送和 Shift + 输入断开行，或 QQ/Ctrl + 输入断开行。 */
  sendKey: SendKey;
  /** 当一个智能体在窗口后台完成时，系统通知。 */
  runNotifications: boolean;
  /** 短声同时。 */
  runSound: boolean;
  /** 智能体工作时没有系统睡眠。 */
  keepAwake: boolean;
  /** 下载后台找到的释放并安装到退出时。 */
  autoUpdate: boolean;
}

const DEFAULTS: GeneralPreferences = {
  openTo: "home",
  sendKey: "enter",
  runNotifications: true,
  runSound: false,
  keepAwake: true,
  autoUpdate: false,
};

const KEYS: Record<keyof GeneralPreferences, string> = {
  openTo: "ohmygame:open-to",
  sendKey: "ohmygame:send-key",
  runNotifications: "ohmygame:run-notifications",
  runSound: "ohmygame:run-sound",
  keepAwake: "ohmygame:keep-awake",
  autoUpdate: "ohmygame:auto-update",
};

const LAST_PROJECT_KEY = "ohmygame:last-project";
export const GENERAL_PREFERENCES_EVENT = "ohmygame:general-preferences";

export function readGeneralPreferences(): GeneralPreferences {
  const openTo = readStored(KEYS.openTo);
  const sendKey = readStored(KEYS.sendKey);
  return {
    openTo: openTo === "last" ? "last" : DEFAULTS.openTo,
    sendKey: sendKey === "mod-enter" ? "mod-enter" : DEFAULTS.sendKey,
    runNotifications: readFlag(KEYS.runNotifications, DEFAULTS.runNotifications),
    runSound: readFlag(KEYS.runSound, DEFAULTS.runSound),
    keepAwake: readFlag(KEYS.keepAwake, DEFAULTS.keepAwake),
    autoUpdate: readFlag(KEYS.autoUpdate, DEFAULTS.autoUpdate),
  };
}

export function setGeneralPreference<K extends keyof GeneralPreferences>(key: K, value: GeneralPreferences[K]): void {
  const stored = value === DEFAULTS[key] ? undefined : typeof value === "boolean" ? (value ? "on" : "off") : String(value);
  writeStored(KEYS[key], stored);
  if (key === "autoUpdate") applyAutoUpdate(value as boolean);
  window.dispatchEvent(new Event(GENERAL_PREFERENCES_EVENT));
}

/** 告诉桌面应用是否自己更新；它再次询问每次发布。 */
export function applyAutoUpdate(enabled = readGeneralPreferences().autoUpdate): void {
  void window.ohMyGameDesktop?.updates?.setAutomatic?.(enabled).catch(() => undefined);
}

/** 消息框中的键是否发送消息。 */
export function sendsMessage(event: { key: string; shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; altKey: boolean }, sendKey = readGeneralPreferences().sendKey): boolean {
  if (event.key !== "Enter" || event.shiftKey || event.altKey) return false;
  const modifier = navigator.platform.toLowerCase().includes("mac") ? event.metaKey : event.ctrlKey;
  return sendKey === "enter" || modifier;
}

export function rememberLastProject(projectId: string): void {
  writeStored(LAST_PROJECT_KEY, projectId);
}

export function forgetLastProject(projectId: string): void {
  if (readStored(LAST_PROJECT_KEY) === projectId) writeStored(LAST_PROJECT_KEY, undefined);
}

/** 发射时重新开放的项目，当时有人要求这样做，而且一个项目是开放的。 */
export function launchProject(): string | undefined {
  if (readGeneralPreferences().openTo !== "last") return undefined;
  return readStored(LAST_PROJECT_KEY) ?? undefined;
}

function readFlag(key: string, fallback: boolean): boolean {
  const stored = readStored(key);
  return stored === "on" ? true : stored === "off" ? false : fallback;
}

function readStored(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

function writeStored(key: string, value: string | undefined): void {
  try {
    if (value === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // 私人窗口可能拒绝存储；在重新加载之前，选择仍然适用。
  }
}
