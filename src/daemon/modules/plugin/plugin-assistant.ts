import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { RuntimeModel } from "@/daemon/modules/agent/agent.js";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { AgentRunResult } from "@/daemon/agent-runtimes/service.js";
import type { AgentModel } from "@/shared/contracts/contracts.js";
import { PluginModelError, type PluginModels } from "./plugin-models.js";
import { responseText } from "@/daemon/modules/model/text-models.js";
import {
  PLUGIN_ASSISTANT_LIMITS,
  type PluginAssistantEntry,
  type PluginAssistantEvent,
  type PluginAssistantRequest,
  type PluginAssistantResult,
  type PluginAssistantToolUse,
} from "@/shared/plugins/plugin-assistant.js";

// 面板助手（`host.assistant.run`）：该应用用插件自己的工具运行人物模型，并且除了项目聊天之外，保持每个项目每个面板的对话。
// Pi 型号运行于环形，每一步请求在插件的模型限制下对模型进行；一个编码智能体的模型运行一个密封轮次，每个工具调用一个步骤，并在面板的下一次运行中继续自己的会话。

type Context = Parameters<ModelRuntime["completeSimple"]>[1];
type Message = Context["messages"][number];

/** 保存的谈话：后版本可以分辨的。2 添加了智能体的 `session`。 */
const THREAD_VERSION = 2;
/** 有个工具用跑步器就停止了，因为模型又读了一遍。 */
const STOPPED_TOOL = "Stopped by the person before it finished.";
/** 一步一步一动，一动不动，就像模型再次读到它。 */
const NO_ANSWER = "(No answer.)";

/** 一个编码智能体自己为一个面板对话的会话，接下来它会继续运行。 */
interface AgentSession {
  runtime: string;
  model: string;
  id: string;
  /** 一系列它开始的指示和工具，持续地维持着。 */
  setup: string;
  /** 对话保存时有多少项，所以有一项从重新开始以来就改变了。 */
  entries: number;
}

interface Thread {
  entries: PluginAssistantEntry[];
  session?: AgentSession;
}

export class PluginAssistantError extends Error {
  constructor(message: string, readonly statusCode: 400 | 409 | 500) {
    super(message);
  }
}

/** 插件的一个工具作为助手可能使用：它用文本回答，或者丢弃它失败的原因。 */
export interface PluginAssistantTool {
  name: string;
  description: string;
  /** 它的输入是 JSON Schema。 */
  parameters: unknown;
  run(input: unknown, signal: AbortSignal): Promise<string>;
}

export interface PluginAssistantRun {
  projectId: string;
  workspacePath: string;
  /** `publisher/name`. */
  plugin: string;
  panel: string;
  request: PluginAssistantRequest;
  tools: PluginAssistantTool[];
  onEvent(event: PluginAssistantEvent): void;
  signal: AbortSignal;
}

export class PluginAssistant {
  /** 一次的谈话现在又增加了一次，每次都跑一次。 */
  readonly #running = new Set<string>();

  constructor(private readonly options: { directory: string; models: PluginModels }) {}

