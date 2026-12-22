import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { RuntimeModel } from "@/daemon/modules/agent/agent.js";
import { clampReasoningLevel, supportedReasoningLevels } from "@/shared/agent/reasoning.js";
import { PLUGIN_MODEL_LIMITS, type PluginModelInfo, type PluginModelRequest, type PluginModelResult } from "@/shared/plugins/plugin-models.js";
import { modelOptions, piMessage, type TextModel, type TextModels } from "@/daemon/modules/model/text-models.js";
import type { AgentRunRequest, AgentRunResult } from "@/daemon/agent-runtimes/service.js";
import type { AgentModel } from "@/shared/contracts/contracts.js";
import { PluginLimits } from "./plugin-limits.js";

// 插件从一个页面或本地代码： Pi 's 和编码智能体来询问人物的模型（`capabilities.models`），并且将答案密封。每个请求都运行在人物的提供者上，并算数到它们的使用，所以一个插件一次得到几个，每个插件都用它所用的内容写在日志中。

/** 房间一个无法停止思考的模型得到了除了插件要求的。 */
const THINKING_TOKENS = 4_096;

export class PluginModelError extends Error {
  constructor(message: string, readonly statusCode: 400 | 409 | 429 | 502 | 504) {
    super(message);
  }
}

export interface PluginModelsOptions {
  models: TextModels;
  /** 在插件日志中写入一行。 */
  log(plugin: string, text: string): void;
  now?(): number;
}

export class PluginModels {
  readonly #limits: PluginLimits;

  constructor(private readonly options: PluginModelsOptions) {
    this.#limits = new PluginLimits({ concurrent: PLUGIN_MODEL_LIMITS.concurrent, perMinute: PLUGIN_MODEL_LIMITS.perMinute, ...(options.now ? { now: options.now } : {}) });
  }

  async list(workspacePath?: string): Promise<PluginModelInfo[]> {
    const models = await this.options.models.list();
    const chosen = this.options.models.default(models, workspacePath);
    return models.map((model) => ({
      provider: model.ref.provider,
      id: model.ref.id,
      name: model.name,
      images: model.images,
      ...(model === chosen ? { default: true as const } : {}),
    }));
  }

