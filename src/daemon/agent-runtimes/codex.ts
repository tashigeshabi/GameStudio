import { nativeQuestions } from "./user-input.js";
import { existsSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  FULL_ACCESS_PERMISSION_MODES,
  isAgentPermissionMode,
  type ApprovalDecision,
  type ApprovalRequestDetails,
} from "../../shared/agent/agent-runtimes.js";
import type {
  NativeDriver,
  NativeToolResult,
  NativeTurnInput,
  NativeTurnOutcome,
  NativeTurnSink,
} from "./native-session.js";
import {
  CODEX_FAST_TIER,
  CodexAppServer,
  CodexRequestError,
  codexLimits,
  requireCodexPermissionProfile,
} from "./codex-app-server.js";
import {
  BridgeResults,
  number,
  PLANNING_DENIAL,
  record,
  textResult,
  type DriverContext,
} from "./driver-context.js";
import {
  acquireCodexServer,
  type CodexServerLease,
} from "./codex-server-pool.js";
import { sealedCodexConfig } from "./codex-sealed.js";
import { NativeSessionExpiredError, type NativeUsage } from "./native-session.js";
import type { AgentContextUsage, NativeActivity, QuestionnaireInput } from "../../shared/contracts/contracts.js";
import { CodexTasks, commandText, type CodexChild } from "./codex-tasks.js";
import { NativeActivityStore } from "./native-activity.js";
import { runtimeStartupError } from "./compatibility.js";
import { importCodexImage } from "./codex-images.js";
import { BRIDGE_SERVER_NAME } from "./tool-bridge.js";
import { skillInstruction } from "./skills.js";
import { EXTERNAL_MCP_SERVER_NAME } from "../../shared/contracts/external-mcp.js";

/** 服务器的放行时间有多长，等待剩余子代理和命令停止。 */
const STOP_TASKS_MS = 3_000;
/** 副代理对 OhMyGame 工具的调用在它没有轮次时会有什么结果。 */
const NO_TURN_FOR_TOOL = "No turn of this conversation is running. OhMyGame tools work only while one runs; report what you need in your answer instead.";
/** 子代理件的项目显示在它工作的转角；其信息显示在它的任务中。 */
const CHILD_ITEMS = new Set(["commandExecution", "fileChange", "dynamicToolCall", "mcpToolCall", "webSearch"]);

/** 打开共享服务器必须自己停止：进程比对话有效。 */
const INTERRUPT_TIMEOUT_MS = 5_000;
const TOOL_PREFIX = `${BRIDGE_SERVER_NAME}_`;

/**
 * 使用报告加起来，对于数字来说，它的最后消息记录。 Codex 报告每个请求的用途，只有完成，所以转动的总数——持续时间，产出增长，缓存份额——是可以测量的数字；一个单一请求的跨度是不能测量的。
 */
export interface TurnFigures {
  /** 轮次时的墙钟。 */
  startedAt?: number;
  /** 线程的输出总量在此轮次前的要求，从它的第一次报告中重建出来。 */
  baselineOutput?: number;
  /** 线程输出总数最新报告。 */
  lastTotalOutput?: number;
  /** 每份报告的提示，每一个都带有它的缓存份额被夹住。 */
  prompt: number;
  cached: number;
  /** 累积使用可以识别报告，即使请求有相同的代号。 */
  cacheReportKey?: string;
}

/** 将使用率报告折叠成转盘的数字：其缓存份额，被夹在它的提示上。 */
export function foldUsageReport(
  figures: TurnFigures,
  last: Record<string, unknown>,
  total: Record<string, unknown> | undefined,
): void {
  const totalOutput = number(total?.outputTokens);
  if (totalOutput > 0) {
    // 第一份报告重新构思了已经存在的内容：其总数，减去报告要求的内容。
    if (figures.baselineOutput === undefined)
      figures.baselineOutput = Math.max(0, totalOutput - number(last.outputTokens));
    figures.lastTotalOutput = totalOutput;
  }
  const prompt = number(last.inputTokens);
  if (prompt > 0) {
    const key = total
      ? JSON.stringify(["total", total.inputTokens, total.cachedInputTokens, total.cacheWriteInputTokens, total.outputTokens])
      : JSON.stringify(["last", prompt, number(last.cachedInputTokens), number(last.outputTokens)]);
    if (key !== figures.cacheReportKey) {
      figures.prompt += prompt;
      figures.cached += Math.max(0, Math.min(number(last.cachedInputTokens), prompt));
      figures.cacheReportKey = key;
    }
  }
}

/** 轮次时的数字一旦结束：其持续期间的产出增长，以及缓存的股份。 */
export function turnFiguresAt(
  figures: TurnFigures,
  endedAt: number,
): { tokensPerSecond?: number; cacheHitPercent?: number } | undefined {
  const output = figures.lastTotalOutput !== undefined && figures.baselineOutput !== undefined
    ? figures.lastTotalOutput - figures.baselineOutput
    : undefined;
  const seconds = figures.startedAt !== undefined
    ? (endedAt - figures.startedAt) / 1000
    : undefined;
  const cacheHitPercent = figures.prompt > 0
    ? Math.round((figures.cached / figures.prompt) * 100)
    : undefined;
  if (output !== undefined && output > 0 && seconds !== undefined && seconds > 0)
    return { tokensPerSecond: Math.round(output / seconds), ...(cacheHitPercent !== undefined ? { cacheHitPercent } : {}) };
  return cacheHitPercent !== undefined ? { cacheHitPercent } : undefined;
}

interface AsyncQuestions {
  controller: AbortController;
  /** 看见的物品会一直停留在这里，只有提交的答复有送货的。 */
  deliveries: Map<string, Promise<void> | undefined>;
  /** 打开卡片的消息。关闭时没有答案的消息显示为 Codex 发送的。 */
  unanswered: Map<string, Record<string, unknown>>;
}

interface CodexTurn {
  sink: NativeTurnSink;
  signal: AbortSignal;
  resolve: (outcome: NativeTurnOutcome) => void;
  turnId?: string;
  error?: string;
  readOnly?: boolean;
  images: Map<string, Promise<void>>;
  imageError?: string;
  asyncQuestions?: AsyncQuestions;
  finishing?: boolean;
  /** turn/start 回复确定轮到它们之前，事件可能到达。 */
  pending?: Array<{ method: string; params: Record<string, unknown> }>;
  ready?: Promise<void>;
  identified?: () => void;
  bridged: BridgeResults;
  figures: TurnFigures;
  /** 最新报告用的是记录轮次的数字。 */
  lastUsage?: { usage: NativeUsage; contextWindow?: number; contextTokens?: number };
  /** 转动 Codex 开始于这个转动接管；他们的事件在其中显示出来。 */
  absorbed?: Set<string>;
}

/** 转 Codex 的开始是自己，等待对话的接受。 */
interface AgentTurn {
  turnId: string;
  events: Array<{ method: string; params: Record<string, unknown> }>;
  /** 对话一旦开始，就解决掉转机，或者说，如果没有，就别提了。 */
  taken: Promise<CodexTurn | undefined>;
  take: (turn: CodexTurn | undefined) => void;
}

