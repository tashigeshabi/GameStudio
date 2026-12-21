import { pluginAgentRuntimeId, type PluginAgentRuntimeId } from "../../../shared/agent/agent-runtimes.js";
import type { AgentRuntimeDefinition } from "../../agent-runtimes/definitions.js";
import { localizePluginString, type PluginIndexEntry } from "./plugin-index.js";

// 安装的编码智能体器添加（`contributes.agents`）。
// 每一个都加入设置 – 内置的设置旁边的智能体，而它的插件安装了，而不是在任何地方被禁用；每个项目的交换机都不应用，就像模型提供者一样。
// OhMyGame 启动智能体，并用它来表达 Agent 客户端协议；插件只说如何启动它。

/** 插件智能体的标志在其包中，当它有一个。 */
export function pluginAgentIconFile(
  entries: readonly PluginIndexEntry[],
  id: string,
): { root: string; path: string } | undefined {
  for (const entry of entries)
    for (const agent of entry.manifest.contributes?.agents ?? [])
      if (agent.icon && pluginAgentRuntimeId(entry.id, agent.id) === id) return { root: entry.root, path: agent.icon };
  return undefined;
}

/** 已安装插件的智能体，如智能体运行时定义。 */
export function pluginAgentDefinitions(
  entries: readonly PluginIndexEntry[],
): Array<AgentRuntimeDefinition & { id: PluginAgentRuntimeId }> {
  return entries.flatMap((entry) =>
    (entry.manifest.contributes?.agents ?? []).map((agent) => ({
      id: pluginAgentRuntimeId(entry.id, agent.id),
      // Agent 名字是正名，发给智能体的错误用英语表示。
      name: localizePluginString(entry, agent.title, "en"),
      binaries: [agent.command],
      versionArgs: ["--version"],
      ...(agent.loginCommand ? { loginCommand: agent.loginCommand } : {}),
      ...(agent.installUrl ? { installUrl: agent.installUrl } : {}),
      acp: {
        plugin: entry.id,
        args: agent.args ?? [],
        ...(agent.sealed ? { sealed: { args: agent.sealed.args ?? agent.args ?? [], env: agent.sealed.env ?? {} } } : {}),
      },
      ...(agent.icon ? { iconRevision: entry.digest } : {}),
    })),
  );
}
