import { nativeQuestions } from "./user-input.js";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  AGENT_PERMISSION_MODES,
  FULL_ACCESS_PERMISSION_MODES,
  isAgentPermissionMode,
  type ApprovalDecision,
  type ApprovalRequestDetails,
} from "../../shared/agent/agent-runtimes.js";
import type { AgentUsageLimit } from "../../shared/contracts/contracts.js";
import type {
  NativeDriver,
  NativeTurnInput,
  NativeTurnOutcome,
  NativeTurnSink,
} from "./native-session.js";
import { AgentProcess, processFailure } from "./process.js";
import { BRIDGE_SERVER_NAME } from "./tool-bridge.js";
import { GENERATION_TOOL_NAMES } from "../modules/agent/agent-tools.js";
import { EXTERNAL_MCP_SERVER_NAME } from "../../shared/contracts/external-mcp.js";
import {
  BridgeResults,
  number,
  piToolCall,
  PLANNING_DENIAL,
  record,
  textResult,
  type DriverContext,
} from "./driver-context.js";
import { skillInstruction, stageSkills, stagedSkillsRoot } from "./skills.js";
import { skillMentionRanges } from "../../shared/agent/skill-mentions.js";
import { NativeSessionExpiredError } from "./native-session.js";
import { canonicalPath, inside } from "./paths.js";
import { cliProbeError, runtimeStartupError } from "./compatibility.js";

const CONTROL_TIMEOUT_MS = 30_000;
// 插件中的每场会话的技巧到达 Claude 代码。
const SESSION_PLUGIN = "ohmygame";

/**
 * Claude 代码可以在后台发射子剂和贝壳，并在报告结束后发布时间表提示。此处的轮次以 Claude 的结果结束，因此以后的报告不会转向降落：将工作保留在前方。
 */
const FOREGROUND_ONLY = {
  CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
  CLAUDE_CODE_DISABLE_CRON: "1",
};

interface PendingTurn {
  sink: NativeTurnSink;
  resolve: (outcome: NativeTurnOutcome) => void;
  signal: AbortSignal;
  blocks: Map<string, "text" | "thinking">;
  streamed: Set<string>;
  /** 工具呼叫 Claude 代码即将运行；在报告其呼叫之前，可以开始一个。 */
  started: Set<string>;
  readOnly: boolean;
  /** 最新的模型请求的用法，即上下文所持的用法；结果的用法将每个请求都加起来。 */
  requestUsage?: Record<string, unknown>;
}

/**
 * Claude 代码在其流-json协议之上，每个会话有一个长寿命的过程。
 * 消息会按Stdin输入，以后会打开。
 * OhMyGame 's的工具是一次通过同一管道回答的在进程 MCP 服务器，权限请求也随之出现：没有端口，没有符号，没有工作区的文件。
 * Claude 代码自己的许可规则决定它询问什么； OhMyGame 显示问题并返回人物的答案。
 */
export class ClaudeCodeDriver implements NativeDriver {
  #inputRequests = new Map<string, AbortController>();
  #process?: AgentProcess;
  #starting?: Promise<AgentProcess>;
  #turn?: PendingTurn;
  #sessionId?: string;
  /** 是否要求运行中的进程继续一个现有的会话而不是开始一个会话。 */
  #resuming = false;
  #limits: AgentUsageLimit[] = [];
  /** 技能在会话插件中上演，该插件的 Claude 代码命名为 `ohmygame:<name>`。 */
  #stagedSkills = new Set<string>();
  #permissionMode?: ClaudePermissionMode;
  #controls = new Map<
    string,
    {
      resolve: (value: Record<string, unknown>) => void;
      reject: (cause: Error) => void;
    }
  >();
  #results = new BridgeResults();
  #messageId?: string;
  #compacting?: { tokensBefore?: number };
  #disposed = false;

  constructor(private readonly context: DriverContext) {
    this.#sessionId = context.resume;
  }