/**
 * Codex 通过其应用服务器：每对对话一个线程，每条消息一个轮次。
 * OhMyGame 's的工具是线程的动态工具，通过同一个管子回答。
 * Codex 的内置许可配置和批准政策决定其可以做什么和询问什么； OhMyGame 显示问题并返回个人的答案。
 */
export class CodexDriver implements NativeDriver {
  #inputRequests = new Map<string | number, AbortController>();
  #disposed = false;
  readonly #privateKey = `private-${randomUUID()}`;
  /** Codex 许可配置被选人选择工作；规划使用其只读的配置。 */
  readonly #writeProfile: string;
  #limits: NonNullable<AgentContextUsage["limits"]> = [];
  #lease?: CodexServerLease;
  #starting?: Promise<CodexAppServer>;
  #threadId?: string;
  /** 上份报告时线索总在运行，以说明每个请求花费了多少。 */
  #countedTotal?: { threadId?: string; usage: NativeUsage };
  #turn?: CodexTurn;
  /** 手动压缩可以识别出它的新轮次，所以排除了更早的轮次。 */
  #endedTurns = new Set<string>();
  /** 潜质和背景命令，它们比开始它们的轮次活得更久。 */
  readonly #tasks?: CodexTasks;
  readonly #agentTurns: AgentTurn[] = [];
  #onAgentTurn?: () => boolean;

