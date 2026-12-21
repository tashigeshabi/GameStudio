// 面板助手（`host.assistant`， API 2.35.0）：由应用在与插件自身工具的循环中运行的人型，其对话除了项目聊天之外，还保留每个项目的每一面板，页面绘制； `src/daemon/modules/plugin/plugin-assistant.ts` 运行。

import { readPluginModelRequest, type PluginModelImage } from "./plugin-models.js";

export interface PluginAssistantRequest {
  /** 那个人说的话。 */
  text: string;
  /** 图像与它，对于一个读取它们；它们没有保存在谈话中。 */
  images?: PluginModelImage[];
  /** 助理在谈话前被告知的关于他的工作。 */
  system?: string;
  /** `models.list` 中的一个；被忽略时的默认模型。 */
  model?: { provider: string; id: string };
  /** 每一步中最有模型写法；2，048在被忽略时写法。 */
  maxTokens?: number;
}

/** 助理使用的插件工具之一，以及它所回答的内容。 */
export interface PluginAssistantToolUse {
  id: string;
  name: string;
  input: unknown;
  result: string;
  error?: true;
}

/** 对话如页面所画：人物信息，以及助手的每个步骤。 */
export type PluginAssistantEntry =
  | { role: "user"; text: string; /** 有多少图像随身携带，这些图像没有保存。 */ images?: number; at: string }
  | { role: "assistant"; text: string; tools?: PluginAssistantToolUse[]; at: string };

/** 如何是跑步，如页所闻。 */
export type PluginAssistantEvent =
  /** 助手的文字在一步，在它使用的工具之前。 */
  | { type: "text"; text: string }
  /** 它使用插件的一个工具。 */
  | { type: "tool"; id: string; name: string; input: unknown }
  | { type: "tool.result"; id: string; name: string; result: string; error?: true };

export interface PluginAssistantResult {
  /** 助手最后的短信说吧。 */
  text: string;
  model: { provider: string; id: string };
  /** 托肯斯在它的台阶上读写。 */
  usage: { input: number; output: number };
  steps: number;
  /** 为何在完成前停止： `steps` 在跑步后最需要的步数， `length` at `maxTokens`。 */
  stopped?: "steps" | "length";
}

export const PLUGIN_ASSISTANT_LIMITS = {
  /** 一次向模型请求；每次都算上插件的模型限制。 */
  steps: 8,
  /** 谈话内容是最新内容和他们的文字。 */
  entries: 80,
  chars: 300_000,
  /** 一个工具的答案，当模型读它，对话保持它。 */
  resultChars: 20_000,
  /** 编码员跑步，每一步一转。 */
  agentTurnMs: 300_000,
} as const;

/** 检查插件中的运行请求，返回它或拒绝它的原因。 */
export function readPluginAssistantRequest(value: unknown): { ok: true; request: PluginAssistantRequest } | { ok: false; error: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false, error: "An assistant request is an object" };
  const { text, images, system, model, maxTokens, ...rest } = value as Record<string, unknown>;
  const other = Object.keys(rest)[0];
  if (other) return { ok: false, error: `An assistant request has no ${other}` };
  if (typeof text !== "string") return { ok: false, error: "text is what the person said" };
  // 与对一个模型的要求相同，即一步。
  const read = readPluginModelRequest({ system, model, maxTokens, messages: [{ role: "user", text, ...(images !== undefined ? { images } : {}) }] });
  if (!read.ok) return read;
  const message = read.request.messages[0]!;
  return {
    ok: true,
    request: {
      text: message.text,
      ...(message.images?.length ? { images: message.images } : {}),
      ...(read.request.system ? { system: read.request.system } : {}),
      ...(read.request.model ? { model: read.request.model } : {}),
      ...(read.request.maxTokens ? { maxTokens: read.request.maxTokens } : {}),
    },
  };
}
