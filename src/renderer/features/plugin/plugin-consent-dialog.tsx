import { t } from "@/renderer/i18n.js";
import { Bot, Clipboard, Cpu, FileCode2, FileText, Gamepad2, Globe2, History, Image, Key, MousePointer2, Sparkles, Terminal, WandSparkles, type IconComponent } from "@/renderer/icons.js";
import { Alert, Badge } from "@/renderer/ui/index.js";

/** 原生代码没有沙盒所以只要允许要求它就能得到警告。 */
export function NativeCodeWarning({ asks }: { asks: readonly string[] }) {
  return asks.includes("native") ? <Alert tone="danger" title={t("projectPlugins.nativeWarning")}>{t("projectPlugins.nativeWarningHint")}</Alert> : null;
}

interface CapabilityRow { key: string; Icon: IconComponent; label: string; grants: string[]; items?: string[] }

/** 赠款按所列顺序各列一行。 */
type SingleGrantLabel = "native" | "filesWrite" | "filesRead" | "selection" | "composer" | "history" | "usage" | "agent" | "game" | "secrets" | "sessions" | "models" | "media" | "library";
const SINGLE_GRANTS: readonly [grant: string, Icon: IconComponent, label: SingleGrantLabel][] = [
  ["native", Cpu, "native"],
  ["project.files:write", FileText, "filesWrite"],
  ["project.files:read", FileText, "filesRead"],
  ["project.selection", MousePointer2, "selection"],
  ["composer", Clipboard, "composer"],
  ["project.history", History, "history"],
  ["project.usage", History, "usage"],
  ["agent", Bot, "agent"],
  ["game", Gamepad2, "game"],
  ["sessions", Bot, "sessions"],
  ["models", Sparkles, "models"],
  ["media", WandSparkles, "media"],
  ["library", Image, "library"],
  ["secrets", Key, "secrets"],
];

/**
 * `network:api.example.com` 等赠款作为每类访问的一行：主机和命令列在其行下，而不是各一行。
 */
function capabilityRows(capabilities: readonly string[]): CapabilityRow[] {
  const rows: CapabilityRow[] = [];
  const group = (prefix: string, Icon: IconComponent, label: string) => {
    const grants = capabilities.filter((capability) => capability.startsWith(prefix));
    if (grants.length) rows.push({ key: prefix, Icon, label, grants, items: grants.map((grant) => grant.slice(prefix.length)) });
  };
  group("process:", Terminal, t("pluginCapabilities.processes"));
  group("network:", Globe2, t("pluginCapabilities.network"));
  group("modules:", FileCode2, t("pluginCapabilities.modules"));
  for (const [grant, Icon, label] of SINGLE_GRANTS)
    if (capabilities.includes(grant)) rows.push({ key: grant, Icon, label: t(`pluginCapabilities.${label}`), grants: [grant] });
  // 由较新的插件 API 提供的赠款仍然显示，因为它是写着的。
  for (const grant of capabilities)
    if (!rows.some((row) => row.grants.includes(grant))) rows.push({ key: grant, Icon: Key, label: grant, grants: [grant] });
  // 运行自己的代码比其他的还要多，所以它会引导。
  return rows.sort((a, b) => Number(b.key === "native") - Number(a.key === "native"));
}

/**
 * 插件要求的，每类访问中可读行。有了 `newAsks`，更新标记它要求的，以前不允许的。
 */
export function PluginCapabilityList({ capabilities, newAsks }: { capabilities: readonly string[]; newAsks?: readonly string[] }) {
  const fresh = (grant: string) => Boolean(newAsks?.includes(grant));
  return <ul className="plugin-capability-list">
    {capabilityRows(capabilities).map((row) => <li key={row.key} className={row.key === "native" ? "is-danger" : undefined}>
      <span className="plugin-capability-icon" aria-hidden="true"><row.Icon size={15} /></span>
      <span className="plugin-capability-text">
        <span>{row.label}{!row.items && row.grants.some(fresh) ? <Badge tone="outline">{t("pluginAdd.newAsk")}</Badge> : null}</span>
        {row.items ? <span className="plugin-capability-items">{row.items.map((item, index) => <code key={item} className={fresh(row.grants[index]!) ? "is-new" : undefined}
          title={fresh(row.grants[index]!) ? t("pluginAdd.newAsk") : undefined}>{item}</code>)}</span> : null}
      </span>
    </li>)}
  </ul>;
}
