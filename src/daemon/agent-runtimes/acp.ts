import path from "node:path";
import type { ApprovalDecision, ApprovalRequestDetails } from "../../shared/agent/agent-runtimes.js";
import {
  PLANNING_DENIAL,
  record,
  type DriverContext,
} from "./driver-context.js";
import { JsonRpcProcess, rpcErrorCode, type JsonRpcHandlers } from "./json-rpc-process.js";
import {
  NativeSessionExpiredError,
  type NativeDriver,
  type NativeToolResult,
  type NativeTurnInput,
  type NativeTurnOutcome,
  type NativeTurnSink,
} from "./native-session.js";
import { AgentRuntimeCompatibilityError } from "./compatibility.js";
import { stageSkills } from "./skills.js";
import { BRIDGE_SERVER_NAME } from "./tool-bridge.js";

// Agent 客户端协议，版本1： https://agentclientprotocol.com OhMyGame 是客户端，它没有提供自己的文件系统或终端，因此智能体使用自己的工具，在使用工具之前询问，作为规则的表述。

const PROTOCOL_VERSION = 1;
/** 当智能体员需要先签名时，其返回的错误。 */
const AUTH_REQUIRED = -32000;
const ACP_CLIENT = { name: "ohmygame", title: "OhMyGame", version: "1" };
/** 智能体中唯一一个无法选择模型的模型。 */
export const ACP_DEFAULT_MODEL = "default";

/** 插件智能体如何启动。 */
export interface AcpAgent {
  name: string;
  args: readonly string[];
  loginCommand?: string;
}

export class AcpSignedOutError extends Error {}

/** 和在它的sdio上说 ACP 的智能体有关。 */
export class AcpConnection extends JsonRpcProcess {
  constructor(
    binaryPath: string,
    agent: AcpAgent,
    cwd: string,
    env: Record<string, string>,
    handlers: JsonRpcHandlers = {},
  ) {
    super(binaryPath, agent.args, cwd, env, agent.name, handlers);
  }

  /** 同意协议；返回智能体的能力。 */
  async initialize(timeoutMs?: number): Promise<Record<string, unknown>> {
    const result = await this.request(
      "initialize",
      {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
        },
        clientInfo: ACP_CLIENT,
      },
      timeoutMs,
    );
    if (result.protocolVersion !== PROTOCOL_VERSION)
      throw new AgentRuntimeCompatibilityError(
        `${this.name} speaks Agent Client Protocol version ${String(result.protocolVersion)}; OhMyGame speaks version ${PROTOCOL_VERSION}.`,
        "Agent Client Protocol version 1",
      );
    return record(result.agentCapabilities) ?? {};
  }
}

/** 会话级别选择：一个配置选项，或旧模式和模型字段。 */
interface Choice {
  /** 配置选项的 id；缺少一个带有自己方法的模式或模型。 */
  configId?: string;
  current?: string;
  values: Array<{ value: string; name: string }>;
}

/** OhMyGame 选择什么会话。 */
export interface AcpChoices {
  model?: Choice;
  thought?: Choice;
  mode?: Choice;
}

/** 从会话的答案或更新中读取模型，推理和模式选择。 */
export function acpChoices(session: Record<string, unknown>): AcpChoices {
  const choices: AcpChoices = {};
  const options = Array.isArray(session.configOptions)
    ? session.configOptions
    : [];
  for (const raw of options) {
    const option = record(raw);
    if (!option || option.type !== "select" || typeof option.id !== "string")
      continue;
    const values = selectValues(option.options);
    const choice: Choice = {
      configId: option.id,
      values,
      ...(typeof option.currentValue === "string"
        ? { current: option.currentValue }
        : {}),
    };
    if (option.category === "model") choices.model ??= choice;
    else if (option.category === "thought_level") choices.thought ??= choice;
    else if (option.category === "mode") choices.mode ??= choice;
  }
  const models = record(session.models);
  if (!choices.model && Array.isArray(models?.availableModels))
    choices.model = {
      values: models.availableModels.flatMap((raw) => {
        const model = record(raw);
        return typeof model?.modelId === "string"
          ? [
              {
                value: model.modelId,
                name: typeof model.name === "string" ? model.name : model.modelId,
              },
            ]
          : [];
      }),
      ...(typeof models.currentModelId === "string"
        ? { current: models.currentModelId }
        : {}),
    };
  const modes = record(session.modes);
  if (!choices.mode && Array.isArray(modes?.availableModes))
    choices.mode = {
      values: modes.availableModes.flatMap((raw) => {
        const mode = record(raw);
        return typeof mode?.id === "string"
          ? [
              {
                value: mode.id,
                name: typeof mode.name === "string" ? mode.name : mode.id,
              },
            ]
          : [];
      }),
      ...(typeof modes.currentModeId === "string"
        ? { current: modes.currentModeId }
        : {}),
    };
  return choices;
}

