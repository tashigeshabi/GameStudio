import {
  AGENT_RUNTIME_IDS,
  isBuiltInAgentRuntimeId,
  type AgentRuntimeBinarySource,
  type AgentRuntimeId,
  type BuiltInAgentRuntimeId,
  type PluginAgentRuntimeId,
} from "../../shared/agent/agent-runtimes.js";

/**
 * OhMyGame 在运行前知道什么是编码智能体 CLI：如何找到它，读其版本并签名。
 * 任何关于一个会话如何生活在其协议适配器。
 * 一个新的 CLI 开始于此处的一个条目和一个适配器；在提供方，媒体，画布或插件代码中没有任何更改。
 */
export interface AgentRuntimeDefinition {
  id: AgentRuntimeId;
  name: string;
  /** 要查找的可执行名称，顺序。 */
  binaries: readonly string[];
  /**
   * 复制其他在 PATH 之外安装的应用，如 ChatGPT 应用中飞船的 Codex。 `~` 是主目录。
   */
  bundledPaths?: Partial<
    Record<
      NodeJS.Platform,
      readonly {
        path: string;
        source: AgentRuntimeBinarySource;
      }[]
    >
  >;
  versionArgs: readonly string[];
  /** 真正的接受运行，而不是最小版本，或以后发行的保证。 */
  testedVersion?: string;
  /** 在 OhMyGame 无法自己启动时，何以在终端中运行以签名。 */
  loginCommand?: string;
  installUrl?: string;
  /**
   * 一个智能体插件添加：插件，以及启动 Stdio 上的 Agent 客户端协议的参数。 `sealed` 以它没有自己的工具开始，当插件说出如何；没有它，智能体只在对话中回答。
   */
  acp?: {
    plugin: string;
    args: readonly string[];
    sealed?: { args: readonly string[]; env: Readonly<Record<string, string>> };
  };
  /** 一个插件的智能体，带有自己的标志：随包（`/plugin-agents/:id/icon`） 变化。 */
  iconRevision?: string;
}

export const AGENT_RUNTIME_DEFINITIONS: Record<
  BuiltInAgentRuntimeId,
  AgentRuntimeDefinition
> = {
  "claude-code-cli": {
    id: "claude-code-cli",
    name: "Claude Code",
    binaries: ["claude"],
    versionArgs: ["--version"],
    testedVersion: "2.1.302",
    loginCommand: "claude auth login",
    installUrl: "https://docs.anthropic.com/en/docs/claude-code/setup",
  },
  "codex-cli": {
    id: "codex-cli",
    name: "Codex",
    binaries: ["codex"],
    bundledPaths: {
      darwin: ["/Applications", "~/Applications"].flatMap((directory) =>
        [
          { app: "Codex", source: "codex-app" as const },
          { app: "ChatGPT", source: "chatgpt-app" as const },
        ].map(({ app, source }) => ({
          path: `${directory}/${app}.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex`,
          source,
        })),
      ),
    },
    versionArgs: ["--version"],
    testedVersion: "0.172.0",
    loginCommand: "codex login",
    installUrl: "https://developers.openai.com/codex/cli",
  },
  "opencode-cli": {
    id: "opencode-cli",
    name: "OpenCode",
    binaries: ["opencode"],
    versionArgs: ["--version"],
    testedVersion: "2.1.0",
    loginCommand: "opencode auth login",
    installUrl: "https://opencode.ai/v2/docs/",
  },
};

const pluginAgents = new Map<PluginAgentRuntimeId, AgentRuntimeDefinition>();

/** 替换安装插件的智能体；返回添加、更改或删除的智能体。 */
export function setPluginAgentDefinitions(
  definitions: readonly (AgentRuntimeDefinition & { id: PluginAgentRuntimeId })[],
): PluginAgentRuntimeId[] {
  const next = new Map(definitions.map((definition) => [definition.id, definition]));
  const changed = [...new Set([...pluginAgents.keys(), ...next.keys()])].filter(
    (id) => JSON.stringify(pluginAgents.get(id)) !== JSON.stringify(next.get(id)),
  );
  pluginAgents.clear();
  for (const [id, definition] of next) pluginAgents.set(id, definition);
  return changed;
}

/** 内置智能体，然后是安装的插件。 */
export function agentRuntimeIds(): AgentRuntimeId[] {
  return [...AGENT_RUNTIME_IDS, ...pluginAgents.keys()];
}

/** 智能体定义，或插件已消失的插件智能体的 undefined。 */
export function findAgentRuntimeDefinition(
  id: AgentRuntimeId,
): AgentRuntimeDefinition | undefined {
  return isBuiltInAgentRuntimeId(id)
    ? AGENT_RUNTIME_DEFINITIONS[id]
    : pluginAgents.get(id);
}

export function agentRuntimeDefinition(
  id: AgentRuntimeId,
): AgentRuntimeDefinition {
  const definition = findAgentRuntimeDefinition(id);
  if (!definition)
    throw new Error(
      "The plugin that adds this coding agent is not installed or is turned off",
    );
  return definition;
}

/** 第一个点版号是 CLI 打印，如 `2.1.301` 从 `2.1.301 (Claude Code)`。 */
export function parseVersion(output: string): string | undefined {
  return output.match(
    /\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?/,
  )?.[0];
}

/** SemVer 优先级：发布排在其预发版的后方；构建元数据被忽略。 */
export function compareVersions(a: string, b: string): number {
  const parts = (value: string) => {
    const [core, ...prereleaseParts] = value.split("+", 1)[0]!.split("-");
    const prerelease = prereleaseParts.join("-") || undefined;
    return {
      core: core!.split(".").map(BigInt),
      prerelease: prerelease?.split("."),
    };
  };
  const left = parts(a),
    right = parts(b);
  for (let i = 0; i < 3; i++) {
    const x = left.core[i] ?? 0n,
      y = right.core[i] ?? 0n;
    if (x !== y) return x > y ? 1 : -1;
  }
  if (!left.prerelease || !right.prerelease)
    return left.prerelease ? -1 : right.prerelease ? 1 : 0;
  for (
    let i = 0;
    i < Math.max(left.prerelease.length, right.prerelease.length);
    i++
  ) {
    const x = left.prerelease[i],
      y = right.prerelease[i];
    if (x === y) continue;
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    const nx = /^\d+$/.test(x),
      ny = /^\d+$/.test(y);
    if (nx && ny) return BigInt(x) > BigInt(y) ? 1 : -1;
    if (nx !== ny) return nx ? -1 : 1;
    return x > y ? 1 : -1;
  }
  return 0;
}

export function versionAtLeast(version: string, minimum: string): boolean {
  return compareVersions(version, minimum) >= 0;
}