  /** 一组人的对话，最古老的第一。 */
  async history(projectId: string, plugin: string, panel: string): Promise<PluginAssistantEntry[]> {
    return (await this.#read(this.#file(projectId, plugin, panel))).entries;
  }

  /** 忘记了小组的谈话，因为当事人可能要求重新开始。 */
  async clear(projectId: string, plugin: string, panel: string): Promise<void> {
    const file = this.#file(projectId, plugin, panel);
    if (this.#running.has(file)) throw new PluginAssistantError("The assistant is still answering. Stop it first.", 409);
    await rm(file, { force: true });
  }

  async run(run: PluginAssistantRun): Promise<PluginAssistantResult> {
    const file = this.#file(run.projectId, run.plugin, run.panel);
    if (this.#running.has(file)) throw new PluginAssistantError("The assistant is still answering in this panel. Wait for it, or stop it.", 409);
    this.#running.add(file);
    try {
      return await this.#run(run, file);
    } finally {
      this.#running.delete(file);
    }
  }

  async #run(run: PluginAssistantRun, file: string): Promise<PluginAssistantResult> {
    const { request, signal } = run;
    // 先读，所以无法读到的谈话就永远没有被写完。
    const thread = await this.#read(file);
    const chosen = await this.options.models.choose(run.workspacePath, request.model);
    if (request.images?.length && !chosen.images)
      throw new PluginModelError(`${chosen.name} doesn't read images. Pick a model from models.list whose images is true.`, 400);
    if (chosen.kind === "agent") return this.#runAgent(run, file, thread, chosen.model);
    const kept = thread.entries;
    const model = chosen.model;
    const runtime = await this.options.models.runtime();
    const tools = new Map(run.tools.map((tool) => [tool.name, tool]));
    const context: Context = {
      ...(request.system ? { systemPrompt: request.system } : {}),
      messages: [
        ...this.#messages(model, kept),
        this.options.models.message(model, { role: "user", text: request.text, ...(request.images ? { images: request.images } : {}) }),
      ],
      ...(tools.size ? { tools: run.tools.map((tool) => ({ name: tool.name, description: tool.description, parameters: tool.parameters as never })) } : {}),
    };
    const at = () => new Date().toISOString();
    const added: PluginAssistantEntry[] = [{ role: "user", text: request.text, ...(request.images?.length ? { images: request.images.length } : {}), at: at() }];
    const usage = { input: 0, output: 0 };
    let text = "";
    let steps = 0;
    let stopped: PluginAssistantResult["stopped"];
    try {
      for (;;) {
        if (steps === PLUGIN_ASSISTANT_LIMITS.steps) {
          stopped = "steps";
          break;
        }
        steps++;
        // 每一步都像现在这样得到对话。
        const response = await this.options.models.ask(run.plugin, runtime, model, { ...context, messages: [...context.messages] }, request.maxTokens, signal);
        usage.input += response.usage?.input ?? 0;
        usage.output += response.usage?.output ?? 0;
        if (response.stopReason === "error")
          throw new PluginModelError(response.errorMessage?.trim() || "The model couldn't answer. Try again or pick another model.", 502);
        const said = responseText(response);
        if (said) {
          text = said;
          run.onEvent({ type: "text", text: said });
        }
        const calls = response.content.filter((part) => part.type === "toolCall");
        const step: Extract<PluginAssistantEntry, { role: "assistant" }> = { role: "assistant", text: said, at: at() };
        context.messages.push(response);
        if (response.stopReason !== "toolUse" || !calls.length) {
          added.push(step);
          if (response.stopReason === "length") stopped = "length";
          break;
        }
        step.tools = [];
        // 每一个答案都按步骤排列，所以停止运行会保留它的工具所做的。
        added.push(step);
        for (const call of calls) {
          // 停止在工具之间，它会像停止的模型请求那样失败。
          if (signal.aborted) throw new PluginModelError("Cancelled", 409);
          run.onEvent({ type: "tool", id: call.id, name: call.name, input: call.arguments });
          const used: PluginAssistantToolUse = { id: call.id, name: call.name, input: call.arguments, result: "" };
          const tool = tools.get(call.name);
          try {
            if (!tool) throw new Error(`There is no tool named ${call.name}. The tools: ${[...tools.keys()].join(", ") || "none"}`);
            used.result = cut(await tool.run(call.arguments, signal));
          } catch (cause) {
            if (signal.aborted) {
              // 随其呼号，故对话读再对每通呼号，并附答。
              step.tools.push({ ...used, result: STOPPED_TOOL, error: true });
              throw new PluginModelError("Cancelled", 409);
            }
            used.result = cut(cause instanceof Error ? cause.message : String(cause));
            used.error = true;
          }
          step.tools.push(used);
          run.onEvent({ type: "tool.result", id: used.id, name: used.name, result: used.result, ...(used.error ? { error: true as const } : {}) });
          context.messages.push({
            role: "toolResult", toolCallId: call.id, toolName: call.name,
            content: [{ type: "text", text: used.result }], isError: Boolean(used.error), timestamp: Date.now(),
          } as Message);
        }
      }
    } finally {
      // 一次至少一次的回答保持了它所做的，即使它停止之后。
      if (added.length > 1) await this.#write(file, run.plugin, run.panel, [...kept, ...added]);
    }
    return { text, model: { provider: model.provider, id: model.id }, usage, steps, ...(stopped ? { stopped } : {}) };
  }

  /**
   * 在编码智能体的模型上运行：一个用插件工具密封的轮次，在可以时继续智能体从面板上最后一次运行的会话，或者开始一个告诉迄今为止的对话。每个工具呼叫都是一步；通过最后一步的呼叫停止轮次。
   */
  async #runAgent(run: PluginAssistantRun, file: string, thread: Thread, model: AgentModel): Promise<PluginAssistantResult> {
    const { request, signal } = run;
    const kept = thread.entries;
    const system = request.system ?? "";
    // 一个智能体保持一个会话工具原样，所以一个工具被改变的插件开始一个新的。
    const setup = createHash("sha256").update(JSON.stringify([system, run.tools.map((tool) => [tool.name, tool.description, tool.parameters])])).digest("hex");
    const previous = thread.session;
    const resumable = previous && previous.runtime === model.provider && previous.model === model.id && previous.setup === setup && previous.entries === kept.length ? previous.id : undefined;
    const at = () => new Date().toISOString();
    const added: PluginAssistantEntry[] = [{ role: "user", text: request.text, ...(request.images?.length ? { images: request.images.length } : {}), at: at() }];
    type Step = Extract<PluginAssistantEntry, { role: "assistant" }> & { tools: PluginAssistantToolUse[] };
    const steps: Step[] = [];
    let step: Step = { role: "assistant", text: "", tools: [], at: at() };
    const limit = new AbortController();
    let calls = 0;
    /** 工具仍在运行，轮次可以提前结束；一旦他们解决，他们的电话就被保留下来。 */
    const running = new Set<Promise<unknown>>();
    /** 智能体最新文本块，和最后一页听到。 */
    let text = "";
    let told = "";
    let session: AgentSession | undefined;
    // 每个文本块是一步的文本，一旦完成就被告知：在工具呼叫之前或结尾。
    const tell = () => {
      if (!text || text === told) return;
      told = text;
      run.onEvent({ type: "text", text });
      if (step.tools.length) {
        steps.push(step);
        step = { role: "assistant", text: "", tools: [], at: at() };
      }
      step.text = text;
    };
    const tools = run.tools.map((tool): ToolDefinition => ({
      name: tool.name,
      label: tool.name,
      description: tool.description,
      parameters: tool.parameters as never,
      execute: async (id: string, input: unknown, stop: AbortSignal) => {
        if (limit.signal.aborted) throw new Error(PAST_STEPS);
        tell();
        run.onEvent({ type: "tool", id, name: tool.name, input });
        const used: PluginAssistantToolUse = { id, name: tool.name, input, result: "" };
        const using = (async () => {
          try {
            used.result = cut(await tool.run(input, stop));
          } catch (cause) {
            used.result = cut(stop.aborted ? STOPPED_TOOL : cause instanceof Error ? cause.message : String(cause));
            used.error = true;
          }
          step.tools.push(used);
          run.onEvent({ type: "tool.result", id, name: tool.name, result: used.result, ...(used.error ? { error: true as const } : {}) });
        })();
        running.add(using);
        await using;
        running.delete(using);
        if (used.error) throw new Error(used.result);
        return { content: [{ type: "text" as const, text: used.result }], details: {} };
      },
    }));
    const turn = (resume: string | undefined) => this.options.models.act(run.plugin, model, {
      instructions: system,
      prompt: resume ? request.text : agentPrompt(kept, request.text),
      ...(request.images?.length ? { images: request.images.map((image) => ({ type: "image" as const, data: image.data, mimeType: image.type })) } : {}),
      ...(tools.length ? { tools } : {}),
      ...(resume ? { resume } : {}),
      keepSession: true,
      // 每次呼吁都是一步，一个也拒绝其论点；最后一次呼吁的过去停止了轮次。
      onToolCall: () => {
        if (++calls > PLUGIN_ASSISTANT_LIMITS.steps) limit.abort();
      },
      onText: (said) => {
        text = said;
      },
    }, PLUGIN_ASSISTANT_LIMITS.agentTurnMs, signal, limit.signal);
    let result: AgentRunResult | undefined;
    try {
      try {
        result = await turn(resumable);
      } catch (cause) {
        // 如果里面还没有任何事情发生经纪人不能再继续开会了。
        if (!resumable || signal.aborted || limit.signal.aborted || calls || text) throw cause;
        result = await turn(undefined);
      }
      if (result.nativeSession) session = { runtime: model.provider, model: model.id, id: result.nativeSession, setup, entries: 0 };
    } catch (cause) {
      if (!limit.signal.aborted || signal.aborted) throw cause;
    } finally {
      // 一个停止的轮次可以在它的工具完成之前结束；工具的呼叫一旦解决就被保留。
      await Promise.all(running);
      if (result?.text) text = result.text;
      tell();
      if (step.text || step.tools.length) steps.push(step);
      for (const done of steps) added.push(done.tools.length ? done : { role: "assistant", text: done.text, at: done.at });
      // 一次至少一次的回答保持了它所做的，即使它停止之后。
      if (added.length > 1) await this.#write(file, run.plugin, run.panel, [...kept, ...added], session);
    }
    const stopped = limit.signal.aborted;
    return {
      text: told,
      model: { provider: model.provider, id: model.id },
      usage: { input: result?.usage?.input ?? 0, output: result?.usage?.output ?? 0 },
      steps: Math.min(calls, PLUGIN_ASSISTANT_LIMITS.steps) + (stopped ? 0 : 1),
      ...(stopped ? { stopped: "steps" as const } : {}),
    };
  }

  /** 模特儿读到时经常聊天图像没有保存所以听说有。 */
  #messages(model: RuntimeModel, entries: PluginAssistantEntry[]): Message[] {
    const messages: Message[] = [];
    for (const entry of entries) {
      if (entry.role === "user") {
        const images = entry.images ? `[${entry.images} image${entry.images === 1 ? "" : "s"} sent here, not kept]` : "";
        messages.push(this.options.models.message(model, { role: "user", text: [entry.text, images].filter(Boolean).join("\n\n") }));
        continue;
      }
      const tools = entry.tools ?? [];
      // 说到什么也没有回应它的信息，。
      if (!entry.text && !tools.length) {
        messages.push(this.options.models.message(model, { role: "assistant", text: NO_ANSWER }));
        continue;
      }
      messages.push({
        role: "assistant",
        content: [
          ...(entry.text ? [{ type: "text" as const, text: entry.text }] : []),
          ...tools.map((tool) => ({ type: "toolCall" as const, id: tool.id, name: tool.name, arguments: (tool.input ?? {}) as never })),
        ],
        api: model.api,
        provider: model.provider,
        model: model.id,
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: tools.length ? "toolUse" : "stop",
        timestamp: Date.parse(entry.at) || Date.now(),
      } as Message);
      for (const tool of tools)
        messages.push({ role: "toolResult", toolCallId: tool.id, toolName: tool.name, content: [{ type: "text", text: tool.result }], isError: Boolean(tool.error), timestamp: Date.now() } as Message);
    }
    return messages;
  }