function selectValues(raw: unknown): Choice["values"] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) => {
    const item = record(entry);
    if (!item) return [];
    // 分组选项列出自己的选项。
    if (Array.isArray(item.options)) return selectValues(item.options);
    return typeof item.value === "string"
      ? [
          {
            value: item.value,
            name: typeof item.name === "string" ? item.name : item.value,
          },
        ]
      : [];
  });
}

/** 一种只读，用于规划轮次的模式。 */
function planningMode(mode: Choice | undefined): string | undefined {
  return mode?.values.find((value) =>
    /^(?:plan|read-?only)$/i.test(value.value) ||
    /^(?:plan|read-?only)$/i.test(value.name),
  )?.value;
}

/** 工作模式轮次使用：会话本身，或者，对于在规划时加载的会话，第一个其他模式。 */
function workingMode(mode: Choice | undefined): string | undefined {
  const plan = planningMode(mode);
  if (mode?.current && mode.current !== plan) return mode.current;
  return mode?.values.find((value) => value.value !== plan)?.value;
}

/**
 * 配置选项完整列表后，一组会话的选择，替换了先前的列表：一个没有思维水平的模型会降低旧模型的 `thought_level`，而智能体会拒绝它。模式和模型会用自己的方法设置。
 */
function updateChoices(
  previous: AcpChoices,
  update: Record<string, unknown>,
): AcpChoices {
  const kept = Object.entries(previous).filter(([, choice]) => !choice.configId);
  return { ...Object.fromEntries(kept), ...acpChoices(update) };
}

/**
 * 思维级别每一个模型都提供。配置选项只列出当前模型的；一个智能体，也命名 `models` (Antigravity's `gemini-4-carbon-high` ) 中的每个模型和级别对，表示每个模型的哪个。
 */
function levelsByModel(
  models: Choice["values"],
  levels: string[],
  session: Record<string, unknown>,
): Map<string, string[]> {
  const listed = record(session.models)?.availableModels;
  const variants = new Set(
    (Array.isArray(listed) ? listed : []).flatMap((raw) => {
      const id = record(raw)?.modelId;
      return typeof id === "string" ? [id] : [];
    }),
  );
  const offered = new Map(
    models.map((model) => [
      model.value,
      levels.filter((level) => variants.has(`${model.value}-${level}`)),
    ]),
  );
  // 没有列出任何对子，每个模型都提供当前水平。
  if (![...offered.values()].some((found) => found.length))
    return new Map(models.map((model) => [model.value, levels]));
  for (const [model, found] of offered)
    if (!found.length && !variants.has(model)) offered.set(model, levels);
  return offered;
}

/** 智能体提供的模型，从一个会议开始只读它们。 */
export async function probeAcpModels(
  binaryPath: string,
  agent: AcpAgent,
  env: Record<string, string>,
  directory: string,
  timeoutMs: number,
): Promise<{
  models: Array<{ id: string; name: string; levels: string[] }>;
  signedOut?: true;
}> {
  const connection = new AcpConnection(binaryPath, agent, directory, env);
  try {
    await connection.initialize(timeoutMs);
    let session: Record<string, unknown>;
    try {
      session = await connection.request(
        "session/new",
        { cwd: directory, mcpServers: [] },
        timeoutMs,
      );
    } catch (cause) {
      if (rpcErrorCode(cause) === AUTH_REQUIRED)
        return { models: [], signedOut: true };
      throw cause;
    }
    const choices = acpChoices(session);
    const levels = choices.thought?.values.map((value) => value.value) ?? [];
    const values = choices.model?.values ?? [];
    const byModel = choices.model?.configId
      ? levelsByModel(values, levels, session)
      : undefined;
    const models = values.length
      ? values.map((value) => ({
          id: value.value,
          name: value.name,
          levels: byModel?.get(value.value) ?? levels,
        }))
      : [{ id: ACP_DEFAULT_MODEL, name: agent.name, levels }];
    return { models };
  } finally {
    await connection.stop();
  }
}

