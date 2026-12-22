import type { AccountProfileIds } from "@/shared/agent/agent-runtimes.js";
import type { AgentModelCatalog, AgentModelRef } from "@/shared/contracts/contracts.js";
import { request } from "@/renderer/api/core/request.js";

/** 对话列表编码智能体的模型也；画布文本和其他一次性生成只使用 OhMyGame 自己的模型。 */
export async function listModels(options: { agentRuntimes?: boolean; accountProfiles?: AccountProfileIds; background?: boolean } = {}): Promise<AgentModelCatalog> {
  if (!options.agentRuntimes) return request("/models");
  const query = new URLSearchParams({ runtimes: "1" });
  if (options.background) query.set("background", "1");
  if (options.accountProfiles) query.set("profiles", JSON.stringify(options.accountProfiles));
  return request(`/models?${query}`);
}

export function modelRef(model: AgentModelRef): AgentModelRef {
  return { provider: model.provider, id: model.id };
}
