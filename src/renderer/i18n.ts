import { appName } from "@/shared/config/index.js";
import i18next, { type ParseKeys } from "i18next";
import { createElement, Fragment, type ReactNode } from "react";
import en from "./locales/en.js";
import zhCN from "./locales/zh-CN.js";

export type LanguagePreference = "system" | UiLanguage;
export type UiLanguage = "en" | "zh-CN";

declare module "i18next" {
  interface CustomTypeOptions {
    defaultNS: "translation";
    resources: { translation: typeof en };
  }
}

const LANGUAGE_STORAGE_KEY = "ohmygame:language";

export function readLanguagePreference(): LanguagePreference {
  try {
    const stored = localStorage.getItem(LANGUAGE_STORAGE_KEY);
    return stored === "en" || stored === "zh-CN" ? stored : "system";
  } catch {
    return "system";
  }
}

/** 保存并立即应用界面语言，无需刷新页面。 */
export function applyLanguagePreference(preference: LanguagePreference): UiLanguage {
  try {
    if (preference === "system") localStorage.removeItem(LANGUAGE_STORAGE_KEY);
    else localStorage.setItem(LANGUAGE_STORAGE_KEY, preference);
  } catch {
    // 存储不可用时仍切换当前会话的语言。
  }
  const next = resolveLanguage(preference, systemLanguages());
  language = next;
  void i18next.changeLanguage(next);
  if (typeof document !== "undefined") document.documentElement.lang = next;
  return next;
}

/** 保存偏好并重新加载，让所有页面使用新语言。 */
export function setLanguagePreference(preference: LanguagePreference): void {
  try {
    if (preference === "system") localStorage.removeItem(LANGUAGE_STORAGE_KEY);
    else localStorage.setItem(LANGUAGE_STORAGE_KEY, preference);
  } catch {
    return;
  }
  window.location.reload();
}

export function resolveLanguage(
  preference: LanguagePreference,
  systemLanguages: readonly string[],
): UiLanguage {
  if (preference !== "system") return preference;
  const first = systemLanguages[0]?.toLowerCase() ?? "";
  return first === "zh" || first.startsWith("zh-") ? "zh-CN" : "en";
}

function systemLanguages(): readonly string[] {
  return typeof navigator === "undefined"
    ? []
    : (navigator.languages ?? [navigator.language]);
}

/** 首次设置时直接切换语言，之后在设置中修改会重新加载。 */
export let language: UiLanguage = resolveLanguage(
  readLanguagePreference(),
  systemLanguages(),
);
const loadedLanguage = language;

/** 部分标签（如设置分区名称）仅在模块加载时读取一次。因此在首次设置中切换语言后，退出向导时需重新加载页面。 */
export function reloadIfLanguageChanged(): void {
  if (language !== loadedLanguage) window.location.reload();
}

void i18next.init({
  lng: language,
  fallbackLng: "en",
  resources: { en: { translation: en }, "zh-CN": { translation: zhCN } },
  interpolation: { escapeValue: false, defaultVariables: { appName } },
  initAsync: false,
});

// 英文句子中复用首字母大写的标签时可能需要转成小写，例如 "Add {{slot, lowercase}}"。
i18next.services.formatter?.add("lowercase", (value: unknown) =>
  String(value).toLowerCase(),
);

if (typeof document !== "undefined") document.documentElement.lang = language;

export const t = i18next.t;

/** 翻译包含 React 节点占位符 `{{placeholders}}` 的消息，例如加粗的项目名称。 */
export function tNodes(
  key: ParseKeys,
  nodes: Record<string, ReactNode>,
): ReactNode {
  const message = String(
    i18next.getResource(language, "translation", key) ??
      i18next.getResource("en", "translation", key) ??
      key,
  );
  return createElement(
    Fragment,
    null,
    ...message
      .split(/\{\{(\w+)\}\}/)
      .map((part, index) => (index % 2 ? nodes[part] : part)),
  );
}