interface AcpCall {
  id: string;
  name?: string;
  title: string;
  kind?: string;
  status?: string;
  rawInput?: unknown;
  rawOutput?: unknown;
  locations: Array<{ path: string }>;
  content: unknown[];
  announced: boolean;
  /** OhMyGame 自己的工具之一，桥报为它。 */
  bridged: boolean;
  finished: boolean;
}

interface AcpTurn {
  sink: NativeTurnSink;
  signal: AbortSignal;
  readOnly: boolean;
  calls: Map<string, AcpCall>;
  /** OhMyGame 的工具称此回合显示，每一个从开始开始。 */
  bridgeCards: Set<string>;
  /** 文本和推理块在每次工具调用后重新启动。 */
  segment: number;
  open: Set<string>;
}

interface AcpState {
  connection: AcpConnection;
  sessionId: string;
  capabilities: Record<string, unknown>;
  choices: AcpChoices;
  /** 工作轮次使用的模式，规划轮次会暂时离开。 */
  workingMode?: string;
  lifetime: AbortController;
  /**
   * OhMyGame 的指令与进程的第一个提示：因为它们是新的会话，并且是加载的会话的替代，因为自上次听到它们后它们可能已经改变（其他智能体器得到它们每个过程）。
   */
  instruct: "new" | "again" | false;
  /** 每个过程都重新开始技能课程，因此继续学习会了解目前的情况。 */
  listSkills: boolean;
  /** 转动是否已经听到会话的 ID；智能体可以在任何转动之前开始。 */
  reported: boolean;
}

// 类型中很少表示的工具在显示前会匹配到 OhMyGame 的。
const UNCLEAR_KINDS = new Set([undefined, "other", "think"]);

/**
 * 在 Agent 客户端协议上运行一个插件添加的智能体的对话。一个进程和一个 ACP 会话为对话服务；一个后期进程在代理服务器可以时再次加载会话。
 */
export class AcpDriver implements NativeDriver {
  #state?: AcpState;
  #starting?: Promise<AcpState>;
  /** 开始的过程还在建立之中，所以停止不需要等待。 */
  #connecting?: AcpConnection;
  #turn?: AcpTurn;
  #loading = false;
  #sessionId?: string;
  #skills?: Promise<string[]>;

  constructor(
    private readonly context: DriverContext,
    private readonly agent: AcpAgent,
  ) {
    this.#sessionId = context.resume;
  }