  async runTurn(
    input: NativeTurnInput,
    sink: NativeTurnSink,
    signal: AbortSignal,
  ): Promise<NativeTurnOutcome> {
    if (signal.aborted) return { status: "aborted" };
    let child: AgentProcess;
    try {
      child = await this.#start(input.readOnly);
    } catch (cause) {
      if (signal.aborted) return { status: "aborted" };
      if (
        this.#resuming &&
        /no (?:conversation|session) found|session (?:id )?.*(?:not found|does not exist)/i.test(
          String(cause),
        )
      )
        throw new NativeSessionExpiredError(String(cause));
      throw runtimeStartupError(cause);
    }
    if (signal.aborted) return { status: "aborted" };
    await this.#setPermissionMode(this.#mode(input.readOnly));
    if (signal.aborted) return { status: "aborted" };
    const outcome = await new Promise<NativeTurnOutcome>((resolve) => {
      this.#turn = {
        sink,
        resolve,
        signal,
        blocks: new Map(),
        streamed: new Set(),
        started: new Set(),
        readOnly: input.readOnly,
      };
      try {
        child.write(userMessage(input, this.#stagedSkills));
      } catch (cause) {
        this.#turn = undefined;
        resolve({
          status: "failed",
          error: cause instanceof Error ? cause.message : String(cause),
        });
      }
    });
    if (
      outcome.status === "failed" &&
      this.#resuming &&
      /no (?:conversation|session) found|session (?:id )?.*(?:not found|does not exist)/i.test(
        outcome.error,
      )
    )
      throw new NativeSessionExpiredError(outcome.error);
    return outcome;
  }

  async warm(): Promise<void> {
    await this.#start(false);
  }

  async interrupt(): Promise<void> {
    if (!this.#process?.running || !this.#turn) return;
    await this.#control({ subtype: "interrupt" }).catch(() => {});
  }

  async compact(
    sink: NativeTurnSink,
    signal: AbortSignal,
    instructions?: string,
  ): Promise<void> {
    sink.compaction("start");
    const compacting: { tokensBefore?: number } = {};
    this.#compacting = compacting;
    let outcome: NativeTurnOutcome = { status: "aborted" };
    try {
      outcome = await this.runTurn(
        {
          text: `/compact${instructions ? ` ${instructions}` : ""}`,
          images: [],
          readOnly: false,
        },
        sink,
        signal,
      );
    } finally {
      this.#compacting = undefined;
      sink.compaction(
        "end",
        outcome.status === "failed"
          ? { error: outcome.error }
          : compacting.tokensBefore !== undefined
            ? { tokensBefore: compacting.tokensBefore }
            : {},
      );
    }
    if (outcome.status === "failed") throw new Error(outcome.error);
  }

  async dispose(): Promise<void> {
    this.#cancelInputs();
    this.#disposed = true;
    for (const control of this.#controls.values())
      control.reject(new Error("The agent session was closed"));
    this.#controls.clear();
    const child = this.#process;
    await child?.stop();
    this.#process = undefined;
  }

  async #start(readOnly: boolean): Promise<AgentProcess> {
    if (this.#process?.running) return this.#process;
    return (this.#starting ??= (async () => {
      try {
        const args = await this.#arguments(readOnly);
        if (this.#disposed) throw new Error("The agent session was closed");
        const child = new AgentProcess({
          binaryPath: this.context.binaryPath,
          args,
          cwd: this.context.workspacePath,
          env: { ...this.context.env, ...FOREGROUND_ONLY },
          processDirectory: this.context.processDirectory,
          onLine: (line) => this.#receive(line),
          onExit: (code, signal, stderr) =>
            this.#exited(child, code, signal, stderr),
        });
        this.#process = child;
        this.#permissionMode = this.#mode(readOnly);
        await this.#control({
          subtype: "initialize",
          sdkMcpServers: [BRIDGE_SERVER_NAME],
          hooks: { PreToolUse: [{ hookCallbackIds: [PRE_TOOL_HOOK] }] },
        });
        if (this.#disposed) throw new Error("The agent session was closed");
        return child;
      } finally {
        this.#starting = undefined;
      }
    })());
  }

  async #arguments(readOnly: boolean): Promise<string[]> {
    const { context } = this;
    const args = [
      "-p",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--verbose",
      "--include-partial-messages",
      "--permission-prompt-tool",
      "stdio",
      "--permission-mode",
      this.#mode(readOnly),
      "--mcp-config",
      JSON.stringify({
        mcpServers: {
          [BRIDGE_SERVER_NAME]: { type: "sdk", name: BRIDGE_SERVER_NAME },
        },
      }),
      "--model",
      context.model,
      ...(context.sealed
        ? [
            // 只有桥的工具：没有 Claude 代码的自有，也没有一个人的 MCP 服务器，设置，钩子，内存或命令。
            "--system-prompt",
            context.instructions,
            "--tools",
            "",
            "--strict-mcp-config",
            "--setting-sources",
            "",
            "--disable-slash-commands",
            ...(context.sealed.ephemeral ? ["--no-session-persistence"] : []),
          ]
        : ["--append-system-prompt", context.instructions]),
    ];
    if (context.reasoningLevel) args.push("--effort", context.reasoningLevel);
    // 无头 Claude 代码离开快速模式关闭，除非客户选择加入。
    if (context.fastMode) args.push("--settings", JSON.stringify({ fastMode: true }));
    // 规划留给 bypassPermissions 用于计划模式， Claude 代码在之后只有在会话可能使用时才会返回。
    if (this.#mode(false) === "bypassPermissions")
      args.push("--allow-dangerously-skip-permissions");
    // 避免通过个人自己的 MCP 配置来递归重联到 OhMyGame。
    args.push("--disallowedTools", `mcp__${EXTERNAL_MCP_SERVER_NAME}`);
    if (!context.sealed && context.skillDirectories.length) {
      // 技能作为本会话本身的插件达到了 Claude 代码。
      const skills = stagedSkillsRoot(
        "claude-code-cli",
        context.privateDirectory,
      );
      const plugin = path.dirname(skills);
      await mkdir(path.join(plugin, ".claude-plugin"), {
        recursive: true,
        mode: 0o700,
      });
      await writeFile(
        path.join(plugin, ".claude-plugin", "plugin.json"),
        JSON.stringify({
          name: SESSION_PLUGIN,
          version: "1.0.0",
          description: "OhMyGame Skills for this project",
        }),
      );
      // 它的目录也是一个工作目录，所以读一个Skill的文件并不是要访问项目以外的请求。
      this.#stagedSkills = new Set(await stageSkills(context.skillDirectories, skills));
      if (this.#stagedSkills.size)
        args.push("--plugin-dir", plugin, "--add-dir", plugin);
    }
    this.#resuming = Boolean(this.#sessionId);
    if (this.#sessionId) args.push("--resume", this.#sessionId);
    else {
      this.#sessionId = randomUUID();
      args.push("--session-id", this.#sessionId);
    }
    return args;
  }

  /**
   * 工作运行于人物选择的 Claude 代码模式，规划在 Claude 代码自己的计划模式中。
   * 在那里 Claude 写出其计划文件，并用 ExitPlanMode 提出计划，对话显示；钩子仍然拒绝编辑项目， Claude 代码询问的任何问题都会被拒绝而不询问。
   */
  #mode(readOnly: boolean): ClaudePermissionMode {
    // 密封轮次仅拥有 OhMyGame 的工具，不需要允许。
    if (this.context.sealed) return "default";
    if (readOnly) return "plan";
    const chosen = this.context.permissionMode;
    return isAgentPermissionMode("claude-code-cli", chosen)
      ? (chosen as ClaudePermissionMode)
      : FULL_ACCESS_PERMISSION_MODES["claude-code-cli"];
  }

  async #setPermissionMode(mode: ClaudePermissionMode): Promise<void> {
    if (this.#permissionMode === mode) return;
    try {
      await this.#control({ subtype: "set_permission_mode", mode });
    } catch (cause) {
      // 自动模式取决于模式。如果没有该模式， Claude 代码将保留在默认模式中并询问，因为它在自动模式中开始时也是如此。
      if (mode !== "auto" || !/auto mode unavailable/i.test(String(cause)))
        throw cause;
      mode = "default";
    }
    this.#permissionMode = mode;
  }

  #control(request: Record<string, unknown>): Promise<Record<string, unknown>> {
    const child = this.#process;
    if (!child?.running)
      return Promise.reject(new Error("Claude Code is not running"));
    const id = `ohmygame-${randomUUID()}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#controls.delete(id);
        reject(
          new Error(`Claude Code did not answer ${String(request.subtype)}`),
        );
      }, CONTROL_TIMEOUT_MS);
      this.#controls.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (cause) => {
          clearTimeout(timer);
          reject(cause);
        },
      });
      child.write({ type: "control_request", request_id: id, request });
    });
  }

  #receive(line: string): void {
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }
    const turn = this.#turn;
    switch (message.type) {
      case "control_response": {
        const response = record(message.response);
        const pending = this.#controls.get(String(response?.request_id));
        if (!pending) return;
        this.#controls.delete(String(response?.request_id));
        if (response?.subtype === "error")
          pending.reject(
            new Error(
              String(response.error ?? "Claude Code refused the request"),
            ),
          );
        else pending.resolve(record(response?.response) ?? {});
        return;
      }
      case "control_cancel_request":
        this.#inputRequests.get(String(message.request_id))?.abort();
        return;
      case "control_request":
        void this.#answerControl(
          String(message.request_id),
          record(message.request) ?? {},
        );
        return;
      case "system": {
        if (typeof message.session_id === "string" && message.session_id) {
          this.#sessionId = message.session_id;
          turn?.sink.nativeSession(message.session_id);
        }
        if (message.subtype === "compact_boundary" && turn) {
          const metadata = record(message.compact_metadata);
          const tokensBefore =
            typeof metadata?.pre_tokens === "number"
              ? metadata.pre_tokens
              : undefined;
          // 要求的压缩一旦结束就会报告；一个 Claude 代码就从这里开始。
          if (this.#compacting) this.#compacting.tokensBefore = tokensBefore;
          else {
            turn.sink.compaction("start");
            turn.sink.compaction(
              "end",
              tokensBefore !== undefined ? { tokensBefore } : {},
            );
          }
        }
        if (message.subtype === "api_retry" && turn) {
          turn.sink.retryStart?.({
            attempt: number(message.attempt) || undefined,
            maxAttempts: number(message.max_retries) || undefined,
            delayMs: number(message.retry_delay_ms),
            errorMessage: typeof message.error === "string" ? message.error : "Claude Code API request failed",
          });
        }
        return;
      }
      case "stream_event":
        if (turn && message.parent_tool_use_id == null) {
          const event = record(message.event) ?? {};
          if (event.type === "message_start") turn.sink.retryRecovered?.();
          this.#streamEvent(turn, event);
        }
        return;
      case "assistant":
        if (turn && message.parent_tool_use_id == null) {
          if (!message.error && !message.aborted) turn.sink.retryRecovered?.();
          this.#assistant(turn, record(message.message) ?? {});
        }
        return;
      case "user":
        if (turn && message.parent_tool_use_id == null)
          this.#toolResults(turn, record(message.message) ?? {});
        return;
      case "result":
        this.#result(message);
        return;
      case "rate_limit_event": {
        // 事件可能带有一个窗口；其他则保留其最后一个值。
        const reported = claudeLimits(record(message.rate_limit_info));
        if (!reported.length) return;
        const ids = new Set(reported.map((limit) => limit.id));
        this.#limits = [
          ...this.#limits.filter((limit) => !ids.has(limit.id)),
          ...reported,
        ].sort((a, b) => (a.windowMinutes ?? 0) - (b.windowMinutes ?? 0));
        turn?.sink.limits?.(this.#limits);
        return;
      }
      default:
        return;
    }
  }

  #streamEvent(turn: PendingTurn, event: Record<string, unknown>): void {
    const messageId = this.#messageId ?? "message";
    if (event.type === "message_start") {
      this.#messageId = String(record(event.message)?.id ?? randomUUID());
      return;
    }
    const index = typeof event.index === "number" ? event.index : -1;
    const key = `${messageId}:${index}`;
    if (event.type === "content_block_start") {
      const block = record(event.content_block);
      if (block?.type === "text" || block?.type === "thinking")
        turn.blocks.set(key, block.type);
    } else if (event.type === "content_block_delta") {
      const delta = record(event.delta);
      if (delta?.type === "text_delta" && typeof delta.text === "string") {
        turn.streamed.add(key);
        turn.sink.text(key, delta.text);
      } else if (
        delta?.type === "thinking_delta" &&
        typeof delta.thinking === "string"
      ) {
        turn.streamed.add(key);
        turn.sink.thinking(key, delta.thinking);
      }
    } else if (event.type === "content_block_stop") {
      const kind = turn.blocks.get(key);
      if (kind === "text") turn.sink.textDone(key);
      else if (kind === "thinking") turn.sink.thinkingDone(key);
      turn.blocks.delete(key);
    }
  }

  #assistant(turn: PendingTurn, message: Record<string, unknown>): void {
    const id = String(message.id ?? this.#messageId ?? randomUUID());
    turn.requestUsage = record(message.usage) ?? turn.requestUsage;
    const content = Array.isArray(message.content)
      ? (message.content as Array<Record<string, unknown>>)
      : [];
    content.forEach((block, index) => {
      const key = `${id}:${index}`;
      // 流进的文本已经存在；没有添加的文本是完整的。
      if (
        block.type === "text" &&
        typeof block.text === "string" &&
        !turn.streamed.has(key)
      )
        turn.sink.textDone(key, block.text);
      else if (
        block.type === "thinking" &&
        typeof block.thinking === "string" &&
        !turn.streamed.has(key)
      )
        turn.sink.thinkingDone(key, block.thinking);
      else if (block.type === "tool_use" && typeof block.id === "string" && block.name === "ExitPlanMode") {
        // Claude 计划以计划模式提出，显示为轮次计划。
        const plan = record(block.input)?.plan;
        if (typeof plan === "string" && plan.trim()) turn.sink.proposedPlan(block.id, plan);
      } else if (
        block.type === "tool_use" &&
        typeof block.id === "string" &&
        !HIDDEN_TOOLS.has(String(block.name))
      ) {
        const call = claudeToolCall(
          String(block.name ?? "tool"),
          record(block.input) ?? {},
        );
        turn.sink.toolCall(block.id, call.name, call.args);
        if (turn.started.has(block.id)) turn.sink.toolStarted(block.id);
      }
    });
  }

  #toolResults(turn: PendingTurn, message: Record<string, unknown>): void {
    const content = Array.isArray(message.content)
      ? (message.content as Array<Record<string, unknown>>)
      : [];
    for (const block of content) {
      if (block.type !== "tool_result" || typeof block.tool_use_id !== "string")
        continue;
      const bridged = this.#results.take(block.tool_use_id);
      if (bridged)
        turn.sink.toolResult(
          block.tool_use_id,
          bridged.result,
          bridged.isError,
        );
      else
        turn.sink.toolResult(
          block.tool_use_id,
          textResult(block.content),
          block.is_error === true,
        );
    }
  }

  #cancelInputs(): void {
    for (const controller of this.#inputRequests.values()) controller.abort();
    this.#inputRequests.clear();
  }

  #result(message: Record<string, unknown>): void {
    const turn = this.#turn;
    if (!turn) return;
    this.#cancelInputs();
    this.#turn = undefined;
    const usage = turn.requestUsage ?? record(message.usage);
    if (usage) {
      const models = record(message.modelUsage);
      const contextWindow = models
        ? Object.values(models)
            .map((value) => record(value)?.contextWindow)
            .find((value): value is number => typeof value === "number")
        : undefined;
      const lastInput =
        number(usage.input_tokens) +
        number(usage.cache_read_input_tokens) +
        number(usage.cache_creation_input_tokens);
      turn.sink.usage(
        {
          input: number(usage.input_tokens),
          output: number(usage.output_tokens),
          cacheRead: number(usage.cache_read_input_tokens),
          cacheWrite: number(usage.cache_creation_input_tokens),
        },
        contextWindow,
        lastInput || undefined,
      );
    }
    // 结果的用法加起来就是这个转折的要求；相比之下，它的 modelUsage 则从进程开始算起。
    const spent = record(message.usage);
    if (spent) {
      const models = Object.keys(record(message.modelUsage) ?? {});
      turn.sink.spent(
        {
          input: number(spent.input_tokens),
          output: number(spent.output_tokens),
          cacheRead: number(spent.cache_read_input_tokens),
          cacheWrite: number(spent.cache_creation_input_tokens),
        },
        models.length === 1 ? models[0] : undefined,
      );
    }
    if (turn.signal.aborted) {
      // Claude 代码报告停轮次的结束，所以没有运行。停止的失败，如一个用完的配额，仍然会重新显示没有停转的上下文。
      turn.resolve({ status: "aborted", resumable: endedByStop(message) });
      return;
    }
    if (
      message.is_error === true ||
      (typeof message.subtype === "string" && message.subtype !== "success")
    ) {
      const text =
        typeof message.result === "string" && message.result
          ? message.result
          : Array.isArray(message.errors)
            ? message.errors.join("\n")
            : `Claude Code ended the turn: ${String(message.subtype)}`;
      turn.resolve({ status: "failed", error: text });
      return;
    }
    turn.resolve({ status: "completed" });
  }

  async #answerControl(
    requestId: string,
    request: Record<string, unknown>,
  ): Promise<void> {
    const child = this.#process;
    let response: Record<string, unknown>;
    try {
      response = await this.#control_response(request, requestId);
    } catch (cause) {
      if (this.#process === child)
        child?.answer({
          type: "control_response",
          response: {
            subtype: "error",
            request_id: requestId,
            error: cause instanceof Error ? cause.message : String(cause),
          },
        });
      return;
    }
    if (this.#process === child)
      child?.answer({
        type: "control_response",
        response: { subtype: "success", request_id: requestId, response },
      });
  }

  async #control_response(
    request: Record<string, unknown>,
    requestId: string,
  ): Promise<Record<string, unknown>> {
    if (request.subtype === "hook_callback") {
      if (request.callback_id !== PRE_TOOL_HOOK)
        throw new Error("Unknown hook callback");
      const input = record(request.input) ?? {};
      const turn = this.#turn;
      const tool = String(input.tool_name ?? "");
      const callId =
        typeof request.tool_use_id === "string"
          ? request.tool_use_id
          : undefined;
      const refusal =
        !turn || turn.signal.aborted
          ? "No turn is running"
          : this.context.sealed && !tool.startsWith(`mcp__${BRIDGE_SERVER_NAME}__`)
            ? SEALED_DENIAL
            : refusedTool(tool, record(input.tool_input), turn.readOnly, this.context.workspacePath);
      if (refusal)
        return {
          hookSpecificOutput: {
            hookEventName: "PreToolUse",
            permissionDecision: "deny",
            permissionDecisionReason: refusal,
          },
        };
      if (turn && callId) this.#started(turn, callId);
      if (tool === "AskUserQuestion") return {
        hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: "The user must answer this question." },
      };
      // 否決： Claude 代码本身的许可规则适用。
      return {};
    }
    if (request.subtype === "mcp_message") {
      const turn = this.#turn;
      if (!turn || turn.signal.aborted) throw new Error("No turn is running");
      const answer = await this.context.bridge.handle(
        request.message,
        (call, outcome) => this.#results.record(call.callId, outcome),
        turn.signal,
      );
      return {
        mcp_response: mayRunTogether(answer) ?? { jsonrpc: "2.0", result: {}, id: 0 },
      };
    }
    if (request.subtype === "can_use_tool") {
      const input = record(request.input) ?? {};
      const turn = this.#turn;
      if (!turn || turn.signal.aborted)
        return { behavior: "deny", message: "No turn is running" };
      const mcp = record(request.mcp_server);
      // OhMyGame 自己的工具不需要权限；守护进程运行它们。
      if (mcp?.name === BRIDGE_SERVER_NAME)
        return { behavior: "allow", updatedInput: input };
      if (this.context.sealed) return { behavior: "deny", message: SEALED_DENIAL };
      const toolName = String(request.tool_name ?? "tool");
      const refusal = refusedTool(toolName, input, turn.readOnly, this.context.workspacePath);
      if (refusal) return { behavior: "deny", message: refusal };
      if (toolName === "AskUserQuestion") {
        const questions = nativeQuestions(input.questions, "claude");
        const controller = new AbortController();
        this.#inputRequests.set(requestId, controller);
        try {
          const result = await turn.sink.requestUserInput(questions, {
            callId: `claude:${requestId}`, signal: AbortSignal.any([turn.signal, controller.signal]), allowAutomatic: true,
          });
          if (result.cancelled || controller.signal.aborted || turn.signal.aborted || this.#turn !== turn)
            return { behavior: "deny", message: "The user skipped these questions or the request ended. No answer or permission was given." };
          return { behavior: "allow", updatedInput: { ...input, answers: Object.fromEntries(result.answers.map((answer) => [
            questions.questions.find((question) => question.id === answer.questionId)!.prompt, answer.values ?? answer.value,
          ])) } };
        } finally {
          if (this.#inputRequests.get(requestId) === controller) this.#inputRequests.delete(requestId);
        }
      }
      // 计划从不停止问： Claude 代码会问什么是读不出来。
      if (turn.readOnly) return { behavior: "deny", message: PLANNING_DENIAL };
      const toolId =
        typeof request.tool_use_id === "string"
          ? request.tool_use_id
          : undefined;
      const suggestions = Array.isArray(request.permission_suggestions)
        ? request.permission_suggestions.filter(
            (value): value is Record<string, unknown> => !!record(value),
          )
        : [];
      const decision = await turn.sink.requestApproval(
        claudeApproval(
          toolName,
          input,
          request,
          suggestions,
          this.context.workspacePath,
        ),
        { ...(toolId ? { callId: toolId } : {}), signal: turn.signal },
      );
      return claudeAnswer(decision, input, suggestions);
    }
    // 这里没有其他任何主机要求；空洞的成功使 CLI 继续运行。
    return {};
  }

  /**
   * Claude 代码报告一个工具调用，然后是结果，工具开始时没有结果。一旦 OhMyGame 允许它运行，它就会运行一个工具，所以在显示调用为运行时：一个长的命令或构建是可见的，可以在运行时被停止。
   */
  #started(turn: PendingTurn, callId: string): void {
    turn.started.add(callId);
    turn.sink.toolStarted(callId);
  }

  #exited(
    child: AgentProcess,
    code: number | null,
    signal: NodeJS.Signals | null,
    stderr: string,
  ): void {
    if (this.#process === child) {
      this.#cancelInputs();
      this.#process = undefined;
    }
    for (const control of this.#controls.values())
      control.reject(
        cliProbeError(
          "Claude Code",
          processFailure("Claude Code", code, signal, stderr),
        ),
      );
    this.#controls.clear();
    const turn = this.#turn;
    this.#turn = undefined;
    if (!turn) return;
    turn.resolve(
      turn.signal.aborted || this.#disposed
        ? { status: "aborted" }
        : {
            status: "failed",
            error: processFailure("Claude Code", code, signal, stderr),
          },
    );
  }
}

/** Claude 代码本身的账务，例如加载延迟工具的计数器，这并非工作显示。 */
const HIDDEN_TOOLS = new Set(["ToolSearch"]);

const PRE_TOOL_HOOK = "ohmygame-pre-tool";
/** 如何密封的轮次回答 Claude 代码的工具，如果仍然提供。 */
const SEALED_DENIAL = "Only the tools OhMyGame provides are available here.";

/** 人可以选择一种模式，或者计划模式，计划会转而使用。 */
type ClaudePermissionMode =
  | (typeof AGENT_PERMISSION_MODES)["claude-code-cli"][number]
  | "plan";

/**
 * 在列表中将生成工具标为 Claude 代码可以同时运行。
 * 它运行一个 MCP 工具，与其他工具一起运行，只有当工具说它只读，否则一次一个：八声在三部动画后面等待，每部动画需要几分钟时间。
 * 这些工具不只读；提示是那里唯一的切换。
 * Claude 代码的计划模式随后也让他们通过，但一个规划轮次的桥拒绝他们自己。
 */
function mayRunTogether(
  answer: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  const tools = record(answer?.result)?.tools;
  if (!answer || !Array.isArray(tools)) return answer;
  return {
    ...answer,
    result: {
      ...record(answer.result),
      tools: tools.map((tool: { name?: unknown }) =>
        typeof tool.name === "string" && GENERATION_TOOL_NAMES.has(tool.name)
          ? { ...tool, annotations: { readOnlyHint: true } }
          : tool,
      ),
    },
  };
}

/** Claude 代码的文档更改工具，计划回合拒绝项目中任何个人规则允许的。 */
const CLAUDE_CHANGE_TOOLS = new Set([
  "Edit",
  "MultiEdit",
  "Write",
  "NotebookEdit",
]);

/** 停止轮次的结果是停止本身，还是一个完全结束它比赛的结果。 */
function endedByStop(result: Record<string, unknown>): boolean {
  return (
    (typeof result.terminal_reason === "string" &&
      result.terminal_reason.startsWith("aborted")) ||
    (result.subtype === "success" && result.is_error !== true)
  );
}

/**
 * OhMyGame 为何在 Claude 代码的许可规则决定之前拒绝一个工具，如果它这样做了。 ExitPlanMode 会将 Claude 代码切换为工作；对话已经显示其计划，而人会随后执行。计划可能写 Claude 自己的计划文件，而不会写项目。
 */
function refusedTool(tool: string, input: Record<string, unknown> | undefined, readOnly: boolean, workspace: string): string | undefined {
  if (tool === "ExitPlanMode")
    return "The user can see your proposed plan. Stop here and wait for their feedback or implementation request in a later turn.";
  if (!readOnly || !CLAUDE_CHANGE_TOOLS.has(tool)) return undefined;
  const target = input?.file_path ?? input?.notebook_path;
  return typeof target !== "string" || inside(canonicalPath(path.resolve(workspace, target)), canonicalPath(workspace)) ? PLANNING_DENIAL : undefined;
}

/**
 * 舞台技能在会话插件中被要求名称，任何其他技能都由自己的名字。
 * Claude 代码启动一个项目Skill本身，因为个人会打字，只从打开消息最后一个块的 `/name` 开始，只有一个；所以最后一个名字随后面的文字去到那里，其他的都是由其文件要求的，它只对一个人也可以开始的其中的一个有效。
 */
function userMessage(input: NativeTurnInput, staged: ReadonlySet<string>): Record<string, unknown> {
  const skills = (input.skills ?? []).map((name) => staged.has(name) ? `${SESSION_PLUGIN}:${name}` : name);
  const project = input.projectSkills ?? [];
  const command = skillMentionRanges(input.text, project.map((skill) => skill.name)).at(-1);
  const files = project.filter((skill) => skill.name !== command?.name).map((skill) => skill.file);
  const asked = [
    ...(skills.length ? [skillInstruction(skills)] : []),
    ...(files.length ? [`Read and follow these Skill files: ${files.join(", ")}.`] : []),
  ].join("\n");
  const text = command ? input.text.slice(0, command.start).trimEnd() : input.text;
  const leading = asked && text ? `${asked}\n\n${text}` : asked || text;
  // 提及可能以标点结束，但本地命令需要在其参数前有一个空格。
  const args = command ? input.text.slice(command.end).replace(/^[.,!?;:)\]}]+/, "").trim() : "";
  return {
    type: "user",
    message: {
      role: "user",
      content: [
        ...(leading || !command ? [{ type: "text", text: leading }] : []),
        ...input.images.map((image) => ({
          type: "image",
          source: {
            type: "base64",
            media_type: image.mimeType,
            data: image.data,
          },
        })),
        ...(command ? [{ type: "text", text: `/${command.name}${args ? ` ${args}` : ""}` }] : []),
      ],
    },
    parent_tool_use_id: null,
    session_id: "",
  };
}

/** OhMyGame 的工具用自己的名称； Claude 代码的文件和 shell 工具用 Pi 的名。 */
export function claudeToolCall(
  name: string,
  input: Record<string, unknown>,
): { name: string; args: Record<string, unknown> } {
  const prefix = `mcp__${BRIDGE_SERVER_NAME}__`;
  if (name.startsWith(prefix))
    return { name: name.slice(prefix.length), args: input };
  return piToolCall(name, input);
}

function claudeApproval(
  tool: string,
  input: Record<string, unknown>,
  request: Record<string, unknown>,
  suggestions: Record<string, unknown>[],
  workspace?: string,
): ApprovalRequestDetails {
  const file =
    typeof input.file_path === "string"
      ? input.file_path
      : typeof input.notebook_path === "string"
        ? input.notebook_path
        : typeof request.blocked_path === "string"
          ? request.blocked_path
          : typeof input.path === "string"
            ? input.path
            : ["Glob", "Grep", "LS"].includes(tool)
              ? workspace
              : undefined;
  const command = typeof input.command === "string" ? input.command : undefined;
  const kind =
    command !== undefined
      ? "command"
      : file
        ? "file"
        : tool.startsWith("mcp__")
          ? "tool"
          : "other";
  const always = claudeAlways(suggestions);
  return {
    kind,
    tool,
    ...(typeof request.title === "string"
      ? { title: request.title }
      : typeof request.display_name === "string"
        ? { title: request.display_name }
        : {}),
    ...(command !== undefined ? { command } : {}),
    ...(file ? { path: file } : {}),
    ...(typeof request.decision_reason === "string"
      ? { reason: stripAnsi(request.decision_reason) }
      : {}),
    ...(always && request.suppress_always_allow_rule !== true
      ? { always }
      : {}),
  };
}

/**
 * Claude 代码建议用什么来代替再次询问：比如 `Bash(npm run build:*)` 的规则和它可能工作的目录。它们会话持续，或者在任何建议都这么说时保存在它的设置中。
 */
export function claudeAlways(
  suggestions: Record<string, unknown>[],
): ApprovalRequestDetails["always"] {
  const rules: string[] = [];
  let saved = false;
  for (const suggestion of suggestions) {
    if (suggestion.type === "addRules" && suggestion.behavior === "allow") {
      for (const rule of Array.isArray(suggestion.rules)
        ? suggestion.rules
        : []) {
        const value = record(rule);
        if (typeof value?.toolName !== "string") continue;
        rules.push(
          typeof value.ruleContent === "string" && value.ruleContent
            ? `${value.toolName}(${value.ruleContent})`
            : value.toolName,
        );
      }
    } else if (suggestion.type === "addDirectories") {
      for (const directory of Array.isArray(suggestion.directories)
        ? suggestion.directories
        : [])
        if (typeof directory === "string") rules.push(directory);
    } else if (
      suggestion.type === "setMode" &&
      typeof suggestion.mode === "string"
    ) {
      rules.push(suggestion.mode);
    } else continue;
    if (suggestion.destination !== "session") saved = true;
  }
  return rules.length
    ? { scope: saved ? "saved" : "session", rules }
    : undefined;
}

/** 该人的回答作为 Claude 代码的许可结果；总是允许应用自己的建议。 */
export function claudeAnswer(
  decision: ApprovalDecision,
  input: Record<string, unknown>,
  suggestions: Record<string, unknown>[],
): Record<string, unknown> {
  if (decision === "deny")
    return {
      behavior: "deny",
      message: "The person denied this request.",
      decisionClassification: "user_reject",
    };
  return decision === "allow-always" && suggestions.length
    ? {
        behavior: "allow",
        updatedInput: input,
        updatedPermissions: suggestions,
        decisionClassification: "user_permanent",
      }
    : {
        behavior: "allow",
        updatedInput: input,
        decisionClassification: "user_temporary",
      };
}

function stripAnsi(value: string): string {
  return value.replace(/\u001b\[[0-9;]*m/g, "");
}

const CLAUDE_WINDOWS: Record<string, number> = {
  five_hour: 300,
  seven_day: 7 * 24 * 60,
};

/**
 * Claude 代码的订阅窗口从一个 `rate_limit_event` 中：每个窗口在报告时都会跟踪，否则就是目前限制的窗口。使用是窗口的一小部分，并且可能通过 1。
 */
export function claudeLimits(
  info: Record<string, unknown> | undefined,
): AgentUsageLimit[] {
  const limit = (
    name: string,
    utilization: unknown,
    resetsAt: unknown,
  ): AgentUsageLimit[] =>
    typeof utilization === "number" && CLAUDE_WINDOWS[name]
      ? [
          {
            id: `claude/${name}`,
            usedPercent: Math.max(0, Math.min(100, utilization * 100)),
            windowMinutes: CLAUDE_WINDOWS[name],
            ...(typeof resetsAt === "number" ? { resetsAt } : {}),
          },
        ]
      : [];
  const windows = record(info?.unifiedWindows);
  const tracked = Object.keys(CLAUDE_WINDOWS).flatMap((name) => {
    const window = record(windows?.[name]);
    return limit(name, window?.utilization, window?.resetsAt);
  });
  return tracked.length
    ? tracked
    : limit(String(info?.rateLimitType), info?.utilization, info?.resetsAt);
}
