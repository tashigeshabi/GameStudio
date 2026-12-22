import type { AccountRuntimeId, AgentAccountProfileStatus, AgentAccountProfile, UpdateAgentAccountProfileRequest } from "@/shared/agent/agent-runtimes.js";
import { request } from "@/renderer/api/core/request.js";
import { notifyAgentModelsChanged } from "@/renderer/pages/settings/model-settings-events.js";

export function listAccountProfiles(runtime: AccountRuntimeId, recheck = false): Promise<AgentAccountProfileStatus[]> {
  return request(`/agent-runtimes/${runtime}/profiles${recheck ? "?recheck=1" : ""}`);
}

export function addAccountProfile(runtime: AccountRuntimeId, name: string, configDirectory?: string): Promise<AgentAccountProfile> {
  return request(`/agent-runtimes/${runtime}/profiles`, { method: "POST", body: JSON.stringify({ name, ...(configDirectory ? { configDirectory } : {}) }) });
}

export function updateAccountProfile(runtime: AccountRuntimeId, profileId: string, change: UpdateAgentAccountProfileRequest): Promise<AgentAccountProfile> {
  return request(`/agent-runtimes/${runtime}/profiles/${encodeURIComponent(profileId)}`, { method: "PATCH", body: JSON.stringify(change) });
}

export function moveAccountProfile(runtime: AccountRuntimeId, profileId: string, direction: -1 | 1): Promise<void> {
  return request(`/agent-runtimes/${runtime}/profiles/${encodeURIComponent(profileId)}/move`, { method: "POST", body: JSON.stringify({ direction }) });
}

export function deleteAccountProfile(runtime: AccountRuntimeId, profileId: string): Promise<void> {
  return request(`/agent-runtimes/${runtime}/profiles/${encodeURIComponent(profileId)}`, { method: "DELETE" });
}

export async function syncCloudSession(session: { accessToken: string; userId: string } | null): Promise<void> {
  await request("/cloud/session", { method: "PUT", body: JSON.stringify(session) });
  notifyAgentModelsChanged();
}

export async function getCloudQuotas(): Promise<import("@/shared/media/cloud-models.js").CloudQuotaSnapshot | null> { return request("/cloud/quotas"); }
