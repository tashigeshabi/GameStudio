import type {
  PromptReference,
  PromptImage,
  PromptMode,
  PluginMention,
  PromptAttachment,
  PromptContext,
  PromptResponse,
  AnswerQuestionnaireRequest,
} from "@/shared/contracts/contracts.js";
import { request } from "@/renderer/api/core/request.js";
import { language } from "@/renderer/i18n.js";

export async function sendPrompt(
  projectId: string,
  conversationId: string,
  prompt: string,
  references: PromptReference[] = [],
  images: PromptImage[] = [],
  mode: PromptMode = "normal",
  mentions: PluginMention[] = [],
  attachments: PromptAttachment[] = [],
  contexts: PromptContext[] = [],
): Promise<PromptResponse> {
  // 语言是应用软件回言的，比如一个尚未建立的项目。
  return request(`/projects/${projectId}/conversations/${conversationId}/turns?locale=${encodeURIComponent(language)}`, {
    method: "POST",
    body: JSON.stringify({ prompt, ...(mode === "planning" ? { mode } : {}), ...(mentions.length ? { mentions } : {}), ...(references.length ? { references } : {}), ...(images.length ? { images } : {}), ...(attachments.length ? { attachments: attachments.map(({ id, batchId }) => ({ id, batchId })) } : {}), ...(contexts.length ? { contexts } : {}) }),
  });
}

export async function answerQuestionnaire(
  projectId: string,
  conversationId: string,
  response: AnswerQuestionnaireRequest,
): Promise<void> {
  await request(`/projects/${projectId}/conversations/${conversationId}/questionnaire`, {
    method: "POST",
    body: JSON.stringify(response),
  });
}

export async function reviseLastPrompt(
  projectId: string,
  conversationId: string,
  prompt: string,
  mode: PromptMode = "normal",
): Promise<PromptResponse> {
  return request(`/projects/${projectId}/conversations/${conversationId}/revise-last`, {
    method: "POST",
    body: JSON.stringify({ prompt, ...(mode === "planning" ? { mode } : {}) }),
  });
}

export async function removePendingPrompt(projectId: string, conversationId: string, turnId: string): Promise<void> {
  await request(`/projects/${projectId}/conversations/${conversationId}/queue/${turnId}`, { method: "DELETE" });
}

export async function steerPendingPrompt(projectId: string, conversationId: string, turnId: string): Promise<void> {
  await request(`/projects/${projectId}/conversations/${conversationId}/queue/${turnId}/steer`, { method: "POST" });
}

export async function cancelPrompt(projectId: string, conversationId: string, turnId: string): Promise<void> {
  await request(`/projects/${projectId}/conversations/${conversationId}/turns/${turnId}/cancel`, { method: "POST" });
}

export async function holdQuestionnaire(projectId: string, conversationId: string, requestId: string): Promise<void> {
  await request(`/projects/${projectId}/conversations/${conversationId}/questionnaire/${encodeURIComponent(requestId)}/hold`, { method: "POST" });
}
