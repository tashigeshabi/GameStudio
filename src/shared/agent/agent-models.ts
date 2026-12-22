import type { AgentModelRef } from "@/shared/contracts/contracts.js";

export function findAgentModel<T extends AgentModelRef>(
  models: readonly T[],
  reference?: AgentModelRef,
): T | undefined {
  if (!reference) return undefined;
  return models.find((model) => model.provider === reference.provider && model.id === reference.id);
}

export function preferredAgentModel<T extends AgentModelRef>(
  models: readonly T[],
  selected?: AgentModelRef,
  configuredDefault?: AgentModelRef,
): T | undefined {
  return findAgentModel(models, selected) ?? findAgentModel(models, configuredDefault) ?? models[0];
}

/**
 * 连接一个提供者后开始的模型，由 Pi 的 `defaultModelPerProvider` 开始，软件包不导出。首先覆盖提供者的首运行设置列表。
 */
const RECOMMENDED_AGENT_MODEL_IDS: Record<string, string> = {
  anthropic: "claude-opus-4-8",
  deepseek: "deepseek-v4-pro",
  google: "gemini-4-argon",
  openai: "gpt-5.5",
  "openai-codex": "gpt-6.1-sol",
  openrouter: "moonshotai/kimi-k2.6",
};

export function recommendedAgentModel<T extends AgentModelRef>(
  models: readonly T[],
  provider: string,
): T | undefined {
  const providerModels = models.filter((model) => model.provider === provider);
  return findAgentModel(providerModels, { provider, id: RECOMMENDED_AGENT_MODEL_IDS[provider] ?? "" }) ?? providerModels[0];
}
