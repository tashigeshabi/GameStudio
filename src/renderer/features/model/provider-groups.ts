import type { ProviderSummary } from "@/shared/contracts/contracts.js";

/** 供应商在设置和首运行设置中排在其余位置前，按显示顺序排列。 */
const POPULAR_PROVIDER_IDS = [
  "openai",
  "anthropic",
  "openrouter",
  "google",
  "deepseek",
  "meshy",
  "tripo",
];

/** 内建供应商通过一个键， OpenRouter 先为许多公司的模型服务。 */
const GATEWAY_PROVIDER_IDS = ["openrouter", "vercel-ai-gateway", "cloudflare-ai-gateway", "opencode", "opencode-go"];

/** 网关：内置的，自定义的网关连接，或插件与 `gateway` 类的连接。 */
export const isGatewayProvider = (provider: Pick<ProviderSummary, "id" | "preset" | "plugin">): boolean =>
  GATEWAY_PROVIDER_IDS.includes(provider.id) || provider.preset === "gateway" || Boolean(provider.plugin?.gateway);

/** 网关按顺序排列：内置网关列于列表，其余的则随其来。 */
export function sortGateways<T extends Pick<ProviderSummary, "id">>(providers: readonly T[]): T[] {
  const rank = (provider: T) => {
    const index = GATEWAY_PROVIDER_IDS.indexOf(provider.id);
    return index < 0 ? GATEWAY_PROVIDER_IDS.length : index;
  };
  return [...providers].sort((first, second) => rank(first) - rank(second));
}

export interface ProviderGroups {
  /** 每条工作连接，包括免费云和本地服务。 */
  connected: ProviderSummary[];
  free: ProviderSummary[];
  popular: ProviderSummary[];
  local: ProviderSummary[];
  more: ProviderSummary[];
}

/** 将提供者分成两个组，两个组列表显示，保持每个组的秩序稳定。 */
export function groupProviders(
  providers: readonly ProviderSummary[],
  {
    isConnected,
    isFree,
    isLocal,
  }: {
    isConnected: (provider: ProviderSummary) => boolean;
    isFree: (provider: ProviderSummary) => boolean;
    isLocal: (provider: ProviderSummary) => boolean;
  },
): ProviderGroups {
  const connected = providers.filter(isConnected);
  const remaining = providers.filter((provider) => !isConnected(provider));
  const free = remaining.filter(isFree);
  const local = remaining.filter(
    (provider) => !isFree(provider) && isLocal(provider),
  );
  const rest = remaining.filter(
    (provider) => !isFree(provider) && !isLocal(provider),
  );
  const popular = rest
    .filter((provider) => POPULAR_PROVIDER_IDS.includes(provider.id))
    .sort(
      (first, second) =>
        POPULAR_PROVIDER_IDS.indexOf(first.id) -
        POPULAR_PROVIDER_IDS.indexOf(second.id),
    );
  const more = rest.filter((provider) => !popular.includes(provider));
  return { connected, free, popular, local, more };
}
