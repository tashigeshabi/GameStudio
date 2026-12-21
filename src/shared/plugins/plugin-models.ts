// 一个插件使用 OhMyGame ( `capabilities.models`， API 2.35.0)中设定的人的语言模型：一个请求，一个答案，没有保留。
// 页面使用 `host.models` 询问，本地代码使用 `context.models`；两者都到达 `src/daemon/modules/plugin/plugin-models.ts`，以 `readPluginModelRequest` 检查请求，不论它来自何处。

/** 一个插件可能要问的模型，正如 `models.list` 描述的那样。 */
export interface PluginModelInfo {
  provider: string;
  id: string;
  name: string;
  /** 是否读取图像和文本。 */
  images: boolean;
  /** 请求没有 `model` 的用法：项目默认，或应用软件。 */
  default?: true;
}

/** 请求中的图像：基数64数据及其介质类型。 */
export interface PluginModelImage {
  data: string;
  type: string;
}

export interface PluginModelMessage {
  role: "user" | "assistant";
  text: string;
  /** 仅用于用户消息，也仅用于读取图像的模型。 */
  images?: PluginModelImage[];
}

export interface PluginModelRequest {
  /** 模型在消息发出之前被告知的工作。 */
  system?: string;
  messages: PluginModelMessage[];
  /** 问 JSON，将答案读为 JSON，如果不是，则失败。 */
  json?: boolean;
  /** 模型写得最多；被忽略时写2，048，一个编码智能体的模型会自己设定。 */
  maxTokens?: number;
  /** `models.list` 中的一个；被忽略时的默认模型。 */
  model?: { provider: string; id: string };
}

export interface PluginModelResult {
  text: string;
  /** 答案为 JSON，与 `json`。 */
  json?: unknown;
  model: { provider: string; id: string };
  /** 手写和读，这算在某人使用提供者的身上；当编码智能体不说时，0。 */
  usage: { input: number; output: number };
  /** `length` 当答案停止在 `maxTokens` 时。 */
  stopReason: "stop" | "length";
}

export const PLUGIN_MODEL_LIMITS = {
  systemChars: 20_000,
  messages: 40,
  /** 请求的文本都包含在内。 */
  textChars: 200_000,
  images: 8,
  /** 每个图像，作为基座64。 */
  imageChars: 7_000_000,
  maxTokens: 8_192,
  defaultMaxTokens: 2_048,
  /** 一个插件的多少请求一次运行，一次运行一次。 */
  concurrent: 3,
  perMinute: 30,
  timeoutMs: 120_000,
} as const;

/** 其前最一影像可能是基底64，基底64能使其生长三分之一。 */
export const PLUGIN_MODEL_IMAGE_MAX_BYTES = Math.floor(PLUGIN_MODEL_LIMITS.imageChars / 4) * 3;

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const NAME = /^[A-Za-z0-9._:/@+-]{1,200}$/;

/** 检查插件的请求，返回它或拒绝的原因。 */
export function readPluginModelRequest(value: unknown): { ok: true; request: PluginModelRequest } | { ok: false; error: string } {
  const fail = (error: string) => ({ ok: false as const, error });
  if (!value || typeof value !== "object" || Array.isArray(value)) return fail("A model request is an object");
  const { system, messages, json, maxTokens, model } = value as Record<string, unknown>;
  const limits = PLUGIN_MODEL_LIMITS;
  if (system !== undefined && (typeof system !== "string" || system.length > limits.systemChars))
    return fail(`system is text of at most ${limits.systemChars.toLocaleString("en")} characters`);
  if (!Array.isArray(messages) || !messages.length || messages.length > limits.messages)
    return fail(`messages is a list of 1 to ${limits.messages} messages`);
  let chars = typeof system === "string" ? system.length : 0;
  let images = 0;
  const read: PluginModelMessage[] = [];
  for (const [index, item] of messages.entries()) {
    const message = item as Record<string, unknown> | null;
    if (!message || typeof message !== "object") return fail(`messages[${index}] is an object`);
    if (message.role !== "user" && message.role !== "assistant") return fail(`messages[${index}].role is user or assistant`);
    if (typeof message.text !== "string") return fail(`messages[${index}].text is text`);
    chars += message.text.length;
    const entry: PluginModelMessage = { role: message.role, text: message.text };
    if (message.images !== undefined) {
      if (message.role !== "user") return fail(`messages[${index}] is the assistant's, which has no images`);
      if (!Array.isArray(message.images)) return fail(`messages[${index}].images is a list`);
      entry.images = [];
      for (const image of message.images as unknown[]) {
        const { data, type } = (image ?? {}) as Record<string, unknown>;
        if (typeof type !== "string" || !IMAGE_TYPES.has(type)) return fail("an image's type is image/png, image/jpeg, image/webp or image/gif");
        if (typeof data !== "string" || !data.length || data.length > limits.imageChars || !/^[A-Za-z0-9+/]+={0,2}$/.test(data))
          return fail(`an image's data is base64 of at most ${limits.imageChars.toLocaleString("en")} characters`);
        entry.images.push({ data, type });
        images++;
      }
    }
    if (!entry.text.trim() && !entry.images?.length) return fail(`messages[${index}] has no text or images`);
    read.push(entry);
  }
  if (chars > limits.textChars) return fail(`a request's text is at most ${limits.textChars.toLocaleString("en")} characters`);
  if (images > limits.images) return fail(`a request has at most ${limits.images} images`);
  if (read.at(-1)!.role !== "user") return fail("the last message is the user's");
  if (json !== undefined && typeof json !== "boolean") return fail("json is true or false");
  if (maxTokens !== undefined && (!Number.isInteger(maxTokens) || (maxTokens as number) < 1 || (maxTokens as number) > limits.maxTokens))
    return fail(`maxTokens is a whole number from 1 to ${limits.maxTokens.toLocaleString("en")}`);
  let chosen: PluginModelRequest["model"];
  if (model !== undefined) {
    const { provider, id } = (model ?? {}) as Record<string, unknown>;
    if (typeof provider !== "string" || !NAME.test(provider) || typeof id !== "string" || !NAME.test(id))
      return fail("model is { provider, id }, one of models.list");
    chosen = { provider, id };
  }
  return {
    ok: true,
    request: {
      ...(typeof system === "string" && system ? { system } : {}),
      messages: read,
      ...(json ? { json: true } : {}),
      ...(maxTokens !== undefined ? { maxTokens: maxTokens as number } : {}),
      ...(chosen ? { model: chosen } : {}),
    },
  };
}
