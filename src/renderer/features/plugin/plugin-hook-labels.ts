import type { PluginHook } from "@/shared/plugins/plugin-hooks.js";
import { t } from "@/renderer/i18n.js";

const KEYS = {
  "asset.added": "assetAdded",
  "turn.completed": "turnCompleted",
  "build.started": "buildStarted",
  "build.completed": "buildCompleted",
  "files.changed": "filesChanged",
  "image.beforeGenerate": "imageBeforeGenerate",
  "tool.beforeCall": "toolBeforeCall",
  "tool.afterCall": "toolAfterCall",
} as const satisfies Record<PluginHook, string>;

/** 当插件的代码运行于钩子时，用人物的字眼；一个未知的字则显示它的名称。 */
export function hookLabel(hook: string): string {
  const key = (KEYS as Partial<Record<string, (typeof KEYS)[PluginHook]>>)[hook];
  return key ? t(`pluginHooks.${key}`) : hook;
}