  #file(projectId: string, plugin: string, panel: string): string {
    const key = createHash("sha256").update(`${projectId}\0${plugin}\0${panel}`).digest("hex").slice(0, 32);
    return path.join(this.options.directory, key.slice(0, 2), `${key}.json`);
  }

  async #read(file: string): Promise<Thread> {
    let text: string;
    try {
      text = await readFile(file, "utf8");
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === "ENOENT") return { entries: [] };
      throw cause;
    }
    try {
      const value = JSON.parse(text) as { version?: unknown; entries?: unknown; session?: AgentSession };
      // compat：自β.5.12起，从β.7和2026-12-31中删除。版本1没有智能体会话；被写回为 2。
      if (value.version === 1 && Array.isArray(value.entries)) return { entries: value.entries as PluginAssistantEntry[] };
      if (value.version === THREAD_VERSION && Array.isArray(value.entries))
        return { entries: value.entries as PluginAssistantEntry[], ...(isSession(value.session) ? { session: value.session } : {}) };
    } catch {
      // 如下：不是这个版本读的。
    }
    throw new PluginAssistantError("This panel's conversation was kept by another version of OhMyGame and can't be read here. Clear it to start a new one.", 409);
  }

  /** 将最新对话保持在其范围内，从个人的一条信息开始。 */
  async #write(file: string, plugin: string, panel: string, entries: PluginAssistantEntry[], session?: AgentSession): Promise<void> {
    let start = Math.max(0, entries.length - PLUGIN_ASSISTANT_LIMITS.entries);
    const size = (entry: PluginAssistantEntry) => entry.text.length + (entry.role === "assistant" ? (entry.tools ?? []).reduce((sum, tool) => sum + tool.result.length + JSON.stringify(tool.input ?? null).length, 0) : 0);
    let chars = entries.slice(start).reduce((sum, entry) => sum + size(entry), 0);
    while (start < entries.length - 1 && (chars > PLUGIN_ASSISTANT_LIMITS.chars || entries[start]!.role !== "user")) chars -= size(entries[start++]!);
    await mkdir(path.dirname(file), { recursive: true });
    const temporary = `${file}.${randomUUID()}.tmp`;
    const written = entries.slice(start);
    // 会话与写入的对白相符；找到它后进行运行，将重新开始。
    await writeFile(temporary, JSON.stringify({ version: THREAD_VERSION, plugin, panel, entries: written, ...(session ? { session: { ...session, entries: written.length } } : {}) }));
    await rename(temporary, file);
  }
}

