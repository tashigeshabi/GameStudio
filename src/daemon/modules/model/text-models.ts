import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { RuntimeModel } from "@/daemon/modules/agent/agent.js";
import type { AgentRunRequest, AgentRunResult } from "@/daemon/agent-runtimes/service.js";
import { isAgentRuntimeId, nativeEffort, type AgentRuntimeId } from "@/shared/agent/agent-runtimes.js";
import { findAgentModel } from "@/shared/agent/agent-models.js";
import type { AgentModel, AgentModelRef, AgentReasoningLevel, ThreadItemErrorCode } from "@/shared/contracts/contracts.js";
import { assistantMessageError, fixableModelError, thrownAgentError } from "@/daemon/modules/agent/agent-errors.js";
import { clampReasoningLevel, supportedReasoningLevels } from "@/shared/agent/reasoning.js";
import { normalizeAssistantText } from "@/daemon/modules/agent/assistant-thinking.js";
import { isOpenRouterModel, withOpenRouterAttribution } from "@/daemon/providers/openrouter-attribution.js";

// 语言模型 OhMyGame 的外在对话的特征回答是：画布文本，项目名称，游戏创意和插件的模型。A Pi 模型通过 Pi 解答；一个编码智能体的答案作为密封转折，没有它自己的工具（`AgentRuntimeService.run`）。

/** 一种能在谈话之外回答的模型。 */
export type TextModel = {
  ref: AgentModelRef;
  name: string;
  providerName: string;
  /** 是否读取图像。 */
  images: boolean;
} & ({ kind: "pi"; model: RuntimeModel } | { kind: "agent"; model: AgentModel });

export interface TextMessage {
  role: "user" | "assistant";
  text: string;
  /** 图像在文本之后，每个文本在文本有标签时会在其标签之后。 */
  images?: Array<{ data: string; mimeType: string; label?: string }>;
}

export interface TextAnswerRequest {
  system: string;
  messages: TextMessage[];
  /** 答案空间，一个编码智能体自己设定。 */
  maxTokens: number;
  /** 额外的房间一个 Pi 模型认为得到，所以它的答案不是被切成零星的。 */
  thinkingTokens?: number;
  /** Pi 的推理级别；"off"，或模型的最小值，当未设定时。 */
  reasoningLevel?: AgentReasoningLevel;
  /** 编码智能体器自身的努力；其默认的未设置时的努力。 */
  nativeReasoningLevel?: string;
  signal?: AbortSignal;
  /** 至今之答，每增其数。 */
  onText?(text: string): void;
}

export interface TextAnswer {
  text: string;
  /** `stop` 和 `length` 回答； `error` 在 `errorMessage` 中说为什么。 */
  stopReason: "stop" | "length" | "error" | "aborted";
  errorMessage?: string;
  /** 失败是那种，像聊天一样，当人可以修复的时候。 */
  errorCode?: ThreadItemErrorCode;
  usage: { input: number; output: number };
}

export interface TextModelsOptions {
  runtime(): Promise<ModelRuntime>;
  /** 人物打开，设置和展示的 Pi 型。 */
  piModels(runtime: ModelRuntime): Promise<RuntimeModel[]>;
  /** Pi 的默认应用模式。 */
  piDefault(): AgentModelRef | undefined;
  /** 如果有，项目设置在自己的设置中默认模式。 */
  projectDefault(workspacePath: string): AgentModelRef | undefined;
  agents: {
    /** 模型智能体及时列出；还有一个仍然在加载中缺失。 */
    models(): Promise<{ models: AgentModel[] }>;
    /** 一个智能体的模特儿等着他的目录像谈话一样。 */
    model(ref: AgentModelRef): Promise<AgentModel | undefined>;
    run(request: AgentRunRequest): Promise<AgentRunResult>;
    /** 如果有的话，这个人在编码智能体的模型中选择的默认模型。 */
    defaultModel(): { model: AgentModelRef; nativeReasoningLevel?: string } | undefined;
  };
}

/** 模特儿读图像的智能体们都用密封的轮次。 */
const IMAGE_AGENTS = new Set<AgentRuntimeId>(["claude-code-cli", "codex-cli"]);

export class TextModels {
  constructor(private readonly options: TextModelsOptions) {}

  /** Pi 的模型运行时间，用于运行一个 Pi 循环的呼叫者本身。 */
  runtime(): Promise<ModelRuntime> {
    return this.options.runtime();
  }

  /** Pi 的型号，然后是可以回答封装的编码智能体。 */
  async list(): Promise<TextModel[]> {
    const runtime = await this.options.runtime();
    const [pi, agents] = await Promise.all([
      this.options.piModels(runtime),
      this.options.agents.models().then((result) => result.models.filter((model) => model.standalone), () => []),
    ]);
    return [
      ...pi.map((model): TextModel => ({
        kind: "pi",
        model,
        ref: { provider: model.provider, id: model.id },
        name: model.name,
        providerName: runtime.getProvider(model.provider)?.name ?? model.provider,
        images: model.input.includes("image"),
      })),
      ...agents.map(agentTextModel),
    ];
  }

