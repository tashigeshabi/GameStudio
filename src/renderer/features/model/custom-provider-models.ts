import { AGENT_REASONING_LEVELS, DISCOVERED_LANGUAGE_FIELDS, type DiscoveredProviderModel, type CustomProviderModel, type CustomThinkingLevelMap } from "@/shared/contracts/contracts.js";
import { automaticThinkingLevelMap, compatibleReasoningProtocols, supportedReasoningLevels } from "@/shared/agent/reasoning.js";
import { modelUsages, namedNotForChat, normalizeModelUsages } from "@/shared/media/custom-models.js";
import { t } from "@/renderer/i18n.js";

export type ModelRow = { model: CustomProviderModel; enabled: boolean };

/** 缺少所有者元数据，意味着保存的值属于用户。 */
export function applyDiscoveredLanguageFields(model: CustomProviderModel, discovered: DiscoveredProviderModel): CustomProviderModel {
  const updated = { ...model };
  for (const field of discovered.reportedFields ?? []) {
    if (model.automaticFields?.includes(field)) Object.assign(updated, { [field]: discovered[field] });
  }
  if (model.automaticFields?.includes("maxTokens")) updated.maxTokens = Math.min(updated.contextWindow, updated.maxTokens);
  return updated;
}

/**
 * 新的模型开始隐藏。其中一个列表没有给出语言模型的使用，因为聊天协议列表大多持有，除非它的名字另有说明；这种模型等待使用。
 */
export function mergeDiscoveredProviderModels(current: ModelRow[], discovered: DiscoveredProviderModel[], baseUrl?: string): ModelRow[] {
  const merged = new Map(current.map((row) => [row.model.id, row]));
  for (const result of discovered) {
    const { reportedFields: _, ...model } = result;
    const existing = merged.get(model.id);
    if (!existing) {
      const usages = Object.values(model.usages ?? {}).some(Boolean) || namedNotForChat(model.id) ? model.usages : { language: true as const };
      merged.set(model.id, { model: { ...model, usages, automaticFields: [...DISCOVERED_LANGUAGE_FIELDS] }, enabled: false });
      continue;
    }
    const saved = existing.model;
    if ((saved.baseUrl && saved.baseUrl !== baseUrl) || !compatibleReasoningProtocols(saved.api, model.api)) continue;
    const updated = saved.api === model.api ? applyDiscoveredLanguageFields(saved, result) : saved;
    merged.set(model.id, { ...existing, model: { ...updated, reasoningCapabilities: model.reasoningCapabilities,
      reportedAdaptiveThinking: model.reportedAdaptiveThinking ?? saved.reportedAdaptiveThinking } });
  }
  return [...merged.values()].sort((a, b) => a.model.name.localeCompare(b.model.name));
}

/** 端点更改无效远程元数据；兼容目录默认仍然适用。 */
export function invalidateCustomModelCapabilities(model: CustomProviderModel, api = model.api): CustomProviderModel {
  const capabilities = model.reasoningCapabilities;
  const catalog = capabilities?.source === "catalog" ? capabilities.thinkingLevelMap : capabilities?.catalogThinkingLevelMap;
  return {
    ...model, api, reportedAdaptiveThinking: undefined,
    reasoningCapabilities: catalog && compatibleReasoningProtocols(model.api, api)
      ? { source: "catalog", thinkingLevelMap: catalog } : undefined,
  };
}

export function initialCustomThinkingLevelMap(model: CustomProviderModel): CustomThinkingLevelMap {
  const automatic = automaticThinkingLevelMap(model.reasoningCapabilities);
  const levels = supportedReasoningLevels({ reasoning: true, thinkingLevelMap: automatic });
  return Object.fromEntries(AGENT_REASONING_LEVELS.map((level) => [level, levels.includes(level) ? automatic?.[level] ?? (level === "off" ? "none" : level) : null]));
}

export function modelError(model: CustomProviderModel, enabled = false): string | undefined {
  if (!model.id.trim() || /[\s\x00-\x1f]/.test(model.id) || model.id.length > 200) return t("customProvider.errors.modelId");
  try { normalizeModelUsages(model.usages); } catch (cause) { return cause instanceof Error ? cause.message : String(cause); }
  if (enabled && !Object.values(modelUsages(model)).some(Boolean)) return t("customProvider.errors.chooseUse", { name: model.name || model.id });
  if (modelUsages(model).language && (!Number.isSafeInteger(model.contextWindow) || model.contextWindow < 1 || model.contextWindow > 100_000_000 || !Number.isSafeInteger(model.maxTokens) || model.maxTokens < 1 || model.maxTokens > model.contextWindow)) return t("customProvider.errors.tokenLimits", { name: model.name || model.id });
  if (model.thinkingLevelMap) {
    if (!supportedReasoningLevels({ reasoning: model.reasoning, thinkingLevelMap: { ...automaticThinkingLevelMap(model.reasoningCapabilities), ...model.thinkingLevelMap } }).length) return t("customProvider.errors.enableLevel", { name: model.name || model.id });
    if (Object.values(model.thinkingLevelMap).some((value) => value !== null && (!value.trim() || value.length > 100 || /[\x00-\x1f]/.test(value)))) return t("customProvider.errors.levelParameter", { name: model.name || model.id });
  }
}
