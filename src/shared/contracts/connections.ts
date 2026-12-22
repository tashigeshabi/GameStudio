import type { ProjectType } from "./contracts.js";
import type { McpServerDefinition, PluginConfigurationField } from "@/shared/plugins/plugins.js";

/**
 * 个人自己添加的 MCP 服务器，提供给每个项目的智能体（或仅限于项目类型）。插件会带回自己的 MCP 服务器；连接是个人的。
 */
export interface ConnectionSummary {
  id: string;
  displayName: string;
  transport: "stdio" | "http";
  enabled: boolean;
  status: "enabled" | "disabled" | "not-configured" | "connected" | "failed" | "needs-auth";
  toolCount?: number;
  /** 只有这些项目类型才使用；每个项目都缺。 */
  projectTypes?: ProjectType[];
  configurationStatus: "ready" | "needs-configuration";
}

export interface CreateConnectionRequest {
  displayName: string;
  definition: McpServerDefinition;
  configuration?: Record<string, PluginConfigurationField>;
}

export interface UpdateConnectionRequest {
  displayName?: string;
  enabled?: boolean;
}
