import { request } from "@/renderer/api/core/request.js";
import { ScheduleMessageRequest } from "@/shared/contracts/contracts.js";

export async function skipLimitResume(projectId: string, conversationId: string): Promise<void> {
  await request(`/projects/${projectId}/conversations/${conversationId}/limit-resume/skip`, { method: "POST" });
}

export async function scheduleMessage(projectId: string, conversationId: string, change: ScheduleMessageRequest): Promise<void> {
  await request(`/projects/${projectId}/conversations/${conversationId}/scheduled-messages`, { method: "POST", body: JSON.stringify(change) });
}

export async function removeScheduledMessage(projectId: string, conversationId: string, messageId: string): Promise<void> {
  await request(`/projects/${projectId}/conversations/${conversationId}/scheduled-messages/${messageId}`, { method: "DELETE" });
}
