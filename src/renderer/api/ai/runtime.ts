import type { AgentRuntimeStatus, AgentRuntimeId, UpdateAgentRuntimeRequest, AgentRuntimeLoginResponse } from "@/shared/agent/agent-runtimes.js";
import { request } from "@/renderer/api/core/request.js";
import type { ExternalAgentSettings, UpdateExternalAgentSettings } from "@/shared/contracts/external-mcp.js";

export async function listAgentRuntimes(recheck = false): Promise<AgentRuntimeStatus[]> {
  return request(`/agent-runtimes${recheck ? "?recheck=1" : ""}`);
}

export async function updateAgentRuntime(id: AgentRuntimeId, change: UpdateAgentRuntimeRequest): Promise<AgentRuntimeStatus> {
  return request(`/agent-runtimes/${id}`, { method: "PATCH", body: JSON.stringify(change) });
}

export async function recheckAgentRuntime(id: AgentRuntimeId): Promise<AgentRuntimeStatus> {
  return request(`/agent-runtimes/${id}/recheck`, { method: "POST" });
}

export async function loginAgentRuntime(id: AgentRuntimeId, profileId?: string): Promise<AgentRuntimeLoginResponse> {
  return request(`/agent-runtimes/${id}/login${profileId ? `?profileId=${encodeURIComponent(profileId)}` : ""}`, { method: "POST" });
}

export async function getExternalAgentSettings(): Promise<ExternalAgentSettings> {
  return request("/settings/external-agents");
}

export async function updateExternalAgentSettings(input: UpdateExternalAgentSettings): Promise<ExternalAgentSettings> {
  return request("/settings/external-agents", { method: "PUT", body: JSON.stringify(input) });
}