  constructor(private readonly context: DriverContext) {
    this.#threadId = context.resume;
    if (!context.sealed)
      this.#tasks = new CodexTasks(new NativeActivityStore(context.onNativeActivity), {
        bind: (threadId) => this.#lease?.bind(threadId),
        terminals: async (threadId) => {
          const listed = await this.#server().request<{ data?: unknown[] }>("thread/backgroundTerminals/list", { threadId }, 5_000);
          return (listed.data ?? []).flatMap((raw) => {
            const entry = record(raw);
            return typeof entry?.itemId === "string"
              ? [{ itemId: entry.itemId, ...(typeof entry.processId === "string" ? { processId: entry.processId } : {}) }]
              : [];
          });
        },
        terminate: async (threadId, processId) => {
          await this.#server().request("thread/backgroundTerminals/terminate", { threadId, processId }, 5_000);
        },
        interrupt: (threadId, turnId) => interruptTurn(this.#server(), threadId, turnId),
      });
    // 密封的线程没有 Codex 自己的工具可以使用。
    this.#writeProfile = context.sealed
      ? READ_PROFILE
      : isAgentPermissionMode("codex-cli", context.permissionMode)
        ? context.permissionMode
        : FULL_ACCESS_PERMISSION_MODES["codex-cli"];
  }

  async runTurn(
    input: NativeTurnInput,
    sink: NativeTurnSink,
    signal: AbortSignal,
  ): Promise<NativeTurnOutcome> {
    if (signal.aborted) return { status: "aborted" };
    let server: CodexAppServer;
    let threadId: string;
    try {
      server = await this.#start();
      if (signal.aborted) return { status: "aborted" };
      threadId = await this.#thread(server, sink);
      if (this.#limits.length) sink.limits?.(this.#limits);
      if (signal.aborted) return { status: "aborted" };
    } catch (cause) {
      if (cause instanceof NativeSessionExpiredError) throw cause;
      if (signal.aborted) return { status: "aborted" };
      return {
        status: "failed",
        error: runtimeStartupError(cause).message,
        resumable: Boolean(this.#threadId),
        inputAccepted: false,
      };
    }
    return new Promise<NativeTurnOutcome>((resolve, reject) => {
      const turn: CodexTurn = {
        sink,
        signal,
        resolve,
        readOnly: input.readOnly,
        images: new Map(),
        pending: [],
        bridged: new BridgeResults(),
        figures: { startedAt: Date.now(), prompt: 0, cached: 0 },
      };
      turn.ready = new Promise<void>((ready) => { turn.identified = ready; });
      this.#turn = turn;
      // 当此消息被编写时， Codex 本身开始显示。如果它仍然运行， Codex 将添加此消息，并报告它转动的 ID。
      const absorbed = this.#agentTurns.splice(0);
      if (absorbed.length) {
        turn.absorbed = new Set(absorbed.map(({ turnId }) => turnId));
        turn.pending!.push(...absorbed.flatMap(({ events }) => events));
        for (const pending of absorbed) pending.take(turn);
      }
      server
        .request<{ turn?: { id?: string } }>("turn/start", {
          threadId,
          input: codexInput(input, this.#lease?.skillsRoot),
          ...(this.context.reasoningLevel
            ? { effort: this.context.reasoningLevel }
            : {}),
          model: this.context.model,
          // 仅针对此轮次，因此线程会保持 Codex 的自设级设置。
          ...(this.context.fastMode ? { serviceTierForTurn: CODEX_FAST_TIER } : {}),
          collaborationMode: {
            mode: input.readOnly ? "plan" : "default",
            settings: { model: this.context.model, reasoning_effort: this.context.reasoningLevel ?? null, developer_instructions: null },
          },
          permissions: input.readOnly ? READ_PROFILE : this.#writeProfile,
        })
        .then(
          (response) => {
            if (this.#turn !== turn) {
              if (response.turn?.id && (this.#disposed || signal.aborted))
                void interruptTurn(server, threadId, response.turn.id);
              return;
            }
            turn.turnId = response.turn?.id;
            const pending = turn.pending!;
            turn.pending = undefined;
            turn.identified?.();
            if (!turn.turnId) {
              this.#turn = undefined;
              resolve({ status: "failed", error: "Codex did not identify the turn" });
              return;
            }
            for (const event of pending) this.#rootEvent(event.method, event.params);
          },
          (cause) => {
            if (this.#turn !== turn) return;
            this.#turn = undefined;
            turn.identified?.();
            if (expiredThread(cause)) {
              reject(new NativeSessionExpiredError(String(cause)));
              return;
            }
            resolve({
              status: "failed",
              error: cause instanceof Error ? cause.message : String(cause),
              ...(cause instanceof CodexRequestError
                ? { resumable: true, inputAccepted: false as const }
                : {}),
            });
          },
        );
    });
  }

  async interrupt(): Promise<void> {
    const turn = this.#turn;
    await turn?.ready;
    if (this.#turn !== turn) return;
    if (!turn?.turnId || !this.#lease || !this.#threadId) return;
    await interruptTurn(this.#lease.server, this.#threadId, turn.turnId);
  }

  /**
   * 运行轮次 Codex 由自己开始，对话在 `onAgentTurn` 之后进行：在 Codex 之前发送的是什么先来。
   */
  async runAgentTurn(
    readOnly: boolean,
    sink: NativeTurnSink,
    signal: AbortSignal,
  ): Promise<NativeTurnOutcome> {
    const pending = this.#turn ? undefined : this.#agentTurns.shift();
    if (!pending) return { status: "completed" };
    return new Promise<NativeTurnOutcome>((resolve) => {
      const turn: CodexTurn = {
        sink,
        signal,
        resolve,
        readOnly,
        turnId: pending.turnId,
        images: new Map(),
        bridged: new BridgeResults(),
        figures: { startedAt: Date.now(), prompt: 0, cached: 0 },
      };
      this.#turn = turn;
      if (this.#threadId) sink.nativeSession(this.#threadId);
      if (this.#limits.length) sink.limits?.(this.#limits);
      pending.take(turn);
      for (const event of pending.events) this.#rootEvent(event.method, event.params);
      this.#offerAgentTurn();
    });
  }

  onAgentTurn(handler: (() => boolean) | undefined): void {
    this.#onAgentTurn = handler;
  }

  agentTurnPending(): boolean {
    return this.#agentTurns.length > 0;
  }

  hasBackgroundWork(): boolean {
    return Boolean(this.#tasks?.hasBackgroundWork || this.#agentTurns.length);
  }

  nativeActivity(): NativeActivity | undefined {
    return this.#tasks?.snapshot();
  }

  answerNativeApproval(requestId: string, decision: ApprovalDecision): boolean {
    return this.#tasks?.answer(requestId, decision) ?? false;
  }

  async cancelNativeTask(id: string): Promise<void> {
    if (!this.#tasks || !this.#lease) throw new Error("The native agent is disconnected");
    await this.#tasks.cancel(id);
  }

  #server(): CodexAppServer {
    const server = this.#lease?.server;
    if (!server?.process.running) throw new Error("The native agent is disconnected");
    return server;
  }

  /** 提供下一个 Codex 轮次由自己开始；一个对话不进行，则留给 Codex。 */
  #offerAgentTurn(): void {
    if (!this.#agentTurns.length || this.#onAgentTurn?.()) return;
    for (const pending of this.#agentTurns.splice(0)) pending.take(undefined);
  }

  async compact(sink: NativeTurnSink, signal: AbortSignal): Promise<void> {
    const server = await this.#start();
    const threadId = await this.#thread(server, sink);
    sink.compaction("start");
    const outcome = await new Promise<NativeTurnOutcome>((resolve) => {
      const turn: CodexTurn = { sink, signal, resolve, images: new Map(), bridged: new BridgeResults(), figures: { startedAt: Date.now(), prompt: 0, cached: 0 } };
      this.#turn = turn;
      server.request("thread/compact/start", { threadId }).catch((cause) => {
        if (this.#turn !== turn) return;
        this.#turn = undefined;
        resolve({
          status: "failed",
          error: cause instanceof Error ? cause.message : String(cause),
        });
      });
    });
    sink.compaction(
      "end",
      outcome.status === "failed" ? { error: outcome.error } : {},
    );
    if (outcome.status === "failed") throw new Error(outcome.error);
  }

  /**
   * 让我们去共享服务器。其他的对话可能仍然使用它，因此此线索的转折被中断而不是以进程结束；服务器停止了最后的对话。
   */
  async dispose(): Promise<void> {
    this.#cancelInputs();
    this.#disposed = true;
    this.#turn?.identified?.();
    for (const pending of this.#agentTurns.splice(0)) pending.take(undefined);
    await this.interrupt();
    const turn = this.#turn;
    this.#turn = undefined;
    // 谈话中放出了它无法再展现或停止的东西。
    if (this.#tasks && this.#lease) await bounded(this.#tasks.stopAll(), STOP_TASKS_MS);
    this.#tasks?.close();
    const lease = this.#lease;
    this.#lease = undefined;
    await lease?.release();
    turn?.resolve({ status: "aborted" });
  }

  async #start(): Promise<CodexAppServer> {
    if (this.#disposed) throw new Error("The agent session was closed");
    if (this.#lease?.server.process.running) return this.#lease.server;
    return (this.#starting ??= (async () => {
      try {
        const shared = this.context.codexServer;
        const lease = await acquireCodexServer(
          {
            // 没有共同的身份服务器就只有这个会话了。
            key: shared?.key ?? this.#privateKey,
            directory: shared?.directory ?? this.context.privateDirectory,
            shared: Boolean(shared),
            ...(shared?.idleMs ? { idleMs: shared.idleMs } : {}),
            binaryPath: this.context.binaryPath,
            env: this.context.env,
            processDirectory: this.context.processDirectory,
            skillDirectories: this.context.skillDirectories,
          },
          {
            notification: (method, params) =>
              this.#notification(method, params),
            request: (method, params, requestId) => this.#request(method, params, requestId),
            exit: (failure) => {
              this.#cancelInputs();
              this.#tasks?.disconnect();
              for (const pending of this.#agentTurns.splice(0)) pending.take(undefined);
              this.#lease = undefined;
              const turn = this.#turn;
              this.#turn = undefined;
              turn?.identified?.();
              turn?.resolve(
                turn.signal.aborted
                  ? { status: "aborted" }
                  : {
                      status: "failed", error: failure, resumable: Boolean(this.#threadId),
                      ...(turn.pending ? { inputAccepted: false as const } : {}),
                    },
              );
            },
          },
          codexLimits,
        );
        if (this.#disposed) {
          await lease.release();
          throw new Error("The agent session was closed");
        }
        this.#lease = lease;
        this.#limits = lease.limits;
        return lease.server;
      } finally {
        this.#starting = undefined;
      }
    })());
  }

  async #thread(server: CodexAppServer, sink: NativeTurnSink): Promise<string> {
    const sealed = this.context.sealed;
    const settings = {
      cwd: this.context.workspacePath,
      // Codex 询问命令何时需要比它沙盒允许的更多；完全访问从来不会问，被封的线程也没什么可问的。
      approvalPolicy:
        sealed || this.#writeProfile === ":danger-full-access" ? "never" : "on-request",
      permissions: this.#writeProfile,
      model: this.context.model,
      ...(sealed
        ? { baseInstructions: this.context.instructions }
        : { developerInstructions: this.context.instructions }),
      config: {
        ...(sealed
          ? sealedCodexConfig(await readCodexConfig(server, this.context.workspacePath, true))
          : await codexConfig(server, this.context.workspacePath)),
        // 谈话的核对表来自 ohmygame_update_plan。
        "tools.update_plan.enabled": false,
      },
    };
    if (this.#threadId) {
      // 先用套线：复线报告线程到目前为止的用法，池子会为一条无约束线程而掉落。
      this.#lease?.bind(this.#threadId);
      try {
        let resumed = await server.request<{
          thread?: { id?: string };
          activePermissionProfile?: { id?: string };
        }>("thread/resume", { threadId: this.#threadId, ...settings });
        // 活线程可以从恢复返回其最后一个只读配置文件，忽略恢复覆盖。明确应用转换，然后在发送另一个快捷符之前进行校验。绝不削弱配置文件检查。
        if (resumed.activePermissionProfile?.id === READ_PROFILE) {
          await server.request("thread/settings/update", { threadId: this.#threadId, permissions: this.#writeProfile });
          resumed = await server.request("thread/resume", { threadId: this.#threadId, ...settings });
        }
        requireCodexPermissionProfile(resumed, this.#writeProfile);
        const id = resumed.thread?.id ?? this.#threadId;
        this.#threadId = id;
        this.#lease?.bind(id);
        sink.nativeSession(id);
        return id;
      } catch (cause) {
        if (expiredThread(cause))
          throw new NativeSessionExpiredError(String(cause));
        throw cause;
      }
    }
    // 动态工具在线程开始时固定，包括规划中。mcp 等名称由 Codex 保留，所以前缀为主机的工具。
    const tools = this.context.bridge.list("all").map((tool) => ({
      type: "function",
      name: `${TOOL_PREFIX}${tool.name}`,
      description: tool.description,
      inputSchema: tool.inputSchema,
    }));
    const started = await server.request<{
      thread?: { id?: string };
      activePermissionProfile?: { id?: string };
    }>("thread/start", {
      ...settings,
      ...(sealed?.ephemeral ? { ephemeral: true } : {}),
      dynamicTools: tools,
    });
    requireCodexPermissionProfile(started, this.#writeProfile);
    const id = started.thread?.id;
    if (!id) throw new Error("Codex did not start a thread");
    this.#threadId = id;
    this.#lease?.bind(id);
    sink.nativeSession(id);
    return id;
  }

  #notification(method: string, params: Record<string, unknown>): void {
    if (method === "account/rateLimits/updated") {
      this.#limits = codexLimits(params);
      this.#turn?.sink.limits?.(this.#limits);
      return;
    }
    const root = this.#threadId;
    if (!root) return;
    if (params.threadId !== root) {
      const child = this.#tasks?.child(params.threadId);
      if (!child) return;
      this.#tasks!.notification(root, method, params, child.readOnly);
      this.#childEvent(child, method, params);
      return;
    }
    // 子智能体和背景命令以显示任何轮次为准。
    this.#tasks?.notification(root, method, params, this.#turn?.readOnly ?? false);
    this.#rootEvent(method, params);
  }

  /** 对话线索的通知，显示在它属于的轮次处。 */
  #rootEvent(method: string, params: Record<string, unknown>): void {
    const turn = this.#turn;
    if (turn?.pending) {
      turn.pending.push({ method, params });
      return;
    }
    if (method === "serverRequest/resolved") {
      this.#inputRequests.get(params.requestId as string | number)?.abort();
      return;
    }
    const nestedTurnId = record(params.turn)?.id;
    const turnId = typeof params.turnId === "string"
      ? params.turnId
      : nestedTurnId;
    if (typeof nestedTurnId === "string" && nestedTurnId !== turnId) return;
    if (typeof turnId === "string" && this.#endedTurns.has(turnId)) return;
    const agentTurn = typeof turnId === "string"
      ? this.#agentTurns.find((pending) => pending.turnId === turnId)
      : undefined;
    if (agentTurn) {
      agentTurn.events.push({ method, params });
      return;
    }
    // Codex 自己开始一个轮次，比如继续自己的工作：对话显示它是一个轮次。
    if (method === "turn/started" && typeof turnId === "string" && (!turn || (turn.finishing && turn.turnId !== turnId))) {
      let take!: (taken: CodexTurn | undefined) => void;
      const taken = new Promise<CodexTurn | undefined>((resolve) => { take = resolve; });
      this.#agentTurns.push({ turnId, events: [], taken, take });
      if (this.#agentTurns.length === 1) this.#offerAgentTurn();
      return;
    }
    // 手动压缩法用 turn/started 而不是 RPC 响应来识别它的轮次。
    if (turn && !turn.turnId && method === "turn/started" && typeof turnId === "string")
      turn.turnId = turnId;
    const absorbed = typeof turnId === "string" && turnId !== turn?.turnId && turn?.absorbed?.has(turnId);
    if (turn && (turn.finishing || !turn.turnId || (turnId !== turn.turnId && !absorbed))) return;
    // 一个恢复的线程在任何轮次之前报告其总数；这是下一个轮次的基线，是用其本身的支出来衡量支出，而不是用其本身的支出来衡量。
    if (method === "thread/tokenUsage/updated")
      this.#countSpent(params, this.#turn?.sink);
    if (!turn) return;
    const sink = turn.sink;
    switch (method) {
      case "item/agentMessage/delta":
        if (typeof params.itemId === "string" && !turn.asyncQuestions?.deliveries.has(params.itemId) && typeof params.delta === "string" && params.delta) {
          sink.retryRecovered?.();
          sink.text(params.itemId, params.delta);
        }
        return;
      case "item/reasoning/summaryTextDelta":
      case "item/reasoning/textDelta":
        if (typeof params.itemId === "string" && typeof params.delta === "string" && params.delta) {
          sink.retryRecovered?.();
          sink.thinking(params.itemId, params.delta);
        }
        return;
      case "item/started": {
        const item = record(params.item) ?? {};
        if (typeof item.id === "string") sink.retryRecovered?.();
        if (!this.#showAsyncQuestion(turn, item)) this.#itemStarted(sink, item);
        return;
      }
      case "item/completed": {
        const item = record(params.item) ?? {};
        if (item.type === "agentMessage" && typeof item.id === "string" && typeof item.text === "string" && item.text)
          sink.retryRecovered?.();
        if (!this.#showAsyncQuestion(turn, item)) this.#itemCompleted(sink, item);
        return;
      }
      case "item/commandExecution/outputDelta":
        // 整个输出随完成的项目而来；流化输出在记录中不重复。
        return;
      case "thread/tokenUsage/updated": {
        // `total` 将整个线程加起来； `last` 是最新的请求，这就是上下文所持有的和存储的邮件记录。
        const usage = record(params.tokenUsage);
        const last = record(usage?.last);
        if (last) {
          const message = {
            input: number(last.inputTokens) - number(last.cachedInputTokens),
            output: number(last.outputTokens),
            cacheRead: number(last.cachedInputTokens),
            cacheWrite: number(last.cacheWriteInputTokens),
          };
          const contextWindow = typeof usage?.modelContextWindow === "number"
            ? usage.modelContextWindow
            : undefined;
          turn.lastUsage = {
            usage: message,
            contextWindow,
            contextTokens: number(last.inputTokens) + number(last.outputTokens),
          };
          sink.usage(message, contextWindow, turn.lastUsage.contextTokens);
          this.#countFigures(turn, last, record(usage?.total));
        }
        return;
      }
      case "error": {
        const error = record(params.error);
        const message = codexError(error?.message) || "Codex request failed";
        if (params.willRetry === true) {
          const count = /^Reconnecting\.\.\. (\d+)\/(\d+)$/.exec(message);
          sink.retryStart?.({
            ...(count ? { attempt: Number(count[1]), maxAttempts: Number(count[2]) } : {}),
            errorMessage: message,
          });
        } else {
          turn.error = message;
          sink.error?.(message);
        }
        return;
      }
      case "turn/completed":
        // 这条路在这条消息开始之前就结束了。
        if (absorbed) {
          this.#endedTurns.add(turnId);
          return;
        }
        turn.finishing = true;
        void this.#completeTurn(turn, record(params.turn) ?? {});
        return;
      default:
        return;
    }
  }

  /** 副智能体的工具呼叫显示在它工作的轮次，而轮次运行。 */
  #childEvent(child: CodexChild, method: string, params: Record<string, unknown>): void {
    if (method !== "item/started" && method !== "item/completed") return;
    const turn = this.#turn;
    if (!turn || turn.pending || turn.finishing || turn.signal.aborted || !turn.turnId || child.rootTurnId !== turn.turnId) return;
    const item = record(params.item);
    if (typeof item?.id !== "string" || !CHILD_ITEMS.has(String(item.type))) return;
    // 物品 IDs 是副剂的自有，因此被范围化到它的线程上。
    const scoped = { ...item, id: childItemId(child.threadId, item.id) };
    if (method === "item/started") this.#itemStarted(turn.sink, scoped, child.title);
    else this.#itemCompleted(turn.sink, scoped);
  }

  /** Async 问题就是消息。答案引导原轮次；没有 RPC 服务员可回答。 */
  #showAsyncQuestion(turn: CodexTurn, item: Record<string, unknown>): boolean {
    if (item.type !== "agentMessage" || typeof item.id !== "string") return false;
    const id = item.id;
    if (turn.asyncQuestions?.deliveries.has(id)) return true;
    if (item.delivery !== "async" || !item.questions) return false;

    let input: QuestionnaireInput;
    try {
      input = nativeQuestions(item.questions, "codex-async");
    } catch {
      // 当主机无法代表它的问题时，消息本身的文本仍然可以读取。
      return false;
    }
    const server = this.#lease!.server;
    const threadId = this.#threadId!;
    const expectedTurnId = turn.turnId!;
    const questions = turn.asyncQuestions ??= { controller: new AbortController(), deliveries: new Map(), unanswered: new Map() };
    const signal = AbortSignal.any([turn.signal, questions.controller.signal]);
    questions.deliveries.set(id, undefined);
    questions.unanswered.set(id, item);
    const showMessage = () => {
      if (questions.unanswered.delete(id)) this.#itemCompleted(turn.sink, item);
    };
    const showCard = async () => turn.sink.requestUserInput({ ...input, blocking: false }, {
      callId: id, signal, allowAutomatic: false,
      deliver: (answers) => {
        if (turn.finishing || signal.aborted) throw new Error("The Codex turn has ended");
        const text = JSON.stringify(answers.map((answer) => ({
          question: input.questions.find((question) => question.id === answer.questionId)!.prompt,
          answer: answer.label,
        })));
        const delivery = server.request<{ turnId: string }>("turn/steer", {
          threadId, expectedTurnId, input: [{ type: "text", text, text_elements: [] }],
        }).then((response) => {
          if (response.turnId !== expectedTurnId) throw new Error("Codex did not confirm the answer for this turn");
          questions.unanswered.delete(id);
        });
        questions.deliveries.set(id, delivery);
        return delivery;
      },
    });
    void showCard().then((result) => {
      if (result.cancelled) showMessage();
    }, (cause) => {
      if (!questions.unanswered.has(id)) return;
      turn.sink.error?.(String(cause));
      showMessage();
    });
    return true;
  }

  #cancelInputs(): void {
    const turn = this.#turn;
    if (turn?.asyncQuestions) {
      // 轮次结束，打开的卡片关闭。他们的消息在聊天时可以读取。
      for (const item of turn.asyncQuestions.unanswered.values()) this.#itemCompleted(turn.sink, item);
      turn.asyncQuestions.unanswered.clear();
      turn.asyncQuestions.controller.abort();
    }
    for (const controller of this.#inputRequests.values()) controller.abort();
    this.#inputRequests.clear();
  }

  /** 将使用率报告折叠成数字。 */
  #countFigures(
    turn: CodexTurn,
    last: Record<string, unknown>,
    total: Record<string, unknown> | undefined,
  ): void {
    foldUsageReport(turn.figures, last, total);
  }

  async #completeTurn(
    turn: CodexTurn,
    completed: Record<string, unknown>,
  ): Promise<void> {
    // 即将正常完成的驾驶员仍在等待确认。
    if (completed.status === "completed" && turn.asyncQuestions)
      await Promise.allSettled(turn.asyncQuestions.deliveries.values());
    if (this.#turn !== turn) return;
    this.#cancelInputs();
    // 进口图像必须在检查站和转端记录前到达共用记录。
    await Promise.all(turn.images.values());
    if (this.#turn !== turn) return;
    this.#turn = undefined;
    if (turn.turnId) this.#endedTurns.add(turn.turnId);
    for (const turnId of turn.absorbed ?? []) this.#endedTurns.add(turnId);
    // 轮次的数字用上一个报告所用的数字记录在最后信息上，一旦轮次就记录下来：产出在它持续期间的增长，所有提示的缓存份额会将其发出的请求记录下来。
    const measured = turnFiguresAt(turn.figures, Date.now());
    if (measured && turn.lastUsage)
      turn.sink.usage(
        turn.lastUsage.usage,
        turn.lastUsage.contextWindow,
        turn.lastUsage.contextTokens,
        measured,
      );
    if (completed.status === "interrupted" || turn.signal.aborted)
      turn.resolve({ status: "aborted", resumable: true });
    else if (completed.status === "failed" || turn.imageError)
      turn.resolve({
        status: "failed",
        error:
          turn.imageError ||
          codexError(record(completed.error)?.message) ||
          turn.error ||
          "Codex could not finish the turn",
        resumable: true,
      });
    else turn.resolve({ status: "completed" });
  }

  /**
   * 记录一个要求花费了多少：线程总和的增长，所以重复报告没有增加任何内容。由于线程还没有看到全部内容，就像开始它时那样，最新的要求就是花费了什么。
   */
  #countSpent(params: Record<string, unknown>, sink?: NativeTurnSink): void {
    const usage = record(params.tokenUsage);
    const last = record(usage?.last);
    const total = record(usage?.total);
    const threadId =
      typeof params.threadId === "string" ? params.threadId : this.#threadId;
    if (!total) {
      if (last) sink?.spent(codexUsage(last));
      return;
    }
    const now = codexUsage(total);
    const before =
      this.#countedTotal && this.#countedTotal.threadId === threadId
        ? this.#countedTotal.usage
        : undefined;
    this.#countedTotal = { threadId, usage: now };
    if (!sink) return;
    if (before && grewFrom(before, now)) {
      const spent = {
        input: now.input - before.input,
        output: now.output - before.output,
        cacheRead: now.cacheRead - before.cacheRead,
        cacheWrite: now.cacheWrite - before.cacheWrite,
      };
      if (spent.input + spent.output + spent.cacheRead + spent.cacheWrite > 0)
        sink.spent(spent);
    } else if (!before && last) sink.spent(codexUsage(last));
  }

  /** `label` 将启动项目的子代理名称命名，如果有的话。 */
  #itemStarted(sink: NativeTurnSink, item: Record<string, unknown>, label?: string): void {
    const id = typeof item.id === "string" ? item.id : undefined;
    if (!id) return;
    switch (item.type) {
      case "subAgentActivity": {
        if (item.kind !== "started") return;
        sink.toolCall(id, "spawn_agent", { agent: this.#tasks?.child(item.agentThreadId)?.title ?? "Codex subagent" });
        sink.toolStarted(id);
        return;
      }
      case "collabAgentToolCall": {
        const agents = (Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds : [])
          .map((threadId) => this.#tasks?.child(threadId)?.title ?? "Codex subagent");
        sink.toolCall(id, collabToolName(item.tool), {
          ...(agents.length ? { agents } : {}),
          ...(typeof item.prompt === "string" && item.prompt ? { prompt: item.prompt.slice(0, 2_000) } : {}),
        });
        sink.toolStarted(id);
        return;
      }
      case "imageGeneration":
        sink.toolCall(id, "generate_image", {
          source: "codex",
          ...(typeof item.revisedPrompt === "string"
            ? { prompt: item.revisedPrompt }
            : {}),
        });
        sink.toolStarted(id);
        return;
      case "commandExecution":
        sink.toolCall(id, "bash", { command: commandText(item.command), ...(label ? { description: label } : {}) });
        sink.toolStarted(id);
        return;
      case "fileChange": {
        const changes = Array.isArray(item.changes)
          ? (item.changes as Array<Record<string, unknown>>)
          : [];
        sink.toolCall(id, "edit", {
          ...(typeof changes[0]?.path === "string"
            ? { path: changes[0].path }
            : {}),
          ...(changes.length > 1
            ? { files: changes.map((change) => change.path) }
            : {}),
        });
        sink.toolStarted(id);
        return;
      }
      case "dynamicToolCall":
        sink.toolCall(
          id,
          this.#bridgeToolName(item.tool ?? "tool"),
          record(item.arguments) ?? {},
        );
        sink.toolStarted(id);
        return;
      case "mcpToolCall":
        sink.toolCall(
          id,
          `${String(item.server ?? "mcp")}__${String(item.tool ?? "tool")}`,
          record(item.arguments) ?? {},
        );
        sink.toolStarted(id);
        return;
      case "webSearch":
        sink.toolCall(id, "web_search", { query: String(item.query ?? "") });
        sink.toolStarted(id);
        return;
      case "contextCompaction":
        sink.compaction("start");
        return;
      default:
        return;
    }
  }

  #itemCompleted(sink: NativeTurnSink, item: Record<string, unknown>): void {
    const id = typeof item.id === "string" ? item.id : undefined;
    if (!id) return;
    switch (item.type) {
      case "subAgentActivity":
        if (item.kind !== "started") return;
        // 一些版本只释放完成的项目。汇的调试以调用 ID 开头。
        this.#itemStarted(sink, item);
        sink.toolResult(id, textResult(`Started ${this.#tasks?.child(item.agentThreadId)?.title ?? "a Codex subagent"}. Its work shows in Codex tasks.`), false);
        return;
      case "collabAgentToolCall": {
        this.#itemStarted(sink, item);
        const states = Object.entries(record(item.agentsStates) ?? {}).map(([threadId, raw]) => {
          const state = record(raw);
          const message = typeof state?.message === "string" && state.message ? `: ${state.message.slice(0, 1_000)}` : "";
          return `${this.#tasks?.child(threadId)?.title ?? threadId} ${String(state?.status ?? "unknown")}${message}`;
        });
        sink.toolResult(id, textResult(states.join("\n")), item.status === "failed");
        return;
      }
      case "imageGeneration": {
        const turn = this.#turn;
        if (
          !turn ||
          turn.finishing ||
          turn.signal.aborted ||
          turn.images.has(id)
        )
          return;
        // 一些版本只释放完成的项目。汇的调试以调用 ID 开头。
        this.#itemStarted(sink, item);
        const importing = (async () => {
          try {
            if (turn.readOnly)
              throw new Error(
                "Cannot import generated images during a planning turn",
              );
            if (item.status !== "completed" || item.failure)
              throw new Error(
                `Codex image generation failed (${String(item.status)})`,
              );
            const result = await importCodexImage(
              item,
              this.#threadId!,
              this.context,
            );
            if (this.#turn === turn && !turn.signal.aborted)
              sink.toolResult(id, result, false);
          } catch (cause) {
            if (this.#turn !== turn || turn.signal.aborted) return;
            turn.imageError = `Codex image could not be delivered: ${cause instanceof Error ? cause.message : String(cause)}`;
            sink.toolResult(id, textResult(turn.imageError), true);
          }
        })();
        turn.images.set(id, importing);
        return;
      }
      case "agentMessage":
        sink.textDone(
          id,
          typeof item.text === "string" ? item.text : undefined,
        );
        return;
      // Codex 计划在其计划模式中提出，显示为轮次计划。
      case "plan":
        if (typeof item.text === "string" && item.text.trim())
          sink.proposedPlan(id, item.text);
        return;
      case "reasoning": {
        const summary = Array.isArray(item.summary)
          ? item.summary.filter((part) => typeof part === "string").join("\n\n")
          : "";
        sink.thinkingDone(id, summary || undefined);
        return;
      }
      case "commandExecution":
        sink.toolResult(
          id,
          {
            ...textResult(typeof item.aggregatedOutput === "string" ? item.aggregatedOutput : ""),
            ...(typeof item.exitCode === "number" ? { details: { exitCode: item.exitCode } } : {}),
          },
          item.status === "failed" ||
            (typeof item.exitCode === "number" && item.exitCode !== 0) ||
            item.status === "declined",
        );
        return;
      case "fileChange": {
        const changes = Array.isArray(item.changes)
          ? (item.changes as Array<Record<string, unknown>>)
          : [];
        sink.toolResult(
          id,
          textResult(
            changes
              .map(
                (change) =>
                  `${changeKind(change.kind)} ${String(change.path ?? "")}`,
              )
              .join("\n"),
          ),
          item.status === "failed" || item.status === "declined",
        );
        return;
      }
      case "dynamicToolCall": {
        const stored = this.#turn?.bridged.take(id);
        sink.toolResult(
          id,
          stored?.result ?? dynamicResult(item.contentItems),
          stored ? stored.isError : item.success === false,
        );
        return;
      }
      case "mcpToolCall": {
        const result = record(item.result);
        sink.toolResult(
          id,
          item.error
            ? textResult(String(record(item.error)?.message ?? item.error))
            : textResult(result?.content),
          Boolean(item.error) || item.status === "failed",
        );
        return;
      }
      case "webSearch":
        sink.toolResult(
          id,
          textResult(
            Array.isArray(item.results)
              ? JSON.stringify(item.results).slice(0, 4_000)
              : "",
          ),
          false,
        );
        return;
      case "contextCompaction":
        sink.compaction("end", {});
        return;
      default:
        return;
    }
  }

  #bridgeToolName(tool: unknown): string {
    const name = String(tool ?? "");
    // 现存的本地线程仍可能称原名未加前缀。
    return name.startsWith(TOOL_PREFIX) ? name.slice(TOOL_PREFIX.length) : name;
  }

  async #request(
    method: string,
    params: Record<string, unknown>,
    requestId: string | number,
  ): Promise<unknown> {
    const child = params.threadId !== this.#threadId ? this.#tasks?.child(params.threadId) : undefined;
    if (child) return this.#childRequest(child, method, params, requestId);
    // Codex 轮次的要求本身就开始等待对话的进行。
    const agentTurn = this.#agentTurns.find((pending) => pending.turnId === params.turnId);
    const turn = agentTurn ? await agentTurn.taken : this.#turn;
    await turn?.ready;
    const matches = turn && !this.#disposed && this.#turn === turn && !turn.finishing &&
      !turn.signal.aborted && typeof turn.turnId === "string" &&
      params.threadId === this.#threadId &&
      (params.turnId === turn.turnId || (typeof params.turnId === "string" && turn.absorbed?.has(params.turnId)));
    if (method === "item/tool/call") {
      if (!matches) throw new Error("No matching turn is running");
      const callId = String(params.callId ?? "");
      const outcome = await this.context.bridge.call(
        this.#bridgeToolName(params.tool),
        params.arguments,
        callId,
        turn.signal,
      );
      if (this.#turn !== turn || turn.finishing || turn.signal.aborted)
        throw new Error("The tool's turn ended");
      turn.bridged.record(callId, outcome);
      return bridgedResponse(outcome);
    }
    if (!matches)
      return refusal(method);
    const approval = codexApproval(method, params);
    // 密封线程除了它的动态工具之外，没有其他东西。
    if (approval && this.context.sealed) return refusal(method, SEALED_DENIAL);
    if (approval) {
      // 计划从不停止问： Codex 会问什么是读书。
      if (turn.readOnly) return refusal(method, PLANNING_DENIAL);
      const decision = await turn.sink.requestApproval(approval, {
        ...(typeof params.itemId === "string" ? { callId: params.itemId } : {}),
        signal: turn.signal,
      });
      if (turn.signal.aborted || turn.finishing || this.#turn !== turn) return refusal(method);
      return codexAnswer(method, params, decision);
    }
    if (method === "item/tool/requestUserInput") {
      const input = nativeQuestions(params.questions, "codex");
      input.blocking = params.isBlocking !== false;
      const controller = new AbortController();
      this.#inputRequests.set(requestId, controller);
      try {
        const result = await turn.sink.requestUserInput(input, {
          callId: `codex:${requestId}`, signal: AbortSignal.any([turn.signal, controller.signal]),
          // App动作确认使用此协议，而无需信任的歧视性行为。
          allowAutomatic: false,
        });
        if (result.cancelled || controller.signal.aborted || turn.signal.aborted || this.#turn !== turn || turn.finishing) return { answers: {} };
        return { answers: Object.fromEntries(result.answers.map((answer) => [answer.questionId, { answers: answer.values ?? [answer.value] }])) };
      } finally {
        if (this.#inputRequests.get(requestId) === controller) this.#inputRequests.delete(requestId);
      }
    }
    if (method === "mcpServer/elicitation/request")
      return { action: "decline" };
    throw new Error(`Unsupported request ${method}`);
  }

  /**
   * 子代理的请求。它的核准在 Codex 任务中显示，在开始的回合结束后，任务会一直被回答。 OhMyGame 的工具运行在子代理工作的方向，显示其结果。
   */
  async #childRequest(
    child: CodexChild,
    method: string,
    params: Record<string, unknown>,
    requestId: string | number,
  ): Promise<unknown> {
    if (method === "item/tool/call") {
      const turn = this.#turn;
      await turn?.ready;
      const callId = childItemId(child.threadId, String(params.callId ?? ""));
      if (!turn || this.#disposed || this.#turn !== turn || turn.finishing || turn.signal.aborted || !turn.turnId || child.rootTurnId !== turn.turnId)
        return { contentItems: [{ type: "inputText", text: NO_TURN_FOR_TOOL }], success: false };
      const outcome = await this.context.bridge.call(
        this.#bridgeToolName(params.tool),
        params.arguments,
        callId,
        turn.signal,
      );
      if (this.#turn !== turn || turn.finishing || turn.signal.aborted)
        throw new Error("The tool's turn ended");
      turn.bridged.record(callId, outcome);
      return bridgedResponse(outcome);
    }
    const approval = codexApproval(method, params);
    if (approval) {
      if (this.context.sealed) return refusal(method, SEALED_DENIAL);
      if (child.readOnly) return refusal(method, PLANNING_DENIAL);
      const decision = await this.#tasks!.ask(child.threadId, requestId, approval);
      return decision ? codexAnswer(method, params, decision) : refusal(method);
    }
    // 问题需要回合自己的牌；没有这些牌的副代理就起作用了。
    if (method === "item/tool/requestUserInput") return { answers: {} };
    if (method === "mcpServer/elicitation/request") return { action: "decline" };
    throw new Error(`Unsupported request ${method}`);
  }
}

function expiredThread(cause: unknown): boolean {
  return /thread (?:not found|.*does not exist)|no rollout found|failed to (?:load|find).*rollout|not found.*thread/i.test(String(cause));
}

function interruptTurn(server: CodexAppServer, threadId: string, turnId: string): Promise<void> {
  return server.request("turn/interrupt", { threadId, turnId }, INTERRUPT_TIMEOUT_MS)
    .then(() => {}, () => {});
}

/** 命名为 Swill 的为 Codex 的自有 Skill 项，项目有自有文件；未上演的则需要用文字表示。 */
function codexInput(input: NativeTurnInput, skillsRoot?: string): Array<Record<string, unknown>> {
  const skills: Array<{ name: string; path?: string }> = [...(input.skills ?? []).map((name) => {
    const file = skillsRoot ? path.join(skillsRoot, name, "SKILL.md") : undefined;
    return { name, ...(file && existsSync(file) ? { path: file } : {}) };
  }), ...(input.projectSkills ?? []).map((skill) => ({ name: skill.name, path: skill.file }))];
  const unstaged = skills.filter((skill) => !skill.path).map((skill) => skill.name);
  return [
    { type: "text", text: unstaged.length ? `${skillInstruction(unstaged)}\n\n${input.text}` : input.text, text_elements: [] },
    ...skills.flatMap((skill) => skill.path ? [{ type: "skill", name: skill.name, path: skill.path }] : []),
    ...input.images.map((image) => ({
      type: "image",
      url: `data:${image.mimeType};base64,${image.data}`,
    })),
  ];
}

/** 命令作为人物会打入，而不使用登录 shell Codex 将其包起来。 */
function changeKind(kind: unknown): string {
  const type = record(kind)?.type;
  return type === "add" ? "Added" : type === "delete" ? "Deleted" : "Updated";
}

function dynamicResult(items: unknown): NativeToolResult {
  if (!Array.isArray(items)) return { content: [] };
  return {
    content: items.flatMap((item): NativeToolResult["content"] => {
      const value = record(item);
      if (value?.type === "inputText" && typeof value.text === "string")
        return [{ type: "text", text: value.text }];
      return [];
    }),
  };
}

function codexError(message: unknown): string {
  if (typeof message !== "string") return "";
  // Codex 通过模型服务的错误正文作为 JSON 文本通过。
  try {
    const parsed = JSON.parse(message) as { error?: { message?: unknown } };
    if (typeof parsed.error?.message === "string") return parsed.error.message;
  } catch {
    /* 纯文本 */
  }
  return message;
}

const READ_PROFILE = ":read-only";
/** 封存的线程如何回应了对超过其动态工具的请求。 */
const SEALED_DENIAL = "Only the tools OhMyGame provides are available here.";

const APPROVAL_METHODS = new Set([
  "item/commandExecution/requestApproval",
  "execCommandApproval",
  "item/fileChange/requestApproval",
  "applyPatchApproval",
  "item/permissions/requestApproval",
]);

/** 保持人物的 Codex 配置，不与 OhMyGame 发生递归连接。 */
/**
 * 人物的 Codex 配置。密封的线程需要它来关闭他们的 MCP 服务器，所以对于一个（`required`） 失败的读取会停止线程。
 */
async function readCodexConfig(
  server: CodexAppServer,
  workspacePath: string,
  required = false,
): Promise<Record<string, unknown> | undefined> {
  try {
    const read = await server.request<{ config?: Record<string, unknown> }>(
      "config/read",
      { cwd: workspacePath },
    );
    return read.config;
  } catch (cause) {
    if (required) throw cause;
    return undefined;
  }
}

async function codexConfig(
  server: CodexAppServer,
  workspacePath: string,
): Promise<Record<string, unknown>> {
  const config = await readCodexConfig(server, workspacePath);
  // 避免通过个人自己的 MCP 配置来递归重联到 OhMyGame。
  return record(record(config?.mcp_servers)?.[EXTERNAL_MCP_SERVER_NAME])
    ? { [`mcp_servers.${EXTERNAL_MCP_SERVER_NAME}.enabled`]: false }
    : {};
}

/** Codex 要求允许的，为批准卡； undefined 要求的其他要求。 */
export function codexApproval(
  method: string,
  params: Record<string, unknown>,
): ApprovalRequestDetails | undefined {
  if (!APPROVAL_METHODS.has(method)) return undefined;
  const reason =
    typeof params.reason === "string" && params.reason
      ? { reason: params.reason }
      : {};
  if (
    method === "item/commandExecution/requestApproval" ||
    method === "execCommandApproval"
  ) {
    const amendment = Array.isArray(params.proposedExecpolicyAmendment)
      ? params.proposedExecpolicyAmendment.map(String)
      : [];
    return {
      kind: "command",
      tool: "shell",
      command: commandText(params.command),
      ...reason,
      ...(record(params.networkApprovalContext) ? { network: true } : {}),
      always: amendment.length
        ? { scope: "saved", rules: [amendment.join(" ")] }
        : { scope: "session", rules: [] },
    };
  }
  if (
    method === "item/fileChange/requestApproval" ||
    method === "applyPatchApproval"
  ) {
    const root =
      typeof params.grantRoot === "string" ? params.grantRoot : undefined;
    const files = Object.keys(record(params.fileChanges) ?? {});
    return {
      kind: "file",
      tool: "apply_patch",
      ...(root ? { path: root } : {}),
      ...(!root && files.length
        ? {
            paths: files.map((file) => ({
              path: file,
              access: "write" as const,
            })),
          }
        : {}),
      ...reason,
      always: { scope: "session", rules: root ? [root] : [] },
    };
  }
  const permissions = record(params.permissions);
  const files = record(permissions?.fileSystem);
  const paths: NonNullable<ApprovalRequestDetails["paths"]> = [];
  for (const access of ["read", "write"] as const)
    for (const value of Array.isArray(files?.[access]) ? files[access] : [])
      if (typeof value === "string") paths.push({ path: value, access });
  for (const value of Array.isArray(files?.entries) ? files.entries : []) {
    const entry = record(value);
    const location = record(entry?.path);
    if (
      typeof location?.path === "string" &&
      (entry?.access === "read" || entry?.access === "write")
    )
      paths.push({ path: location.path, access: entry.access });
  }
  return {
    kind: "other",
    tool: "permissions",
    ...reason,
    ...(paths.length
      ? {
          paths: [
            ...new Map(
              paths.map((entry) => [`${entry.access}:${entry.path}`, entry]),
            ).values(),
          ],
        }
      : {}),
    ...(record(permissions?.network)?.enabled === true
      ? { network: true }
      : {}),
    always: { scope: "session", rules: [] },
  };
}

/** Codex 请求中每个请求所期望的表格中的人的答案。 */
export function codexAnswer(
  method: string,
  params: Record<string, unknown>,
  decision: ApprovalDecision,
): unknown {
  if (decision === "deny") return refusal(method);
  const always = decision === "allow-always";
  switch (method) {
    case "item/commandExecution/requestApproval": {
      const amendment = params.proposedExecpolicyAmendment;
      return {
        decision: !always
          ? "accept"
          : Array.isArray(amendment) && amendment.length
            ? {
                acceptWithExecpolicyAmendment: {
                  execpolicy_amendment: amendment,
                },
              }
            : "acceptForSession",
      };
    }
    case "execCommandApproval": {
      const amendment = params.proposedExecpolicyAmendment;
      return {
        decision: !always
          ? "approved"
          : Array.isArray(amendment) && amendment.length
            ? {
                approved_execpolicy_amendment: {
                  proposed_execpolicy_amendment: amendment,
                },
              }
            : "approved_for_session",
      };
    }
    case "item/fileChange/requestApproval":
      return { decision: always ? "acceptForSession" : "accept" };
    case "applyPatchApproval":
      return { decision: always ? "approved_for_session" : "approved" };
    default:
      // Codex 要求的就是许可，以便轮到这一轮或轮到其会话。
      return {
        permissions: record(params.permissions) ?? {},
        scope: always ? "session" : "turn",
      };
  }
}

/** 拒绝 Codex 格式中的请求。 */
function refusal(
  method: string,
  reason = "The person denied this request.",
): unknown {
  switch (method) {
    case "item/permissions/requestApproval":
      return { permissions: {}, scope: "turn" };
    case "item/tool/requestUserInput":
      return { answers: {} };
    case "mcpServer/elicitation/request":
      return { action: "decline", content: null };
    case "execCommandApproval":
    case "applyPatchApproval":
      return { decision: { denied: { rejection: reason } } };
    default:
      return { decision: "decline" };
  }
}

function codexUsage(usage: Record<string, unknown>): NativeUsage {
  const cached = number(usage.cachedInputTokens);
  return {
    input: Math.max(0, number(usage.inputTokens) - cached),
    output: number(usage.outputTokens),
    cacheRead: cached,
    cacheWrite: number(usage.cacheWriteInputTokens),
  };
}

function grewFrom(before: NativeUsage, now: NativeUsage): boolean {
  return (
    now.input >= before.input &&
    now.output >= before.output &&
    now.cacheRead >= before.cacheRead &&
    now.cacheWrite >= before.cacheWrite
  );
}

/** 子代理的物件，或工具呼叫，正如这次谈话从线程本身的描述。 */
function childItemId(threadId: string, itemId: string): string {
  return `${threadId}:${itemId}`;
}

/** Codex 的合作工具，被命名为它的模型称它们。 */
function collabToolName(tool: unknown): string {
  if (tool === "wait") return "wait_agent";
  const name = typeof tool === "string" && tool ? tool : "agent";
  return name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
}

/** Codex 收到什么呼叫 OhMyGame 之一的工具。 */
function bridgedResponse(outcome: { result: NativeToolResult; isError: boolean }): Record<string, unknown> {
  return {
    contentItems: outcome.result.content.map((part) =>
      part.type === "text"
        ? { type: "inputText", text: part.text }
        : {
            type: "inputImage",
            imageUrl: `data:${part.mimeType};base64,${part.data}`,
          },
    ),
    success: !outcome.isError,
  };
}

/** 等待 `work`，但不超过 `ms`。 */
async function bounded(work: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    work.catch(() => {}),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms);
      timer.unref?.();
    }),
  ]);
  clearTimeout(timer);
}
