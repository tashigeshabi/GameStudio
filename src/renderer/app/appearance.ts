import { THEME_TOKENS } from "@/shared/plugins/plugin-manifest.js";
import type { PluginTheme } from "@/shared/plugins/plugins.js";

export type Appearance = "system" | "light" | "dark";
type ResolvedAppearance = Exclude<Appearance, "system">;

const APPEARANCE_STORAGE_KEY = "ohmygame:appearance";
const SYSTEM_DARK_QUERY = "(prefers-color-scheme: dark)";
let stopWatchingSystemAppearance: (() => void) | undefined;

export function readAppearance(): Appearance {
  const stored = localStorage.getItem(APPEARANCE_STORAGE_KEY);
  return stored === "light" || stored === "dark" || stored === "system" ? stored : "system";
}

export function setAppearance(appearance: Appearance): void {
  localStorage.setItem(APPEARANCE_STORAGE_KEY, appearance);
  applyAppearance(appearance);
}

/**
 * 将外观应用到本页面，并且，除非 `desktop` 是 false，否则告诉桌面应用，由它来主题化其窗口以匹配。
 */
export function applyAppearance(appearance: Appearance, { desktop = true }: { desktop?: boolean } = {}): void {
  stopWatchingSystemAppearance?.();
  stopWatchingSystemAppearance = undefined;

  const root = document.documentElement;
  if (desktop) void window.ohMyGameDesktop?.setAppearance(appearance).catch(() => undefined);
  const apply = () => { root.dataset.appearance = resolveAppearance(appearance); };
  apply();

  if (appearance !== "system") return;
  const media = window.matchMedia(SYSTEM_DARK_QUERY);
  const onChange = () => apply();
  media.addEventListener("change", onChange);
  stopWatchingSystemAppearance = () => media.removeEventListener("change", onChange);
}

function resolveAppearance(appearance: Appearance): ResolvedAppearance {
  if (appearance !== "system") return appearance;
  return window.matchMedia(SYSTEM_DARK_QUERY).matches ? "dark" : "light";
}

// 灰色斜坡和聊天的读取字体（Settings → Attaurance），两者均由ui 符符符读取：数据-palette互换灰色，数据-聊天-font字体。
export type Palette = "neutral" | "warm" | "contrast";
export type ChatFont = "sans" | "serif";

const PALETTE_STORAGE_KEY = "ohmygame:palette";
const CHAT_FONT_STORAGE_KEY = "ohmygame:chat-font";

export function readPalette(): Palette {
  const stored = readStored(PALETTE_STORAGE_KEY);
  return stored === "warm" || stored === "contrast" ? stored : "neutral";
}

export function setPalette(palette: Palette): void {
  writeStored(PALETTE_STORAGE_KEY, palette === "neutral" ? undefined : palette);
  applyPalette(palette);
  // 一个调色板取代了插件的主题。
  writeStored(PLUGIN_THEME_STORAGE_KEY, undefined);
  applyPluginTheme(undefined);
}

// 插件的主题，选择在调色板上：它的值高于中性灰，用于它拥有的值的外观。它们随所选而保持，因此主题在应用到达守护进程之前的启动时适用。
const PLUGIN_THEME_STORAGE_KEY = "ohmygame:plugin-theme";
const PLUGIN_THEME_STYLE_ID = "ohmygame-plugin-theme";

export function readPluginTheme(): PluginTheme | undefined {
  try {
    const value = JSON.parse(readStored(PLUGIN_THEME_STORAGE_KEY) ?? "null") as unknown;
    return value && typeof value === "object" && typeof (value as PluginTheme).id === "string" ? value as PluginTheme : undefined;
  } catch {
    return undefined;
  }
}

/** 选择插件的主题，或无，以取代调色板。 */
export function setPluginTheme(theme: PluginTheme | undefined): void {
  writeStored(PALETTE_STORAGE_KEY, undefined);
  applyPalette("neutral");
  writeStored(PLUGIN_THEME_STORAGE_KEY, theme ? JSON.stringify(theme) : undefined);
  applyPluginTheme(theme);
}

/** 主题值用于一个命名主题符号的外观。 */
export function pluginThemeValues(theme: Pick<PluginTheme, "dark" | "light">, appearance: "dark" | "light"): Array<[string, string]> {
  const tokens = new Set<string>(THEME_TOKENS);
  return Object.entries(theme[appearance] ?? {}).filter(([token, value]) => tokens.has(token) && typeof value === "string");
}

