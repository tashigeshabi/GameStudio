import { request } from "@/renderer/api/core/request.js";
import { language } from "@/renderer/i18n.js";
import type { ConversationCapabilities } from "@/shared/contracts/contracts.js";

/** 用于该类型新项目的随机想法，以应用的语言；没有语言模型失败。 */
export async function generateGameIdea(input: { type: string; model?: { provider: string; id: string }; avoid?: string }): Promise<string> {
  const result = await request<{ idea: string }>("/ideas/game", {
    method: "POST",
    body: JSON.stringify({ type: input.type, locale: language, ...(input.model ? { model: { provider: input.model.provider, id: input.model.id } } : {}), ...(input.avoid ? { avoid: input.avoid.slice(0, 2_000) } : {}) }),
  });
  return result.idea;
}

export async function getHomeComposerCapabilities(): Promise<ConversationCapabilities> {
  return request(`/composer/capabilities?locale=${encodeURIComponent(language)}`);
}
