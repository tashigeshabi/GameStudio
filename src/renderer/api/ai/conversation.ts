import type { AccountRuntimeId } from "@/shared/agent/agent-runtimes.js";
import type {
  AgentModelRef,
  ConversationSummary,
  AgentReasoningLevel,
  ConversationDetail,
  ConversationAgentSettings,
  AgentContextUsage,
  ConversationCapabilities,
} from "@/shared/contracts/contracts.js";
import { request } from "@/renderer/api/core/request.js";
import { modelRef } from "@/renderer/api/model/model.js";
import { language } from "@/renderer/i18n.js";

/** 模式在选中的账户不提供聊天模式，聊天移动到它做的模式时会回来。 */
export function setConversationAccountProfile(projectId: string, conversationId: string, runtime: AccountRuntimeId, profileId: string): Promise<{ profileId: string; model?: AgentModelRef; nativeReasoningLevel?: string; fastMode?: boolean }> {
  return request(`/projects/${projectId}/conversations/${conversationId}/account-profile`, { method: "PUT", body: JSON.stringify({ runtime, profileId }) });
}

export async function listConversations(projectId: string): Promise<ConversationSummary[]> {
  return request(`/projects/${projectId}/conversations`);
}

export async function createConversation(
  projectId: string,
  model?: AgentModelRef,
  reasoningLevel?: AgentReasoningLevel,
): Promise<ConversationSummary> {
  return request(`/projects/${projectId}/conversations`, {
    method: "POST",
    body: JSON.stringify({ ...(model ? { model: modelRef(model) } : {}), ...(reasoningLevel ? { reasoningLevel } : {}) }),
  });
}

export async function branchConversation(projectId: string, conversationId: string, entryId: string): Promise<ConversationSummary> {
  return request(`/projects/${projectId}/conversations/${conversationId}/branch`, { method: "POST", body: JSON.stringify({ entryId }) });
}

export async function getConversation(projectId: string, conversationId: string, reset = false): Promise<ConversationDetail> {
  return request(`/projects/${projectId}/conversations/${conversationId}${reset ? "?reset=1" : ""}`);
}

export async function renameConversation(
  projectId: string,
  conversationId: string,
  title: string,
): Promise<ConversationSummary> {
  return request(`/projects/${projectId}/conversations/${conversationId}`, {
    method: "PATCH",
    body: JSON.stringify({ title }),
  });
}

export async function archiveConversation(projectId: string, conversationId: string): Promise<void> {
  await request(`/projects/${projectId}/conversations/${conversationId}/archive`, { method: "POST" });
}

export async function listArchivedConversations(projectId: string): Promise<ConversationSummary[]> {
  return request(`/projects/${projectId}/conversations/archived`);
}

export async function unarchiveConversation(projectId: string, conversationId: string): Promise<ConversationSummary> {
  return request(`/projects/${projectId}/conversations/${conversationId}/unarchive`, { method: "POST" });
}

export async function deleteArchivedConversation(projectId: string, conversationId: string): Promise<void> {
  await request(`/projects/${projectId}/conversations/archived/${conversationId}`, { method: "DELETE" });
}

export async function setConversationModel(
  projectId: string,
  conversationId: string,
  model: AgentModelRef,
): Promise<ConversationAgentSettings> {
  return request(`/projects/${projectId}/conversations/${conversationId}/model`, {
    method: "PUT",
    body: JSON.stringify(modelRef(model)),
  });
}

export function setConversationFastMode(projectId: string, conversationId: string, enabled: boolean): Promise<ConversationAgentSettings> {
  return request(`/projects/${projectId}/conversations/${conversationId}/fast-mode`, { method: "PUT", body: JSON.stringify({ enabled }) });
}

export function setConversationReasoning(projectId: string, conversationId: string, level: AgentReasoningLevel): Promise<AgentReasoningLevel>;

export function setConversationReasoning(projectId: string, conversationId: string, level: string): Promise<string>;

export async function setConversationReasoning(projectId: string, conversationId: string, level: string): Promise<string> {
  const result = await request<{ level: string }>(`/projects/${projectId}/conversations/${conversationId}/reasoning`, {
    method: "PUT",
    body: JSON.stringify({ level }),
  });
  return result.level;
}

export async function compactConversation(projectId: string, conversationId: string, instructions?: string): Promise<void> {
  await request(`/projects/${projectId}/conversations/${conversationId}/compact`, {
    method: "POST",
    body: JSON.stringify(instructions?.trim() ? { instructions: instructions.trim() } : {}),
  });
}

/** `passive` 不加载对话的智能体会话而读取已知的内容。 */
export async function getConversationContextUsage(projectId: string, conversationId: string, passive = false): Promise<AgentContextUsage | undefined> {
  const result = await request<{ contextUsage?: AgentContextUsage }>(`/projects/${projectId}/conversations/${conversationId}/context-usage${passive ? "?passive=1" : ""}`);
  return result.contextUsage;
}

export async function getConversationCapabilities(projectId: string, conversationId: string): Promise<ConversationCapabilities> {
  return request(`/projects/${projectId}/conversations/${conversationId}/capabilities?locale=${encodeURIComponent(language)}`);
}
