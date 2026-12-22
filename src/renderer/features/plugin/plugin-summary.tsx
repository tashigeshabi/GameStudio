import type { ReactNode } from "react";
import type { StorePlugin } from "@/shared/plugins/plugins.js";
import { t } from "@/renderer/i18n.js";
import { hookLabel } from "./plugin-hook-labels.js";
import "@/renderer/pages/plugins/plugins.css";

/** 插件页面的顶部，用于一个已安装的插件和一个草稿。 */
export function PluginHead({ tile, title, badges, description, children }: {
  tile: ReactNode;
  title: string;
  badges?: ReactNode;
  description: string;
  /** 行动在头尾。 */
  children?: ReactNode;
}) {
  return <header className="plugin-head">
    {tile}
    <div>
      <h1><span>{title}</span>{badges}</h1>
      <p>{description}</p>
    </div>
    {children}
  </header>;
}

export interface PluginAddRow { id: string; kind: string; title: ReactNode }

/** 插件添加什么，作为类和标题的行。 */
export function pluginAddRows(adds: StorePlugin["adds"]): PluginAddRow[] {
  const rows = [
    ...adds.projectTypes.map((title) => ({ kind: t("pluginStore.addsType"), title })),
    ...adds.panels.map((title) => ({ kind: t("pluginStore.addsPanel"), title })),
    ...adds.commands.map((title) => ({ kind: t("pluginStore.addsCommand"), title })),
    ...adds.mcpServers.map((title) => ({ kind: t("pluginStore.addsMcpServer"), title })),
    ...(adds.instructions ? [{ kind: t("pluginStore.addsInstructions"), title: <div className="plugin-instructions">{adds.instructions}</div> }] : []),
    ...(adds.hooks ?? []).map((hook) => ({ kind: t("pluginStore.addsHook"), title: hookLabel(hook) })),
    ...adds.modelProviders.map((title) => ({ kind: t("pluginStore.addsModelProvider"), title })),
    ...adds.agents.map((title) => ({ kind: t("pluginStore.addsAgent"), title })),
    ...adds.skills ? [{ kind: t("plugins.skills"), title: t("plugins.skillCount", { count: adds.skills }) }] : [],
    ...adds.tools ? [{ kind: t("pluginStore.tools"), title: t("pluginStore.toolCount", { count: adds.tools }) }] : [],
  ];
  return rows.map((row) => ({ ...row, id: `${row.kind}:${row.title}` }));
}

/** 插件添加的是什么：每一种都一次，标题在彼此之下。 */
export function PluginAddsList({ rows }: { rows: readonly PluginAddRow[] }) {
  const kinds = new Map<string, PluginAddRow[]>();
  for (const row of rows) kinds.set(row.kind, [...kinds.get(row.kind) ?? [], row]);
  return <ul className="plugin-store-adds">
    {[...kinds].map(([kind, items]) => <li key={kind}><span>{kind}</span>
      <div>{items.map((row) => <div key={row.id}>{row.title}</div>)}</div>
    </li>)}
  </ul>;
}
