import type { ModelRuntime, ProviderModelConfig } from "@earendil-works/pi-coding-agent";
import type { PluginProviderInfo } from "../../../shared/contracts/contracts.js";
import { anthropicThinkingCompat, customModelCatalog, customThinkingLevelMap, knownCustomModel, type CustomModelCatalog } from "../model/custom-model-capabilities.js";
import { automaticThinkingLevelMap } from "../../../shared/agent/reasoning.js";
import { localizePluginString, type PluginIndexEntry, type PluginLocale } from "./plugin-index.js";
import type { PluginServices } from "./plugin-services.js";
import { discoverProviderModels } from "../model/provider-model-discovery.js";
import { namedNotForChat } from "../../../shared/media/custom-models.js";
import { isGatewayPlugin } from "../../../shared/plugins/plugin-roles.js";

// 模型提供者安装了插件添加（`contributes.providers`）。
// 每个模式运行时间都作为自己的提供者加入，就像个人在Sets → 提供者中添加的一位，而其插件安装了，而不是在任何地方被禁用；每个项目的开关都不应用。
// 它的密钥是插件的秘密设置它的名字，由应用读取；插件的代码从不看到。
// 拥有密钥字段的提供者仅在密钥设定后加入。

type ProviderConfig = Parameters<ModelRuntime["registerProvider"]>[1];
type RefreshContext = Parameters<NonNullable<ProviderConfig["refreshModels"]>>[0];
type ProviderChatModel = Extract<ProviderModelConfig, { reasoning: boolean }>;
type ManifestProvider = NonNullable<NonNullable<PluginIndexEntry["manifest"]["contributes"]>["providers"]>[number];

/** 提供者不需要钥匙时发送什么；兼容的本地服务接受任何。 */
const NO_KEY = "ohmygame-local";
const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

export interface PluginModelProvider {
  /** 提供商的ID在模型运行时间和模型参考文献中。 */
  id: string;
  entry: PluginIndexEntry;
  provider: ManifestProvider;
  /** 是否在模式运行时间：它的键已经设定，或者不需要。 */
  configured: boolean;
}

/** `plugin.<publisher>.<name>.<provider>`；这些部件中没有一个有点。 */
export function pluginModelProviderId(pluginId: string, providerId: string): string {
  return `plugin.${pluginId.replace("/", ".")}.${providerId}`;
}

export class PluginModelProviders {
  #providers = new Map<string, PluginModelProvider>();
  /** 每个注册供应商都注册了哪些，以跳过未变的。 */
  readonly #registered = new Map<string, string>();
  /** 最后一个模型列表中每个发现提供者已获取。 */
  readonly #discovered = new Map<string, ProviderModelConfig[]>();
  #queue: Promise<string[]> = Promise.resolve([]);

  constructor(
    private readonly services: PluginServices,
    private readonly request: typeof fetch = fetch,
  ) {}

  /** 提供方 id 是否属于插件的提供者，设置与否。 */
  has(id: string): boolean {
    return this.#providers.has(id);
  }