export function applyPluginTheme(theme: PluginTheme | undefined): void {
  document.getElementById(PLUGIN_THEME_STYLE_ID)?.remove();
  if (!theme) return;
  const style = document.createElement("style");
  style.id = PLUGIN_THEME_STYLE_ID;
  document.head.append(style);
  const sheet = style.sheet;
  if (!sheet) return;
  for (const appearance of ["dark", "light"] as const) {
    const values = pluginThemeValues(theme, appearance);
    if (!values.length) continue;
    // 逐个设置：浏览器无法读取的值被丢弃，没有人能够超越规则。代码视图设置了自己的语法颜色，因此主题也设置在那里。
    const rule = sheet.cssRules[sheet.insertRule(`:root[data-appearance="${appearance}"], :root[data-appearance="${appearance}"] .workspace-code {}`, sheet.cssRules.length)] as CSSStyleRule;
    for (const [token, value] of values) rule.style.setProperty(token, value);
  }
}

/**
 * 将选中的插件主题保留到其插件当前提供的内容：其最新值。其插件不再提供停止显示的主题，但将保留选中，除非该插件是 `ended`，关闭或被个人删除：安全模式和暂时无法加载不提供任何信息的插件。
 */
export async function syncPluginTheme(load: () => Promise<PluginTheme[]>, ended?: string): Promise<void> {
  const current = readPluginTheme();
  if (!current) return;
  const themes = await load().catch(() => undefined);
  // 这个人可能同时选择了其他的。
  if (!themes || JSON.stringify(readPluginTheme()) !== JSON.stringify(current)) return;
  const now = themes.find((theme) => theme.id === current.id);
  if (now && JSON.stringify(now) !== JSON.stringify(current)) setPluginTheme(now);
  else if (!now && current.plugin === ended) setPluginTheme(undefined);
  else applyPluginTheme(now);
}

export function applyPalette(palette: Palette): void {
  if (palette === "neutral") delete document.documentElement.dataset.palette;
  else document.documentElement.dataset.palette = palette;
}

export function readChatFont(): ChatFont {
  return readStored(CHAT_FONT_STORAGE_KEY) === "serif" ? "serif" : "sans";
}

export function setChatFont(font: ChatFont): void {
  writeStored(CHAT_FONT_STORAGE_KEY, font === "sans" ? undefined : font);
  applyChatFont(font);
}

export function applyChatFont(font: ChatFont): void {
  if (font === "sans") delete document.documentElement.dataset.chatFont;
  else document.documentElement.dataset.chatFont = font;
}

// 桌面窗口的缩放。查看 QQ 缩放和缩放也可以更改，所以缩放会保留它，无论是何时设定，并在发射时再次设定。
export const ZOOM_LEVELS = [0.8, 0.9, 1, 1.1, 1.25, 1.5] as const;
const ZOOM_STORAGE_KEY = "ohmygame:zoom";

function storedZoom(): number {
  const stored = Number(readStored(ZOOM_STORAGE_KEY) ?? 1);
  return Number.isFinite(stored) && stored >= 0.5 && stored <= 3 ? stored : 1;
}

const roundZoom = (factor: number): number => Math.round(factor * 1000) / 1000;

function keepZoom(factor: number): void {
  if (factor !== storedZoom()) writeStored(ZOOM_STORAGE_KEY, factor === 1 ? undefined : String(factor));
}

/** 窗口的放大，或桌面应用外的 undefined。 */
export function readZoom(): number | undefined {
  const zoom = window.ohMyGameDesktop?.zoom;
  return zoom ? roundZoom(zoom.get()) : undefined;
}

export function setZoom(factor: number): void {
  keepZoom(factor);
  window.ohMyGameDesktop?.zoom?.set(factor);
}

/** 设定启动时的保持缩放，然后保留菜单更改的。 */
export function restoreZoom(): void {
  const zoom = window.ohMyGameDesktop?.zoom;
  if (!zoom) return;
  const stored = storedZoom();
  if (stored !== 1) zoom.set(stored);
  // 缩放更改调整页面的视图大小。
  window.addEventListener("resize", () => keepZoom(roundZoom(zoom.get())));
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
