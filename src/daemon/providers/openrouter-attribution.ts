import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";

// OpenRouter 应用归属： https://openrouter.ai/docs/app-attribution 裁判员是该应用在 OpenRouter 排名中的永久身份；不改变。
export const OPENROUTER_ATTRIBUTION_HEADERS: Readonly<Record<string, string>> = {
  "HTTP-Referer": "https://ohmygame.ai/",
  "X-OpenRouter-Title": "OhMyGame",
  "X-OpenRouter-Categories": "game,native-app-builder",
};

// Pi 将 OpenRouter 流量自定义，除非另有说明。
const PI_DEFAULT_ATTRIBUTION: Readonly<Record<string, string>> = {
  "http-referer": "https://pi.dev",
  "x-openrouter-title": "pi",
  "x-openrouter-categories": "cli-agent",
};

const OPENROUTER_HOST = "openrouter.ai";

export function isOpenRouterModel(model: { provider?: string; baseUrl?: string } | undefined): boolean {
  if (!model) return false;
  if (model.provider === "openrouter") return true;
  try {
    return new URL(model.baseUrl ?? "").hostname === OPENROUTER_HOST;
  } catch {
    return false;
  }
}

/** 添加 OhMyGame 属性；用户配置的头条保持优先级。 */
export function withOpenRouterAttribution(headers: Record<string, string>): Record<string, string> {
  const result = { ...headers };
  applyAttribution(result);
  return result;
}

/** Pi 扩展将智能体-会话 OpenRouter 流量属性到 OhMyGame。 */
export const openRouterAttributionExtension: ExtensionFactory = (pi) => {
  pi.on("before_provider_headers", (event, ctx) => {
    if (isOpenRouterModel(ctx.model)) applyAttribution(event.headers);
  });
};

function applyAttribution(headers: Record<string, string | null>): void {
  for (const [name, value] of Object.entries(OPENROUTER_ATTRIBUTION_HEADERS)) {
    const key = name.toLowerCase();
    const existing = Object.keys(headers).filter((candidate) => candidate.toLowerCase() === key);
    const userConfigured = existing.some((candidate) => {
      const current = headers[candidate];
      return typeof current === "string" && current !== PI_DEFAULT_ATTRIBUTION[key];
    });
    if (userConfigured) continue;
    for (const candidate of existing) delete headers[candidate];
    headers[name] = value;
  }
}