function isSession(value: unknown): value is AgentSession {
  if (!value || typeof value !== "object") return false;
  const session = value as Record<string, unknown>;
  return ["runtime", "model", "id", "setup"].every((key) => typeof session[key] === "string") && typeof session.entries === "number";
}

const PAST_STEPS = "The assistant reached the most steps a run takes.";

/** 告诉新智能体会话的最近条目中有多少，以及每个条目中有多少。 */
const TOLD_ENTRIES = 20;
const TOLD_CHARS = 2_000;

/**
 * 开始一个面板对话的智能体被告知的：最新的条目，每个都剪短，使用的工具，然后是那个人现在说的话。
 */
function agentPrompt(entries: readonly PluginAssistantEntry[], text: string): string {
  if (!entries.length) return text;
  const short = (value: string) => value.length > TOLD_CHARS ? `${value.slice(0, TOLD_CHARS)}…` : value;
  const lines = entries.slice(-TOLD_ENTRIES).map((entry) => {
    if (entry.role === "user") return `User: ${short(entry.text)}${entry.images ? ` [${entry.images} image${entry.images === 1 ? "" : "s"}, not kept]` : ""}`;
    const tools = (entry.tools ?? []).map((tool) => `  - used ${tool.name}${tool.error ? " (failed)" : ""}: ${short(tool.result)}`);
    return [`Assistant: ${short(entry.text || NO_ANSWER)}`, ...tools].join("\n");
  });
  return `The conversation in this panel so far:\n\n${lines.join("\n\n")}\n\nAnswer this message:\n\n${text}`;
}

function cut(text: string): string {
  return text.length > PLUGIN_ASSISTANT_LIMITS.resultChars ? `${text.slice(0, PLUGIN_ASSISTANT_LIMITS.resultChars)}\n… (cut at ${PLUGIN_ASSISTANT_LIMITS.resultChars.toLocaleString("en")} characters)` : text;
}