  async runTurn(
    input: NativeTurnInput,
    sink: NativeTurnSink,
    signal: AbortSignal,
  ): Promise<NativeTurnOutcome> {
    const turn: AcpTurn = {
      sink,
      signal,
      readOnly: input.readOnly,
      calls: new Map(),
      bridgeCards: new Set(),
      segment: 0,
      open: new Set(),
    };
    this.#turn = turn;
    try {
      const state = await this.#ready();
      if (!state.reported) {
        state.reported = true;
        sink.nativeSession(state.sessionId);
      }
      signal.throwIfAborted();
      await this.#setMode(state, input.readOnly);
      const prompt = await this.#prompt(state, input);
      signal.throwIfAborted();
      state.instruct = false;
      state.listSkills = false;
      const response = await state.connection.request(
        "session/prompt",
        { sessionId: state.sessionId, prompt },
        Infinity,
      );
      this.#closeText(turn);
      const usage = record(response.usage);
      if (usage)
        sink.spent({
          input: count(usage.inputTokens),
          output: count(usage.outputTokens),
          cacheRead: count(usage.cachedReadTokens),
          cacheWrite: count(usage.cachedWriteTokens),
        });
      switch (response.stopReason) {
        case "cancelled":
          return { status: "aborted", resumable: true };
        case "refusal":
          return {
            status: "failed",
            error: `${this.agent.name} refused to continue this request`,
          };
        default:
          // end_turn，或智能体自己的限制：它写的东西站立。
          return signal.aborted
            ? { status: "aborted", resumable: true }
            : { status: "completed" };
      }
    } catch (cause) {
      this.#closeText(turn);
      if (cause instanceof NativeSessionExpiredError) throw cause;
      if (signal.aborted) return { status: "aborted" };
      return {
        status: "failed",
        error: cause instanceof Error ? cause.message : String(cause),
      };
    } finally {
      if (this.#turn === turn) this.#turn = undefined;
    }
  }

  /** 启动智能体及其会话；会话的第一个提示仍然带有指令。 */
  async warm(): Promise<void> {
    await this.#ready();
  }

  async interrupt(): Promise<void> {
    const state = this.#state;
    if (!state || !this.#turn) return;
    try {
      state.connection.notify("session/cancel", { sessionId: state.sessionId });
    } catch {
      // 被停止的智能体没有东西可以取消。
    }
  }

  async dispose(): Promise<void> {
    // 开始等待智能体结束；停止它的进程失败它等待的。
    await this.#connecting?.stop();
    const state = this.#state ?? (await this.#starting?.catch(() => undefined));
    this.#state = undefined;
    this.#starting = undefined;
    if (!state) return;
    state.lifetime.abort();
    await state.connection.stop();
  }

  #ready(): Promise<AcpState> {
    if (this.#state?.connection.process.running) return Promise.resolve(this.#state);
    return (this.#starting ??= this.#start().finally(() => {
      this.#starting = undefined;
    }));
  }

