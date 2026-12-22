import type { RuntimeModel } from "@/daemon/modules/agent/agent.js";
import { AGENT_REASONING_LEVELS, type CustomReasoningCapabilities, type CustomThinkingLevelMap } from "@/shared/contracts/contracts.js";
import { compatibleReasoningProtocols } from "@/shared/agent/reasoning.js";

export type CustomModelCatalog = ReadonlyMap<string, readonly RuntimeModel[]>;

/** 建立每个操作一次，所以每个中继模式只搜索匹配的目录条目。 */
export function customModelCatalog(models: readonly RuntimeModel[]): CustomModelCatalog {
  const catalog = new Map<string, RuntimeModel[]>();
  for (const model of models) {
    for (const id of [model.id, `${model.provider}/${model.id}`]) {
      const matches = catalog.get(id);
      if (matches) matches.push(model);
      else catalog.set(id, [model]);
    }
  }
  return catalog;
}

/** 中继器经常只返回 IDs；对缺失的元数据使用上游目录条目。 */
export function knownCustomModel(id: string, api: string, catalog: CustomModelCatalog): RuntimeModel | undefined {
  const upstream = api === "anthropic-messages" ? "anthropic"
    : api === "google-generative-ai" ? "google" : api === "google-vertex" ? "google-vertex" : "openai";
  const matches = catalog.get(id) ?? [];
  return matches.find((model) => model.provider === upstream)
    ?? matches.find((model) => !model.provider.startsWith("custom-") && !model.provider.startsWith("plugin.") && model.api === api);
}

export function customThinkingLevelMap(model: RuntimeModel | undefined, api: string): RuntimeModel["thinkingLevelMap"] {
  return model && compatibleReasoningProtocols(model.api, api) ? model.thinkingLevelMap : undefined;
}

export function normalizeThinkingLevelMap(value: unknown): CustomThinkingLevelMap | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid reasoning levels");
  const entries = Object.entries(value);
  if (entries.some(([level, setting]) => !AGENT_REASONING_LEVELS.some((known) => known === level)
    || setting !== null && (typeof setting !== "string" || !setting.trim() || setting.length > 100 || /[\x00-\x1f]/.test(setting)))) throw new Error("Invalid reasoning levels");
  return Object.fromEntries(entries.map(([level, setting]) => [level, typeof setting === "string" ? setting.trim() : setting]));
}

export function automaticCustomReasoning(model: RuntimeModel | undefined, api: string, reported?: CustomThinkingLevelMap): CustomReasoningCapabilities | undefined {
  const thinkingLevelMap = customThinkingLevelMap(model, api);
  if (reported) return { source: "provider", thinkingLevelMap: reported, ...(thinkingLevelMap ? { catalogThinkingLevelMap: thinkingLevelMap } : {}) };
  return thinkingLevelMap ? { source: "catalog", thinkingLevelMap } : undefined;
}

/**
 * 只有Anthropic思维的线条格式与匹配模型一起运行。Fallback路由，β特性和认证属于端点。
 */
export function anthropicThinkingCompat(api: string, known: RuntimeModel | undefined, reported?: boolean) {
  if (api !== "anthropic-messages") return undefined;
  const forceAdaptiveThinking = reported ?? (known?.api === api && known.compat && "forceAdaptiveThinking" in known.compat
    ? known.compat.forceAdaptiveThinking : undefined);
  return forceAdaptiveThinking === undefined ? undefined : { forceAdaptiveThinking };
}

/** 同样的解析模型被选择者使用，验证，以及 SDK 请求。 */
export function resolveCustomModelCapabilities(model: RuntimeModel, catalog: CustomModelCatalog, reported?: CustomThinkingLevelMap, reportedAdaptiveThinking?: boolean): RuntimeModel {
  if (!model.reasoning) return model;
  const known = knownCustomModel(model.id, model.api, catalog);
  const automatic = customThinkingLevelMap(known, model.api);
  const compat = anthropicThinkingCompat(model.api, known, reportedAdaptiveThinking);
  return {
    ...model,
    ...(automatic || reported ? { thinkingLevelMap: { ...automatic, ...reported, ...model.thinkingLevelMap } } : {}),
    ...(compat ? { compat: { ...compat, ...model.compat } } : {}),
  };
}