  /**
   * 默认模式，如对话选择：项目自有，然后是应用（一个编码智能体，当人选择一个，其他为 Pi 's），然后是第一个列出的。
   */
  default(models: readonly TextModel[], workspacePath?: string): TextModel | undefined {
    const appPi = this.options.piDefault();
    const own = workspacePath ? this.options.projectDefault(workspacePath) : undefined;
    const refs = models.map((model) => model.ref);
    const pick = (ref: AgentModelRef | undefined) => {
      const found = findAgentModel(refs, ref);
      return found && models[refs.indexOf(found)];
    };
    return pick(own) ?? pick(this.options.agents.defaultModel()?.model) ?? pick(appPi) ?? models[0];
  }

  /** 模型是请求名称，或者默认； undefined 当它不是其中之一时。 */
  async choose(wanted: AgentModelRef | undefined, workspacePath?: string): Promise<TextModel | undefined> {
    const models = await this.list();
    // 一个还在装货的探员等着呢等谈话结束。
    const awaited = wanted ?? this.options.agents.defaultModel()?.model;
    if (awaited && isAgentRuntimeId(awaited.provider) && !findAgentModel(models.map((model) => model.ref), awaited)) {
      const model = await this.options.agents.model(awaited).catch(() => undefined);
      if (model?.standalone) models.push(agentTextModel(model));
    }
    return wanted ? models.find((model) => sameRef(model.ref, wanted)) : this.default(models, workspacePath);
  }

  /**
   * 一个密封的编码智能体模式的轮次，工具，对于一个不回答而是采取行动的呼叫者，由聊天默认为之选择的努力。失败会丢出。
   */
  act(model: AgentModel, request: Omit<AgentRunRequest, "runtime" | "model" | "reasoningLevel">): Promise<AgentRunResult> {
    const defaults = this.options.agents.defaultModel();
    const effort = nativeEffort(model, undefined, defaults && sameRef(defaults.model, model) ? defaults.nativeReasoningLevel : undefined);
    return this.options.agents.run({ ...request, runtime: model.provider as AgentRuntimeId, model: model.id, ...(effort ? { reasoningLevel: effort } : {}) });
  }

  /** 只有一个答案，失败者会以 `error` 停止的理性回来，从未放弃过。 */
  async answer(model: TextModel, request: TextAnswerRequest): Promise<TextAnswer> {
    return model.kind === "pi" ? this.#pi(model.model, request) : this.#agent(model.model, request);
  }

  async #pi(model: RuntimeModel, request: TextAnswerRequest): Promise<TextAnswer> {
    const runtime = await this.options.runtime();
    const reasoning = clampReasoningLevel(request.reasoningLevel ?? "off", supportedReasoningLevels(model));
    const context = {
      systemPrompt: request.system,
      messages: request.messages.map((message) => piMessage(model, message)),
    } as Parameters<ModelRuntime["completeSimple"]>[1];
    const options = {
      maxTokens: Math.min(model.maxTokens, request.maxTokens + (reasoning === "off" ? 0 : request.thinkingTokens ?? 0)),
      maxRetries: 0,
      ...(request.signal ? { signal: request.signal } : {}),
      ...modelOptions(model, reasoning),
    };
    const blocks = new Map<number, string>();
    const partial = () => normalizeAssistantText([...blocks.entries()].sort(([a], [b]) => a - b).map(([, text]) => text).join("")).trim();
    try {
      let response: Awaited<ReturnType<ModelRuntime["completeSimple"]>> | undefined;
      if (request.onText) {
        for await (const event of runtime.streamSimple(model, context, options)) {
          // 当提供者的最终错误掉下内容时，保留流媒体文本。
          if (event.type === "text_delta") blocks.set(event.contentIndex, (blocks.get(event.contentIndex) ?? "") + event.delta);
          if (event.type === "text_end") blocks.set(event.contentIndex, event.content);
          if (event.type === "text_delta" || event.type === "text_end") request.onText(partial());
          if (event.type === "done") response = event.message;
          if (event.type === "error") response = event.error;
          if (response) break;
        }
        if (!response) return { text: partial(), stopReason: "error", errorMessage: "The model connection ended before the answer was complete. Try again.", usage: { input: 0, output: 0 } };
      } else response = await runtime.completeSimple(model, context, options);
      const text = responseText(response) || partial();
      const stopReason = response.stopReason === "stop" || response.stopReason === "length" || response.stopReason === "aborted" ? response.stopReason : "error";
      // 供养者自诊断说其旨。
      const errorCode = stopReason === "error" ? fixableModelError(assistantMessageError(response)) : undefined;
      return {
        text,
        stopReason,
        ...(response.errorMessage?.trim() ? { errorMessage: response.errorMessage.trim() } : {}),
        ...(errorCode ? { errorCode } : {}),
        usage: { input: response.usage?.input ?? 0, output: response.usage?.output ?? 0 },
      };
    } catch (cause) {
      return failure(partial(), request.signal, cause);
    }
  }

  async #agent(model: AgentModel, request: TextAnswerRequest): Promise<TextAnswer> {
    const defaults = this.options.agents.defaultModel();
    const effort = nativeEffort(model, request.nativeReasoningLevel, defaults && sameRef(defaults.model, model) ? defaults.nativeReasoningLevel : undefined);
    const images = agentImages(request.messages);
    let text = "";
    try {
      const result = await this.options.agents.run({
        runtime: model.provider as AgentRuntimeId,
        model: model.id,
        ...(effort ? { reasoningLevel: effort } : {}),
        instructions: request.system,
        prompt: agentPrompt(request.messages),
        ...(images.length ? { images: images.map((image) => ({ type: "image" as const, data: image.data, mimeType: image.mimeType })) } : {}),
        ...(request.signal ? { signal: request.signal } : {}),
        onText: (answer) => {
          text = answer;
          request.onText?.(normalizeAssistantText(answer).trim());
        },
      });
      return {
        text: normalizeAssistantText(result.text).trim(),
        stopReason: result.stopReason,
        usage: { input: result.usage?.input ?? 0, output: result.usage?.output ?? 0 },
      };
    } catch (cause) {
      return failure(normalizeAssistantText(text).trim(), request.signal, cause);
    }
  }
}