  async #start(): Promise<AcpState> {
    const { context, agent } = this;
    const lifetime = new AbortController();
    const connection = new AcpConnection(
      context.binaryPath,
      agent,
      context.workspacePath,
      context.env,
      {
        ...(context.processDirectory
          ? { processDirectory: context.processDirectory }
          : {}),
        notification: (method, params) => this.#notification(method, params),
        request: (method, params) => this.#request(method, params),
        exit: () => {
          lifetime.abort();
          if (this.#state?.connection === connection) this.#state = undefined;
        },
      },
    );
    this.#connecting = connection;
    try {
      const capabilities = await connection.initialize();
      const mcp = record(capabilities.mcpCapabilities);
      const mcpServers: unknown[] = [];
      if (mcp?.http === true && context.httpBridge) {
        // 智能体每会话连接一次，所以符号只要这个过程就持续；它仍然只在这个对话的转折运行时回答。
        const bridge = await context.httpBridge({
          signal: lifetime.signal,
          listAll: true,
          active: () => !!this.#turn && !this.#turn.signal.aborted,
          // 一个工具随着轮次而停止，它叫它，而不是随着过程而停止。
          callSignal: () => this.#turn?.signal,
          onStart: (call) => this.#bridgeStarted(call),
          observe: (call, outcome) => this.#bridged(call, outcome),
        });
        mcpServers.push({
          type: "http",
          name: BRIDGE_SERVER_NAME,
          url: bridge.url,
          headers: [{ name: "Authorization", value: `Bearer ${bridge.token}` }],
        });
      }
      const resume = this.#sessionId;
      let session: Record<string, unknown>;
      let sessionId: string;
      if (resume) {
        const sessions = record(capabilities.sessionCapabilities);
        const method =
          capabilities.loadSession === true
            ? "session/load"
            : record(sessions?.resume)
              ? "session/resume"
              : undefined;
        if (!method)
          throw new NativeSessionExpiredError(
            `${agent.name} cannot continue an earlier session`,
          );
        // 加载重播会话历史，而对话已经显示。
        this.#loading = true;
        try {
          session = await connection.request(method, {
            sessionId: resume,
            cwd: context.workspacePath,
            mcpServers,
          });
        } catch (cause) {
          if (rpcErrorCode(cause) === AUTH_REQUIRED) throw this.#signedOut();
          throw new NativeSessionExpiredError(
            cause instanceof Error ? cause.message : String(cause),
          );
        } finally {
          this.#loading = false;
        }
        sessionId = resume;
      } else {
        try {
          session = await connection.request("session/new", {
            cwd: context.workspacePath,
            mcpServers,
          });
        } catch (cause) {
          if (rpcErrorCode(cause) === AUTH_REQUIRED) throw this.#signedOut();
          throw cause;
        }
        if (typeof session.sessionId !== "string")
          throw new Error(`${agent.name} did not start a session`);
        sessionId = session.sessionId;
      }
      const choices = acpChoices(session ?? {});
      const state: AcpState = {
        connection,
        sessionId,
        capabilities,
        choices,
        lifetime,
        instruct: resume ? "again" : "new",
        listSkills: true,
        reported: false,
        ...(workingMode(choices.mode)
          ? { workingMode: workingMode(choices.mode) }
          : {}),
      };
      await this.#choose(state, "model", context.model, "session/set_model", "modelId");
      if (context.reasoningLevel)
        await this.#choose(state, "thought", context.reasoningLevel);
      this.#sessionId = sessionId;
      this.#state = state;
      return state;
    } catch (cause) {
      lifetime.abort();
      await connection.stop();
      throw cause;
    } finally {
      if (this.#connecting === connection) this.#connecting = undefined;
    }
  }

  #signedOut(): Error {
    return new AcpSignedOutError(
      `${this.agent.name} is not signed in.${this.agent.loginCommand ? ` Run \`${this.agent.loginCommand}\` in a terminal, then check again in Settings → Agents.` : " Sign in with it in a terminal, then check again in Settings → Agents."}`,
    );
  }

  /** 设置智能体要约的会话选择；它不提供会话选择会像智能体要约一样被留下。 */
  async #choose(
    state: AcpState,
    key: keyof AcpChoices,
    value: string,
    method?: string,
    field?: string,
  ): Promise<void> {
    const choice = state.choices[key];
    if (!choice || choice.current === value) return;
    if (!choice.values.some((item) => item.value === value)) return;
    if (choice.configId) {
      const answer = await state.connection.request(
        "session/set_config_option",
        { sessionId: state.sessionId, configId: choice.configId, value },
      );
      if (Array.isArray(answer.configOptions))
        state.choices = updateChoices(state.choices, answer);
    } else if (method && field)
      await state.connection.request(method, {
        sessionId: state.sessionId,
        [field]: value,
      });
    else return;
    const updated = state.choices[key];
    if (updated) updated.current = value;
  }

  /** 规划在有一种时会转动使用智能体的规划模式；其他则会返回工作模式。 */
  async #setMode(state: AcpState, readOnly: boolean): Promise<void> {
    const plan = planningMode(state.choices.mode);
    const target = readOnly ? plan : state.workingMode;
    if (!target) return;
    await this.#choose(state, "mode", target, "session/set_mode", "modeId").catch(
      () => {},
    );
  }

  async #prompt(
    state: AcpState,
    input: NativeTurnInput,
  ): Promise<unknown[]> {
    const prompt: unknown[] = [];
    const root = path.join(this.context.privateDirectory, "skills");
    const skills = await (this.#skills ??= !this.context.sealed && this.context.skillDirectories.length
      ? stageSkills(this.context.skillDirectories, root).catch(() => [])
      : Promise.resolve([]));
    const listed = skills.length
      ? `Skills you can read when a request calls for one:\n${skills
          .map((name) => `- ${name}: ${path.join(root, name, "SKILL.md")}`)
          .join("\n")}`
      : "";
    if (state.instruct)
      prompt.push({
        type: "text",
        text: `<ohmygame-instructions>\n${this.context.instructions}${listed ? `\n\n${listed}` : ""}\n</ohmygame-instructions>${state.instruct === "again" ? "\n(These instructions replace any OhMyGame instructions given earlier in this session.)" : ""}`,
      });
    else if (state.listSkills && listed)
      prompt.push({
        type: "text",
        text: `${listed}\n(These paths replace any given earlier in this session.)`,
      });
    const named = (input.skills ?? []).filter((name) => skills.includes(name));
    if (named.length)
      prompt.push({
        type: "text",
        text: `Read and follow these Skills for this request:\n${named
          .map((name) => `- ${path.join(root, name, "SKILL.md")}`)
          .join("\n")}`,
      });
    // 一个有计划模式的智能体还有一个不知道计划。
    if (input.readOnly && !planningMode(state.choices.mode))
      prompt.push({ type: "text", text: `${PLANNING_DENIAL} Propose a plan in your reply; the user carries it out in a later turn.` });
    prompt.push({ type: "text", text: input.text });
    const images = record(state.capabilities.promptCapabilities)?.image === true;
    if (images)
      for (const image of input.images)
        prompt.push({ type: "image", data: image.data, mimeType: image.mimeType });
    else if (input.images.length)
      prompt.push({
        type: "text",
        text: `(${input.images.length} attached image${input.images.length === 1 ? " was" : "s were"} left out: ${this.agent.name} does not accept images.)`,
      });
    return prompt;
  }

  #notification(method: string, params: Record<string, unknown>): void {
    if (method !== "session/update" || this.#loading) return;
    const state = this.#state;
    const turn = this.#turn;
    if (params.sessionId !== (state?.sessionId ?? this.#sessionId)) return;
    const update = record(params.update);
    if (!update) return;
    if (update.sessionUpdate === "config_option_update" && state) {
      if (Array.isArray(update.configOptions))
        state.choices = updateChoices(state.choices, update);
      return;
    }
    if (update.sessionUpdate === "current_mode_update" && state?.choices.mode) {
      if (typeof update.currentModeId === "string")
        state.choices.mode.current = update.currentModeId;
      return;
    }
    if (!turn || turn.signal.aborted) return;
    switch (update.sessionUpdate) {
      case "agent_message_chunk":
      case "agent_thought_chunk": {
        const content = record(update.content);
        if (content?.type !== "text" || typeof content.text !== "string") return;
        const thinking = update.sessionUpdate === "agent_thought_chunk";
        const key = `${thinking ? "thought" : "text"}-${turn.segment}`;
        turn.open.add(key);
        if (thinking) turn.sink.thinking(key, content.text);
        else turn.sink.text(key, content.text);
        return;
      }
      case "tool_call":
      case "tool_call_update":
        this.#toolCall(turn, update);
        return;
      case "usage_update": {
        const used = count(update.used);
        const size = count(update.size);
        turn.sink.usage(
          { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          size || undefined,
          used,
        );
        return;
      }
    }
  }

  #closeText(turn: AcpTurn): void {
    for (const key of turn.open)
      if (key.startsWith("thought-")) turn.sink.thinkingDone(key);
      else turn.sink.textDone(key);
    turn.open.clear();
  }

  /** 记录更新对工具呼叫的描述； `show` 在明确内容后宣布。 */
  #merge(turn: AcpTurn, update: Record<string, unknown>): AcpCall | undefined {
    const id = update.toolCallId;
    if (typeof id !== "string") return undefined;
    let call = turn.calls.get(id);
    if (!call) {
      call = {
        id,
        title: "",
        locations: [],
        content: [],
        announced: false,
        bridged: false,
        finished: false,
      };
      turn.calls.set(id, call);
    }
    if (typeof update.title === "string") call.title = update.title;
    // 不是在 ACP，但反重力命名工具在这里。
    if (typeof update.name === "string") call.name = update.name;
    if (typeof update.kind === "string") call.kind = update.kind;
    if (typeof update.status === "string") call.status = update.status;
    if (update.rawInput !== undefined) call.rawInput = update.rawInput;
    if (update.rawOutput !== undefined) call.rawOutput = update.rawOutput;
    if (Array.isArray(update.locations))
      call.locations = update.locations.flatMap((raw) => {
        const location = record(raw);
        return typeof location?.path === "string" ? [{ path: location.path }] : [];
      });
    if (Array.isArray(update.content)) call.content = update.content;
    const names = this.context.bridge.names;
    if (
      !call.bridged &&
      (bridgedToolName(call.title, names) ||
        (call.name && bridgedToolName(call.name, names)))
    )
      call.bridged = true;
    return call;
  }

  #announce(turn: AcpTurn, call: AcpCall): void {
    if (call.announced || call.bridged) return;
    call.announced = true;
    this.#closeText(turn);
    turn.segment++;
    const shown = shownTool(call);
    turn.sink.toolCall(call.id, shown.name, shown.args);
  }

  #toolCall(turn: AcpTurn, update: Record<string, unknown>): void {
    const call = this.#merge(turn, update);
    if (!call || call.bridged || call.finished) return;
    const done = call.status === "completed" || call.status === "failed";
    if (!UNCLEAR_KINDS.has(call.kind) || done || call.content.length)
      this.#announce(turn, call);
    if (!call.announced) return;
    if (call.status === "in_progress") turn.sink.toolStarted(call.id);
    if (done) {
      call.finished = true;
      turn.sink.toolStarted(call.id);
      turn.sink.toolResult(call.id, toolResult(call), call.status === "failed");
    } else if (call.content.length)
      turn.sink.toolUpdate(call.id, toolResult(call));
  }

  /** OhMyGame 的一个工具开始：在运行时它的卡片显示，因为媒体可以花几分钟。 */
  #bridgeStarted(call: { name: string; args: unknown; callId: string }): void {
    const turn = this.#turn;
    if (!turn || turn.signal.aborted) return;
    const args = record(call.args) ?? {};
    // 智能体可以在运行前或运行时用自己的单词报告同一电话；此卡取代该卡。
    for (const pending of turn.calls.values())
      if (!pending.announced && !pending.bridged && sameInput(pending, args)) {
        pending.bridged = true;
        break;
      }
    const id = `${BRIDGE_SERVER_NAME}:${call.callId}`;
    if (turn.bridgeCards.has(id)) return;
    turn.bridgeCards.add(id);
    this.#closeText(turn);
    turn.segment++;
    turn.sink.toolCall(id, call.name, args);
    turn.sink.toolStarted(id);
  }

  /** OhMyGame 的一个工具运行：它的卡显示工具返回的内容。 */
  #bridged(
    call: { name: string; args: unknown; callId: string },
    outcome: { result: NativeToolResult; isError: boolean },
  ): void {
    const turn = this.#turn;
    if (!turn || turn.signal.aborted) return;
    this.#bridgeStarted(call);
    turn.sink.toolResult(`${BRIDGE_SERVER_NAME}:${call.callId}`, outcome.result, outcome.isError);
  }

  async #request(
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> {
    if (method !== "session/request_permission")
      throw Object.assign(new Error(`Method not found: ${method}`), {
        rpcCode: -32601,
      });
    const cancelled = { outcome: { outcome: "cancelled" } };
    const turn = this.#turn;
    if (
      !turn ||
      turn.signal.aborted ||
      params.sessionId !== this.#state?.sessionId
    )
      return cancelled;
    const options = (Array.isArray(params.options) ? params.options : []).flatMap(
      (raw) => {
        const option = record(raw);
        return typeof option?.optionId === "string"
          ? [
              {
                optionId: option.optionId,
                name: typeof option.name === "string" ? option.name : "",
                kind: typeof option.kind === "string" ? option.kind : "",
              },
            ]
          : [];
      },
    );
    const pick = (...kinds: string[]) =>
      kinds
        .map((kind) => options.find((option) => option.kind === kind))
        .find(Boolean);
    const select = (option: { optionId: string } | undefined) =>
      option
        ? { outcome: { outcome: "selected", optionId: option.optionId } }
        : cancelled;
    const allow = pick("allow_once", "allow_always");
    const reject = pick("reject_once", "reject_always");
    const call = this.#merge(turn, record(params.toolCall) ?? {});
    // OhMyGame 自己的工具不需要允许；守护进程运行它们。封存的轮次只信任一个调用，无法使用智能体工具，因为智能体给它自己取名。
    if (call?.bridged && (!this.context.sealed || !call.kind || call.kind === "other"))
      return select(allow);
    // 计划从不停止问：智能体会问什么是不读。密封的轮次让任何东西都无法超越桥的工具。
    if (turn.readOnly || this.context.sealed) return select(reject);
    if (this.context.permissionMode === "allow") return select(allow);
    if (call) this.#announce(turn, call);
    const always = pick("allow_always");
    let decision: ApprovalDecision;
    try {
      decision = await turn.sink.requestApproval(approvalDetails(call, always), {
        ...(call?.announced ? { callId: call.id } : {}),
        signal: turn.signal,
      });
    } catch {
      decision = "deny";
    }
    if (turn.signal.aborted || this.#turn !== turn) return cancelled;
    if (decision === "deny") return select(reject);
    return select(decision === "allow-always" ? (always ?? allow) : allow);
  }
}

/**
 * OhMyGame 's 工具是工具调用标题中的智能体名称，作为智能体前缀 MCP 工具。动词可能最先出现，如Antigravity的 `Run mcp_ohmygame_canvas_read` 中。
 */
export function bridgedToolName(
  title: string,
  names: readonly string[],
): string | undefined {
  const text = title.trim();
  const texts = [text, text.replace(/^\p{L}+\s+/u, "")];
  const server = BRIDGE_SERVER_NAME;
  return names.find((name) =>
    [`mcp__${server}__${name}`, `mcp_${server}_${name}`, `${server}__${name}`, `${server}_${name}`, `${server}.${name}`, `${server}/${name}`, `${server}:${name}`].some(
      (prefixed) =>
        texts.some(
          (candidate) =>
            candidate === prefixed ||
            candidate.startsWith(`${prefixed} `) ||
            candidate.startsWith(`${prefixed}(`),
        ),
    ) || text.startsWith(`${name} (${server}`),
  );
}

function sameInput(call: AcpCall, args: Record<string, unknown>): boolean {
  const expected = canonical(args);
  if (call.rawInput !== undefined && canonical(call.rawInput) === expected)
    return true;
  try {
    return canonical(JSON.parse(call.title)) === expected;
  } catch {
    return false;
  }
}

function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item as Record<string, unknown>).sort(([a], [b]) =>
            a < b ? -1 : a > b ? 1 : 0,
          ),
        )
      : item,
  );
}

/** Pi 名中的工具卡，类型说出什么，所以它看起来和运行它的人是一样的。 */
function shownTool(call: AcpCall): {
  name: string;
  args: Record<string, unknown>;
} {
  const input = record(call.rawInput) ?? {};
  const file = call.locations[0]?.path;
  const title = call.title || call.kind || "tool";
  switch (call.kind) {
    case "execute": {
      const command = Array.isArray(input.command)
        ? input.command.map(String).join(" ")
        : typeof input.command === "string"
          ? input.command
          : title;
      return { name: "bash", args: { command, description: title } };
    }
    case "read":
      return file ? { name: "read", args: { path: file } } : { name: title, args: input };
    case "edit":
    case "delete":
    case "move":
      return file ? { name: "edit", args: { path: file } } : { name: title, args: input };
    default:
      return { name: title, args: input };
  }
}

function toolResult(call: AcpCall): NativeToolResult {
  const content: NativeToolResult["content"] = [];
  for (const raw of call.content) {
    const item = record(raw);
    if (item?.type === "content") {
      const block = record(item.content);
      if (block?.type === "text" && typeof block.text === "string")
        content.push({ type: "text", text: block.text });
      else if (
        block?.type === "image" &&
        typeof block.data === "string" &&
        typeof block.mimeType === "string"
      )
        content.push({ type: "image", data: block.data, mimeType: block.mimeType });
    } else if (item?.type === "diff" && typeof item.path === "string")
      content.push({
        type: "text",
        text: `${item.path}\n${typeof item.newText === "string" ? item.newText : ""}`,
      });
  }
  if (!content.length && call.rawOutput !== undefined)
    content.push({
      type: "text",
      text:
        typeof call.rawOutput === "string"
          ? call.rawOutput
          : JSON.stringify(call.rawOutput),
    });
  return { content };
}

function approvalDetails(
  call: AcpCall | undefined,
  always: { name: string } | undefined,
): ApprovalRequestDetails {
  const input = record(call?.rawInput) ?? {};
  const file = call?.locations[0]?.path;
  const command = Array.isArray(input.command)
    ? input.command.map(String).join(" ")
    : typeof input.command === "string"
      ? input.command
      : undefined;
  return {
    kind:
      call?.kind === "execute"
        ? "command"
        : call?.kind && ["read", "edit", "delete", "move"].includes(call.kind)
          ? "file"
          : "tool",
    tool: call?.title || call?.kind || "tool",
    ...(call?.title ? { title: call.title } : {}),
    ...(command ? { command } : {}),
    ...(file ? { path: file } : {}),
    // 智能体自己的"总是"选项，保存在自己的设置中。
    ...(always ? { always: { scope: "saved" as const, rules: [always.name] } } : {}),
  };
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : 0;
}
