import { randomUUID } from "node:crypto";
import type {
  AgentSessionEvent,
  SessionEntry,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import type {
  AgentContextUsage,
  AgentUsageLimit,
  NativeActivity,
  QuestionnaireInput,
  QuestionnaireResult,
} from "@/shared/contracts/contracts.js";
import type {
  AgentRuntimeId,
  ApprovalDecision,
  ApprovalRequestDetails,
} from "@/shared/agent/agent-runtimes.js";
import { CHECKPOINT_ENTRY, recordCheckpoint } from "@/daemon/modules/history/checkpoint-extension.js";
import type { CodingSession, CodingSessionEvent, DeliverQuestionnaireAnswers, NativeRetryDetails, SkillCatalogItem } from "@/daemon/modules/agent/agent.js";
import { handoffSummary } from "./handoff.js";
import { invokedSkills } from "./skills.js";
import type { ProjectSkill } from "./project-skills.js";
import { AGENT_TURN_ENTRY, NATIVE_API } from "./replay.js";
import { PROPOSED_PLAN_TOOL } from "./driver-context.js";

/** 记录对话分支的本地会话的自定义条目继续。 */
export const NATIVE_SESSION_ENTRY = "ohmygame-native-session";
/**
 * 存储在消息之外的编码智能体器被花费：存储的邮件包含最新的请求用于上下文表，所以加起来会再次计数请求或错过请求。
 */
export const NATIVE_USAGE_ENTRY = "ohmygame-native-usage";

export interface StoredNativeUsage extends NativeUsage {
  version: 1;
  runtime: string;
  model: string;
  /** unix milliseconds。(原始内容存档于2019-09-27)。 */
  at: number;
}

export interface StoredNativeSession {
  version: 2;
  runtime: AgentRuntimeId;
  state: "active" | "ready" | "invalid";
  sessionId?: string;
  profileId?: string;
  /** 此人阻止了这里结束的轮次，而下一条信息还没有说出来。 */
  interrupted?: true;
  /** 发送未确认的第一个用户信息。 */
  pendingUserMessageId?: string;
}

/** 智能体在被制止后继续工作时被告知什么。 */
const INTERRUPTED_NOTICE =
  "The user stopped the previous turn on purpose. A tool may have stopped partway, so check the affected files before relying on them, and do not resume the stopped work unless this message asks for it.";

/** 本地背景被删除；共享会话必须从当前分支重建。 */
export class NativeSessionExpiredError extends Error {}

export interface PromptImage {
  type: "image";
  mimeType: string;
  data: string;
}

export interface NativeTurnInput {
  text: string;
  images: PromptImage[];
  /** 规划轮次可以读取，但不能改变工作区。 */
  readOnly: boolean;
  /** 使用 `$name` 命名的人的技巧；每个智能体都以自己的方式加载。 */
  skills?: string[];
  /** 从项目本身的目录中命名技能，智能体自己加载了。 */
  projectSkills?: ProjectSkill[];
}

/** 一个工具使形状 OhMyGame 自己的工具返回，所以文物和图像也以同样的方式表现出来。 */
export interface NativeToolResult {
  content: Array<
    | { type: "text"; text: string }
    | { type: "image"; data: string; mimeType: string }
  >;
  details?: unknown;
  /** 结果是数据，匹配工具的输出计划。 */
  structuredContent?: unknown;
}

export type NativeTurnOutcome =
  | { status: "completed" }
  /**
   * `resumable` 表示适配器确认本土会话可以不交历史就接下一条消息。
   */
  | { status: "aborted"; resumable?: boolean }
  | { status: "failed"; error: string; resumable?: boolean; inputAccepted?: false };

export interface NativeUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/**
 * 协议适配器在轮次运行时报告什么。文本和推理由适配器自己的块 ID 键；工具调用会随其参数而宣布，然后由它的调用 ID 开始并完成。
 */
export interface NativeTurnSink {
  limits?(limits: AgentUsageLimit[]): void;
  text(key: string, delta: string): void;
  textDone(key: string, text?: string): void;
  thinking(key: string, delta: string): void;
  thinkingDone(key: string, text?: string): void;
  toolCall(callId: string, name: string, args: Record<string, unknown>): void;
  toolStarted(callId: string): void;
  toolUpdate(callId: string, result: NativeToolResult): void;
  toolResult(callId: string, result: NativeToolResult, isError: boolean): void;
  /** 经纪人以自己的计划模式提出的计划，谈话显示为人物阅读的计划。 */
  proposedPlan(callId: string, markdown: string): void;
  usage(
    usage: NativeUsage,
    contextWindow?: number,
    contextTokens?: number,
    /** 轮次时，自己测到的数字，一旦轮次就报告。 */
    turnFigures?: { tokensPerSecond?: number; cacheHitPercent?: number },
  ): void;
  /**
   * 自上次报告以来，在设置 ~ 使用中，每次请求或回合共花费了一次托肯。 `model` 指定了一个除轮次以外的模型，例如智能体报告使用的模型。
   */
  spent(usage: NativeUsage, model?: string): void;
  /** 显示终端错误，而适配器等待回合解决。 */
  error?(message: string): void;
  retryStart?(details: NativeRetryDetails): void;
  /** 提供者恢复流线，转过和解处理任何剩余重试。 */
  retryRecovered?(): void;
  compaction(
    phase: "start" | "end",
    result?: {
      summary?: string;
      tokensBefore?: number;
      error?: string;
      aborted?: boolean;
    },
  ): void;
  nativeSession(sessionId: string): void;
  /** 询问对象； `callId` 给调用请求的工具命名，当智能体说时。 */
  requestUserInput(
    input: QuestionnaireInput,
    options: { callId: string; signal: AbortSignal; allowAutomatic: boolean; deliver?: DeliverQuestionnaireAnswers },
  ): Promise<QuestionnaireResult>;
  requestApproval(
    details: ApprovalRequestDetails,
    options?: { callId?: string; signal?: AbortSignal },
  ): Promise<ApprovalDecision>;
}

/** 一个协议适配器： Claude 代码流-json， Codex 应用服务器或 OpenCode 服务。 */
export interface NativeDriver {
  /** 运行一个用户消息到本地回合的结束。 */
  runTurn(
    input: NativeTurnInput,
    sink: NativeTurnSink,
    signal: AbortSignal,
  ): Promise<NativeTurnOutcome>;
  interrupt(): Promise<void>;
  /**
   * 听到智能体自己开始一个轮次，比如其背景工作结束的时候；处理者说对话是否接受，然后用 `runAgentTurn` 运行。
   */
  onAgentTurn?(handler: (() => boolean) | undefined): void;
  runAgentTurn?(readOnly: boolean, sink: NativeTurnSink, signal: AbortSignal): Promise<NativeTurnOutcome>;
  /** 智能体启动的轮次是否仍在等待运行；消息的轮次是否被接收。 */
  agentTurnPending?(): boolean;
  hasBackgroundWork?(): boolean;
  nativeActivity?(): NativeActivity | undefined;
  answerNativeApproval?(requestId: string, decision: ApprovalDecision): boolean;
  cancelNativeTask?(id: string): Promise<void>;
  /** 开始智能体在它的第一回合之前，这样转动就更早开始。 */
  warm?(): Promise<void>;
  compact?(
    sink: NativeTurnSink,
    signal: AbortSignal,
    instructions?: string,
  ): Promise<void>;
  dispose(): void | Promise<void>;
}

export interface NativeSessionOptions {
  profileId?: string;
  runtime: AgentRuntimeId;
  /** 以对话为名的模型：运行时自行的模型 ID。 */
  model: string;
  nativeReasoningLevel?: string;
  sessionManager: SessionManager;
  /** 为本地会话创建适配器，如果有分支的话，该分支会继续。 */
  createDriver(
    resume: string | undefined,
    settings: { model: string; reasoningLevel?: string },
  ): NativeDriver;
  snapshotBeforeMessage?: () => Promise<string>;
  /** 下一消息必须携带的文本，例如文件被恢复的通知。 */
  turnNotice?: () => Promise<string | undefined>;
  requestUserInput: NativeTurnSink["requestUserInput"];
  requestApproval(
    details: ApprovalRequestDetails,
    toolCallId: string,
    signal?: AbortSignal,
  ): Promise<ApprovalDecision>;
  /** 按 Pi 分配的名称列出提供给智能体的 OhMyGame 工具。 */
  toolNames: readonly string[];
  setActiveTools?(names: readonly string[]): void;
  skills?: () => SkillCatalogItem[];
  /** 该项目在 `skills` 中自有技能，智能体自行加载。 */
  projectSkills?: readonly ProjectSkill[];
  /** 账户的配额窗口，每当 CLI 报告它们。 */
  onLimits?(limits: AgentUsageLimit[]): void;
  /** 账户的配额窗口，如任何谈话报告，或 CLI 的检查。 */
  accountLimits?(): AgentUsageLimit[] | undefined;
  dispose?(): void | Promise<void>;
  /** 允许在停止原生中断之前有时间。 */
  cancellationTimeoutMs?: number;
  /** CLI 在停止前可能闲置多长时间；下一个消息会恢复其原生会话。 */
  idleTimeoutMs?: number;
}

const IDLE_PROCESS_MS = 10 * 60_000;

/**
 * 由编码智能体 CLI 运行的谈话。
 * 它将对话保留在与 OhMyGame 自己的智能体文件相同的 Pi 会话文件中：每个用户消息，答案和工具结果都作为 Pi 消息存储，在为其取的检查点之后，所以对话列表，Undo，消息编辑和重启的工作相同。
 * CLI 保持了自己的上下文；存储的信息是记录，当对话移动到另一个智能体时，即是摘要的来源。
 */
interface NativeRun {
  controller: AbortController;
  done: Promise<void>;
  /** 停止一次运行是共享的：一次两次取消一次回合呼叫中止。 */
  stopping?: Promise<void>;
  /** 司机不得不关闭，因为跑车没有及时停止。 */
  forced?: boolean;
  /** 运行开始于智能体自己开始的轮次。 */
  agent?: true;
}

export class NativeCodingSession implements CodingSession {
  readonly runtime: AgentRuntimeId;
  get profileId(): string | undefined { return this.options.profileId; }
  readonly sessionManager: SessionManager;
  readonly emitsInitialUserMessage = true;
  readonly messages: unknown[] = [];
  #driver: NativeDriver;
  #listeners = new Set<(event: CodingSessionEvent) => void>();
  #followUps: Array<{ text: string; images: PromptImage[] }> = [];
  #steering: Array<{ text: string; images: PromptImage[] }> = [];
  #running?: NativeRun;
  #pendingAgentDriver?: NativeDriver;
  #scheduleAgentTurn?: (start: () => boolean) => void;
  #readOnly = false;
  #handoff: boolean;
  #nativeSessionId?: string;
  /** 下一则信息必须在停止前说轮次。 */
  #interrupted: boolean;
  #pendingUserMessageId?: string;
  /** 停止轮次的适配器因没有及时停止而关闭。 */
  #usage?: AgentContextUsage;
  #checkpointFailure?: { cause: unknown };
  #disposed = false;
  #idleTimer?: ReturnType<typeof setTimeout>;
  /** 闲置的 CLI 仍然停止；下一轮运行等待，因此两个进程永远不会共享一个本地会话。 */
  #idleStop?: Promise<void>;

  constructor(private readonly options: NativeSessionOptions) {
    this.runtime = options.runtime;
    this.sessionManager = options.sessionManager;
    this.messages.push(
      ...this.sessionManager
        .getBranch()
        .flatMap((entry) => (entry.type === "message" ? [entry.message] : [])),
    );
    const stored = latestNativeSession(
      this.sessionManager.getBranch(),
      options.runtime,
      options.profileId,
    );
    this.#nativeSessionId = stored?.sessionId;
    this.#interrupted = stored?.interrupted === true;
    this.#pendingUserMessageId = stored?.pendingUserMessageId;
    // 由另一个智能体或这个智能体在编辑或恢复之前，拥有消息的分支和该智能体的本地会话都由它所持有，并且它已经从开始的会话中返回。
    this.#handoff = !stored && hasMessages(this.sessionManager.getBranch());
    this.#driver = this.#createDriver(stored?.sessionId);
  }

  #createDriver(resume: string | undefined): NativeDriver {
    const driver = this.options.createDriver(resume, {
      model: this.options.model,
      reasoningLevel: this.options.nativeReasoningLevel,
    });
    driver.onAgentTurn?.(() => {
      if (driver !== this.#driver || this.#disposed || !driver.runAgentTurn) return false;
      this.#pendingAgentDriver = driver;
      this.#offerAgentTurn();
      return true;
    });
    return driver;
  }

  nativeActivity(): NativeActivity | undefined {
    return this.#driver.nativeActivity?.();
  }

  answerNativeApproval(requestId: string, decision: ApprovalDecision): boolean {
    return this.#driver.answerNativeApproval?.(requestId, decision) ?? false;
  }

  cancelNativeTask(id: string): Promise<void> {
    if (!this.#driver.cancelNativeTask) throw new Error("The agent has no native tasks");
    return this.#driver.cancelNativeTask(id);
  }

  subscribe(listener: (event: CodingSessionEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  onAgentTurnReady(schedule: (start: () => boolean) => void): void {
    this.#scheduleAgentTurn = schedule;
  }

  async prompt(
    prompt: string,
    options?: { images?: PromptImage[] },
  ): Promise<void> {
    if (this.#disposed) throw new Error("The agent session was closed");
    const running = this.#running;
    if (running?.agent) {
      // 智能体在这条消息即将到来时，自己开始轮次：它从那轮次之后就来了。
      await running.done;
      return this.prompt(prompt, options);
    }
    if (running) throw new Error("The agent is already running");
    const controller = new AbortController();
    let settle!: () => void;
    const done = new Promise<void>((resolve) => {
      settle = resolve;
    });
    this.#running = { controller, done };
    this.#checkpointFailure = undefined;
    try {
      const stopping = this.#takeIdleStop();
      if (stopping) await stopping;
      let next: { text: string; images: PromptImage[] } | undefined = {
        text: prompt,
        images: options?.images ?? [],
      };
      while (next && !controller.signal.aborted) {
        const failed = await this.#runMessage(
          next.text,
          next.images,
          controller.signal,
        );
        if (failed) {
          this.#followUps = [];
          this.#steering = [];
          break;
        }
        next = this.#nextMessage();
      }
    } finally {
      this.#running = undefined;
      settle();
      this.#scheduleIdleStop();
      this.#emit({ type: "agent_settled", aborted: controller.signal.aborted });
      this.#offerAgentTurn();
    }
    // 失败的快照会像 Pi 一样在智能体看到消息之前停止运行。
    const failure = this.#checkpointFailure as { cause: unknown } | undefined;
    if (failure) throw failure.cause;
  }

  /** 一旦当前运行和检查站清理完成，则开始一个单独的轮次。 */
  #offerAgentTurn(): void {
    const driver = this.#pendingAgentDriver;
    if (!driver || this.#running || this.#disposed) return;
    const start = () => {
      if (this.#pendingAgentDriver !== driver || this.#driver !== driver || this.#running || this.#disposed || !this.#agentTurnWaiting()) return false;
      this.#pendingAgentDriver = undefined;
      this.#startAgentTurn();
      return true;
    };
    if (this.#scheduleAgentTurn) this.#scheduleAgentTurn(start);
    else start();
  }

  /** 智能体开始等待谈话，除非消息的转折已经接管了。 */
  #agentTurnWaiting(): boolean {
    const driver = this.#pendingAgentDriver;
    if (driver && driver.agentTurnPending?.() === false) this.#pendingAgentDriver = undefined;
    return Boolean(this.#pendingAgentDriver);
  }

  #startAgentTurn(): void {
    const controller = new AbortController();
    let settle!: () => void;
    const done = new Promise<void>((resolve) => {
      settle = resolve;
    });
    this.#running = { controller, done, agent: true };
    this.#emit({ type: "agent_turn_start", done });
    void this.#runAgentTurn(controller.signal).finally(() => {
      this.#running = undefined;
      settle();
      this.#scheduleIdleStop();
      this.#emit({ type: "agent_settled", aborted: controller.signal.aborted });
      this.#offerAgentTurn();
    });
  }

  async #runAgentTurn(signal: AbortSignal): Promise<void> {
    clearTimeout(this.#idleTimer);
    // 轮次开始于重装，因为没有人的信息开始它。
    this.sessionManager.appendCustomEntry(AGENT_TURN_ENTRY, { version: 1 });
    this.#storeNativeState("active");
    const turn = new TurnRecorder(this, this.options.model);
    let outcome: NativeTurnOutcome;
    try {
      outcome = await this.#driver.runAgentTurn!(this.#readOnly, turn.sink(), signal);
    } catch (cause) {
      outcome = signal.aborted
        ? { status: "aborted" }
        : { status: "failed", error: cause instanceof Error ? cause.message : String(cause) };
    }
    if (signal.aborted && outcome.status === "completed") outcome = { status: "aborted", resumable: true };
    turn.finish(outcome);
    this.#interrupted = outcome.status === "aborted";
    if (outcome.status === "completed" || this.#canContinueAfter(outcome)) this.#storeNativeState("ready");
    else await this.#resetContext();
    // 消息在它跑的时候发出，在等待它，等待一个人的转折。
    let next = outcome.status === "completed" ? this.#nextMessage() : undefined;
    if (outcome.status === "failed") {
      this.#followUps = [];
      this.#steering = [];
    }
    while (next && !signal.aborted) {
      if (await this.#runMessage(next.text, next.images, signal)) {
        this.#followUps = [];
        this.#steering = [];
        break;
      }
      next = this.#nextMessage();
    }
  }

  #nextMessage(): { text: string; images: PromptImage[] } | undefined {
    if (this.#agentTurnWaiting()) return undefined;
    return this.#steering.shift() ?? this.#followUps.shift();
  }

  async followUp(prompt: string, images?: PromptImage[]): Promise<void> {
    this.#followUps.push({ text: prompt, images: images ?? [] });
  }

  async steer(prompt: string, images?: PromptImage[]): Promise<void> {
    // CLI 可以独立于守护进程独立写入。运行时提供方向盘不能提供稳定的预告快照，所以承认它下个轮次。
    this.#steering.push({ text: prompt, images: images ?? [] });
  }

  clearQueue(): { steering: string[]; followUp: string[] } {
    const followUp = this.#followUps.map((item) => item.text);
    this.#followUps = [];
    const steering = this.#steering.map((item) => item.text);
    this.#steering = [];
    return { steering, followUp };
  }

  async abort(): Promise<void> {
    this.#followUps = [];
    this.#steering = [];
    const running = this.#running;
    if (!running) return;
    running.stopping ??= this.#stop(running);
    await running.stopping;
  }

  async #stop(running: NativeRun): Promise<void> {
    running.controller.abort();
    const timeout = this.options.cancellationTimeoutMs ?? 1_500;
    await bounded(
      this.#driver.interrupt().catch(() => {}),
      timeout,
    );
    if (!(await bounded(running.done, timeout))) {
      running.forced = true;
      await this.#driver.dispose();
      await running.done;
    }
  }

  async compact(customInstructions?: string): Promise<void> {
    if (!this.#driver.compact)
      throw new Error("This agent cannot compact its context");
    if (this.#running)
      throw new Error(
        "Wait for the agent to finish before compacting the session",
      );
    // 还没有听到这种聊天的上下文（另一个智能体或账户持有）将收紧到一无所有，然后恢复到它似乎已经恢复。
    if (this.#handoff)
      throw new Error(
        "Send a message first so this agent has the conversation, then compact it",
      );
    const controller = new AbortController();
    let settle!: () => void;
    const done = new Promise<void>((resolve) => {
      settle = resolve;
    });
    this.#running = { controller, done };
    const turn = new TurnRecorder(this, this.options.model);
    this.#storeNativeState("active");
    try {
      const stopping = this.#takeIdleStop();
      if (stopping) await stopping;
      const sink = turn.sink();
      const report = sink.compaction;
      sink.compaction = (phase, result) =>
        report(phase, {
          ...result,
          ...(controller.signal.aborted ? { aborted: true } : {}),
        });
      await this.#driver.compact(sink, controller.signal, customInstructions);
      if (controller.signal.aborted) await this.#resetContext();
      else this.#storeNativeState("ready");
    } catch (cause) {
      await this.#resetContext();
      throw cause;
    } finally {
      this.#running = undefined;
      settle();
      this.#scheduleIdleStop();
      this.#offerAgentTurn();
    }
  }

  abortCompaction(): void {
    void this.abort();
  }

  getContextUsage(): AgentContextUsage | undefined {
    // 配额窗口属于账户，而不是这个对话。
    const limits = this.options.accountLimits?.();
    if (!limits?.length) return this.#usage;
    return {
      tokens: null,
      contextWindow: 0,
      percent: null,
      ...this.#usage,
      limits,
    };
  }

  async navigateTree(
    targetId: string,
  ): Promise<{ editorText?: string; cancelled: boolean }> {
    if (this.#running)
      throw new Error(
        "Wait for the current response to finish before navigating the session tree.",
      );
    const target = this.sessionManager.getEntry(targetId);
    if (!target) throw new Error(`Entry ${targetId} not found`);
    let editorText: string | undefined;
    if (target.type === "message" && target.message.role === "user") {
      editorText = contentText(target.message.content);
      if (target.parentId === null) this.sessionManager.resetLeaf();
      else this.sessionManager.branch(target.parentId);
    } else {
      this.sessionManager.branch(targetId);
    }
    // 即使一个不变的原生 ID 也可能含有被这个倒影所移除的轮次。
    await this.#resetContext();
    this.messages.splice(
      0,
      this.messages.length,
      ...this.sessionManager
        .getBranch()
        .flatMap((entry) => (entry.type === "message" ? [entry.message] : [])),
    );
    return {
      cancelled: false,
      ...(editorText !== undefined ? { editorText } : {}),
    };
  }

  setActiveToolsByName(toolNames: string[]): void {
    this.#readOnly =
      !toolNames.includes("write") &&
      !toolNames.includes("edit") &&
      !toolNames.includes("bash");
    this.options.setActiveTools?.(toolNames);
  }

  getAllTools(): Array<{ name: string }> {
    return [
      ...new Set([
        "read",
        "write",
        "edit",
        "bash",
        "grep",
        "find",
        "ls",
        ...this.options.toolNames,
      ]),
    ].map((name) => ({ name }));
  }

  getSkills(): SkillCatalogItem[] {
    return this.options.skills?.() ?? [];
  }

  dispose(): void | Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true;
    clearTimeout(this.#idleTimer);
    this.#running?.controller.abort();
    this.#listeners.clear();
    // 保留生成的 config/Skills，直到进程实际停止。
    return Promise.all([this.#idleStop, this.#driver.dispose()])
      .finally(() => this.options.dispose?.())
      .then(() => {}, () => {});
  }

  /** 记录智能体报告的内容使用情况。 */
  reportUsage(
    tokens: number | undefined,
    contextWindow: number | undefined,
  ): void {
    if (!contextWindow) return;
    this.#usage = {
      ...this.#usage,
      tokens: tokens ?? null,
      contextWindow,
      percent:
        tokens === undefined
          ? null
          : Math.min(100, (tokens / contextWindow) * 100),
    };
  }

  reportLimits(limits: AgentUsageLimit[]): void {
    this.options.onLimits?.(limits);
  }

  recordNativeSession(sessionId: string): void {
    if (sessionId === this.#nativeSessionId) return;
    this.#nativeSessionId = sessionId;
    this.sessionManager.appendCustomEntry(NATIVE_SESSION_ENTRY, {
      version: 2,
      runtime: this.runtime,
      state: "active",
      sessionId,
    } satisfies StoredNativeSession);
  }

  askUserInput(input: QuestionnaireInput, options: Parameters<NativeTurnSink["requestUserInput"]>[1]): Promise<QuestionnaireResult> {
    return this.options.requestUserInput(input, options);
  }

  async approve(
    details: ApprovalRequestDetails,
    toolCallId: string,
    signal?: AbortSignal,
  ): Promise<ApprovalDecision> {
    if (signal?.aborted || this.#disposed) return "deny";
    return this.options.requestApproval(details, toolCallId, signal);
  }

  emit(event: CodingSessionEvent): void {
    this.#emit(event);
  }

  storeMessage(message: Record<string, unknown>): void {
    this.sessionManager.appendMessage(
      message as Parameters<SessionManager["appendMessage"]>[0],
    );
    this.messages.push(message);
  }

  async #runMessage(
    text: string,
    images: PromptImage[],
    signal: AbortSignal,
  ): Promise<boolean> {
    const history = this.sessionManager.getBranch();
    if (!(await this.#storeUserMessage(text, images))) return true;
    const userMessageId = this.sessionManager.getLeafId()!;
    if (signal.aborted) return true;
    const notice = await this.options.turnNotice?.().catch(() => undefined);
    const interrupted = this.#interrupted;
    const pendingUserMessageId = this.#pendingUserMessageId ?? userMessageId;
    let wire = notice
      ? `${text}\n\nWorkspace restore notice (inspect current files before continuing):\n${notice}`
      : text;
    if (this.#interrupted) wire = `${INTERRUPTED_NOTICE}\n\n${wire}`;
    let wireImages = images;
    if (this.#pendingUserMessageId) {
      const start = history.findIndex((entry) => entry.id === this.#pendingUserMessageId);
      const pending = start < 0 ? [] : history.slice(start).flatMap((entry) =>
        entry.type === "message" && entry.message.role === "user" ? [entry.message] : []);
      if (pending.length) {
        wire = `These earlier user requests could not be confirmed as received. Read them as conversation history; the current message takes precedence:\n\n${pending.map((message) => contentText(message.content)).join("\n\n")}\n\nCurrent message:\n${wire}`;
        wireImages = [...pending.flatMap((message) => Array.isArray(message.content)
          ? message.content.filter((part): part is PromptImage => part.type === "image")
          : []), ...images];
      }
    }
    const currentPrompt = wire;
    if (this.#handoff) {
      const summary = handoffSummary(history);
      if (summary) wire = `${summary}\n\n${wire}`;
      this.#handoff = false;
    }
    const project = new Map(this.options.projectSkills?.map((skill) => [skill.name, skill]));
    const named = invokedSkills(this.#pendingUserMessageId ? wire : text, this.getSkills().map((skill) => skill.name));
    const skills = named.filter((name) => !project.has(name));
    const projectSkills = named.flatMap((name) => project.get(name) ?? []);
    const asked = { ...(skills.length ? { skills } : {}), ...(projectSkills.length ? { projectSkills } : {}) };
    // 崩溃或中断的写作绝不应留下一个更早的即时标记，声称这个本地背景仍然与分支匹配。
    this.#storeNativeState("active");
    const turn = new TurnRecorder(this, this.options.model);
    let outcome: NativeTurnOutcome;
    try {
      try {
        outcome = await this.#driver.runTurn(
          { text: wire, images: wireImages, readOnly: this.#readOnly, ...asked },
          turn.sink(),
          signal,
        );
      } catch (cause) {
        if (!(cause instanceof NativeSessionExpiredError) || signal.aborted)
          throw cause;
        await this.#resetContext();
        const summary = handoffSummary(history);
        outcome = await this.#driver.runTurn(
          {
            text: summary ? `${summary}\n\n${currentPrompt}` : currentPrompt,
            images: wireImages,
            readOnly: this.#readOnly,
            ...asked,
          },
          turn.sink(),
          signal,
        );
        this.#handoff = false;
      }
    } catch (cause) {
      outcome = signal.aborted
        ? { status: "aborted" }
        : {
            status: "failed",
            error: cause instanceof Error ? cause.message : String(cause),
          };
    }
    if (signal.aborted && outcome.status === "completed")
      outcome = { status: "aborted" };
    turn.finish(outcome);
    const unaccepted = outcome.status === "failed" && outcome.inputAccepted === false;
    this.#pendingUserMessageId = unaccepted ? pendingUserMessageId : undefined;
    this.#interrupted = outcome.status === "aborted" || (unaccepted && interrupted);
    if (outcome.status === "completed") this.#storeNativeState("ready");
    else if (this.#canContinueAfter(outcome)) {
      this.#storeNativeState("ready");
    } else await this.#resetContext();
    return outcome.status !== "completed";
  }

  /**
   * 适配器只有在知道会话可以进行另一轮时才能在停机或故障后保留上下文。强制停机仍然会使其失效。
   */
  #canContinueAfter(outcome: NativeTurnOutcome): boolean {
    return (
      outcome.status !== "completed" &&
      outcome.resumable === true &&
      !this.#running?.forced &&
      !this.#disposed &&
      !!this.#nativeSessionId
    );
  }

  #scheduleIdleStop(): void {
    clearTimeout(this.#idleTimer);
    if (this.#disposed) return;
    this.#idleTimer = setTimeout(
      () => this.#stopIdleProcess(),
      this.options.idleTimeoutMs ?? IDLE_PROCESS_MS,
    );
    this.#idleTimer.unref?.();
  }

  /**
   * 停止 CLI 消息已有一段时间没有使用。它的替换仅从下一个消息开始，并恢复同一本地会话，此会话在此有效：轮次失败，或者在停止时没有报告其结束，已经重设上下文。
   */
  #stopIdleProcess(): void {
    if (this.#running || this.#disposed) return;
    const idle = this.#driver;
    if (this.#pendingAgentDriver === idle || idle.hasBackgroundWork?.()) {
      this.#scheduleIdleStop();
      return;
    }
    this.#driver = this.#createDriver(this.#nativeSessionId);
    this.#idleStop = Promise.resolve(idle.dispose()).catch(() => {});
  }

  /** 取消闲置的停留，返回一个仍在运行的停留，如果有的话；等待什么也保持快照同步。 */
  #takeIdleStop(): Promise<void> | undefined {
    clearTimeout(this.#idleTimer);
    const stopping = this.#idleStop;
    this.#idleStop = undefined;
    return stopping;
  }

  #storeNativeState(state: StoredNativeSession["state"]): void {
    this.sessionManager.appendCustomEntry(NATIVE_SESSION_ENTRY, {
      version: 2,
      runtime: this.runtime,
      ...(this.options.profileId ? { profileId: this.options.profileId } : {}),
      state,
      ...(state !== "invalid" && this.#nativeSessionId
        ? { sessionId: this.#nativeSessionId }
        : {}),
      ...(state === "ready" && this.#interrupted
        ? { interrupted: true as const }
        : {}),
      ...(state === "ready" && this.#pendingUserMessageId
        ? { pendingUserMessageId: this.#pendingUserMessageId }
        : {}),
    } satisfies StoredNativeSession);
  }

  async #resetContext(): Promise<void> {
    this.#storeNativeState("invalid");
    this.#nativeSessionId = undefined;
    this.#interrupted = false;
    this.#pendingUserMessageId = undefined;
    this.#driver.onAgentTurn?.(undefined);
    this.#pendingAgentDriver = undefined;
    await this.#driver.dispose();
    this.#driver = this.#createDriver(undefined);
    this.#handoff = hasMessages(this.sessionManager.getBranch());
    this.#usage = undefined;
  }

  /** 在检查点后存储用户消息，如 Pi 那样。当快照失败时会错误。 */
  async #storeUserMessage(
    text: string,
    images: PromptImage[],
  ): Promise<boolean> {
    const message = {
      role: "user" as const,
      content: images.length
        ? [{ type: "text" as const, text }, ...images]
        : text,
      timestamp: Date.now(),
    };
    this.#emit({ type: "message_start", message } as AgentSessionEvent);
    const snapshot = this.options.snapshotBeforeMessage;
    if (snapshot) {
      try {
        await recordCheckpoint(
          (data) =>
            this.sessionManager.appendCustomEntry(CHECKPOINT_ENTRY, data),
          snapshot,
        );
      } catch (cause) {
        this.#checkpointFailure ??= { cause };
        return false;
      }
    }
    // 如 Pi 中，消息在存储前结束： OhMyGame 在它面前的条目中找到消息的检查点。
    this.#emit({ type: "message_end", message } as AgentSessionEvent);
    this.storeMessage(message);
    return true;
  }

  #emit(event: CodingSessionEvent): void {
    for (const listener of this.#listeners) {
      try {
        listener(event);
      } catch {
        /* 听者失其自性。 */
      }
    }
  }
}

interface ToolState {
  name: string;
  args: Record<string, unknown>;
  started: boolean;
  finished: boolean;
}

/**
 * 将适配器报告的内容转换为 Pi 的事件和消息。一个助理消息收集文本、推理和工具呼叫，直到工具运行或轮次结束；每个工具结果都是自己的消息，就像 Pi 会话一样。
 */
class TurnRecorder {
  #retrying = false;
  #assistant?: { message: AssistantRecord; blocks: Map<string, number> };
  #tools = new Map<string, ToolState>();
  /** 累积文本在工具启动前冲洗助手时幸存下来。 */
  #blockText = new Map<string, string>();
  #usage: NativeUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  /** 轮次是测量到的数字，一旦适配器在它的结尾报告它们。 */
  #turnFigures?: { tokensPerSecond?: number; cacheHitPercent?: number };

  constructor(
    private readonly session: NativeCodingSession,
    private readonly model: string,
  ) {}

  sink(): NativeTurnSink {
    return {
      limits: (limits) => this.session.reportLimits(limits),
      text: (key, delta) => this.#text("text", key, delta),
      textDone: (key, text) => this.#textDone("text", key, text),
      thinking: (key, delta) => this.#text("thinking", key, delta),
      thinkingDone: (key, text) => this.#textDone("thinking", key, text),
      toolCall: (callId, name, args) => this.#toolCall(callId, name, args),
      toolStarted: (callId) => this.#toolStarted(callId),
      toolUpdate: (callId, result) => {
        const tool = this.#tools.get(callId);
        if (!tool || tool.finished) return;
        this.#toolStarted(callId);
        this.session.emit({
          type: "tool_execution_update",
          toolCallId: callId,
          toolName: tool.name,
          args: tool.args,
          partialResult: result,
        } as AgentSessionEvent);
      },
      toolResult: (callId, result, isError) =>
        this.#toolResult(callId, result, isError),
      proposedPlan: (callId, markdown) => {
        this.#toolCall(callId, PROPOSED_PLAN_TOOL, { plan: markdown });
        this.#toolResult(callId, { content: [{ type: "text", text: "The plan is shown to the user." }] }, false);
      },
      spent: (usage, model) => {
        if (usage.input + usage.output + usage.cacheRead + usage.cacheWrite <= 0)
          return;
        this.session.sessionManager.appendCustomEntry(NATIVE_USAGE_ENTRY, {
          version: 1,
          runtime: this.session.runtime,
          model: model || this.model,
          input: usage.input,
          output: usage.output,
          cacheRead: usage.cacheRead,
          cacheWrite: usage.cacheWrite,
          at: Date.now(),
        } satisfies StoredNativeUsage);
      },
      error: (message) => {
        this.#retrying = false;
        this.session.emit({ type: "native_turn_error", message });
      },
      retryStart: (details) => {
        this.#retrying = true;
        this.session.emit({ type: "native_retry_start", ...details });
      },
      retryRecovered: () => {
        if (!this.#retrying) return;
        this.#retrying = false;
        this.session.emit({ type: "native_retry_recovered" });
      },
      usage: (usage, contextWindow, contextTokens, turnFigures) => {
        this.#usage = usage;
        if (turnFigures !== undefined) this.#turnFigures = turnFigures;
        this.session.reportUsage(
          contextTokens ?? usage.input + usage.cacheRead + usage.cacheWrite,
          contextWindow,
        );
      },
      compaction: (phase, result) => {
        if (phase === "start") {
          this.closeAssistant();
          this.session.emit({
            type: "compaction_start",
            reason: "manual",
          } as AgentSessionEvent);
        } else {
          this.session.sessionManager.appendCustomEntry(
            "ohmygame-native-compaction",
            { version: 1, ...result },
          );
          this.session.emit({
            type: "compaction_end",
            reason: "manual",
            result:
              result?.summary !== undefined ||
              result?.tokensBefore !== undefined
                ? {
                    summary: result.summary ?? "",
                    tokensBefore: result.tokensBefore ?? 0,
                  }
                : undefined,
            aborted: result?.aborted ?? false,
            willRetry: false,
            ...(result?.error ? { errorMessage: result.error } : {}),
          } as AgentSessionEvent);
        }
      },
      nativeSession: (sessionId) => this.session.recordNativeSession(sessionId),
      requestUserInput: (input, options) => this.session.askUserInput(input, options),
      requestApproval: (details, options) =>
        this.session.approve(
          details,
          options?.callId ?? this.#lastToolCallId() ?? randomUUID(),
          options?.signal,
        ),
    };
  }

  /** 结束正在处理的助理消息，如在工具运行或消息被引导之前。 */
  closeAssistant(
    stopReason: "stop" | "toolUse" | "aborted" | "error" = "toolUse",
    errorMessage?: string,
  ): void {
    const current = this.#assistant;
    if (!current) return;
    this.#assistant = undefined;
    const message = current.message;
    for (const [, index] of current.blocks) {
      const block = message.content[index];
      if (block?.type === "text")
        this.#emitUpdate(
          { type: "text_end", contentIndex: index, content: block.text },
          message,
        );
      else if (block?.type === "thinking")
        this.#emitUpdate(
          {
            type: "thinking_end",
            contentIndex: index,
            content: block.thinking,
          },
          message,
        );
    }
    message.stopReason = stopReason;
    message.usage = usageRecord(this.#usage);
    // Codex 转动的自有数字，在最后的消息上，转动离开；它的请求的跨度无法测量，因此消息会保留这些。其他的运行时间从未设置它们。
    if (this.session.runtime === "codex-cli" && this.#turnFigures !== undefined) {
      const figures = this.#turnFigures;
      if (figures.tokensPerSecond !== undefined) message.responseTokensPerSecond = figures.tokensPerSecond;
      if (figures.cacheHitPercent !== undefined) message.cacheHitPercent = figures.cacheHitPercent;
    }
    if (errorMessage) message.errorMessage = errorMessage;
    this.session.storeMessage(message as unknown as Record<string, unknown>);
    this.session.emit({
      type: "message_end",
      message,
    } as unknown as AgentSessionEvent);
  }

  finish(outcome: NativeTurnOutcome): void {
    // 智能体工具从未完成，现在无法完成。
    for (const [callId, tool] of this.#tools) {
      if (!tool.finished)
        this.#toolResult(
          callId,
          {
            content: [
              {
                type: "text",
                text:
                  outcome.status === "aborted"
                    ? "Stopped"
                    : "The agent did not finish this tool call",
              },
            ],
          },
          true,
        );
    }
    if (outcome.status === "completed") {
      // 本地循环可以在一个没有最终文本的被拒绝工具后完成。坚持终端停止，所以重新加载不会产生中断。
      if (!this.#assistant)
        this.#assistant = { message: this.#newMessage(), blocks: new Map() };
      this.closeAssistant("stop");
      return;
    }
    const stopReason = outcome.status === "aborted" ? "aborted" : "error";
    const errorMessage =
      outcome.status === "failed" ? outcome.error : undefined;
    if (!this.#assistant)
      this.#assistant = { message: this.#newMessage(), blocks: new Map() };
    this.closeAssistant(stopReason, errorMessage);
  }

  #ensureAssistant(): {
    message: AssistantRecord;
    blocks: Map<string, number>;
  } {
    if (this.#assistant) return this.#assistant;
    const message = this.#newMessage();
    this.#assistant = { message, blocks: new Map() };
    this.session.emit({
      type: "message_start",
      message,
    } as unknown as AgentSessionEvent);
    return this.#assistant;
  }

  #newMessage(): AssistantRecord {
    return {
      role: "assistant",
      content: [],
      api: NATIVE_API,
      provider: this.session.runtime,
      model: this.model,
      usage: usageRecord(this.#usage),
      stopReason: "stop",
      timestamp: Date.now(),
    };
  }

  #text(kind: "text" | "thinking", key: string, delta: string): void {
    if (!delta) return;
    const current = this.#ensureAssistant();
    const blockKey = `${kind}:${key}`;
    this.#blockText.set(
      blockKey,
      (this.#blockText.get(blockKey) ?? "") + delta,
    );
    let index = current.blocks.get(blockKey);
    if (index === undefined) {
      index = current.message.content.length;
      current.message.content.push(
        kind === "text"
          ? { type: "text", text: "" }
          : { type: "thinking", thinking: "" },
      );
      current.blocks.set(blockKey, index);
      this.#emitUpdate(
        {
          type: kind === "text" ? "text_start" : "thinking_start",
          contentIndex: index,
        },
        current.message,
      );
    }
    const block = current.message.content[index];
    if (block?.type === "text") block.text += delta;
    else if (block?.type === "thinking") block.thinking += delta;
    this.#emitUpdate(
      {
        type: kind === "text" ? "text_delta" : "thinking_delta",
        contentIndex: index,
        delta,
      },
      current.message,
    );
  }

  #textDone(kind: "text" | "thinking", key: string, text?: string): void {
    const blockKey = `${kind}:${key}`;
    const seen = this.#blockText.get(blockKey) ?? "";
    let index = this.#assistant?.blocks.get(blockKey);
    if (index === undefined) {
      // 消息被冲入工具后，最终的全文事件可以到达。只有未见的后缀属于新的助手区段。
      const unseen = text?.startsWith(seen) ? text.slice(seen.length) : text;
      if (!unseen) return;
      if (text !== undefined && !text.startsWith(seen))
        this.#blockText.delete(blockKey);
      this.#text(kind, key, unseen);
      index = this.#assistant?.blocks.get(blockKey);
      if (index === undefined) return;
    }
    const current = this.#assistant!;
    const block = current.message.content[index];
    if (block?.type === "text" || block?.type === "thinking") {
      const content = block.type === "text" ? block.text : block.thinking;
      // 较早的部分可能已经存储在工具之前的消息中。
      const prefixLength =
        (this.#blockText.get(blockKey)?.length ?? content.length) -
        content.length;
      const final = text !== undefined ? text.slice(prefixLength) : content;
      if (block.type === "text") block.text = final;
      else block.thinking = final;
      this.#emitUpdate(
        {
          type: kind === "text" ? "text_end" : "thinking_end",
          contentIndex: index,
          content: final,
        },
        current.message,
      );
      if (text !== undefined) this.#blockText.set(blockKey, text);
    }
    current.blocks.delete(blockKey);
  }

  #toolCall(callId: string, name: string, args: Record<string, unknown>): void {
    if (this.#tools.has(callId)) return;
    const current = this.#ensureAssistant();
    const index = current.message.content.length;
    const toolCall = {
      type: "toolCall" as const,
      id: callId,
      name,
      arguments: args,
    };
    current.message.content.push(toolCall);
    this.#tools.set(callId, { name, args, started: false, finished: false });
    this.#emitUpdate(
      { type: "toolcall_start", contentIndex: index },
      current.message,
    );
    this.#emitUpdate(
      { type: "toolcall_end", contentIndex: index, toolCall },
      current.message,
    );
  }

  #toolStarted(callId: string): void {
    const tool = this.#tools.get(callId);
    if (!tool || tool.started) return;
    this.closeAssistant("toolUse");
    tool.started = true;
    this.session.emit({
      type: "tool_execution_start",
      toolCallId: callId,
      toolName: tool.name,
      args: tool.args,
    } as AgentSessionEvent);
  }

  #toolResult(
    callId: string,
    result: NativeToolResult,
    isError: boolean,
  ): void {
    const tool = this.#tools.get(callId);
    if (!tool || tool.finished) return;
    this.#toolStarted(callId);
    tool.finished = true;
    this.session.emit({
      type: "tool_execution_end",
      toolCallId: callId,
      toolName: tool.name,
      result,
      isError,
    } as AgentSessionEvent);
    this.session.storeMessage({
      role: "toolResult",
      toolCallId: callId,
      toolName: tool.name,
      content: result.content,
      ...(result.details !== undefined ? { details: result.details } : {}),
      isError,
      timestamp: Date.now(),
    });
  }

  #lastToolCallId(): string | undefined {
    return [...this.#tools].findLast(([, tool]) => !tool.finished)?.[0];
  }

  #emitUpdate(
    assistantMessageEvent: Record<string, unknown>,
    message: AssistantRecord,
  ): void {
    this.session.emit({
      type: "message_update",
      message,
      assistantMessageEvent: { ...assistantMessageEvent, partial: message },
    } as unknown as AgentSessionEvent);
  }
}

type AssistantBlock =
  | { type: "text"; text: string }
  | { type: "thinking"; thinking: string }
  | {
      type: "toolCall";
      id: string;
      name: string;
      arguments: Record<string, unknown>;
    };

interface AssistantRecord {
  role: "assistant";
  content: AssistantBlock[];
  api: string;
  provider: string;
  model: string;
  usage: ReturnType<typeof usageRecord>;
  stopReason: string;
  errorMessage?: string;
  timestamp: number;
  /** 当适配器在它的结尾报告一个时，轮次的速度是测量的（Codex）。 */
  responseTokensPerSecond?: number;
  /** 当适配器报告一个（Codex）时，轮次的标志加权缓存命中。 */
  cacheHitPercent?: number;
}

function usageRecord(usage: NativeUsage) {
  return {
    input: usage.input,
    output: usage.output,
    cacheRead: usage.cacheRead,
    cacheWrite: usage.cacheWrite,
    totalTokens:
      usage.input + usage.output + usage.cacheRead + usage.cacheWrite,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

export function latestNativeSession(
  entries: readonly SessionEntry[],
  runtime: AgentRuntimeId,
  profileId?: string,
): StoredNativeSession | undefined {
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index];
    // 只有一个可制备的轮次锚定时上下文。后期的 Pi/native 消息、 紧凑或模型切换意味着锚定时。
    if (
      entry?.type === "message" ||
      entry?.type === "compaction" ||
      entry?.type === "model_change"
    )
      return undefined;
    if (entry?.type !== "custom" || entry.customType !== NATIVE_SESSION_ENTRY)
      continue;
    const data = entry.data as Partial<StoredNativeSession> | undefined;
    // 另一智能体的后期会议意味着这位智能体的前期会议没有看到后来发生的事情。
    if (
      data?.version !== 2 ||
      data.state !== "ready" ||
      typeof data.sessionId !== "string" ||
      !data.sessionId
    )
      return undefined;
    return data.runtime === runtime && (data.profileId ?? "system") === (profileId ?? "system")
      ? {
          version: 2,
          runtime,
          state: "ready",
          sessionId: data.sessionId,
          ...(data.interrupted === true ? { interrupted: true as const } : {}),
          ...(typeof data.pendingUserMessageId === "string"
            ? { pendingUserMessageId: data.pendingUserMessageId }
            : {}),
        }
      : undefined;
  }
  return undefined;
}

/** `work` 是否在 `timeout` 毫秒内和解。 */
export async function bounded(
  work: Promise<unknown>,
  timeout: number,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work.then(() => true),
      new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), timeout);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function hasMessages(entries: readonly SessionEntry[]): boolean {
  return entries.some((entry) => entry.type === "message");
}

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((part) =>
      part &&
      typeof part === "object" &&
      (part as { type?: unknown }).type === "text"
        ? [String((part as { text?: unknown }).text ?? "")]
        : [],
    )
    .join("");
}
