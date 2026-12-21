/** 守护进程外部智能体通过到 OhMyGame 的工具。 */
export const EXTERNAL_MCP_PATH = "/external-mcp";

/** 公共工具合同版本，报告为 MCP 服务器版本。 */
export const EXTERNAL_MCP_CONTRACT_VERSION = 1;

/**
 * 名称客户端注册 OhMyGame 下方。它不同于 `ohmygame` 服务器 OhMyGame 赋予它运行的编码智能体，因此一个同时加载的 CLI 永远不会混淆一个来混淆另一个。
 */
export const EXTERNAL_MCP_SERVER_NAME = "ohmygame-studio";

/** 绝对目录是客户端工作在，作为 JSON 阵列；发射机发送客户端的 MCP 根。 */
export const EXTERNAL_MCP_ROOTS_HEADER = "x-ohmygame-roots";

/** 为编码智能体 OhMyGame 运行设定，因此他们可能继承的发射装置不会回联。 */
export const EXTERNAL_MCP_DISABLED_ENV = "OHMYGAME_EXTERNAL_MCP_DISABLED";

/** 客户端设置显示一个 `mcp add` 命令。其他命令则配置在启动器中。 */
export type ExternalAgentClientId = "claude-code" | "codex";

/** 客户端如何启动启动器；当守护进程运行时没有桌面应用时，它就不存在了。 */
export interface ExternalMcpLauncher {
  command: string;
  args: string[];
  env: Record<string, string>;
}

/** 自 OhMyGame 启动以来使用 MCP 服务器的客户端。 */
export interface ExternalMcpClientActivity {
  /** 客户端给自己起的名字，例如 `claude-code`。 */
  name: string;
  lastUsedAt: string;
  /** 工具称它为"制造"。 */
  calls: number;
  /** 它仍然有一个公开会议。 */
  active: boolean;
}

export interface ExternalAgentSettings {
  enabled: boolean;
  launcher?: ExternalMcpLauncher;
  /** `ohmygame-studio` 技能目录，用于手抄入客户端。 */
  skillDirectory?: string;
  recent?: ExternalMcpClientActivity[];
}

/** `mcp add` 参数一个客户端的 CLI 需要启动 OhMyGame 的发射装置。 */
export function externalClientAddArguments(
  id: ExternalAgentClientId,
  launcher: ExternalMcpLauncher,
): string[] {
  const env = Object.entries(launcher.env).map(
    ([name, value]) => `${name}=${value}`,
  );
  const command = ["--", launcher.command, ...launcher.args];
  return id === "claude-code"
    ? [
        "mcp",
        "add",
        "--scope",
        "user",
        EXTERNAL_MCP_SERVER_NAME,
        ...env.flatMap((item) => ["-e", item]),
        ...command,
      ]
    : [
        "mcp",
        "add",
        EXTERNAL_MCP_SERVER_NAME,
        ...env.flatMap((item) => ["--env", item]),
        ...command,
      ];
}

export interface UpdateExternalAgentSettings {
  enabled: boolean;
}

/** 写入 `<dataDirectory>/external-mcp/endpoint.json`，而守护进程接受外部智能体。 */
export interface ExternalMcpEndpoint {
  version: 1;
  url: string;
  token: string;
  contractVersion: number;
  pid: number;
}

/** 写入 `<dataDirectory>/external-mcp/tools.json`，因此在 OhMyGame 关闭时，发射机可以列出工具。 */
export interface ExternalMcpCatalog {
  version: 1;
  contractVersion: number;
  instructions: string;
  tools: Array<{
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
  }>;
}
