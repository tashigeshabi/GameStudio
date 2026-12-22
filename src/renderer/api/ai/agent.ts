import type { AgentNoticesResponse } from "@/shared/agent/agent-notices.js";
import { request } from "@/renderer/api/core/request.js";
import type { ApprovalDecision, AnswerApprovalRequest } from "@/shared/agent/agent-runtimes.js";
import type { UpdateAgentDefaultsRequest } from "@/shared/contracts/contracts.js";
import { modelRef } from "@/renderer/api/model/model.js";
import type { AgentInstructionsView, ConversationInstructions } from "@/shared/agent/agent-instructions.js";

export async function cancelNativeTask(projectId: string, conversationId: string, taskId: string): Promise<void> {
  await request(`/projects/${projectId}/conversations/${conversationId}/native-tasks/${encodeURIComponent(taskId)}/cancel`, { method: "POST" });
}

export async function answerApproval(projectId: string, conversationId: string, requestId: string, decision: ApprovalDecision): Promise<void> {
  await request(`/projects/${projectId}/conversations/${conversationId}/approvals/${encodeURIComponent(requestId)}`, {
    method: "POST",
    body: JSON.stringify({ decision } satisfies AnswerApprovalRequest),
  });
}

export async function updateAgentDefaults(input: UpdateAgentDefaultsRequest): Promise<void> {
  await request("/models/default", {
    method: "PUT",
    body: JSON.stringify({ model: modelRef(input.model), reasoningLevel: input.reasoningLevel, ...(input.nativeReasoningLevel ? { nativeReasoningLevel: input.nativeReasoningLevel } : {}) }),
  });
}

/** 设置 QQ智能体 QQ 指令：个人自己对每类项目的指示和 OhMyGame '。 */
export async function getAgentInstructions(): Promise<AgentInstructionsView> {
  return request("/settings/agent-instructions");
}

export function getAgentInstructionsLimit(): Promise<Pick<AgentInstructionsView, "maxCharacters">> {
  return request("/settings/agent-instructions/limit");
}

export async function setAgentInstructions(custom: string): Promise<AgentInstructionsView> {
  return request("/settings/agent-instructions", { method: "PUT", body: JSON.stringify({ custom }) });
}

/** 谈话的智能体被告知什么，因为它的模型最后一次收到它。 */
export async function getConversationInstructions(projectId: string, conversationId: string): Promise<ConversationInstructions> {
  return request(`/projects/${encodeURIComponent(projectId)}/conversations/${encodeURIComponent(conversationId)}/instructions`);
}

export function getAgentNotices(after: number, signal: AbortSignal): Promise<AgentNoticesResponse> {
  return request("/agent-notices?after=" + after, { signal });
}