function failure(text: string, signal: AbortSignal | undefined, cause: unknown): TextAnswer {
  return signal?.aborted
    ? { text, stopReason: "aborted", usage: { input: 0, output: 0 } }
    : { text, stopReason: "error", errorMessage: cause instanceof Error && cause.message ? cause.message : String(cause), ...withCode(fixableModelError(thrownAgentError(cause))), usage: { input: 0, output: 0 } };
}

function withCode(errorCode: ThreadItemErrorCode | undefined): { errorCode?: ThreadItemErrorCode } {
  return errorCode ? { errorCode } : {};
}

/**
 * 谈话作为一个提示，对于一个接受一个单项消息的智能体：早先转身作为记录稿，然后是最后一条消息。
 */
function agentTextModel(model: AgentModel): TextModel {
  return {
    kind: "agent",
    model,
    ref: { provider: model.provider, id: model.id },
    name: model.name,
    providerName: model.providerName,
    images: IMAGE_AGENTS.has(model.provider as AgentRuntimeId),
  };
}

/** 每个用户信息的照片，按顺序排列，一个轮次就取。 */
function agentImages(messages: readonly TextMessage[]): NonNullable<TextMessage["images"]> {
  return messages.flatMap((message) => message.role === "user" ? message.images ?? [] : []);
}

/** 对话作为一个提示；每个消息都标出它带来的图像。 */
function agentPrompt(messages: readonly TextMessage[]): string {
  const last = messages.at(-1);
  if (!last) return "";
  let count = 0;
  const body = (message: TextMessage) => message.role === "user" && message.images?.length
    ? `${message.text}\n\nAttached images: ${message.images.map((image) => `image ${++count}${image.label ? ` (${image.label})` : ""}`).join("; ")}.`
    : message.text;
  if (messages.length === 1 && last.role === "user") return body(last);
  const transcript = messages.slice(0, last.role === "user" ? -1 : undefined)
    .map((message) => `${message.role === "user" ? "User" : "Assistant"}: ${body(message)}`)
    .join("\n\n");
  const text = body(last);
  return last.role === "user"
    ? `The conversation so far:\n\n${transcript}\n\nAnswer this message:\n\n${text}`
    : `The conversation so far:\n\n${transcript}\n\nContinue the assistant's last message.`;
}

type PiMessage = Parameters<ModelRuntime["completeSimple"]>[1]["messages"][number];

/** 模型运行时间需要它的信息。 */
export function piMessage(model: RuntimeModel, message: TextMessage): PiMessage {
  if (message.role === "assistant")
    return {
      role: "assistant",
      content: [{ type: "text", text: message.text }],
      api: model.api,
      provider: model.provider,
      model: model.id,
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: "stop",
      timestamp: Date.now(),
    } as PiMessage;
  const content = message.images?.length
    ? [...(message.text ? [{ type: "text" as const, text: message.text }] : []), ...message.images.flatMap((image) => [
        ...(image.label ? [{ type: "text" as const, text: image.label }] : []),
        { type: "image" as const, data: image.data, mimeType: image.mimeType },
      ])]
    : message.text;
  return { role: "user", content, timestamp: Date.now() } as PiMessage;
}

export function responseText(response: Awaited<ReturnType<ModelRuntime["completeSimple"]>>): string {
  return normalizeAssistantText(response.content.filter((content) => content.type === "text").map((content) => content.text).join("")).trim();
}

export function modelOptions(model: RuntimeModel, reasoningLevel?: AgentReasoningLevel) {
  return {
    ...(reasoningLevel && reasoningLevel !== "off" ? { reasoning: reasoningLevel } : {}),
    ...(isOpenRouterModel(model) ? { transformHeaders: (headers: Record<string, string | null>) => withOpenRouterAttribution(stringHeaders(headers)) } : {}),
  };
}

function stringHeaders(headers: Record<string, string | null>): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
}

function sameRef(a: AgentModelRef, b: AgentModelRef): boolean {
  return a.provider === b.provider && a.id === b.id;
}
