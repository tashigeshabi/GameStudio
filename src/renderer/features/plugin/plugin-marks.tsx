import type { ReactNode } from "react";
import { t } from "@/renderer/i18n.js";
import { Badge } from "@/renderer/ui/index.js";

// 插件名称旁边的标记，每张卡片、 对话框和页面上都一样。
// 只有官是图标：一个固态的蓝色封条，就像一个经过核实的账户。
// 其余为静音文字标签；仅需要人物（停止，被封堵，失败的开发建设）为红色。
// 是否验证一个源不是标记：它存在于插件的信息中。

export type PluginMark = "beta" | "installed" | "every-project" | "development" | "development-error" | "off" | "update" | "stopped" | "blocked";

const LABELS = {
  beta: "plugins.beta",
  installed: "plugins.installed",
  "every-project": "plugins.scopeEveryProjectShort",
  development: "plugins.inDevelopment",
  "development-error": "plugins.inDevelopment",
  off: "common.disabled",
  update: "pluginStore.updateAvailable",
  stopped: "pluginLog.stoppedBadge",
  blocked: "pluginStore.blockedBadge",
} as const satisfies Record<PluginMark, string>;
const ALERTS: ReadonlySet<PluginMark> = new Set(["development-error", "stopped", "blocked"]);

/** OhMyGame 的自有插件：带有支票的蓝色封条。 */
export function OfficialMark({ size = 14 }: { size?: number }): ReactNode {
  return <svg className="plugin-official-mark" role="img" aria-label={t("plugins.official")} width={size} height={size} viewBox="0 0 24 24">
    <title>{t("plugins.official")}</title>
    <path fill="currentColor" d="M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z" />
    <path fill="none" stroke="var(--color-on-accent)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" d="m8.5 12 2.5 2.5 4.5-5" />
  </svg>;
}

/** 插件名称后的标记：正式时的封印，然后是其标签。 */
export function PluginMarks({ official = false, marks = [] }: { official?: boolean; marks?: readonly (PluginMark | false | undefined)[] }): ReactNode {
  const shown = marks.filter((mark): mark is PluginMark => Boolean(mark));
  return <>
    {official ? <OfficialMark /> : null}
    {shown.map((mark) => <Badge key={mark} tone={ALERTS.has(mark) ? "danger" : "outline"}>{t(LABELS[mark])}</Badge>)}
  </>;
}