  list(): PluginModelProvider[] {
    return [...this.#providers.values()];
  }

  /** 设置如何显示插件的提供者。 */
  info(id: string, locale: PluginLocale): PluginProviderInfo | undefined {
    const item = this.#providers.get(id);
    if (!item) return undefined;
    const keyField = item.provider.apiKey ? item.entry.manifest.configuration?.[item.provider.apiKey] : undefined;
    return {
      id: item.entry.id,
      ...(item.provider.media?.["3d"]?.balance ? { model3dBalance: true } : {}),
      name: localizePluginString(item.entry, item.entry.manifest.displayName, locale),
      ...(item.provider.baseUrl ? { baseUrl: item.provider.baseUrl } : {}),
      ...(item.provider.apiKey ? { keySetting: item.provider.apiKey } : {}),
      ...(keyField?.description ? { keyHint: localizePluginString(item.entry, keyField.description, locale) } : {}),
      ...(item.provider.icon ? { icon: item.entry.digest } : {}),
      ...(isGatewayPlugin(item.entry.manifest.categories) ? { gateway: true as const } : {}),
    };
  }

  /** 提供商的图标在其插件包中，当它有插件时。 */
  iconFile(id: string): { root: string; path: string } | undefined {
    const item = this.#providers.get(id);
    return item?.provider.icon ? { root: item.entry.root, path: item.provider.icon } : undefined;
  }

  /** 提供商会做什么：聊天，以及适配器制作的媒体种类。 */
  capabilities(id: string): Array<"language" | "image" | "video" | "audio" | "3d"> {
    const provider = this.#providers.get(id)?.provider;
    if (!provider) return [];
    return [
      ...(provider.api ? ["language" as const] : []),
      ...(provider.media?.image ? ["image" as const] : []),
      ...(provider.media?.video ? ["video" as const] : []),
      ...(provider.media?.audio ? ["audio" as const] : []),
      ...(provider.media?.["3d"] ? ["3d" as const] : []),
    ];
  }

  title(id: string, locale: PluginLocale): string | undefined {
    const item = this.#providers.get(id);
    return item ? localizePluginString(item.entry, item.provider.title, locale) : undefined;
  }

  /**
   * 使模型运行时间与已安装的插件及其键一致。决定其注册、更改或删除的ID。
   */
  sync(runtime: ModelRuntime | Promise<ModelRuntime>): Promise<string[]> {
    const next = this.#queue.catch(() => []).then(async () => this.#sync(await runtime));
    this.#queue = next;
    return next;
  }

  /** 等待已要求的同步，因此列表反映了最新的更改。 */
  async settled(): Promise<void> {
    await this.#queue.catch(() => {});
  }

  async #sync(runtime: ModelRuntime): Promise<string[]> {
    const providers = new Map<string, PluginModelProvider>();
    const wanted = new Map<string, { signature: string; config: ProviderConfig }>();
    const catalog = customModelCatalog(runtime.getModels());
    for (const entry of await this.services.installed()) {
      for (const provider of entry.manifest.contributes?.providers ?? []) {
        const id = pluginModelProviderId(entry.id, provider.id);
        const key = provider.apiKey ? this.services.values.secret(entry, provider.apiKey) : NO_KEY;
        providers.set(id, { id, entry, provider, configured: key !== undefined });
        // 只有聊天加入模式运行时间；只有制作媒体的提供者没有。
        if (key === undefined || !provider.api || !provider.baseUrl) continue;
        const { api, baseUrl } = provider;
        const signature = JSON.stringify([entry.id, entry.version, provider, key]);
        const models = (provider.models ?? []).map((model) =>
          chatModel(model.id, model.title ? localizePluginString(entry, model.title, "en") : model.id, api, catalog));
        wanted.set(id, {
          signature,
          config: {
            name: localizePluginString(entry, provider.title, "en"),
            baseUrl,
            api,
            apiKey: literalConfigValue(key),
            models,
            ...(provider.discoverModels
              ? { refreshModels: (context: RefreshContext) => this.#discover(runtime, id, signature, { ...provider, api, baseUrl }, key, models, context) }
              : {}),
          },
        });
      }
    }
    this.#providers = providers;
    const changed: string[] = [];
    for (const id of this.#registered.keys()) {
      if (wanted.get(id)?.signature === this.#registered.get(id)) continue;
      // 重新登记会保留新登记所遗漏的字段，所以重新开始。
      runtime.unregisterProvider(id);
      this.#registered.delete(id);
      this.#discovered.delete(id);
      changed.push(id);
    }
    for (const [id, { signature, config }] of wanted) {
      if (this.#registered.has(id)) continue;
      try {
        runtime.registerProvider(id, config);
        this.#registered.set(id, signature);
        if (!changed.includes(id)) changed.push(id);
      } catch {
        // 一个提供商模型运行时间拒绝退出；其它的仍然加入。
        providers.set(id, { ...providers.get(id)!, configured: false });
      }
    }
    return changed;
  }

  /** 发现提供者的模型，或者无法查看时的最后一个列表。 */
  async #discover(runtime: ModelRuntime, id: string, signature: string, provider: ManifestProvider & Required<Pick<ManifestProvider, "api" | "baseUrl">>, key: string, listed: ProviderModelConfig[], context: RefreshContext): Promise<ProviderModelConfig[]> {
    if (!context.allowNetwork) return this.#discovered.get(id) ?? listed;
    const catalog = customModelCatalog(runtime.getModels());
    const result = await discoverProviderModels({
      api: provider.api,
      baseUrl: provider.baseUrl,
      authentication: provider.apiKey ? "api_key" : "none",
      ...(provider.apiKey ? { apiKey: key } : {}),
    }, this.request, catalog);
    const models = new Map(listed.map((model) => [model.id, model]));
    for (const model of result.models) {
      // 插件的提供者是聊天提供者：跳过只让媒体做的，谷歌模型则不列为生成内容。
      const usages = model.usages;
      if (provider.api === "google-generative-ai" ? !usages?.language : usages && !usages.language && Object.keys(usages).length) continue;
      // 单是身份识别的列表，如 SiliconFlow 's，也持有嵌入，语音和图像模型。
      if (!usages?.language && namedNotForChat(model.id)) continue;
      // 端点报告什么取代了上市模型的默认；插件的标题保留。
      models.set(model.id, {
        id: model.id, name: models.get(model.id)?.name ?? model.name, api: provider.api,
        reasoning: model.reasoning, input: model.supportsImages ? ["text", "image"] : ["text"],
        cost: ZERO_COST, contextWindow: model.contextWindow, maxTokens: model.maxTokens,
        ...thinkingLevels(automaticThinkingLevelMap(model.reasoningCapabilities)),
        ...chatCompatibility(provider.api, knownCustomModel(model.id, provider.api, catalog), model.reportedAdaptiveThinking),
      });
    }
    const list = [...models.values()];
    // 使用键或包获取的列表，替换后将保留到缓存之外。
    if (!context.signal.aborted && this.#registered.get(id) === signature) this.#discovered.set(id, list);
    return list;
  }
}

function chatModel(id: string, name: string, api: string, catalog: CustomModelCatalog): ProviderModelConfig {
  const known = knownCustomModel(id, api, catalog);
  return {
    id, name, api: api as ProviderConfig["api"],
    reasoning: known?.reasoning ?? false,
    input: known?.input.includes("image") ? ["text", "image"] : ["text"],
    cost: ZERO_COST,
    contextWindow: known?.contextWindow ?? 128_000,
    maxTokens: Math.min(known?.contextWindow ?? 128_000, known?.maxTokens ?? 16_384),
    ...thinkingLevels(customThinkingLevelMap(known, api)),
    ...chatCompatibility(api, known),
  };
}

/** Chat 补全端点可以支持推理，而不接受 OpenAI 的开发者角色。 */
function chatCompatibility(api: string, known: ReturnType<typeof knownCustomModel>, reported?: boolean): Pick<ProviderChatModel, "compat"> {
  if (api === "openai-completions") return { compat: { supportsDeveloperRole: false } };
  const compat = anthropicThinkingCompat(api, known, reported);
  return compat ? { compat } : {};
}

/** 保留推理水平为已知模型允许，所以没有拒绝的公式被提供。 */
function thinkingLevels(map: unknown): { thinkingLevelMap?: ProviderChatModel["thinkingLevelMap"] } {
  return map && typeof map === "object" ? { thinkingLevelMap: map as ProviderChatModel["thinkingLevelMap"] } : {};
}

/**
 * 模式运行时读取一个键，以 `!` 作为 shell 命令， `$NAME` 作为环境变量。输入的键既不是。
 */
export function literalConfigValue(value: string): string {
  return value.replace(/\$/g, "$$$$").replace(/!/g, "$$!");
}