  async complete(plugin: string, workspacePath: string | undefined, request: PluginModelRequest, signal?: AbortSignal): Promise<PluginModelResult> {
    const model = await this.choose(workspacePath, request.model);
    if (request.messages.some((message) => message.images?.length) && !model.images)
      throw new PluginModelError(`${model.name} doesn't read images. Pick a model from models.list whose images is true.`, 400);
    const system = [request.system, request.json ? "Answer with JSON only, without code fences or commentary." : undefined].filter(Boolean).join("\n\n");
    const response = await this.#counted(plugin, model.ref, signal, (stop) => this.options.models.answer(model, {
      system,
      messages: request.messages.map((message) => ({ role: message.role, text: message.text, ...(message.role === "user" && message.images?.length ? { images: message.images.map((image) => ({ data: image.data, mimeType: image.type })) } : {}) })),
      // 编码智能体设定了自己的极限； maxTokens 适用于 Pi 的型号。
      maxTokens: request.maxTokens ?? PLUGIN_MODEL_LIMITS.defaultMaxTokens,
      thinkingTokens: THINKING_TOKENS,
      signal: stop,
    }).then((answer) => {
      if (answer.stopReason === "aborted") throw new Error("aborted");
      return answer;
    }), (answer) => answer);
    if (response.stopReason !== "stop" && response.stopReason !== "length")
      throw new PluginModelError(response.errorMessage || "The model couldn't answer. Try again or pick another model.", 502);
    const result: PluginModelResult = { text: response.text, model: model.ref, usage: response.usage, stopReason: response.stopReason };
    if (!request.json) return result;
    try {
      return { ...result, json: JSON.parse(response.text.replace(/^```(?:json)?\s*\n([\s\S]*?)\n?```$/i, "$1")) };
    } catch {
      throw new PluginModelError(response.stopReason === "length" ? "The answer stopped at maxTokens before its JSON was complete" : "The model's answer isn't JSON", 502);
    }
  }

  /** 模型是请求名称，或者默认名称；当不是被设定的人时，拒绝。 */
  async choose(workspacePath: string | undefined, wanted?: { provider: string; id: string }): Promise<TextModel> {
    const model = await this.options.models.choose(wanted, workspacePath);
    if (!model) throw new PluginModelError(wanted ? "That model isn't one the person set up. Pick one from models.list." : "No language model is set up. Ask the person to connect a provider in Settings → Providers, or turn on a coding agent in Settings → Agents.", 409);
    return model;
  }

  /** Pi 的模型运行时间，用于面板助手自己的循环。 */
  runtime(): Promise<ModelRuntime> {
    return this.options.models.runtime();
  }

  /**
   * 一个加密的插件编码智能体模型的轮次，带有其工具：它作为一个请求数到插件的极限，并写在日志中。一个超时或停止失败；一个工具停止（`stop`） 返回中止。
   */
  act(plugin: string, model: AgentModel, request: Omit<AgentRunRequest, "runtime" | "model" | "reasoningLevel" | "signal">, timeoutMs: number, signal?: AbortSignal, stop?: AbortSignal): Promise<AgentRunResult> {
    return this.#counted(plugin, model, signal, (stopped) => this.options.models.act(model, { ...request, signal: stop ? AbortSignal.any([stopped, stop]) : stopped }),
      (result) => ({ stopReason: result.stopReason === "aborted" ? "aborted" : "stop", usage: { input: result.usage?.input ?? 0, output: result.usage?.output ?? 0 } }), timeoutMs);
  }

  /**
   * 向一个供应商请求一个插件，该插件数到其极限并写在它的日志中。答覆停止的原因有：呼叫者读取（`stop` 、 `length` 或 `toolUse` 或 `error`）；该请求超时或被停止失败。
   */
  async ask(plugin: string, runtime: ModelRuntime, model: RuntimeModel, context: Parameters<ModelRuntime["completeSimple"]>[1], maxTokens: number | undefined, signal?: AbortSignal): Promise<Awaited<ReturnType<ModelRuntime["completeSimple"]>>> {
    const reasoning = clampReasoningLevel("off", supportedReasoningLevels(model));
    return this.#counted(plugin, model, signal, async (stop) => {
      const response = await runtime.completeSimple(model, context, {
        // 一个总是认为有空间的模型，所以它的答案不是一无所有。
        maxTokens: Math.min(model.maxTokens, (maxTokens ?? PLUGIN_MODEL_LIMITS.defaultMaxTokens) + (reasoning === "off" ? 0 : THINKING_TOKENS)),
        maxRetries: 0,
        signal: stop,
        ...modelOptions(model, reasoning),
      });
      if (response.stopReason === "aborted") throw new Error("aborted");
      return response;
    }, (response) => ({ stopReason: response.stopReason, usage: { input: response.usage?.input ?? 0, output: response.usage?.output ?? 0 } }));
  }

  /**
   * 运行一个插件请求：它数到插件的极限，并写入其日志。一个超时或被停止失败。
   */
  async #counted<T>(plugin: string, model: { provider: string; id: string }, signal: AbortSignal | undefined, work: (stop: AbortSignal) => Promise<T>, summary: (result: T) => { stopReason: string; usage: { input: number; output: number } }, timeoutMs: number = PLUGIN_MODEL_LIMITS.timeoutMs): Promise<T> {
    // 只有达到提供者的要求才算达到极限。
    const release = this.#take(plugin);
    try {
      const timeout = AbortSignal.timeout(timeoutMs);
      const stop = signal ? AbortSignal.any([signal, timeout]) : timeout;
      let result: T;
      try {
        result = await work(stop);
      } catch (cause) {
        // 提供商会抛出而不是用停止的理由回答，比如说中止。
        this.options.log(plugin, `Asked ${model.provider}/${model.id}: failed`);
        if (timeout.aborted) throw new PluginModelError(`The model didn't answer in ${timeoutMs / 1000} seconds`, 504);
        if (signal?.aborted) throw new PluginModelError("Cancelled", 409);
        throw new PluginModelError(cause instanceof Error && cause.message ? cause.message : "The model couldn't answer. Try again or pick another model.", 502);
      }
      const { stopReason, usage } = summary(result);
      this.options.log(plugin, `Asked ${model.provider}/${model.id}: ${usage.input} tokens in, ${usage.output} out${stopReason === "stop" || stopReason === "length" ? "" : ` (${stopReason})`}`);
      if (timeout.aborted) throw new PluginModelError(`The model didn't answer in ${timeoutMs / 1000} seconds`, 504);
      if (signal?.aborted) throw new PluginModelError("Cancelled", 409);
      return result;
    } finally {
      release();
    }
  }

  /** 模型运行时间所占用的插件信息。 */
  message(model: RuntimeModel, message: PluginModelRequest["messages"][number]): ReturnType<typeof piMessage> {
    return piMessage(model, { role: message.role, text: message.text, ...(message.role === "user" && message.images?.length ? { images: message.images.map((image) => ({ data: image.data, mimeType: image.type })) } : {}) });
  }

  /** 计算对插件限制的要求，或拒绝。 */
  #take(plugin: string): () => void {
    const taken = this.#limits.take(plugin);
    if (taken.ok) return () => taken.release();
    throw new PluginModelError(taken.reached === "concurrent"
      ? `A plugin asks at most ${PLUGIN_MODEL_LIMITS.concurrent} things of a model at once. Wait for one to finish.`
      : `A plugin asks a model at most ${PLUGIN_MODEL_LIMITS.perMinute} times a minute. Wait a moment.`, 429);
  }
}
