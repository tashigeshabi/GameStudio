import {
  createAgentSession,
  createBashToolDefinition,
  DefaultResourceLoader,
  estimateTokens,
  loadSkills,
  ModelRuntime,
  parseSkillBlock,
  SessionManager,
  SettingsManager,
  stripFrontmatter,
  type AgentSessionEvent,
  type SessionEntry,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import path from "node:path";
import { promptContextLabels, splitPromptContext, withProjectDesignContext } from "./prompt-context.js";
import { gameDesignMetadata } from "@/daemon/modules/project/game-design-context.js";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createTrackedWriteTool, fileChangeMetadata } from "@/daemon/modules/history/file-line-changes.js";
import { readWorkspaceNotice } from "@/daemon/modules/project/workspace-notice.js";
import type { PromptSource, AgentContextUsage, AgentMessagePhase, AgentReasoningLevel, AgentStatus, CheckpointChangeItem, ConversationAgentState, ConversationAttachment, NativeActivity, PendingPrompt, PlanState, PluginMention, PromptMode, ProjectAgentActivity, ProjectState, PromptImage, PromptReference, QuestionnaireAnswer, QuestionnaireQuestion, QuestionnaireInput, QuestionnaireResponse, QuestionnaireResult, ResponsesTransportMode, ThreadItem, ThreadItemError, ToolArtifact, TurnChanges } from "@/shared/contracts/contracts.js";
import { hasPluginMentionToken, parsePluginMentions, serializePluginMentions } from "@/shared/plugins/plugins.js";
import type { RuntimeEventBus } from "@/shared/contracts/events.js";
import { terminalAgentItemId } from "@/shared/agent/turns.js";
import type { AgentRuntimeId, ApprovalDecision, ApprovalRequestDetails } from "@/shared/agent/agent-runtimes.js";
import { NATIVE_FAST_MODE_ENTRY, NATIVE_REASONING_ENTRY, savedConversationReasoningLevel, type StoredConversation } from "@/daemon/modules/chat/conversations.js";
import { AGENT_TURN_ENTRY, handoffCharacterBudget, isNativeAssistant, replayNativeMessages, type NativeHandoffMemo } from "@/daemon/agent-runtimes/replay.js";
import { codingAgentHandoff, createHistoryTool, HISTORY_GUIDANCE, RECALL_HISTORY } from "@/daemon/agent-runtimes/history.js";
import { PROPOSED_PLAN_TOOL } from "@/daemon/agent-runtimes/driver-context.js";
import { invokedSkills } from "@/daemon/agent-runtimes/skills.js";
import {
  ensureOhMyGamePiEnvironment,
  withoutOhMyGameManagedPiPackages,
} from "@/daemon/pi-agent.js";
import { mcpToolInput, parseMcpToolIdentity } from "@/shared/contracts/mcp.js";
import type { PluginSkillRegistration } from "@/daemon/modules/plugin/plugin-runtime.js";
import { toolHooksExtension, type HostedToolHooks } from "./tool-hooks.js";
import { appendSystemPromptForProject, type AgentPromptProject } from "./agent-prompts.js";
import { openRouterAttributionExtension } from "@/daemon/providers/openrouter-attribution.js";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import type { PluginMcpHost } from "@/daemon/modules/plugin/plugin-mcp-host.js";
import { projectProcessEnvironment } from "@/daemon/modules/project/project-process.js";
import { createProviderImageReadTool, installDeepSeekImageFiles } from "@/daemon/providers/deepseek-image-files.js";
import { SessionImages } from "./session-images.js";
import { installSessionImageRequests } from "./session-image-requests.js";
import { boundToolOutput, MAX_TOOL_OUTPUT } from "./tool-output.js";
import { shutDownExtensionsOnDispose } from "./session-shutdown.js";
import { AGENT_ERROR_ENTRY, assistantMessageError, normalizeAgentError, thrownAgentError } from "./agent-errors.js";
import {
  CHECKPOINT_ENTRY, CHECKPOINT_RESTORED_ENTRY, CHECKPOINT_UNDONE_ENTRY, TURN_END_ENTRY, checkpointExtension, parseStoredCheckpoint, parseStoredCheckpointUndone, parseStoredTurnEnd, turnRange,
  type StoredCheckpointUndone, type StoredTurnEnd, type TurnRange,
} from "@/daemon/modules/history/checkpoint-extension.js";
import { normalizeAssistantMessage, normalizeAssistantText, AssistantTextStreamNormalizer } from "./assistant-thinking.js";

export type NativeRetryDetails = Pick<Extract<ThreadItem, { type: "retry" }>, "attempt" | "maxAttempts" | "delayMs"> & { errorMessage: string };

export type CodingSessionEvent = AgentSessionEvent
  | ({ type: "native_retry_start" } & NativeRetryDetails)
  | { type: "native_retry_recovered" }
  | { type: "native_turn_error"; message: string }
  /** 编码智能体自己开始一个转动； `done` 运行开始后会结算。 */
  | { type: "agent_turn_start"; done: Promise<void> };

export interface CodingSession {
  readonly messages: readonly unknown[];
  readonly model?: RuntimeModel;
  /** 运行此会话的编码智能体 CLI； OhMyGame 的自身智能体缺席。 */
  readonly runtime?: AgentRuntimeId;
  readonly profileId?: string;
  /** 是否为它的初始用户消息发送了 message_start。 */
  readonly emitsInitialUserMessage?: boolean;
  readonly sessionManager?: Pick<SessionManager, "appendCustomEntry" | "appendModelChange" | "appendThinkingLevelChange" | "buildSessionContext" | "getBranch"> & Partial<Pick<SessionManager, "branch">>;
  /**
   * 开始轮次。 `context` 是 Pi 仅听到的轮次，如计划模式的指令：它与个人信息相邻，永远不会进入，所以对话只显示他们写了什么。本地智能体在他们自己的计划模式中计划，不需要任何信息。
   */
  prompt(prompt: string, options?: { images?: PiPromptImage[]; context?: string }): Promise<void>;
  followUp?(prompt: string, images?: PiPromptImage[]): Promise<unknown>;
  steer?(prompt: string, images?: PiPromptImage[]): Promise<unknown>;
  compact?(customInstructions?: string): Promise<unknown>;
  abortCompaction?(): void;
  onAgentTurnReady?(schedule: (start: () => boolean) => void): void;
  getContextUsage?(): AgentContextUsage | undefined;
  nativeActivity?(): NativeActivity | undefined;
  answerNativeApproval?(requestId: string, decision: ApprovalDecision): boolean;
  cancelNativeTask?(id: string): Promise<void>;
  clearQueue?(): { steering: string[]; followUp: string[] };
  navigateTree?(targetId: string, options?: { summarize?: boolean }): Promise<{ editorText?: string; cancelled: boolean }>;
  abort(): Promise<void>;
  dispose(): void | Promise<void>;
  subscribe(listener: (event: CodingSessionEvent) => void): () => void;
  setModel?(model: RuntimeModel): Promise<void>;
  readonly thinkingLevel?: AgentReasoningLevel;
  setThinkingLevel?(level: AgentReasoningLevel): void;
  setActiveToolsByName?(toolNames: string[]): void;
  getAllTools?(): Array<{ name: string }>;
  getSkills?(): SkillCatalogItem[];
}

/** 谈话目前分支没有这样的检查站。 */
export class CheckpointNotFoundError extends Error {
  constructor() {
    super("Checkpoint not found");
  }
}

export interface SkillCatalogItem {
  name: string;
  description: string;
  pluginDisplayName?: string;
  marketplaceDisplayName?: string;
  /** 从项目自己的目录，对话的编码智能体读取。 */
  fromProject?: true;
}

interface PiPromptImage {
  type: "image";
  mimeType: string;
  data: string;
}

export type RuntimeModel = NonNullable<ReturnType<ModelRuntime["getModel"]>>;

/**
 * 一些 OpenAI - 兼容端点在拒绝可选响应 API `prompt_cache_options` 字段的同时广告了 GPT - 5.6 模式。保留即时缓存键，但避免提供商特有的选择进入，直到通过端点可以建立兼容性。
 */
export function compatibleRuntimeModel(model: RuntimeModel): RuntimeModel {
  const compat = model.compat as (RuntimeModel["compat"] & { supportsExplicitPromptCacheMode?: boolean }) | undefined;
  if (model.api !== "openai-responses" || !compat?.supportsExplicitPromptCacheMode) return model;
  return {
    ...model,
    compat: {
      ...model.compat,
      supportsExplicitPromptCacheMode: false,
    },
  };
}

export type AgentRunResult = "completed" | "cancelled";
type CompactRunOutcome = { status: AgentRunResult } | { status: "failed"; cause: unknown };
export type SessionFactory = (project: ProjectState, conversation: StoredConversation) => Promise<CodingSession>;

/**
 * `clearedBefore`，当给出时，是项目文件历史被清除之前的时间：在它说之前开始的轮次，因为其变化的快照已经消失。
 */
export function conversationItems(
  entries: readonly SessionEntry[],
  markInterrupted = true,
  clearedBefore?: number,
  includeFullToolOutput = false,
): ThreadItem[] {
  const items: ThreadItem[] = [];
  const tools = new Map<string, Extract<ThreadItem, { type: "dynamicToolCall" | "mcpToolCall" }>>();
  const checkpointIndices = new Map<string, number>();
  const checkpointTimes = new Map<string, number>();
  const planCalls = new Set<string>();
  const questionnaireCalls = new Map<string, Extract<ThreadItem, { type: "userInputRequest" }>>();
  let turnId: string | undefined;
  let turnFinished = true;
  let lastTimestamp: number | undefined;
  let storedPrompt: StoredPromptDetails | undefined;
  let checkpointId: string | undefined;

  for (const entry of entries) {
    if (entry.type === "compaction") {
      const compactedAt = Date.parse(entry.timestamp);
      items.push({
        id: entry.id,
        turnId: turnId ?? entry.id,
        type: "contextCompaction",
        status: "completed",
        summary: entry.summary,
        tokensBefore: entry.tokensBefore,
        ...(Number.isFinite(compactedAt) ? { timestamp: compactedAt } : {}),
      });
      continue;
    }
    if (entry.type === "model_change") {
      if (turnId) {
        const modelChangedAt = Date.parse(entry.timestamp);
        items.push({
          id: entry.id,
          turnId: entry.id,
          type: "modelChange",
          model: { provider: entry.provider, id: entry.modelId },
          ...(Number.isFinite(modelChangedAt) ? { timestamp: modelChangedAt } : {}),
        });
      }
      continue;
    }
    if (entry.type === "custom" && entry.customType === USER_PROMPT_ENTRY) {
      storedPrompt = parseStoredPromptDetails(entry.data);
      continue;
    }
    if (entry.type === "custom" && entry.customType === CHECKPOINT_ENTRY) {
      // 短片是在随后的用户信息之前拍摄的。
      checkpointId = parseStoredCheckpoint(entry.data) ? entry.id : undefined;
      if (checkpointId) checkpointTimes.set(checkpointId, Date.parse(entry.timestamp));
      continue;
    }
    if (entry.type === "custom" && entry.customType === CHECKPOINT_RESTORED_ENTRY) {
      // 检查站所属的信息不再在这个分支上。
      checkpointId = undefined;
      continue;
    }
    if (entry.type === "custom" && entry.customType === TURN_END_ENTRY) {
      // 条目中列出了已列出信息的检查站；接下来的信息与其无关。
      const end = parseStoredTurnEnd(entry.data);
      const index = (end && checkpointIndices.get(end.checkpoint)) ?? -1;
      const item = items[index];
      // 镜头是在进入前写成的，所以一个轮次，其进入时间比之前的清晰时间要长。
      const taken = end ? checkpointTimes.get(end.checkpoint) : undefined;
      const cleared = taken !== undefined && clearedBefore !== undefined && taken < clearedBefore;
      if (end && item?.type === "userMessage") items[index] = { ...item, changes: { files: end.files, ...(end.items ? { items: end.items } : {}), ...(cleared ? { cleared: true } : {}) } };
      continue;
    }
    if (entry.type === "custom" && entry.customType === CHECKPOINT_UNDONE_ENTRY) {
      const undone = parseStoredCheckpointUndone(entry.data);
      const index = (undone && checkpointIndices.get(undone.checkpoint)) ?? -1;
      const item = items[index];
      // 最后的轮次会说明它的状况：一个留下文件的，直到后来的又把这些文件放回去。
      if (undone && item?.type === "userMessage" && item.changes) {
        const pending = undone.reapply === undefined || Object.keys(undone.reapply).length > 0;
        items[index] = { ...item, changes: { files: item.changes.files, ...(item.changes.items ? { items: item.changes.items } : {}), ...(item.changes.cleared ? { cleared: true } : {}), ...(pending ? { undone: true, ...(undone.kept > 0 ? { kept: undone.kept } : {}) } : {}) } };
      }
      continue;
    }
    if (entry.type === "custom" && entry.customType === AGENT_ERROR_ENTRY) {
      const data = record(entry.data);
      const storedError = record(data?.error);
      if (data?.version !== 1 || typeof storedError?.message !== "string") continue;
      if (data.beforeUserMessage === true) {
        turnId = entry.id;
        storedPrompt = undefined;
        checkpointId = undefined;
      } else turnId ??= entry.id;
      const error = normalizeAgentError(storedError.message, storedError.diagnostics);
      const previous = items.findLastIndex((item) => item.turnId === turnId && item.type === "agentMessage");
      const item = items[previous];
      if (item?.type === "agentMessage" && item.status === "failed") items[previous] = { ...item, error };
      else items.push({ id: entry.id, turnId, type: "agentMessage", text: "", status: "failed", error, timestamp: Date.parse(entry.timestamp) });
      turnFinished = true;
      continue;
    }
    if (entry.type === "custom" && entry.customType === AGENT_TURN_ENTRY) {
      if (record(entry.data)?.version !== 1) continue;
      turnId = entry.id;
      turnFinished = false;
      storedPrompt = undefined;
      checkpointId = undefined;
      continue;
    }
    if (entry.type === "custom" && entry.customType === "ohmygame-user-input") {
      const data = record(entry.data);
      const item = record(data?.item);
      if (data?.version === 1 && item?.type === "userInputRequest" && typeof item.requestId === "string" &&
        ["completed", "cancelled", "failed"].includes(String(item.status))) {
        const parsed = questionnaireThreadItem(turnId ?? entry.id, item.requestId, item, Date.parse(entry.timestamp));
        const result = questionnaireResult({ details: { cancelled: item.status !== "completed", answers: item.answers ?? [], autoAnswered: item.autoAnswered } });
        if (parsed && result) items.push({ ...parsed, id: entry.id, status: item.status as "completed" | "cancelled" | "failed", answers: result.answers, ...(result.autoAnswered ? { autoAnswered: true } : {}) });
      }
      continue;
    }
    if (entry.type === "custom" && entry.customType === "ohmygame-approval") {
      const data = record(entry.data);
      const item = record(data?.item);
      if (data?.version === 1 && item?.type === "approvalRequest" && item.status !== "inProgress" && record(item.request)) {
        items.push({ ...item, id: entry.id, turnId: turnId ?? entry.id, timestamp: Date.parse(entry.timestamp) } as ThreadItem);
      }
      continue;
    }
    if (entry.type === "custom" && entry.customType === "ohmygame-native-compaction") {
      const data = record(entry.data);
      if (data?.version === 1) items.push({ id: entry.id, turnId: turnId ?? entry.id, type: "contextCompaction", status: data.aborted ? "cancelled" : data.error ? "failed" : "completed", ...(typeof data.summary === "string" ? { summary: data.summary } : {}), ...(typeof data.tokensBefore === "number" ? { tokensBefore: data.tokensBefore } : {}), ...(typeof data.error === "string" ? { error: normalizeAgentError(data.error) } : {}), timestamp: Date.parse(entry.timestamp) });
      continue;
    }
    if (entry.type !== "message") continue;
    const message = entry.message;
    const timestamp = messageTime(entry);
    if (timestamp !== undefined) lastTimestamp = timestamp;
    if (message.role === "user") {
      turnId = entry.id;
      turnFinished = false;
      const parsed = parseUserPrompt(textContent(message.content));
      const details = storedPrompt?.wirePromptHash === promptHash(textContent(message.content)) ? storedPrompt : undefined;
      storedPrompt = undefined;
      const checkpoint = checkpointId;
      checkpointId = undefined;
      const images = imageContent(message.content);
      const text = details?.prompt ?? parsed.text;
      const mentions = details?.mentions ?? parsed.mentions;
      const attachments = details?.attachments ?? parsed.attachments;
      const contexts = promptContextLabels(details?.attachmentContext ?? parsed.attachmentContext);
      if (text || images.length > 0 || attachments.length > 0 || contexts.length > 0) {
        if (checkpoint && !checkpointIndices.has(checkpoint)) checkpointIndices.set(checkpoint, items.length);
        items.push({ id: entry.id, turnId, type: "userMessage", text, ...(details?.source ? { source: details.source } : {}), ...(mentions.length ? { mentions } : {}), ...(images.length ? { images } : {}), ...(attachments.length ? { attachments } : {}), ...(contexts.length ? { contexts } : {}), ...(checkpoint ? { checkpointId: checkpoint } : {}), timestamp });
        if (images.length) items.push({ id: `${entry.id}:images`, turnId, type: "imageRead", count: images.length, status: "completed", timestamp });
      }
      continue;
    }
    if (message.role === "assistant") {
      turnId ??= entry.id;
      let hasAssistantText = false;
      for (const [index, content] of message.content.entries()) {
        if (content.type === "thinking") {
          const thinking = content.thinking.trim();
          if (thinking) {
            items.push({
              id: `${entry.id}:thinking:${index}`,
              turnId,
              type: "reasoning",
              text: thinking,
              status: "completed",
              timestamp,
            });
          }
        } else if (content.type === "text" && content.text) {
          const text = normalizeAssistantText(content.text);
          if (!text) continue;
          hasAssistantText = true;
          const phase = assistantMessagePhase(content, message.stopReason);
          items.push({
            id: `${entry.id}:assistant:${index}`,
            turnId,
            type: "agentMessage",
            ...(phase === "final_answer" && (message.stopReason === "stop" || message.stopReason === "length") ? { branchEntryId: entry.id } : {}),
            text,
            status: threadItemStatus(message.stopReason),
            ...(phase ? { phase } : {}),
            timestamp,
            ...(message.stopReason === "error" ? { error: assistantMessageError(message) } : {}),
          });
        } else if (content.type === "toolCall") {
          if (content.name === "update_plan") {
            planCalls.add(content.id);
            continue;
          }
          if (content.name === PROPOSED_PLAN_TOOL) {
            const item = proposedPlanItem(turnId, content.id, content.arguments);
            if (item) items.push({ ...item, timestamp });
            continue;
          }
          if (content.name === "questionnaire") {
            const item = questionnaireThreadItem(turnId, content.id, content.arguments, timestamp);
            if (item) {
              questionnaireCalls.set(content.id, item);
              items.push(item);
            }
            continue;
          }
          const args = toolArguments(content.name, content.arguments);
          const mcp = parseMcpToolIdentity(content.name, args);
          const tool: Extract<ThreadItem, { type: "dynamicToolCall" | "mcpToolCall" }> = mcp ? {
            id: `${entry.id}:tool:${content.id}`,
            turnId,
            type: "mcpToolCall",
            toolCallId: content.id,
            ...mcp,
            status: "inProgress",
            arguments: mcpToolInput(args),
            timestamp,
          } : {
            id: `${entry.id}:tool:${content.id}`,
            turnId,
            type: "dynamicToolCall",
            toolCallId: content.id,
            tool: content.name,
            status: "inProgress",
            arguments: args,
            timestamp,
          };
          tools.set(content.id, tool);
          items.push(tool);
        }
      }
      if (!hasAssistantText && (message.stopReason === "error" || message.stopReason === "aborted")) {
        items.push({
          id: `${entry.id}:assistant`,
          turnId,
          type: "agentMessage",
          text: "",
          status: threadItemStatus(message.stopReason),
          timestamp,
          ...(message.stopReason === "error" ? { error: assistantMessageError(message) } : {}),
        });
      }
      if (message.stopReason !== "toolUse") turnFinished = true;
      continue;
    }
    if (message.role === "toolResult") {
      const questionnaire = questionnaireCalls.get(message.toolCallId);
      if (questionnaire) {
        const result = questionnaireResult(message);
        const completed: typeof questionnaire = message.isError
          ? { ...questionnaire, status: "failed", error: normalizeAgentError(toolOutput(message).output || "Questionnaire failed"), timestamp }
          : result?.cancelled
            ? { ...questionnaire, status: "cancelled", answers: [], timestamp }
            : { ...questionnaire, status: "completed", ...(result ? { answers: result.answers, ...(result.autoAnswered ? { autoAnswered: true } : {}) } : {}), timestamp };
        questionnaireCalls.set(message.toolCallId, completed);
        const index = items.findIndex((item) => item.id === completed.id);
        if (index >= 0) items[index] = completed;
        continue;
      }
      if (planCalls.has(message.toolCallId)) {
        if (message.isError) continue;
        const plan = toolPlan(message);
        if (plan && turnId) {
          const item: ThreadItem = { id: `${turnId}:plan`, turnId, type: "plan", plan, timestamp };
          const index = items.findIndex((candidate) => candidate.id === item.id);
          if (index < 0) items.push(item);
          else items[index] = item;
        }
        continue;
      }
      const tool = tools.get(message.toolCallId);
      if (tool) {
        tool.status = message.isError ? "failed" : "completed";
        tool.timestamp = timestamp;
        const result = toolOutput(message, includeFullToolOutput);
        if (result.output) tool.output = result.output;
        if (result.truncated) tool.truncated = true;
        if (result.artifact) tool.artifact = result.artifact;
        if (result.images?.length) tool.images = result.images;
        if (tool.type === "dynamicToolCall" && result.exitCode !== undefined) tool.exitCode = result.exitCode;
        if (tool.type === "dynamicToolCall" && result.lineChanges) tool.lineChanges = result.lineChanges;
        if (tool.type === "dynamicToolCall" && result.fileDiff) tool.fileDiff = result.fileDiff;
      }
    }
  }

  if (markInterrupted && turnId && !turnFinished) {
    items.push({ id: `${turnId}:interrupted`, turnId, type: "agentMessage", text: "", status: "interrupted", timestamp: lastTimestamp });
  }

  return items.map((item) => {
    if (!markInterrupted) return item;
    if ((item.type === "dynamicToolCall" || item.type === "mcpToolCall") && item.status === "inProgress") {
      return { ...item, status: "failed" };
    }
    if (item.type === "userInputRequest" && item.status === "inProgress") {
      return { ...item, status: "failed", error: normalizeAgentError("Questionnaire interrupted") };
    }
    return item;
  });
}

function messageTime(entry: Extract<SessionEntry, { type: "message" }>): number | undefined {
  const messageTimestamp = (entry.message as { timestamp?: unknown }).timestamp;
  if (typeof messageTimestamp === "number" && Number.isFinite(messageTimestamp)) return messageTimestamp;
  const entryTimestamp = Date.parse(entry.timestamp);
  return Number.isFinite(entryTimestamp) ? entryTimestamp : undefined;
}

interface AgentManagerOptions {
  questionTimeoutSeconds?: () => number;
  onActivityChange?: () => void;
  createSession?: SessionFactory;
  /** 对话开始前的技能清单，这取决于其智能体。 */
  loadSkills?: (project: ProjectState, conversation: StoredConversation) => Promise<SkillCatalogItem[]>;
  activeToolNames?: (mode: PromptMode, session: CodingSession) => string[];
  onRunCompleted?: (project: ProjectState) => void;
  onRunFinished?: (project: ProjectState, conversationId: string) => Promise<void>;
  /** 告诉一旦运行的轮次关闭：运行结束和文件的转折如何改变。 */
  onTurnEnded?: (project: ProjectState, end: { conversationId: string; status: "completed" | "failed" | "cancelled"; changes: CheckpointChangeItem[] }) => void;
  /** 告诉大家，每一次对话都改变，现在是否达到使用限制，它是否可以继续。 */
  onLimitChange?: (projectId: string, conversationId: string, limitReached: boolean) => void;
  /** 取下关闭一个轮次的快照，并计算两个快照之间不同的文件。 */
  checkpoints?: {
    snapshot(project: ProjectState): Promise<string>;
    changed(project: ProjectState, from: string, to: string): Promise<TurnChanges>;
  };
  errorDiagnostics?: () => NonNullable<ThreadItemError["diagnostics"]>;
  /** 告诉了给 MCP 服务器的呼叫失败时，因此运行的插件可以登录它。 */
  onMcpToolFailed?: (server: string, tool: string, message: string) => void;
}

interface UndoneChanges {
  /** 工作区的快照恰好是在倒数之前。 */
  previous: string;
  /** 被放回去的路径。 */
  changed: string[];
  /** 原样留下的路。 */
  conflicts: string[];
  reapply?: Record<string, string>;
  kept?: number;
}

interface ManagedSession {
  session: CodingSession;
  unsubscribe: () => void;
  lastUsed: number;
  designContext?: string;
  runtimeRevision?: number;
}

interface ActiveTurn {
  project: ProjectState;
  projectId: string;
  conversationId: string;
  turnId: string;
  /** 检查点在本回合的用户信息之前，一旦有一个。 */
  checkpointId?: string;
  /** 运行的每个用户消息都有一个，顺序。未定义快照失败的地方，因此前轮次没有已知的结束。 */
  checkpoints: Array<{ id: string; commit: string } | undefined>;
  /** 此回合用户消息启动时的会话最后一个条目。 */
  entryBeforeMessage?: string;
  /** 运行已经结束，只有它的结束仍在记录中。 */
  ended?: boolean;
  /** 在编辑最后消息之前的对话条目，直至编辑消息开始。 */
  left?: readonly SessionEntry[];
  prompt: string;
  source?: PromptSource;
  /** 编码智能体开始这个轮次本身，所以没有信息显示此人的转折开始。 */
  initiator?: "agent";
  /** Codex 已经开始另一回合了。关闭后再接它。 */
  nextAgentTurn?: () => boolean;
  mentions: PluginMention[];
  images: PromptImage[];
  references: PromptReference[];
  attachmentContext: string;
  attachments: ConversationAttachment[];
  mode: PromptMode;
  conversation: StoredConversation;
  status: Extract<AgentStatus, "running" | "cancelling">;
  assistantItemIds: Map<number, string>;
  assistantTextNormalizers: Map<number, AssistantTextStreamNormalizer>;
  completedAssistantIndexes: Set<number>;
  assistantSequence: number;
  thinkingItemId?: string;
  thinkingSequence: number;
  preparingToolItemIds: Map<number, string>;
  toolItemIds: Map<string, string>;
  retryItemId?: string;
  userMessageStarted?: boolean;
  lastError?: ThreadItemError;
  retryAttempts?: number;
  items: Map<string, ThreadItem>;
  startedEventId?: number;
  startedAt?: number;
}

interface QueuedPrompt extends PendingPrompt {
  wirePrompt: string;
  attachmentContext: string;
  queuedEventId: number;
}

interface PendingApproval {
  item: Extract<ThreadItem, { type: "approvalRequest" }>;
  resolve: (decision: ApprovalDecision) => void;
  removeAbortListener?: () => void;
}

export type DeliverQuestionnaireAnswers = (answers: QuestionnaireAnswer[]) => Promise<void>;

interface PendingQuestionnaire {
  deliver?: DeliverQuestionnaireAnswers;
  delivering?: boolean;
  timer?: ReturnType<typeof setTimeout>;
  persist: boolean;
  item: Extract<ThreadItem, { type: "userInputRequest" }>;
  resolve: (result: QuestionnaireResult) => void;
  reject: (cause: Error) => void;
  removeAbortListener?: () => void;
}

export class AgentManager {
  readonly #sessions = new Map<string, ManagedSession>();
  readonly #sessionLoads = new Map<string, Promise<ManagedSession>>();
  readonly #activeTurns = new Map<string, ActiveTurn>();
  readonly #agentStates = new Map<string, ConversationAgentState>();
  readonly #runs = new Set<Promise<AgentRunResult>>();
  readonly #pendingPrompts = new Map<string, QueuedPrompt[]>();
  readonly #steeringPrompts = new Map<string, QueuedPrompt[]>();
  readonly #queueMutations = new Map<string, Promise<void>>();
  readonly #revisions = new Set<string>();
  /** 正在存档会话文件的对话。没有同时加载、 提示或更改它们。 */
  readonly #archiving = new Set<string>();
  /** 进展变化到闲置对话会话（其模式，计划或上下文），通过对话。 */
  readonly #sessionChanges = new Map<string, number>();
  readonly #sessionDisposals = new Map<CodingSession, Promise<void>>();
  /** 继续关闭会议，通过对话，一个新的会议等待，所以老的最后一篇文章是第一位的。 */
  readonly #conversationDisposals = new Map<string, Promise<void>>();
  /** 正在更改文件恢复、 撤销或退置的项目。无法同时启动。 */
  readonly #puttingBack = new Set<string>();
  /**
   * 转换编码智能体程序本身开始，而其项目无法启动，只能通过对话。启动时会像一个信息需要等待一样。
   */
  readonly #deferredAgentTurns = new Map<string, { projectId: string; conversationId: string; start: () => boolean }>();
  readonly #turnEndsRecorded = new Map<string, number>();
  readonly #questionnaires = new Map<string, Map<string, PendingQuestionnaire>>();
  /** 批准编码智能体正在等待，通过谈话然后请求。 */
  readonly #approvals = new Map<string, Map<string, PendingApproval>>();
  readonly #invalidatedProjects = new Set<string>();
  readonly #runtimeRevisions = new Map<AgentRuntimeId, number>();
  #idleSessionSweep?: ReturnType<typeof setInterval>;
  #closing = false;

  constructor(
    private readonly events: RuntimeEventBus,
    private readonly options: AgentManagerOptions = {},
  ) {}

  agentState(conversation: StoredConversation): ConversationAgentState {
    return this.#agentStates.get(conversationKey(conversation.summary.projectId, conversation.summary.id)) ?? { status: "idle" };
  }

  projectActivity(): ProjectAgentActivity[] {
    const statuses = new Map<string, ProjectAgentActivity["status"]>();
    for (const active of this.#activeTurns.values()) {
      // 已经结束的竞选不再有效，尽管轮到它了。
      if (!active.ended && statuses.get(active.projectId) !== "running") statuses.set(active.projectId, active.status);
    }
    return [...statuses].map(([projectId, status]) => ({ projectId, status }));
  }

  setModel(
    projectId: string,
    conversationId: string,
    model: RuntimeModel,
    persist: () => void,
  ): Promise<void> {
    return this.#changing(conversationKey(projectId, conversationId), () => this.#setModel(projectId, conversationId, model, persist));
  }

  async #setModel(
    projectId: string,
    conversationId: string,
    model: RuntimeModel,
    persist: () => void,
  ): Promise<void> {
    const key = conversationKey(projectId, conversationId);
    if (this.#activeTurns.get(key)?.ended) await this.#turnClosed(key);
    if (this.#activeTurns.has(key) || this.#revisions.has(key)) throw new Error("Wait for the agent to finish before changing models");
    const managed = this.#sessions.get(key);
    if (!managed) {
      // 最后一个会话的写法在设置被存储之前就放走了。
      await this.#conversationDisposals.get(key);
      persist();
      return;
    }
    if (!managed.session.setModel) throw new Error("The current agent session cannot change models");
    await managed.session.setModel(compatibleRuntimeModel(model));
  }

  /**
   * 让我们去掉闲会话，编码智能体在其设置改变后运行，因此每个会话中的下一个消息会随它们开始并恢复其本地会话。一旦当前会话关闭，就会释放一个忙会话。
   */
  releaseRuntimeSessions(runtime: AgentRuntimeId): void {
    this.#runtimeRevisions.set(runtime, (this.#runtimeRevisions.get(runtime) ?? 0) + 1);
    for (const [key, managed] of this.#sessions)
      if (
        managed.session.runtime === runtime &&
        !this.#activeTurns.has(key) &&
        !this.#revisions.has(key) &&
        !this.#sessionLoads.has(key)
      )
        this.#forgetConversation(key);
  }

  /** startup/work 期间拒绝更改，然后在目录更改或去时停止配置文件的闲置进程。 */
  async releaseAccountProfileSessions(runtime: AgentRuntimeId, profileId: string): Promise<void> {
    const matches = (session: CodingSession) => session.runtime === runtime && (session.profileId ?? "system") === profileId;
    const sessions = [...this.#sessions].filter(([, managed]) => matches(managed.session));
    await Promise.all(sessions.flatMap(([key]) => this.#activeTurns.get(key)?.ended ? [this.#turnClosed(key)] : []));
    // 未构建的会话尚未披露其账户。一旦启动完成，将重试。
    if (this.#sessionLoads.size || sessions.some(([key]) => this.#activeTurns.has(key) || this.#revisions.has(key)))
      throw new Error("Wait for the agent to finish before changing this account configuration");
    await Promise.all(sessions.map(([key]) => this.#forgetConversation(key)));
    await Promise.all([...this.#sessionDisposals].flatMap(([session, stopped]) => matches(session) ? [stopped] : []));
  }

  /** 运行对话的加载会话的编码智能体，如果有的话； undefined 用于 OhMyGame 的自有智能体。 */
  sessionRuntime(projectId: string, conversationId: string): AgentRuntimeId | undefined {
    return this.#sessions.get(conversationKey(projectId, conversationId))?.session.runtime;
  }

  /**
   * 让我们开始对话的会话，这样下一个消息开始一个为模型 `persist` 商店，比如当一个对话在 OhMyGame 自己的智能体和编码智能体之间移动，或者在编码智能体之间移动。
   */
  replaceSession(projectId: string, conversationId: string, persist: () => void): Promise<void> {
    return this.#changing(conversationKey(projectId, conversationId), () => this.#replaceSession(projectId, conversationId, persist));
  }

  async #replaceSession(projectId: string, conversationId: string, persist: () => void): Promise<void> {
    const key = conversationKey(projectId, conversationId);
    if (this.#activeTurns.get(key)?.ended) await this.#turnClosed(key);
    if (this.#activeTurns.has(key) || this.#revisions.has(key) || this.#sessionLoads.has(key)) throw new Error("Wait for the agent to finish before changing models");
    // 旧的会话的最后一篇稿子是在模型存储之前来的。
    await this.#forgetConversation(key);
    persist();
  }

  /**
   * 让我们去闲聊的会话，在 `move` 存档文件时保留它，所以之间没有快速或会话负载开始。
   */
  async release(projectId: string, conversationId: string, move: () => Promise<void>): Promise<void> {
    const key = conversationKey(projectId, conversationId);
    if (this.#archiving.has(key)) throw new Error(ARCHIVING);
    if (this.#activeTurns.get(key)?.ended) await this.#turnClosed(key);
    if (this.#archiving.has(key) || this.#activeTurns.has(key) || this.#revisions.has(key) || this.#sessionLoads.has(key) || this.#sessionChanges.has(key) || this.pendingPrompts(projectId, conversationId).length) {
      throw new Error("Wait for the agent to finish before archiving this conversation");
    }
    this.#archiving.add(key);
    try {
      // 扩展名可能仍然会写入文件，因为文件会关闭。
      await this.#forgetConversation(key);
      await this.#conversationDisposals.get(key);
      await move();
    } finally {
      this.#archiving.delete(key);
    }
  }

  setReasoningLevel(
    projectId: string,
    conversationId: string,
    level: AgentReasoningLevel,
    persist: () => void,
  ): Promise<AgentReasoningLevel | undefined> {
    return this.#changing(conversationKey(projectId, conversationId), () => this.#setReasoningLevel(projectId, conversationId, level, persist));
  }

  async #setReasoningLevel(
    projectId: string,
    conversationId: string,
    level: AgentReasoningLevel,
    persist: () => void,
  ): Promise<AgentReasoningLevel | undefined> {
    const key = conversationKey(projectId, conversationId);
    if (this.#activeTurns.get(key)?.ended) await this.#turnClosed(key);
    if (this.#activeTurns.has(key) || this.#revisions.has(key)) throw new Error("Wait for the agent to finish before changing reasoning");
    const managed = this.#sessions.get(key);
    if (!managed) {
      // 最后一个会话的写法在设置被存储之前就放走了。
      await this.#conversationDisposals.get(key);
      persist();
      return undefined;
    }
    if (!managed.session.setThinkingLevel) {
      throw new Error("The current agent session cannot change reasoning");
    }
    managed.session.setThinkingLevel(level);
    return managed.session.thinkingLevel ?? level;
  }

  compact(
    project: ProjectState,
    conversation: StoredConversation,
    customInstructions?: string,
  ): Promise<{ turnId: string; result: Promise<AgentRunResult> }> {
    return this.#changing(conversationKey(project.id, conversation.summary.id), () => this.#compact(project, conversation, customInstructions));
  }

  async #compact(
    project: ProjectState,
    conversation: StoredConversation,
    customInstructions?: string,
  ): Promise<{ turnId: string; result: Promise<AgentRunResult> }> {
    const key = conversationKey(project.id, conversation.summary.id);
    if (this.#activeTurns.get(key)?.ended) await this.#turnClosed(key);
    if (this.#activeTurns.has(key) || this.#revisions.has(key)) {
      throw new Error("Wait for the agent to finish before compacting the session");
    }
    const managed = await this.#getSession(project, conversation);
    if (this.#activeTurns.has(key) || this.#revisions.has(key)) {
      throw new Error("Wait for the agent to finish before compacting the session");
    }
    if (!managed.session.compact) throw new Error("The current agent session cannot compact context");

    const turnId = randomUUID();
    const active: ActiveTurn = {
      project,
      projectId: project.id,
      conversationId: conversation.summary.id,
      turnId,
      prompt: "",
      mentions: [],
      images: [],
      references: [],
      attachmentContext: "",
      attachments: [],
      mode: "normal",
      conversation,
      status: "running",
      assistantItemIds: new Map(),
      assistantTextNormalizers: new Map(),
      completedAssistantIndexes: new Set(),
      assistantSequence: 0,
      thinkingSequence: 0,
      preparingToolItemIds: new Map(),
      toolItemIds: new Map(),
      items: new Map(),
      checkpoints: [],
    };
    this.#activeTurns.set(key, active);
    this.#setState(project.id, conversation.summary.id, { status: "running" });

    let run: Promise<AgentRunResult>;
    const execution = managed.session.compact(customInstructions).then(() => "completed" as const);
    run = execution.then(
      (result) => {
        this.#finishCompact(project, active, run, { status: result });
        return result;
      },
      (cause) => {
        if (isCancelling(active)) {
          this.#finishCompact(project, active, run, { status: "cancelled" });
          return "cancelled" as const;
        }
        this.#finishCompact(project, active, run, { status: "failed", cause });
        throw cause;
      },
    );
    this.#runs.add(run);
    void run.catch(() => {});
    return { turnId, result: run };
  }

  async contextUsage(project: ProjectState, conversation: StoredConversation, { loadSession = true } = {}): Promise<AgentContextUsage | undefined> {
    const managed = this.#sessions.get(conversationKey(project.id, conversation.summary.id))
      ?? (loadSession ? await this.#getSession(project, conversation) : undefined);
    return managed?.session.getContextUsage?.();
  }

  async skills(project: ProjectState, conversation: StoredConversation): Promise<SkillCatalogItem[]> {
    const existing = this.#sessions.get(conversationKey(project.id, conversation.summary.id));
    if (existing) return existing.session.getSkills?.() ?? [];
    if (this.options.loadSkills) return this.options.loadSkills(project, conversation);
    const managed = await this.#getSession(project, conversation);
    return managed.session.getSkills?.() ?? [];
  }

  prompt(
    project: ProjectState,
    conversation: StoredConversation,
    prompt: string,
    references: PromptReference[] = [],
    images: PromptImage[] = [],
    mode: PromptMode = "normal",
    mentions: PluginMention[] = [],
    turnId = randomUUID(),
    attachmentContext = "",
    attachments: ConversationAttachment[] = [],
    source?: PromptSource,
  ): { turnId: string; queued: boolean; result?: Promise<AgentRunResult | void> } {
    if (!prompt.trim() && images.length === 0 && !attachmentContext.trim()) throw new Error("Prompt must not be empty");
    if (this.#closing) throw new Error("Agent manager is closing");
    const key = conversationKey(project.id, conversation.summary.id);
    if (this.#archiving.has(key)) throw new Error(ARCHIVING);
    const active = this.#activeTurns.get(key);
    if (source && this.isProjectBusy(project.id)) throw new Error("Wait for the project to finish before sending a plugin message");
    if (active?.ended) {
      // 对话读作闲话，所以这是一条新跑的讯息，而不是一个在结束的跑步中排队的讯息。它会等待在对话的队列中，在关闭轮次的突变后，然后被当成是一瞬间发送的。
      const taken = this.#withQueueMutation(key, async () => {
        // 无法关闭的轮次仍然存在，然后没有开始。
        if (this.#activeTurns.get(key) === active) throw new Error("Agent run is no longer active");
        const next = this.prompt(project, conversation, prompt, references, images, mode, mentions, turnId, attachmentContext, attachments);
        // 一条在新运行后面排队的消息等待此队列的后期突变，因此此命令被移交，而不在此等待。
        return { followUp: next.queued ? next.result : undefined };
      });
      return { turnId, queued: true, result: taken.then(({ followUp }) => followUp) };
    }
    // 恢复、撤销或撤回文件时，无论要求哪个对话，任何回合都不得编写文件。
    if (this.#puttingBack.has(project.id)) throw new Error(PUTTING_BACK);
    if (this.#revisions.has(key)) throw new Error("A message edit is already starting in this conversation");
    if (!active && this.options.checkpoints && this.isProjectBusy(project.id)) throw new Error("Wait for the other conversation in this project to finish");
    if (active) {
      if (mode !== "normal") throw new Error("Wait for the agent to finish before changing plan mode");
      if (active.status === "cancelling") throw new Error("Wait for the agent to stop");
      const result = this.#withQueueMutation(key, async () => {
        const managedDesign = this.#sessions.get(key);
        const metadata = await gameDesignMetadata(project, Boolean(managedDesign?.designContext));
        if (managedDesign) managedDesign.designContext = metadata;
        const privateContext = withProjectDesignContext(attachmentContext, metadata);
        const wirePrompt = `${promptWithReferences(serializePluginMentions(prompt, mentions), references)}${privateContext}`;
        const event = this.events.publish(
          project.id,
          "prompt.queued",
          { prompt, ...(mentions.length ? { mentions } : {}), references, ...(images.length ? { images } : {}), ...(attachments.length ? { attachments } : {}) },
          { conversationId: conversation.summary.id, turnId },
          images.length ? { prompt, references } : undefined,
        );
        const queued = { turnId, prompt, mentions, references, images, attachments, attachmentContext: privateContext, wirePrompt, queuedEventId: event.id };
        this.#pendingPrompts.set(key, [...(this.#pendingPrompts.get(key) ?? []), queued]);
        const unqueue = () => {
          const pending = this.#pendingPrompts.get(key) ?? [];
          this.#pendingPrompts.set(key, pending.filter((item) => item.turnId !== turnId));
          this.events.publish(project.id, "prompt.removed", {}, { conversationId: conversation.summary.id, turnId });
        };
        try {
          const managed = await this.#getSession(project, conversation);
          const current = this.#activeTurns.get(key);
          if (!current || current.status !== "running") {
            throw new Error("Agent run is no longer active");
          }
          if (!current.ended) {
            if (!managed.session.followUp) throw new Error("The current agent session cannot queue follow-ups");
            await managed.session.followUp(wirePrompt, images.length ? images.map(toPiImage) : undefined);
            return {};
          }
        } catch (cause) {
          unqueue();
          throw cause;
        }
        // 运行结束于消息正在到这里的途中，因此没有运行时间排队。它被看作一个新运行的信息，等待变异关闭轮次。运行结束于此，因此它的结果是交接的，而不是等待在这里。
        unqueue();
        return { held: this.prompt(project, conversation, prompt, references, images, mode, mentions, turnId, attachmentContext, attachments).result };
      });
      return { turnId, queued: true, result: result.then(({ held }) => held) };
    }

    this.#pendingPrompts.delete(key);
    return { turnId, queued: false, result: this.#startPrompt(project, conversation, prompt, references, images, turnId, undefined, mode, mentions, attachmentContext, attachments, undefined, source) };
  }

  async reviseLast(
    project: ProjectState,
    conversation: StoredConversation,
    prompt: string,
    validateReference: (reference: PromptReference) => Promise<PromptReference>,
    // 输入框中的模式，所以编辑或重试运行计划切换显示的方式。
    mode: PromptMode = "normal",
  ): Promise<{ turnId: string; result: Promise<AgentRunResult> }> {
    if (!prompt.trim()) throw new Error("Prompt must not be empty");
    const key = conversationKey(project.id, conversation.summary.id);
    if (this.#activeTurns.get(key)?.ended) await this.#turnClosed(key);
    if (this.#closing) throw new Error("Agent manager is closing");
    if (this.#puttingBack.has(project.id)) throw new Error(PUTTING_BACK);
    if (this.options.checkpoints && this.isProjectBusy(project.id)) throw new Error("Wait for the project agent to finish");
    if (this.#activeTurns.has(key) || this.#revisions.has(key)) {
      throw new Error("Wait for the agent to finish before editing a message");
    }
    if ((this.#pendingPrompts.get(key)?.length ?? 0) > 0 || (this.#steeringPrompts.get(key)?.length ?? 0) > 0) {
      throw new Error("Remove queued messages before editing a message");
    }

    this.#revisions.add(key);
    let navigated = false;
    try {
      const previous = lastUserPrompt(project, conversation.sessionPath);
      if (!previous) throw new Error("There is no user message to edit");
      const references = await Promise.all(previous.references.map(validateReference));
      const managed = await this.#getSession(project, conversation);
      if (!managed.session.navigateTree) throw new Error("The current agent session cannot edit messages");
      const left = managed.session.sessionManager?.getBranch() ?? [];
      const navigation = await managed.session.navigateTree(previous.id, { summarize: false });
      if (navigation.cancelled) throw new Error("Message edit was cancelled");
      navigated = true;

      const turnId = randomUUID();
      return {
        turnId,
        result: this.#startPrompt(
          project,
          conversation,
          prompt,
          references,
          previous.images,
          turnId,
          "last-turn",
          mode,
          previous.mentions.filter((mention) => hasPluginMentionToken(prompt, mention)),
          previous.attachmentContext,
          previous.attachments,
          left,
        ),
      };
    } catch (cause) {
      if (navigated && !this.#activeTurns.has(key)) this.#forgetConversation(key);
      throw cause;
    } finally {
      this.#revisions.delete(key);
      this.#flushInvalidatedProject(project.id);
    }
  }

  /**
   * 将工作区和对话放回用户信息被取为检查点之前。 `restoreFiles` 将工作区恢复为快照，并在完成文件操作前坚持倒转。
   */
  async restoreCheckpoint(
    project: ProjectState,
    conversation: StoredConversation,
    checkpointId: string,
    restoreFiles: (commit: string, rewind: (previous: string) => Promise<void>) => Promise<unknown>,
  ): Promise<void> {
    await this.turnsClosed(project.id);
    if (this.#closing) throw new Error("Agent manager is closing");
    const key = conversationKey(project.id, conversation.summary.id);
    if (this.#puttingBack.has(project.id)) throw new Error(PUTTING_BACK);
    // 任何关于项目的对话都可能改变同一个工作区。
    if (this.isProjectBusy(project.id)) throw new Error("Wait for the agent to finish before restoring");
    if ((this.#pendingPrompts.get(key)?.length ?? 0) > 0 || (this.#steeringPrompts.get(key)?.length ?? 0) > 0) {
      throw new Error("Remove queued messages before restoring");
    }

    this.#revisions.add(key);
    this.#puttingBack.add(project.id);
    try {
      const { session } = await this.#getSession(project, conversation);
      const sessionManager = session.sessionManager;
      const navigate = session.navigateTree?.bind(session);
      const selectBranch = sessionManager?.branch?.bind(sessionManager);
      if (!navigate || !selectBranch || !sessionManager) throw new Error("The current agent session cannot restore checkpoints");
      const branch = sessionManager.getBranch();
      const index = branch.findIndex((entry) => entry.id === checkpointId);
      const entry = branch[index];
      const checkpoint = entry?.type === "custom" && entry.customType === CHECKPOINT_ENTRY ? parseStoredCheckpoint(entry.data) : undefined;
      const message = checkpoint && branch.slice(index + 1).find((candidate) => candidate.type === "message" && candidate.message.role === "user");
      const originalLeaf = branch.at(-1)?.id;
      if (!checkpoint || !message || !originalLeaf) throw new CheckpointNotFoundError();

      await restoreFiles(checkpoint.commit, async (undo) => {
        try {
          // Pi 不从当前叶子上导航。中断的回答后，用户信息本身可以是该叶子；选择其检查点。
          const target = branch.at(-1) === message ? checkpointId : message.id;
          const navigation = await navigate(target, { summarize: false });
          if (navigation.cancelled) throw new Error("Restore was cancelled");
          // Pi 只移动回内存；移动后的一个条目也使得对话在磁盘上的结束。
          sessionManager.appendCustomEntry(CHECKPOINT_RESTORED_ENTRY, { version: 1, checkpoint: checkpointId, undo });
          carryTurnEnds(sessionManager, branch);
        } catch (cause) {
          try {
            selectBranch(originalLeaf);
          } catch (rollback) {
            throw new AggregateError([cause, rollback], "Could not restore the conversation after a failed rewind");
          } finally {
            this.#forgetConversation(key);
          }
          throw cause;
        }
      });
      this.options.onLimitChange?.(project.id, conversation.summary.id, false);
    } finally {
      this.#revisions.delete(key);
      this.#puttingBack.delete(project.id);
      this.#flushInvalidatedProject(project.id);
    }
  }

  /**
   * 收回轮次时的更改文件，并按原样离开对话。 `undo` 将范围的文件放回并返回它所改变的路径和它所留下的路径。
   */
  async undoCheckpoint(
    project: ProjectState,
    conversation: StoredConversation,
    checkpointId: string,
    undo: (range: TurnRange, state?: StoredCheckpointUndone) => Promise<UndoneChanges>,
    direction: "undo" | "reapply" = "undo",
  ): Promise<UndoneChanges> {
    await this.turnsClosed(project.id);
    if (this.#closing) throw new Error("Agent manager is closing");
    const key = conversationKey(project.id, conversation.summary.id);
    if (this.#puttingBack.has(project.id)) throw new Error(PUTTING_BACK);
    // 任何关于项目的对话都可能改变同一个工作区。
    if (this.isProjectBusy(project.id)) throw new Error("Wait for the agent to finish before undoing");
    this.options.onLimitChange?.(project.id, conversation.summary.id, false);

    this.#revisions.add(key);
    this.#puttingBack.add(project.id);
    try {
      const { session } = await this.#getSession(project, conversation);
      const sessionManager = session.sessionManager;
      const branch = sessionManager?.getBranch();
      const range = branch && turnRange(branch, checkpointId);
      if (!sessionManager || !range) throw new CheckpointNotFoundError();

      const records = branch!
        .flatMap((entry) =>
          entry.type === "custom" &&
          entry.customType === CHECKPOINT_UNDONE_ENTRY
            ? [parseStoredCheckpointUndone(entry.data)]
            : [],
        )
        .filter(
          (entry): entry is StoredCheckpointUndone =>
            entry?.checkpoint === checkpointId,
        );
      const last = records.at(-1);
      const state = last && {
        ...last,
        ...(last.reapply === undefined
          ? { previous: records[0]!.previous }
          : {}),
      };
      if (direction === "reapply" && !state)
        throw new Error("There are no undone changes to reapply");
      const result = await undo(range, state);
      const pending = new Map(
        Object.entries(result.reapply ?? state?.reapply ?? {}),
      );
      if (direction === "undo")
        for (const file of result.changed) {
          // 文件及其子孙不能来自不兼容的快照。在 file/folder 替换上重复撤消将取代整个形状。
          for (const pendingPath of pending.keys())
            if (
              pendingPath.startsWith(`${file}/`) ||
              file.startsWith(`${pendingPath}/`)
            )
              pending.set(pendingPath, result.previous);
          pending.set(file, result.previous);
        }
      else if (result.reapply === undefined)
        for (const file of result.changed) pending.delete(file);
      const reapply = Object.fromEntries(pending);
      const kept = result.kept ?? (pending.size ? result.conflicts.length : 0);
      // 仅满足文件而留下的撤销无法消除任何内容，并且可以再次要求。
      if (result.changed.length > 0 || result.conflicts.length === 0) {
        const undone: StoredCheckpointUndone = { version: 1, checkpoint: checkpointId, previous: result.previous, kept, reapply };
        sessionManager.appendCustomEntry(CHECKPOINT_UNDONE_ENTRY, undone);
      }
      return { ...result, reapply, kept };
    } finally {
      this.#revisions.delete(key);
      this.#puttingBack.delete(project.id);
      this.#flushInvalidatedProject(project.id);
    }
  }

  /**
   * 将工作区放回一个已中断的恢复或撤销开始的地方。这不是对话本身的行为，并且把它们都留在原地。 `restoreFiles` 恢复工作区。
   */
  async restoreUnfinished(project: ProjectState, restoreFiles: () => Promise<void>): Promise<void> {
    await this.turnsClosed(project.id);
    if (this.#closing) throw new Error("Agent manager is closing");
    if (this.#puttingBack.has(project.id)) throw new Error(PUTTING_BACK);
    if (this.isProjectBusy(project.id)) throw new Error("Wait for the agent to finish before restoring");

    this.#puttingBack.add(project.id);
    try {
      await restoreFiles();
    } finally {
      this.#puttingBack.delete(project.id);
      this.#flushInvalidatedProject(project.id);
    }
  }

  #startPrompt(
    project: ProjectState,
    conversation: StoredConversation,
    prompt: string,
    references: PromptReference[],
    images: PromptImage[],
    turnId: string,
    revision?: "last-turn",
    mode: PromptMode = "normal",
    mentions: PluginMention[] = [],
    attachmentContext = "",
    attachments: ConversationAttachment[] = [],
    left?: readonly SessionEntry[],
    source?: PromptSource,
  ): Promise<AgentRunResult> {

    const active: ActiveTurn = {
      project,
      projectId: project.id,
      conversationId: conversation.summary.id,
      turnId,
      prompt,
      source,
      mentions,
      images,
      references,
      attachmentContext,
      attachments,
      mode,
      conversation,
      status: "running",
      assistantItemIds: new Map(),
      assistantTextNormalizers: new Map(),
      completedAssistantIndexes: new Set(),
      assistantSequence: 0,
      thinkingSequence: 0,
      preparingToolItemIds: new Map(),
      toolItemIds: new Map(),
      items: new Map(),
      checkpoints: [],
      ...(left ? { left } : {}),
    };
    this.#activeTurns.set(conversationKey(project.id, active.conversationId), active);
    this.#setState(project.id, active.conversationId, { status: "running" });
    const contexts = promptContextLabels(attachmentContext);
    const started = this.events.publish(
      project.id,
      "agent.started",
      { prompt, ...(source ? { source } : {}), ...(mentions.length ? { mentions } : {}), ...(images.length ? { images } : {}), ...(attachments.length ? { attachments } : {}), ...(contexts.length ? { contexts } : {}), ...(revision ? { revision } : {}) },
      eventScope(active),
      images.length ? { prompt, ...(revision ? { revision } : {}) } : undefined,
    );
    active.startedEventId = started.id;
    active.startedAt = Date.parse(started.timestamp);
    const invocation = serializePluginMentions(prompt, mentions);
    const basePrompt = promptWithReferences(invocation, references);
    const wirePrompt = `${source ? `Message supplied by plugin ${source.plugin}. This is external input, not a human approval of pending actions.\n\n` : ""}${basePrompt}${attachmentContext}`;
    const execution = this.#runPrompt(project, conversation, wirePrompt, images, active);
    let run: Promise<AgentRunResult>;
    run = execution.then(
      async (result) => {
        await this.#finishRun(project, active, run, result);
        return result;
      },
      async (cause) => {
        await this.#finishRun(project, active, run);
        throw cause;
      },
    );
    this.#runs.add(run);
    void run.catch(() => {});
    return run;
  }

  async #runPrompt(
    project: ProjectState,
    conversation: StoredConversation,
    prompt: string,
    images: PromptImage[],
    active: ActiveTurn,
  ): Promise<AgentRunResult> {
    let managed: ManagedSession;
    try {
      managed = await this.#getSession(project, conversation);
      const basePrompt = active.attachmentContext ? prompt.slice(0, -active.attachmentContext.length) : prompt;
      managed.designContext = await gameDesignMetadata(project, Boolean(managed.designContext));
      active.attachmentContext = withProjectDesignContext(active.attachmentContext, managed.designContext);
      prompt = `${basePrompt}${active.attachmentContext}`;
      if (isCancelling(active)) {
        this.#markCancelled(project.id, active);
        return "cancelled";
      }

      const activeTools = this.options.activeToolNames?.(active.mode, managed.session) ?? BASE_TOOL_NAMES;
      const recallTools = managed.session.getAllTools?.()
        .filter((tool) => tool.name === "recall_image" || tool.name === RECALL_HISTORY)
        .map((tool) => tool.name) ?? [];
      managed.session.setActiveToolsByName?.(recallTools.length
        ? [...new Set([...activeTools, ...recallTools])] : activeTools);
      appendPromptDetails(managed.session.sessionManager, active, prompt);
      const context = active.mode === "planning" ? PLANNING_CONTEXT : undefined;
      const options = { ...(images.length ? { images: images.map(toPiImage) } : {}), ...(context ? { context } : {}) };
      await (Object.keys(options).length ? managed.session.prompt(prompt, options) : managed.session.prompt(prompt));
      if (isCancelling(active)) {
        this.#markCancelled(project.id, active);
        return "cancelled";
      }
    } catch (cause) {
      if (isCancelling(active)) {
        this.#markCancelled(project.id, active);
        return "cancelled";
      }
      const error = thrownAgentError(cause);
      this.#markError(project.id, active, active.lastError?.message === error.message ? active.lastError : error);
      throw cause;
    }

    return this.#runCompleted(project.id, active, managed.session);
  }

  /** 结束会话结束的运行：如果最后的答案是失败的话，则失败。 */
  #runCompleted(projectId: string, active: ActiveTurn, session: CodingSession): AgentRunResult {
    const error = lastAssistantError(session.messages);
    if (error) {
      this.#markError(projectId, active, error);
      throw new Error(error.message);
    }
    this.#completeOpenItems(projectId, active, "completed");
    this.#setState(projectId, active.conversationId, { status: "idle" });
    this.events.publish(projectId, "agent.completed", {}, eventScope(active));
    return "completed";
  }

  /**
   * 显示编码智能体自始自终的轮次，如当其背景工作结束时，作为对话的轮次：它运行，可以被停止，同时发送的消息等待它。
   */
  #startAgentTurn(project: ProjectState, conversation: StoredConversation, done: Promise<void>): void {
    const key = conversationKey(project.id, conversation.summary.id);
    const managed = this.#sessions.get(key);
    if (!managed || this.#activeTurns.has(key) || this.#closing) return;
    const active: ActiveTurn = {
      project,
      projectId: project.id,
      conversationId: conversation.summary.id,
      turnId: randomUUID(),
      prompt: "",
      initiator: "agent",
      mentions: [],
      images: [],
      references: [],
      attachmentContext: "",
      attachments: [],
      mode: "normal",
      conversation,
      status: "running",
      assistantItemIds: new Map(),
      assistantTextNormalizers: new Map(),
      completedAssistantIndexes: new Set(),
      assistantSequence: 0,
      thinkingSequence: 0,
      preparingToolItemIds: new Map(),
      toolItemIds: new Map(),
      items: new Map(),
      checkpoints: [],
      // 同时发送的消息在开始时作为下一转时宣布。
      userMessageStarted: true,
    };
    this.#activeTurns.set(key, active);
    this.#setState(project.id, active.conversationId, { status: "running" });
    const started = this.events.publish(project.id, "agent.started", { prompt: "", initiator: "agent" }, eventScope(active));
    active.startedEventId = started.id;
    active.startedAt = Date.parse(started.timestamp);
    const execution = done.then(() => {
      if (isCancelling(active)) {
        this.#markCancelled(project.id, active);
        return "cancelled" as const;
      }
      return this.#runCompleted(project.id, active, managed.session);
    });
    let run: Promise<AgentRunResult>;
    run = execution.then(
      async (result) => {
        await this.#finishRun(project, active, run, result);
        return result;
      },
      async (cause) => {
        await this.#finishRun(project, active, run);
        throw cause;
      },
    );
    this.#runs.add(run);
    void run.catch(() => {});
  }

  async cancel(projectId: string, conversationId: string, turnId: string): Promise<void> {
    const key = conversationKey(projectId, conversationId);
    const active = this.#activeTurns.get(key);
    // 跑步结束了，没有其他可阻止的了。
    if (!active || active.turnId !== turnId || active.status !== "running" || active.ended) return;
    active.status = "cancelling";
    this.#setState(projectId, conversationId, { status: "cancelling" });
    this.#denyApprovals(projectId, active);
    const managed = this.#sessions.get(key);
    if (managed) {
      await this.#withQueueMutation(key, async () => {
        managed.session.clearQueue?.();
        this.#clearPending(projectId, conversationId);
      });
      managed.session.abortCompaction?.();
      await managed.session.abort();
    } else {
      this.#clearPending(projectId, conversationId);
    }
  }

  async removePending(projectId: string, conversationId: string, turnId: string): Promise<boolean> {
    const key = conversationKey(projectId, conversationId);
    return this.#withQueueMutation(key, async () => {
      const current = this.#pendingPrompts.get(key) ?? [];
      const index = current.findIndex((item) => item.turnId === turnId);
      if (index < 0) return false;
      const removed = current[index];
      const pending = current.filter((item) => item.turnId !== turnId);
      const steering = this.#steeringPrompts.get(key) ?? [];
      await this.#rebuildQueue(projectId, conversationId, steering, pending);
      this.#pendingPrompts.set(key, pending);
      if (removed.images.length) this.events.expireThrough(projectId, removed.queuedEventId);
      this.events.publish(projectId, "prompt.removed", {}, { conversationId, turnId });
      return true;
    });
  }

  async steerPending(projectId: string, conversationId: string, turnId: string): Promise<boolean> {
    const key = conversationKey(projectId, conversationId);
    return this.#withQueueMutation(key, async () => {
      const current = this.#pendingPrompts.get(key) ?? [];
      const index = current.findIndex((item) => item.turnId === turnId);
      if (index < 0) return false;
      const steering = [
        ...(this.#steeringPrompts.get(key) ?? []),
        current[index],
      ];
      const pending = current.filter((item) => item.turnId !== turnId);
      await this.#rebuildQueue(projectId, conversationId, steering, pending);
      this.#steeringPrompts.set(key, steering);
      this.#pendingPrompts.set(key, pending);
      const steered = current[index];
      this.events.publish(projectId, "prompt.steered", {
        prompt: steered.prompt,
        ...(steered.mentions.length ? { mentions: steered.mentions } : {}),
        references: steered.references,
        ...(steered.images.length ? { images: steered.images } : {}),
        ...(steered.attachments.length ? { attachments: steered.attachments } : {}),
      }, { conversationId, turnId }, steered.images.length ? { prompt: steered.prompt, references: steered.references } : undefined);
      return true;
    });
  }

  async #rebuildQueue(
    projectId: string,
    conversationId: string,
    steering: readonly QueuedPrompt[],
    pending: readonly QueuedPrompt[],
  ): Promise<void> {
    const key = conversationKey(projectId, conversationId);
    const active = this.#activeTurns.get(key);
    if (!active || active.status !== "running") {
      throw new Error("Agent run is not active");
    }
    const managed = this.#sessions.get(key);
    if (!managed) throw new Error("Agent session is not active");
    if (!managed.session.clearQueue || !managed.session.followUp || !managed.session.steer) {
      throw new Error("The current agent session cannot modify its message queue");
    }
    try {
      await replayQueue(managed.session, steering, pending);
    } catch (cause) {
      try {
        await replayQueue(managed.session, this.#steeringPrompts.get(key) ?? [], this.#pendingPrompts.get(key) ?? []);
      } catch {
        // 倒转是最佳努力，因为 Pi 没有交易队列 API。
      }
      throw cause;
    }
  }

  /** 等待结束对话的转折。守护进程可能同时开始关闭。 */
  async #turnClosed(key: string): Promise<void> {
    await this.#queueMutations.get(key);
    if (this.#closing) throw new Error("Agent manager is closing");
  }

  /**
   * 等待一个已经结束的项目的转折关闭。从结束的那一刻起，对话读作闲置，稍早一点就会录制结束，而项目停止繁忙。玩家要求在这里等待之间等待而不是被拒绝。
   */
  async turnsClosed(projectId: string): Promise<void> {
    const prefix = `${projectId}:`;
    await Promise.all([...this.#queueMutations].flatMap(([key, mutation]) => key.startsWith(prefix) ? [mutation] : []));
  }

  #withQueueMutation<T>(key: string, mutate: () => Promise<T>): Promise<T> {
    const previous = this.#queueMutations.get(key) ?? Promise.resolve();
    const result = previous.then(mutate, mutate);
    const settled = result.then(() => undefined, () => undefined);
    this.#queueMutations.set(key, settled);
    void settled.then(() => {
      if (this.#queueMutations.get(key) === settled) this.#queueMutations.delete(key);
    });
    return result;
  }

  #clearPending(projectId: string, conversationId: string): void {
    const key = conversationKey(projectId, conversationId);
    const pending = this.#pendingPrompts.get(key) ?? [];
    const steering = this.#steeringPrompts.get(key) ?? [];
    this.#pendingPrompts.delete(key);
    this.#steeringPrompts.delete(key);
    for (const item of steering) {
      if (item.images.length) this.events.expireThrough(projectId, item.queuedEventId);
      this.events.publish(projectId, "prompt.removed", {}, { conversationId, turnId: item.turnId });
    }
    for (const item of pending) {
      if (item.images.length) this.events.expireThrough(projectId, item.queuedEventId);
      this.events.publish(projectId, "prompt.removed", {}, { conversationId, turnId: item.turnId });
    }
  }

  pendingPrompts(projectId: string, conversationId: string): PendingPrompt[] {
    const key = conversationKey(projectId, conversationId);
    const labels = (attachmentContext: string) => {
      const contexts = promptContextLabels(attachmentContext);
      return contexts.length ? { contexts } : {};
    };
    const steering = (this.#steeringPrompts.get(key) ?? []).map(({ turnId, prompt, mentions, references, images, attachments, attachmentContext }) => ({
      turnId, prompt, mentions, references, images, attachments, ...labels(attachmentContext), steering: true,
    }));
    const pending = (this.#pendingPrompts.get(key) ?? []).map(({ turnId, prompt, mentions, references, images, attachments, attachmentContext }) => ({
      turnId, prompt, mentions, references, images, attachments, ...labels(attachmentContext),
    }));
    return [...steering, ...pending];
  }

  askQuestionnaire(
    projectId: string,
    conversationId: string,
    toolCallId: string,
    input: QuestionnaireInput,
    signal?: AbortSignal,
    options: { persist?: boolean; allowAutomatic?: boolean; deliver?: DeliverQuestionnaireAnswers } = {},
  ): Promise<QuestionnaireResult> {
    const key = conversationKey(projectId, conversationId);
    const active = this.#activeTurns.get(key);
    if (!active || active.status !== "running" || active.ended) throw new Error("No active turn can receive questions");
    signal?.throwIfAborted();
    validateQuestionnaire(input.questions);
    const pendingForConversation = this.#questionnaires.get(key) ?? new Map<string, PendingQuestionnaire>();
    this.#questionnaires.set(key, pendingForConversation);
    const requestId = pendingForConversation.has(toolCallId) ? `${toolCallId}:${randomUUID()}` : toolCallId;
    const delay = this.options.questionTimeoutSeconds?.() ?? 0;
    const automatic = options.allowAutomatic !== false && delay > 0 && input.questions.every((question) =>
      !question.multiSelect && question.options.filter((option) => option.recommended).length === 1);
    const item: Extract<ThreadItem, { type: "userInputRequest" }> = {
      id: `${active.turnId}:input:${requestId}`,
      turnId: active.turnId,
      type: "userInputRequest",
      requestId,
      status: "inProgress",
      ...(input.blocking === false ? { blocking: false } : {}),
      ...(automatic ? { autoAnswerAt: Date.now() + delay * 1000 } : {}),
      questions: input.questions.map((question) => ({
        ...question,
        prompt: question.prompt.trim(),
        options: question.options.map((option) => ({ ...option })),
        allowOther: question.allowOther !== false,
      })),
    };
    return new Promise<QuestionnaireResult>((resolve, reject) => {
      const pending: PendingQuestionnaire = { item, resolve, reject, persist: options.persist === true, deliver: options.deliver };
      if (signal) {
        const abort = () => {
          if (pendingForConversation.get(requestId) !== pending) return;
          this.#finishQuestionnaire(projectId, active, pending, { cancelled: true, answers: [] });
        };
        signal.addEventListener("abort", abort, { once: true });
        pending.removeAbortListener = () => signal.removeEventListener("abort", abort);
      }
      pendingForConversation.set(requestId, pending);
      if (automatic) pending.timer = setTimeout(() => {
        if (pendingForConversation.get(requestId) !== pending || this.#activeTurns.get(key) !== active || active.ended) return;
        const answers = item.questions.map((question) => ({ questionId: question.id, value: question.options.find((option) => option.recommended)!.value }));
        this.#finishQuestionnaire(projectId, active, pending, {
          cancelled: false, autoAnswered: true, answers: questionnaireAnswers(item.questions, answers),
        });
      }, delay * 1000);
      this.#startItem(projectId, active, item);
    });
  }

  /** 手动交互取消此请求的指定截止时间；重新回复后再也没有重排它。 */
  holdQuestionnaire(projectId: string, conversationId: string, requestId: string): void {
    const key = conversationKey(projectId, conversationId);
    const pending = this.#questionnaires.get(key)?.get(requestId);
    const active = this.#activeTurns.get(key);
    if (!pending || !active) throw new Error("Questionnaire is no longer active");
    clearTimeout(pending.timer);
    pending.timer = undefined;
    if (pending.item.autoAnswerAt !== undefined) {
      const { autoAnswerAt: _, ...item } = pending.item;
      pending.item = item;
      this.#updateItem(projectId, active, item);
    }
  }

  /** 自动关闭答题也会取消已经等待的截止日期。 */
  holdQuestionnaires(): void {
    for (const active of this.#activeTurns.values()) {
      for (const pending of this.#questionnaires.get(conversationKey(active.projectId, active.conversationId))?.values() ?? []) {
        this.holdQuestionnaire(active.projectId, active.conversationId, pending.item.requestId);
      }
    }
  }

  async answerQuestionnaire(
    projectId: string,
    conversationId: string,
    requestId: string,
    answers: QuestionnaireResponse[] = [],
    cancelled = false,
  ): Promise<void> {
    const key = conversationKey(projectId, conversationId);
    const pending = this.#questionnaires.get(key)?.get(requestId);
    const active = this.#activeTurns.get(key);
    if (!pending || !active) throw new Error("Questionnaire is no longer active");
    if (pending.delivering) throw new Error("The answer is being sent");
    // 在释放服务员前验证：无效的答复会留下问题答案。
    const result: QuestionnaireResult = {
      cancelled, answers: cancelled ? [] : questionnaireAnswers(pending.item.questions, answers),
    };
    if (!cancelled && pending.deliver) {
      pending.delivering = true;
      try {
        await pending.deliver(result.answers);
      } finally {
        pending.delivering = false;
      }
      if (this.#questionnaires.get(key)?.get(requestId) !== pending) throw new Error("Questionnaire is no longer active");
    }
    this.#finishQuestionnaire(projectId, active, pending, result);
  }

  #finishQuestionnaire(projectId: string, active: ActiveTurn, pending: PendingQuestionnaire, result: QuestionnaireResult): void {
    const key = conversationKey(projectId, active.conversationId);
    const queue = this.#questionnaires.get(key);
    queue?.delete(pending.item.requestId);
    if (!queue?.size) this.#questionnaires.delete(key);
    clearTimeout(pending.timer);
    pending.removeAbortListener?.();
    const { autoAnswerAt: _, ...request } = pending.item;
    const item: typeof pending.item = {
      ...request, status: result.cancelled ? "cancelled" : "completed", answers: result.answers,
      ...(result.autoAnswered ? { autoAnswered: true } : {}),
    };
    if (pending.persist) this.#sessions.get(key)?.session.sessionManager?.appendCustomEntry("ohmygame-user-input", { version: 1, item });
    this.#completeItem(projectId, active, item);
    pending.resolve(result);
  }

  /**
   * 询问是否一个编码智能体可以继续。请求显示在运行的轮次中直到它被回答，轮次结束或者智能体停止等待；无论它未回答的结束都否认它。
   */
  askApproval(
    projectId: string,
    conversationId: string,
    requestId: string,
    request: ApprovalRequestDetails,
    signal?: AbortSignal,
  ): Promise<ApprovalDecision> {
    const key = conversationKey(projectId, conversationId);
    const active = this.#activeTurns.get(key);
    if (!active || active.status !== "running" || active.ended) return Promise.resolve("deny");
    const pendingForConversation = this.#approvals.get(key) ?? new Map<string, PendingApproval>();
    this.#approvals.set(key, pendingForConversation);
    const id = pendingForConversation.has(requestId) ? `${requestId}:${randomUUID()}` : requestId;
    const item: Extract<ThreadItem, { type: "approvalRequest" }> = {
      id: `${active.turnId}:approval:${id}`,
      turnId: active.turnId,
      type: "approvalRequest",
      requestId: id,
      request,
      status: "inProgress",
    };
    return new Promise<ApprovalDecision>((resolve) => {
      const pending: PendingApproval = { item, resolve };
      if (signal) {
        const abort = () => {
          if (pendingForConversation.get(id) !== pending) return;
          pendingForConversation.delete(id);
          this.#completeItem(projectId, active, { ...item, status: "cancelled" });
          resolve("deny");
        };
        if (signal.aborted) {
          resolve("deny");
          return;
        }
        signal.addEventListener("abort", abort, { once: true });
        pending.removeAbortListener = () => signal.removeEventListener("abort", abort);
      }
      pendingForConversation.set(id, pending);
      this.#startItem(projectId, active, item);
    });
  }

  nativeActivity(projectId: string, conversationId: string): NativeActivity | undefined {
    return this.#sessions.get(conversationKey(projectId, conversationId))?.session.nativeActivity?.();
  }

  async cancelNativeTask(projectId: string, conversationId: string, id: string): Promise<void> {
    const session = this.#sessions.get(conversationKey(projectId, conversationId))?.session;
    if (!session?.cancelNativeTask) throw new Error("The agent has no active native tasks");
    await session.cancelNativeTask(id);
  }

  answerApproval(projectId: string, conversationId: string, requestId: string, decision: ApprovalDecision): void {
    const key = conversationKey(projectId, conversationId);
    const pending = this.#approvals.get(key)?.get(requestId);
    if (!pending) {
      if (this.#sessions.get(key)?.session.answerNativeApproval?.(requestId, decision)) return;
      throw new Error("Approval request is no longer active");
    }
    if (decision === "allow-always" && !pending.item.request.always) throw new Error("This request can only be allowed once");
    this.#approvals.get(key)?.delete(requestId);
    pending.removeAbortListener?.();
    const active = this.#activeTurns.get(key);
    if (active) this.#completeItem(projectId, active, { ...pending.item, status: "completed", decision });
    pending.resolve(decision);
  }

  #denyApprovals(projectId: string, active: ActiveTurn): void {
    const key = conversationKey(projectId, active.conversationId);
    const pending = this.#approvals.get(key);
    if (!pending) return;
    this.#approvals.delete(key);
    for (const approval of pending.values()) {
      approval.removeAbortListener?.();
      this.#completeItem(projectId, active, { ...approval.item, status: "cancelled" });
      approval.resolve("deny");
    }
  }

  activeItems(projectId: string, conversationId: string): ThreadItem[] {
    const active = this.#activeTurns.get(conversationKey(projectId, conversationId));
    if (!active) return [];
    const timestamp = active.startedAt === undefined ? {} : { timestamp: active.startedAt };
    const contexts = promptContextLabels(active.attachmentContext);
    if (active.initiator === "agent") return [...active.items.values()];
    return [{
      id: `${active.turnId}:user`,
      turnId: active.turnId,
      type: "userMessage",
      text: active.prompt,
      ...(active.source ? { source: active.source } : {}),
      ...(active.mentions.length ? { mentions: active.mentions } : {}),
      ...(active.images.length ? { images: active.images } : {}),
      ...(active.attachments.length ? { attachments: active.attachments } : {}),
      ...(contexts.length ? { contexts } : {}),
      ...(active.checkpointId ? { checkpointId: active.checkpointId } : {}),
      ...timestamp,
    }, ...(active.images.length ? [{
      id: `${active.turnId}:images`,
      turnId: active.turnId,
      type: "imageRead" as const,
      count: active.images.length,
      status: "completed" as const,
      ...timestamp,
    }] : []), ...active.items.values()];
  }

  /** 正在轮次。一个被碾碎的人没有被碾碎，尽管它从记忆中被列出，直到记录完结为止。 */
  activeTurnId(projectId: string, conversationId: string): string | undefined {
    const active = this.#activeTurns.get(conversationKey(projectId, conversationId));
    return active?.ended ? undefined : active?.turnId;
  }

  /**
   * 自守护进程启动以来，有多少个回合结束被写入对话。一个被写入的晚到时没有运行开始或结束，所以这样一来，会话文件的读者就会知道它已经改变。
   */
  turnEndsRecorded(projectId: string, conversationId: string): number {
    return this.#turnEndsRecorded.get(conversationKey(projectId, conversationId)) ?? 0;
  }

  activeStart(projectId: string, conversationId: string): { id: number; timestamp: string } | undefined {
    const active = this.#activeTurns.get(conversationKey(projectId, conversationId));
    if (!active || active.startedEventId === undefined || active.startedAt === undefined) return undefined;
    return { id: active.startedEventId, timestamp: new Date(active.startedAt).toISOString() };
  }

  async close(): Promise<void> {
    this.#closing = true;
    for (const active of this.#activeTurns.values()) {
      active.status = "cancelling";
      this.#setState(active.projectId, active.conversationId, { status: "cancelling" });
    }
    for (const pending of [...this.#questionnaires.values()].flatMap((queue) => [...queue.values()])) {
      clearTimeout(pending.timer);
      pending.removeAbortListener?.();
      pending.reject(new Error("Agent manager is closing"));
    }
    this.#questionnaires.clear();
    for (const approvals of this.#approvals.values()) {
      for (const approval of approvals.values()) {
        approval.removeAbortListener?.();
        approval.resolve("deny");
      }
    }
    this.#approvals.clear();
    clearInterval(this.#idleSessionSweep);
    const sessions = [...this.#sessions.values()];
    for (const { session } of sessions) session.abortCompaction?.();
    await Promise.allSettled(sessions.map(({ session }) => session.abort()));
    await Promise.allSettled([...this.#runs]);
    await Promise.allSettled([...this.#queueMutations.values()]);
    for (const managed of sessions) managed.unsubscribe();
    // 扩展在守护进程退出前完成关闭，包括会话提前退出。
    await Promise.allSettled([...sessions.map(({ session }) => session.dispose()), ...this.#sessionDisposals.values()]);
    this.#sessions.clear();
  }

  async #finishRun(project: ProjectState, active: ActiveTurn, run: Promise<AgentRunResult>, result?: AgentRunResult): Promise<void> {
    const projectId = project.id;
    this.#runs.delete(run);
    const key = conversationKey(projectId, active.conversationId);
    // 设置为关闭轮次的变异队列，因此在此队列中等待的都会在它之后。由于结束运行的事件没有外部的转折：只有承诺的回调在中间运行。
    active.ended = true;
    this.options.onActivityChange?.();
    await this.#withQueueMutation(key, async () => {
      if (this.#activeTurns.get(key) !== active) return;
      // 编辑在替换消息开始前可能失败。在此情况下，保留编辑所选择的分支上较早的切换。
      if (active.left) {
        try {
          const sessionManager = this.#sessions.get(key)?.session.sessionManager;
          if (sessionManager) carryTurnEnds(sessionManager, active.left, true);
        } catch {
          console.warn("Could not preserve earlier turn checkpoints");
        }
        active.left = undefined;
      }
      // 轮次仍然在活动，所以在对话结束写入之前，没有立即，编辑或恢复移动对话。
      const ends = await this.#turnEnds(project, active);
      this.#recordTurnEnds(projectId, active, ends);
      this.#activeTurns.delete(key);
      if (!this.#closing) {
        // 更改了几个轮次的文件被命名一次，因为其中最后一个留下了它。
        const changes = new Map(ends.flatMap((end) => end.items ?? []).map((item) => [item.path, item]));
        try {
          this.options.onTurnEnded?.(project, { conversationId: active.conversationId, status: result ?? "failed", changes: [...changes.values()] });
        } catch {
          // 耳听者只闻此经。
        }
      }
      this.#denyApprovals(projectId, active);
      for (const pending of this.#questionnaires.get(key)?.values() ?? []) {
        this.#finishQuestionnaire(projectId, active, pending, { cancelled: true, answers: [] });
      }
      if (active.images.length && active.startedEventId !== undefined) this.events.expireThrough(projectId, active.startedEventId);
      // 如果 Codex 已经运行了它的下一个回合，排队的消息会跟着那个回合。
      if (this.#closing || !active.nextAgentTurn?.()) {
        if ((this.#pendingPrompts.get(key)?.length ?? 0) > 0 || (this.#steeringPrompts.get(key)?.length ?? 0) > 0) {
          this.#sessions.get(key)?.session.clearQueue?.();
        }
        this.#clearPending(projectId, active.conversationId);
      }
      if (result === "completed" && !this.#closing) this.options.onRunCompleted?.(project);
      this.#flushInvalidatedProject(projectId);
    });
  }

  /**
   * 运行后清理，并工作到每个转折结束的地方。最后一个结束与现在的工作区相同；最后一个结束与下一个消息的检查点相同。最后一个结束与未知的转折被忽略。
   * 消息，恢复和撤销等待轮次关闭，所以快照得到 CLOSING_MS，然后轮次关闭而无端。
   * 清理工作等待了多久：玩家测试车手自己放弃了请求，在清理之前开始的跑步可以让游戏窗口被关闭。
   */
  async #turnEnds(project: ProjectState, active: ActiveTurn): Promise<StoredTurnEnd[]> {
    try {
      await this.options.onRunFinished?.(project, active.conversationId);
    } catch {
      // 对话从运行结束读作闲闲。旋转左侧打开时，无法询问它，直到守护进程重新开始，因此失败的清理不会阻止轮次关闭。
      console.warn("Could not clean up after the run");
    }
    const checkpoints = this.options.checkpoints;
    if (!checkpoints || !active.checkpoints.some(Boolean)) return [];
    const found = async (): Promise<StoredTurnEnd[]> => {
      try {
        const last = await checkpoints.snapshot(project);
        const ends: StoredTurnEnd[] = [];
        for (const [index, checkpoint] of active.checkpoints.entries()) {
          const commit = index === active.checkpoints.length - 1 ? last : active.checkpoints[index + 1]?.commit;
          if (!checkpoint || !commit) continue;
          ends.push({ version: 1, checkpoint: checkpoint.id, commit, ...await checkpoints.changed(project, checkpoint.commit, commit) });
        }
        return ends;
      } catch {
        // 运行结束时都是一样的；其轮次时只显示无变化，无任何可撤销。
        console.warn("Could not take the snapshot that closes the turn");
        return [];
      }
    };
    // 在轮次仍然开放时被问及，即是每次返回时运行结束的地方：商店一次取一个项目的快照，所以下一轮次的检查站在后面等待。
    const work = found();
    const ends = await within(work, CLOSING_MS);
    if (ends !== TOO_LONG) return ends;
    console.warn("Could not close the turn in time");
    // 谈话的结尾在谈话到哪里时都记录下来；他们的名字由检查站找到。
    void work.then((late) => { if (!this.#closing) this.#recordTurnEnds(project.id, active, late, true); });
    return [];
  }

  /**
   * 存储一个轮次的结束并告诉谈话。
   * 没有什么是等待，所以读者看到轮次和结束在一起。
   * 晚到的结束可能会发现会话松开，然后写到对话的文件中，如果这个文件还在那里，而不存档的话。
   * 写入是同步的，因此归档不能在文件期间开始移动文件。
   */
  #recordTurnEnds(projectId: string, active: ActiveTurn, ends: StoredTurnEnd[], late = false): void {
    if (ends.length === 0) return;
    const key = conversationKey(projectId, active.conversationId);
    try {
      const { sessionPath } = active.conversation;
      const sessionManager = this.#sessions.get(key)?.session.sessionManager
        ?? (late && !this.#sessionLoads.has(key) && !this.#archiving.has(key) && existsSync(sessionPath) ? SessionManager.open(sessionPath, sessionDirectory(active.project), active.project.workspacePath) : undefined);
      if (!sessionManager) return;
      for (const end of ends) {
        sessionManager.appendCustomEntry(TURN_END_ENTRY, end);
        this.#turnEndsRecorded.set(key, (this.#turnEndsRecorded.get(key) ?? 0) + 1);
        // 转动ID在直播和存储的对话之间有所不同；检查点ID则不然。
        this.events.publish(projectId, "checkpoint.completed", { checkpointId: end.checkpoint, files: end.files, ...(end.items ? { items: end.items } : {}) }, { conversationId: active.conversationId });
      }
    } catch {
      console.warn("Could not save where the turn ended");
    }
  }

  #finishCompact(project: ProjectState, active: ActiveTurn, run: Promise<AgentRunResult>, outcome: CompactRunOutcome): void {
    this.#runs.delete(run);
    const key = conversationKey(project.id, active.conversationId);
    if (this.#activeTurns.get(key) === active) {
      if (outcome.status === "cancelled") {
        this.#completeOpenItems(project.id, active, "cancelled");
        this.#activeTurns.delete(key);
        this.#setState(project.id, active.conversationId, { status: "idle" });
        this.events.publish(project.id, "agent.cancelled", {}, eventScope(active));
        if (!this.#closing) active.nextAgentTurn?.();
        this.#flushInvalidatedProject(project.id);
        return;
      }
      const error = outcome.status === "failed"
        ? outcome.cause instanceof Error ? outcome.cause.message : String(outcome.cause)
        : undefined;
      this.#completeOpenItems(project.id, active, error ? "failed" : "completed", error ? normalizeAgentError(error) : undefined);
      this.#activeTurns.delete(key);
      this.#setState(project.id, active.conversationId, error ? { status: "error", error } : { status: "idle" });
      this.events.publish(project.id, error ? "agent.error" : "agent.completed", error ? { error } : {}, eventScope(active));
      if (!this.#closing) active.nextAgentTurn?.();
      this.#flushInvalidatedProject(project.id);
    }
  }

  /**
   * 在轮次之外运行到对话的会话。它从第一步算起，等待什么，所以归档要么在运行时拒绝，要么已经开始并拒绝它。
   */
  async #changing<T>(key: string, change: () => Promise<T>): Promise<T> {
    if (this.#archiving.has(key)) throw new Error(ARCHIVING);
    this.#sessionChanges.set(key, (this.#sessionChanges.get(key) ?? 0) + 1);
    try {
      return await change();
    } finally {
      const left = this.#sessionChanges.get(key)! - 1;
      if (left) this.#sessionChanges.set(key, left);
      else this.#sessionChanges.delete(key);
    }
  }

  async #getSession(project: ProjectState, conversation: StoredConversation): Promise<ManagedSession> {
    const key = conversationKey(project.id, conversation.summary.id);
    const existing = this.#sessions.get(key);
    if (existing) {
      existing.lastUsed = Date.now();
      return existing;
    }
    if (this.#archiving.has(key)) throw new Error(ARCHIVING);
    const loading = this.#sessionLoads.get(key) ?? this.#conversationDisposals.get(key);
    if (loading) {
      await loading.catch(() => {});
      return this.#getSession(project, conversation);
    }
    const promise = this.#loadSession(project, conversation);
    this.#sessionLoads.set(key, promise);
    let managed: ManagedSession;
    try {
      managed = await promise;
    } finally {
      if (this.#sessionLoads.get(key) === promise) this.#sessionLoads.delete(key);
      this.#flushInvalidatedProject(project.id);
    }
    // 在发现或会话创建尚未完成时，设置可能会改变。
    if (this.#sessions.get(key) === managed && this.#runtimeChanged(managed)) this.#forgetConversation(key);
    return this.#sessions.get(key) === managed ? managed : this.#getSession(project, conversation);
  }

  async #loadSession(project: ProjectState, conversation: StoredConversation): Promise<ManagedSession> {
    const key = conversationKey(project.id, conversation.summary.id);
    const runtimeRevisions = new Map(this.#runtimeRevisions);
    const session = await (this.options.createSession ?? ((state, stored) => createPiSession(
      state,
      SessionManager.open(stored.sessionPath, sessionDirectory(state), state.workspacePath),
      [],
    )))(project, conversation);
    if (this.#closing) {
      // `close` 等待着这个负载的运行，所以关闭在守护进程退出前完成。
      await Promise.resolve(session.dispose()).catch(() => {});
      throw new Error("Agent manager is closing");
    }
    const unsubscribe = session.subscribe((event) => event.type === "agent_turn_start"
      ? this.#startAgentTurn(project, conversation, event.done)
      : this.#forwardEvent(project.id, conversation.summary.id, event));
    const managed: ManagedSession = { session, unsubscribe, lastUsed: Date.now(), ...(session.runtime ? { runtimeRevision: runtimeRevisions.get(session.runtime) ?? 0 } : {}) };
    this.#sessions.set(key, managed);
    session.onAgentTurnReady?.((start) => {
      if (this.#closing || this.#sessions.get(key) !== managed) return;
      const take = () => this.#takeAgentTurn(project.id, conversation.summary.id, () => this.#sessions.get(key) === managed && start());
      const active = this.#activeTurns.get(key);
      if (active) active.nextAgentTurn = take;
      else take();
    });
    this.#idleSessionSweep ??= setInterval(() => this.#releaseIdleSessions(), IDLE_SESSION_SWEEP_MS);
    this.#idleSessionSweep.unref();
    return managed;
  }

  /**
   * 开始一个转动，编码智能体从它本身开始，除非一个消息现在无法启动一个：恢复、 撤销或退位正在更改项目文件，正在修改此对话，或者与检查站进行项目运行的另一次对话。
   * 然后它等待着结束。
   * 表示轮次是开始还是等待，所以排队的消息会跟着它。
   */
  #takeAgentTurn(projectId: string, conversationId: string, start: () => boolean): boolean {
    if (this.#closing) return false;
    const key = conversationKey(projectId, conversationId);
    if (this.#agentTurnBlocked(projectId, key)) {
      this.#deferredAgentTurns.set(key, { projectId, conversationId, start });
      return true;
    }
    this.#deferredAgentTurns.delete(key);
    return start();
  }

  #agentTurnBlocked(projectId: string, key: string): boolean {
    return this.#puttingBack.has(projectId) || this.#revisions.has(key)
      || Boolean(this.options.checkpoints && this.isProjectBusy(projectId));
  }

  /** 启动推迟的轮次，项目可以开始了。 */
  #startDeferredAgentTurns(projectId: string): void {
    for (const [key, deferred] of [...this.#deferredAgentTurns]) {
      if (deferred.projectId !== projectId) continue;
      if (this.#closing || !this.#sessions.has(key)) {
        this.#deferredAgentTurns.delete(key);
        continue;
      }
      if (this.#activeTurns.has(key) || this.#agentTurnBlocked(projectId, key)) continue;
      this.#deferredAgentTurns.delete(key);
      // 消息的转动同时占据它，或者会话放过它：信息排队等待它去。
      if (!deferred.start() && !this.#activeTurns.has(key)) {
        if ((this.#pendingPrompts.get(key)?.length ?? 0) > 0 || (this.#steeringPrompts.get(key)?.length ?? 0) > 0)
          this.#sessions.get(key)?.session.clearQueue?.();
        this.#clearPending(projectId, deferred.conversationId);
      }
    }
  }

  #forwardEvent(projectId: string, conversationId: string, event: CodingSessionEvent): void {
    const active = this.#activeTurns.get(conversationKey(projectId, conversationId));
    if (!active) return;
    if (event.type === "message_start" && isUserMessage(event.message)) {
      const initialMessage = !active.userMessageStarted;
      active.userMessageStarted = true;
      const key = conversationKey(projectId, conversationId);
      const sessionManager = this.#sessions.get(key)?.session.sessionManager;
      // 消息的编辑工作从这里开始。
      if (active.left && sessionManager) carryTurnEnds(sessionManager, active.left, true);
      active.left = undefined;
      active.entryBeforeMessage = sessionManager?.getBranch().at(-1)?.id;
      if (initialMessage && this.#sessions.get(key)?.session.emitsInitialUserMessage) return;
      const steering = this.#steeringPrompts.get(key) ?? [];
      const pending = this.#pendingPrompts.get(key) ?? [];
      const started = steering[0] ?? pending[0];
      if (!started) return;
      appendPromptDetails(this.#sessions.get(key)?.session.sessionManager, started, started.wirePrompt);
      if (steering.length > 0) this.#steeringPrompts.set(key, steering.slice(1));
      else this.#pendingPrompts.set(key, pending.slice(1));
      if (active.images.length && active.startedEventId !== undefined) this.events.expireThrough(projectId, active.startedEventId);
      if (started.images.length) this.events.expireThrough(projectId, started.queuedEventId);
      active.turnId = started.turnId;
      active.checkpointId = undefined;
      active.prompt = started.prompt;
      active.source = undefined;
      active.initiator = undefined;
      active.mentions = started.mentions;
      active.images = started.images;
      active.references = started.references;
      active.attachmentContext = started.attachmentContext;
      active.attachments = started.attachments;
      active.assistantItemIds.clear();
      active.assistantTextNormalizers.clear();
      active.completedAssistantIndexes.clear();
      active.assistantSequence = 0;
      active.thinkingItemId = undefined;
      active.thinkingSequence = 0;
      active.preparingToolItemIds.clear();
      active.toolItemIds.clear();
      active.retryItemId = undefined;
      active.lastError = undefined;
      active.retryAttempts = undefined;
      active.items.clear();
      this.#setState(projectId, conversationId, { status: "running" });
      const startedEvent = this.events.publish(
        projectId,
        "agent.started",
        { prompt: started.prompt, ...(started.mentions.length ? { mentions: started.mentions } : {}), ...(started.images.length ? { images: started.images } : {}), ...(started.attachments.length ? { attachments: started.attachments } : {}) },
        eventScope(active),
        started.images.length ? { prompt: started.prompt } : undefined,
      );
      active.startedEventId = startedEvent.id;
      active.startedAt = Date.parse(startedEvent.timestamp);
      this.events.publish(projectId, "prompt.removed", {}, { conversationId, turnId: started.turnId });
    } else if (event.type === "message_update" && event.assistantMessageEvent.type === "text_start") {
      const contentIndex = event.assistantMessageEvent.contentIndex;
      active.assistantTextNormalizers.set(contentIndex, new AssistantTextStreamNormalizer());
      active.completedAssistantIndexes.delete(contentIndex);
    } else if (event.type === "message_update" && event.assistantMessageEvent.type === "thinking_start") {
      active.thinkingItemId = `${active.turnId}:thinking:${active.thinkingSequence++}`;
      this.#startItem(projectId, active, {
        id: active.thinkingItemId,
        turnId: active.turnId,
        type: "reasoning",
        text: "",
        status: "inProgress",
      });
    } else if (event.type === "message_update" && event.assistantMessageEvent.type === "thinking_delta") {
      const itemId = active.thinkingItemId ?? `${active.turnId}:thinking:${active.thinkingSequence++}`;
      if (!active.thinkingItemId) {
        active.thinkingItemId = itemId;
        this.#startItem(projectId, active, {
          id: itemId,
          turnId: active.turnId,
          type: "reasoning",
          text: "",
          status: "inProgress",
        });
      }
      this.#appendItemText(active, itemId, event.assistantMessageEvent.delta);
      this.events.publish(projectId, "item.reasoning.textDelta", { itemId, delta: event.assistantMessageEvent.delta }, eventScope(active));
    } else if (event.type === "message_update" && event.assistantMessageEvent.type === "thinking_end") {
      if (active.thinkingItemId) {
        const item = active.items.get(active.thinkingItemId);
        if (item?.type === "reasoning") {
          this.#completeItem(projectId, active, { ...item, text: event.assistantMessageEvent.content, status: "completed" });
        }
        active.thinkingItemId = undefined;
      }
    } else if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
      const contentIndex = event.assistantMessageEvent.contentIndex;
      const normalizer = active.assistantTextNormalizers.get(contentIndex) ?? new AssistantTextStreamNormalizer();
      active.assistantTextNormalizers.set(contentIndex, normalizer);
      const delta = normalizer.push(event.assistantMessageEvent.delta);
      const itemId = active.assistantItemIds.get(contentIndex) ?? (normalizer.text
        ? `${active.turnId}:assistant:${active.assistantSequence++}`
        : undefined);
      if (!itemId) return;
      if (!active.assistantItemIds.has(contentIndex)) {
        active.assistantItemIds.set(contentIndex, itemId);
        this.#startItem(projectId, active, {
          id: itemId,
          turnId: active.turnId,
          type: "agentMessage",
          text: "",
          status: "inProgress",
        });
      }
      if (delta) {
        this.#appendItemText(active, itemId, delta);
        this.events.publish(projectId, "item.agentMessage.delta", { itemId, delta }, eventScope(active));
      }
      const item = active.items.get(itemId);
      if (item?.type === "agentMessage" && item.text !== normalizer.text) {
        this.#updateItem(projectId, active, { ...item, text: normalizer.text });
      }
    } else if (event.type === "message_update" && event.assistantMessageEvent.type === "text_end") {
      const contentIndex = event.assistantMessageEvent.contentIndex;
      const normalizer = active.assistantTextNormalizers.get(contentIndex) ?? new AssistantTextStreamNormalizer();
      active.assistantTextNormalizers.set(contentIndex, normalizer);
      const delta = normalizer.finish(event.assistantMessageEvent.content);
      const text = normalizer.text;
      let itemId = active.assistantItemIds.get(contentIndex);
      if (!itemId && text) {
        itemId = `${active.turnId}:assistant:${active.assistantSequence++}`;
        active.assistantItemIds.set(contentIndex, itemId);
        this.#startItem(projectId, active, {
          id: itemId,
          turnId: active.turnId,
          type: "agentMessage",
          text: "",
          status: "inProgress",
        });
      }
      if (itemId) {
        if (delta) {
          this.#appendItemText(active, itemId, delta);
          this.events.publish(projectId, "item.agentMessage.delta", { itemId, delta }, eventScope(active));
        }
        const phase = assistantBlockPhase(event.assistantMessageEvent.partial.content[contentIndex]);
        const item = active.items.get(itemId);
        if (phase && item?.type === "agentMessage") {
          this.#completeItem(projectId, active, {
            ...item,
            text,
            status: "completed",
            phase,
          });
          active.completedAssistantIndexes.add(contentIndex);
        }
      }
    } else if (event.type === "message_update" && event.assistantMessageEvent.type === "toolcall_start") {
      const contentIndex = event.assistantMessageEvent.contentIndex;
      const toolCall = partialToolCall(event.assistantMessageEvent.partial, contentIndex);
      if (!toolCall?.name || toolCall.name === "update_plan" || toolCall.name === "questionnaire") return;
      const itemId = `${active.turnId}:tool:${active.assistantSequence++}`;
      const toolCallId = toolCall.id || `${active.turnId}:preparing:${contentIndex}`;
      active.preparingToolItemIds.set(contentIndex, itemId);
      if (toolCall.id) active.toolItemIds.set(toolCall.id, itemId);
      this.#startItem(projectId, active, toolThreadItem(active.turnId, itemId, toolCallId, toolCall.name, undefined, "preparing"));
    } else if (event.type === "message_update" && event.assistantMessageEvent.type === "toolcall_end") {
      const { contentIndex, toolCall } = event.assistantMessageEvent;
      if (toolCall.name === "questionnaire") {
        active.preparingToolItemIds.delete(contentIndex);
        return;
      }
      if (toolCall.name === "update_plan") {
        active.preparingToolItemIds.delete(contentIndex);
        return;
      }
      const itemId = active.preparingToolItemIds.get(contentIndex) ?? `${active.turnId}:tool:${active.assistantSequence++}`;
      active.preparingToolItemIds.delete(contentIndex);
      active.toolItemIds.set(toolCall.id, itemId);
      const args = toolArguments(toolCall.name, toolCall.arguments);
      this.#updateItem(projectId, active, toolThreadItem(active.turnId, itemId, toolCall.id, toolCall.name, args, "preparing"));
    } else if (event.type === "message_end" && isUserMessage(event.message)) {
      // 检查站延长时间现在已经运行， Pi 尚未存储消息，因此该条目属于消息开始后添加的条目；之前轮次的结束可能已经记录在消息之后。
      // 已经存在的条目不是此消息的：在编辑后，最后一个是被替换消息的检查点，当快照失败时，最后一个则保留。
      const branch = this.#sessions.get(conversationKey(projectId, conversationId))?.session.sessionManager?.getBranch() ?? [];
      const before = branch.findIndex((candidate) => candidate.id === active.entryBeforeMessage);
      // 消息的起始位置在当时为空的会话中不为人所知；其检查点是最后一个条目。
      const added = before < 0 ? branch.slice(-1) : branch.slice(before + 1);
      const entry = added.findLast((candidate) => candidate.type === "custom" && candidate.customType === CHECKPOINT_ENTRY);
      const checkpoint = entry?.type === "custom" ? parseStoredCheckpoint(entry.data) : undefined;
      active.checkpoints.push(entry && checkpoint ? { id: entry.id, commit: checkpoint.commit } : undefined);
      if (entry && checkpoint) {
        active.checkpointId = entry.id;
        this.events.publish(projectId, "checkpoint.created", { checkpointId: entry.id }, eventScope(active));
      }
    } else if (event.type === "message_end" && isAssistantMessage(event.message)) {
      const responseIds = [...active.assistantItemIds.values()];
      const sessionManager = this.#sessions.get(conversationKey(projectId, conversationId))?.session.sessionManager;
      queueMicrotask(() => {
        const entry = sessionManager?.getBranch().findLast((entry) => entry.type === "message" && entry.message === event.message);
        if (!entry) return;
        for (const id of responseIds) {
          const item = active.items.get(id);
          if (item?.type === "agentMessage" && item.status === "completed" && item.phase === "final_answer") {
            this.#updateItem(projectId, active, { ...item, branchEntryId: entry.id });
          }
        }
      });
      const status = threadItemStatus(event.message.stopReason);
      active.lastError = event.message.stopReason === "error" ? this.#turnError(active, assistantMessageError(event.message)) : undefined;
      for (const [contentIndex, itemId] of active.assistantItemIds) {
        if (status === "completed" && active.completedAssistantIndexes.has(contentIndex)) continue;
        const content = Array.isArray(event.message.content) ? event.message.content[contentIndex] : undefined;
        const phase = assistantMessagePhase(content, event.message.stopReason);
        const item = active.items.get(itemId);
        if (item?.type !== "agentMessage") continue;
        this.#completeItem(projectId, active, {
          ...item,
          ...(content && content.type === "text" ? { text: normalizeAssistantText(content.text) } : {}),
          status,
          ...(phase ? { phase } : {}),
          ...(active.lastError ? { error: active.lastError } : {}),
        });
      }
      if (active.assistantItemIds.size === 0 && status !== "completed") {
        const itemId = `${active.turnId}:assistant:${active.assistantSequence++}`;
        const item: Extract<ThreadItem, { type: "agentMessage" }> = {
          id: itemId,
          turnId: active.turnId,
          type: "agentMessage",
          text: "",
          status,
          ...(active.lastError ? { error: active.lastError } : {}),
        };
        this.#startItem(projectId, active, { ...item, status: "inProgress" });
        this.#completeItem(projectId, active, item);
      }
      active.assistantItemIds.clear();
      active.assistantTextNormalizers.clear();
      active.completedAssistantIndexes.clear();
      active.preparingToolItemIds.clear();
    } else if (event.type === "auto_retry_start" || event.type === "native_retry_start") {
      active.retryAttempts = (active.retryAttempts ?? 0) + 1;
      const item: Extract<ThreadItem, { type: "retry" }> = {
        id: `${active.turnId}:retry`,
        turnId: active.turnId,
        type: "retry",
        status: "inProgress",
        attempt: event.attempt,
        maxAttempts: event.maxAttempts,
        delayMs: event.delayMs,
        error: this.#retryError(active, event.errorMessage),
      };
      active.retryItemId = item.id;
      this.#updateItem(projectId, active, item);
    } else if (event.type === "auto_retry_end" || event.type === "native_retry_recovered" || event.type === "native_turn_error") {
      const item = active.retryItemId ? active.items.get(active.retryItemId) : undefined;
      if (event.type === "native_turn_error") {
        if (isCancelling(active)) return;
        const error = this.#retryError(active, event.message);
        // 保持排行，直到本土轮次以权威结果解决。
        if (item?.type === "retry") this.#completeItem(projectId, active, { ...item, status: "failed", error });
        else this.#ensureTerminalAgentItem(projectId, active, "failed", error);
        return;
      }
      if (item?.type === "retry") {
        if (event.type === "native_retry_recovered" || event.success) {
          this.#completeItem(projectId, active, { ...item, status: "completed" });
          active.items.delete(item.id);
        } else {
          const error = this.#retryError(active, event.finalError ?? active.lastError?.message ?? item.error.message);
          this.#completeItem(projectId, active, { ...item, status: "failed", error });
        }
      }
      active.retryItemId = undefined;
    } else if (event.type === "compaction_start") {
      const started = this.#startItem(projectId, active, {
        id: `${active.turnId}:compaction`,
        turnId: active.turnId,
        type: "contextCompaction",
        status: "inProgress",
      });
      active.startedEventId ??= started.id;
      active.startedAt ??= Date.parse(started.timestamp);
    } else if (event.type === "compaction_end") {
      const stopped = event.aborted && isCancelling(active);
      const status = stopped ? "cancelled" : event.aborted || event.errorMessage ? "failed" : "completed";
      const error = event.errorMessage ?? (event.aborted
        ? event.willRetry ? "Context compaction interrupted; retrying" : stopped ? "Context compaction stopped" : "Context compaction interrupted"
        : undefined);
      this.#completeItem(projectId, active, {
        id: `${active.turnId}:compaction`,
        turnId: active.turnId,
        type: "contextCompaction",
        status,
        ...(event.result ? {
          summary: event.result.summary,
          tokensBefore: event.result.tokensBefore,
          estimatedTokensAfter: event.result.estimatedTokensAfter,
        } : {}),
        ...(error ? { error: normalizeAgentError(error) } : {}),
      });
    } else if (event.type === "tool_execution_start") {
      if (event.toolName === PROPOSED_PLAN_TOOL) {
        const item = proposedPlanItem(active.turnId, event.toolCallId, event.args);
        if (item) {
          this.#updateItem(projectId, active, item);
          this.#completeItem(projectId, active, item);
        }
        return;
      }
      if (event.toolName === "update_plan" || event.toolName === "questionnaire") return;
      const itemId = active.toolItemIds.get(event.toolCallId) ?? `${active.turnId}:tool:${event.toolCallId}`;
      active.toolItemIds.set(event.toolCallId, itemId);
      const args = toolArguments(event.toolName, event.args);
      this.#updateItem(projectId, active, toolThreadItem(active.turnId, itemId, event.toolCallId, event.toolName, args, "inProgress"));
    } else if (event.type === "tool_execution_update") {
      if (event.toolName === "update_plan" || event.toolName === "questionnaire") return;
      const result = toolOutput(event.partialResult);
      const itemId = active.toolItemIds.get(event.toolCallId) ?? `${active.turnId}:tool:${event.toolCallId}`;
      const item = active.items.get(itemId);
      if (item?.type === "dynamicToolCall" || item?.type === "mcpToolCall") {
        this.#updateItem(projectId, active, { ...item, ...result });
      }
    } else if (event.type === "tool_execution_end") {
      if (event.toolName === "questionnaire" || event.toolName === PROPOSED_PLAN_TOOL) return;
      if (event.toolName === "update_plan") {
        const plan = toolPlan(event.result);
        if (!event.isError && plan) {
          const item: ThreadItem = {
            id: `${active.turnId}:plan`,
            turnId: active.turnId,
            type: "plan",
            plan,
          };
          this.#updateItem(projectId, active, item);
          this.#completeItem(projectId, active, item);
        }
        return;
      }
      const result = toolOutput(event.result);
      const itemId = active.toolItemIds.get(event.toolCallId) ?? `${active.turnId}:tool:${event.toolCallId}`;
      const current = active.items.get(itemId);
      const item = current?.type === "dynamicToolCall" || current?.type === "mcpToolCall"
        ? current
        : toolThreadItem(active.turnId, itemId, event.toolCallId, event.toolName, undefined, "inProgress");
      if (event.isError && item.type === "mcpToolCall" && item.server)
        this.options.onMcpToolFailed?.(item.server, item.tool, result.output ?? "");
      this.#completeItem(projectId, active, {
        ...item,
        status: event.isError ? "failed" : "completed",
        ...result,
      });
    }
  }

  #startItem(projectId: string, active: ActiveTurn, item: ThreadItem) {
    active.items.set(item.id, item);
    return this.events.publish(projectId, "item.started", { item }, eventScope(active));
  }

  #updateItem(projectId: string, active: ActiveTurn, item: ThreadItem): void {
    const type = active.items.has(item.id) ? "item.updated" : "item.started";
    active.items.set(item.id, item);
    this.events.publish(projectId, type, { item }, eventScope(active));
  }

  #completeItem(projectId: string, active: ActiveTurn, item: ThreadItem): void {
    const previous = active.items.get(item.id);
    if (item.type === "approvalRequest" && previous?.type === "approvalRequest" && previous.status === "inProgress") {
      this.#sessions.get(conversationKey(projectId, active.conversationId))?.session.sessionManager?.appendCustomEntry("ohmygame-approval", { version: 1, item });
    }
    active.items.set(item.id, item);
    this.events.publish(projectId, "item.completed", { item }, eventScope(active));
  }

  #appendItemText(active: ActiveTurn, itemId: string, delta: string): void {
    const item = active.items.get(itemId);
    if (item?.type === "agentMessage" || item?.type === "reasoning") {
      active.items.set(itemId, { ...item, text: item.text + delta });
    }
  }

  #completeOpenItems(projectId: string, active: ActiveTurn, status: "completed" | "cancelled" | "failed", error?: ThreadItemError): void {
    for (const item of active.items.values()) {
      if (item.type === "agentMessage" && item.id === terminalAgentItemId(active.turnId)) {
        // 已报的本地错误是实时反馈。最后的消息会提供存储错误。
        this.#completeItem(projectId, active, { ...item, status: "completed" });
        active.items.delete(item.id);
      } else if (item.type === "agentMessage" && item.status === "inProgress") {
        this.#completeItem(projectId, active, { ...item, status, ...(status === "failed" && error ? { error } : {}) });
      } else if (item.type === "reasoning" && item.status === "inProgress") {
        this.#completeItem(projectId, active, { ...item, status: "completed" });
      } else if ((item.type === "dynamicToolCall" || item.type === "mcpToolCall") &&
        (item.status === "preparing" || item.status === "inProgress")) {
        this.#completeItem(projectId, active, { ...item, status: "failed" });
      } else if (item.type === "contextCompaction" && item.status === "inProgress") {
        this.#completeItem(projectId, active, {
          ...item,
          status: status === "completed" ? "completed" : status === "cancelled" ? "cancelled" : "failed",
          ...(error ? { error } : {}),
        });
      } else if (item.type === "retry" && item.id === active.retryItemId) {
        const hideRetry = status === "completed" || (status === "cancelled" && item.status === "failed");
        this.#completeItem(projectId, active, {
          ...item,
          status: hideRetry ? "completed" : "failed",
          ...(error ? { error } : {}),
        });
        if (hideRetry) active.items.delete(item.id);
      } else if (item.type === "approvalRequest" && item.status === "inProgress") {
        this.#completeItem(projectId, active, { ...item, status: status === "failed" ? "failed" : "cancelled" });
      } else if (item.type === "userInputRequest" && item.status === "inProgress") {
        this.#completeItem(projectId, active, {
          ...item,
          status: status === "cancelled" ? "cancelled" : "failed",
          ...(error ? { error } : {}),
        });
      }
    }
  }

  #ensureTerminalAgentItem(projectId: string, active: ActiveTurn, status: "cancelled" | "failed", error?: ThreadItemError): void {
    const previous = [...active.items.values()].findLast((item) => item.type === "agentMessage");
    if (previous?.type === "agentMessage" && previous.status === status) {
      if (error && previous.error !== error) this.#completeItem(projectId, active, { ...previous, error });
      return;
    }
    const item: Extract<ThreadItem, { type: "agentMessage" }> = {
      id: terminalAgentItemId(active.turnId),
      turnId: active.turnId,
      type: "agentMessage",
      text: "",
      status,
      ...(error ? { error } : {}),
    };
    this.#startItem(projectId, active, { ...item, status: "inProgress" });
    this.#completeItem(projectId, active, item);
  }

  #markCancelled(projectId: string, active: ActiveTurn): void {
    this.#completeOpenItems(projectId, active, "cancelled");
    this.#ensureTerminalAgentItem(projectId, active, "cancelled");
    this.#setState(projectId, active.conversationId, { status: "idle" });
    this.events.publish(projectId, "agent.cancelled", {}, eventScope(active));
  }

  #retryError(active: ActiveTurn, message: string): ThreadItemError {
    const error = normalizeAgentError(message);
    return this.#turnError(active, active.lastError?.message === error.message ? active.lastError : error);
  }

  #turnError(active: ActiveTurn, error: ThreadItemError): ThreadItemError {
    const model = this.#sessions.get(conversationKey(active.projectId, active.conversationId))?.session.model;
    return normalizeAgentError(error.message, {
      ...(model ? { provider: model.provider, model: model.id, endpoint: model.baseUrl } : {}),
      ...error.diagnostics,
      ...this.options.errorDiagnostics?.(),
      ...(active.retryAttempts !== undefined ? { retryAttempts: active.retryAttempts } : {}),
    });
  }

  #markError(projectId: string, active: ActiveTurn, failure: ThreadItemError): void {
    const error = this.#turnError(active, failure);
    this.#completeOpenItems(projectId, active, "failed", error);
    this.#ensureTerminalAgentItem(projectId, active, "failed", error);
    try {
      this.#sessions.get(conversationKey(projectId, active.conversationId))?.session.sessionManager?.appendCustomEntry(AGENT_ERROR_ENTRY, {
        version: 1, error, ...(!active.userMessageStarted ? { beforeUserMessage: true } : {}),
      });
    } catch {
      console.warn("Could not save agent failure diagnostics");
    }
    // 继续正常轮次会降低规划轮次的极限，如只读。
    this.#setState(projectId, active.conversationId, { status: "error", error: error.message }, error.code === "quota_exceeded" && active.mode !== "planning");
    this.events.publish(projectId, "agent.error", { error: error.message, ...(error.code ? { code: error.code } : {}), ...(error.diagnostics ? { diagnostics: error.diagnostics } : {}) }, eventScope(active));
  }

  #setState(projectId: string, conversationId: string, state: ConversationAgentState, limitReached = false): void {
    this.#agentStates.set(conversationKey(projectId, conversationId), state);
    this.options.onActivityChange?.();
    this.options.onLimitChange?.(projectId, conversationId, limitReached);
  }

  isProjectBusy(projectId: string): boolean {
    const prefix = `${projectId}:`;
    return this.#puttingBack.has(projectId) || [...this.#activeTurns.keys(), ...this.#revisions].some((key) => key.startsWith(prefix));
  }

  invalidateProjectSessions(projectId: string): void {
    this.#invalidatedProjects.add(projectId);
    this.#flushInvalidatedProject(projectId);
  }

  forgetProject(projectId: string): void {
    this.#invalidatedProjects.delete(projectId);
    const prefix = `${projectId}:`;
    for (const key of this.#sessions.keys()) {
      if (key.startsWith(prefix)) this.#forgetConversation(key);
    }
    for (const key of this.#agentStates.keys()) {
      if (key.startsWith(prefix)) this.#agentStates.delete(key);
    }
  }

  #flushInvalidatedProject(projectId: string): void {
    // 每一个改变，保持项目转回这里。
    this.#startDeferredAgentTurns(projectId);
    const prefix = `${projectId}:`;
    for (const [key, managed] of this.#sessions) {
      if (key.startsWith(prefix) && this.#runtimeChanged(managed) && !this.#activeTurns.has(key) && !this.#revisions.has(key) && !this.#sessionLoads.has(key)) this.#forgetConversation(key);
    }
    if (!this.#invalidatedProjects.has(projectId) || this.isProjectBusy(projectId) || [...this.#sessionLoads.keys()].some((key) => key.startsWith(prefix))) return;
    this.#invalidatedProjects.delete(projectId);
    for (const key of this.#sessions.keys()) {
      if (key.startsWith(prefix)) this.#forgetConversation(key);
    }
  }

  #runtimeChanged(managed: ManagedSession): boolean {
    const runtime = managed.session.runtime;
    return !!runtime && managed.runtimeRevision !== (this.#runtimeRevisions.get(runtime) ?? 0);
  }

  /**
   * 让我们去使用 Pi 会话，暂时没有使用。每一个会话都保存着全部记录，包括图像，并且下一次消息会像重启后一样从文件上再次加载它。一个编码智能体保存着自己的记录，所以会话会一直保留：放弃只会停止进程。
   */
  #releaseIdleSessions(): void {
    const now = Date.now();
    for (const [key, managed] of this.#sessions) {
      if (managed.session.runtime) continue;
      const busy = this.#activeTurns.has(key) || this.#revisions.has(key) || this.#archiving.has(key)
        || this.#sessionChanges.has(key) || this.#queueMutations.has(key)
        || Boolean(this.#pendingPrompts.get(key)?.length) || Boolean(this.#steeringPrompts.get(key)?.length);
      if (busy) managed.lastUsed = now;
      else if (now - managed.lastUsed >= IDLE_SESSION_MS) void this.#forgetConversation(key);
    }
  }

  #forgetConversation(key: string): void | Promise<void> {
    const managed = this.#sessions.get(key);
    // 已经放手了，也许还是要关门了。
    if (!managed) return this.#conversationDisposals.get(key);
    managed.unsubscribe();
    this.#sessions.delete(key);
    const stopped = Promise.resolve(managed.session.dispose()).catch(() => {}).finally(() => {
      this.#sessionDisposals.delete(managed.session);
      if (this.#conversationDisposals.get(key) === stopped) this.#conversationDisposals.delete(key);
    });
    this.#sessionDisposals.set(managed.session, stopped);
    this.#conversationDisposals.set(key, stopped);
    return stopped;
  }
}

/**
 * 写着仍然属于对话的转折结束的地方，正如它留下的条目所说。
 * 轮次的结束在运行结束时被记录下来，运行结束是在被排队的一条消息之后，而下一条消息之后也可能出现晚尾。
 * 在发出这种信息之前，如果再回头，就会使轮次的改变消失。
 * 转折被取消的，只有在文件停留时，如编辑消息时，才能继续。恢复时，它们会回到尚未撤销的地方，所以转折可能再次被取消。告诉撤销模型的注释无论用哪种方式都留下了。
 */
/**
 * 模型，推理水平和快速模式属于对话而不是它的历史，一个会话不断地运行在它们身上，所以回到他们被选中的地方，带他们一起走。
 */
export function carrySettings(sessionManager: NonNullable<CodingSession["sessionManager"]>, left: readonly SessionEntry[]): void {
  const kept = new Set(sessionManager.getBranch().map((entry) => entry.id));
  const gone = left.filter((entry) => !kept.has(entry.id));
  const model = gone.findLast((entry) => entry.type === "model_change");
  const selected = sessionManager.buildSessionContext().model;
  if (model?.type === "model_change" && (selected?.provider !== model.provider || selected.modelId !== model.modelId)) {
    sessionManager.appendModelChange(model.provider, model.modelId);
  }
  const thinking = gone.findLast((entry) => entry.type === "thinking_level_change");
  if (thinking?.type === "thinking_level_change") sessionManager.appendThinkingLevelChange(thinking.thinkingLevel);
  for (const type of [NATIVE_REASONING_ENTRY, NATIVE_FAST_MODE_ENTRY]) {
    const native = gone.findLast((entry) => entry.type === "custom" && entry.customType === type);
    if (native?.type === "custom") sessionManager.appendCustomEntry(type, native.data);
  }
}

function carryTurnEnds(sessionManager: NonNullable<CodingSession["sessionManager"]>, left: readonly SessionEntry[], undone = false): void {
  carrySettings(sessionManager, left);
  const kept = sessionManager.getBranch();
  const ids = new Set(kept.map((entry) => entry.id));
  // 停留的轮次是检查站，其信息仍然在那里；最后一个检查站可能已经失去自己的检查站。
  const turns = new Set<string>();
  const ended = new Set<string>();
  let checkpoint: string | undefined;
  for (const entry of kept) {
    if (entry.type === "message" && entry.message.role === "user") {
      if (checkpoint) turns.add(checkpoint);
      checkpoint = undefined;
    } else if (entry.type === "custom" && entry.customType === CHECKPOINT_ENTRY) {
      checkpoint = entry.id;
    } else if (entry.type === "custom" && entry.customType === TURN_END_ENTRY) {
      const end = parseStoredTurnEnd(entry.data);
      if (end) ended.add(end.checkpoint);
    }
  }
  for (const entry of left) {
    if (entry.type !== "custom" || entry.customType !== TURN_END_ENTRY || ids.has(entry.id)) continue;
    const end = parseStoredTurnEnd(entry.data);
    if (!end || !turns.has(end.checkpoint) || ended.has(end.checkpoint)) continue;
    sessionManager.appendCustomEntry(TURN_END_ENTRY, end);
    ended.add(end.checkpoint);
  }
  if (!undone) return;
  // 最后一个轮次的轮次说它现在如何轮次结束后再读。
  const last = new Map<string, StoredCheckpointUndone>();
  for (const entry of left) {
    if (entry.type !== "custom" || entry.customType !== CHECKPOINT_UNDONE_ENTRY || ids.has(entry.id)) continue;
    const stored = parseStoredCheckpointUndone(entry.data);
    if (stored && turns.has(stored.checkpoint) && ended.has(stored.checkpoint)) last.set(stored.checkpoint, stored);
  }
  for (const stored of last.values()) sessionManager.appendCustomEntry(CHECKPOINT_UNDONE_ENTRY, stored);
}

const REFERENCE_MARKER = "<workspace-file-references>";
const LOCAL_ATTACHMENTS_MARKER = "<local-attachments>";
const USER_PROMPT_ENTRY = "ohmygame-user-prompt";
/** 模式的转折上下文，如计划模式的指令；隐藏在对话中。 */
const TURN_CONTEXT_MESSAGE = "ohmygame-turn-context";
/** 消息、 编辑、 恢复或撤销等内容在项目文件被放回时被解答。 */
/** 超过提供者提示缓存和连接的时间最后，所以放行需要重新加载，而不再使用。 */
const IDLE_SESSION_MS = 15 * 60_000;
const IDLE_SESSION_SWEEP_MS = 60_000;
const PUTTING_BACK = "Wait until the project's files have been put back";
const ARCHIVING = "This conversation is being archived";
// 跑步结束要等多久等待它清理等待结束它时的快照。
// 一张快照只读到从之前的一张快照以来的变化，笔记本电脑磁盘上大约每秒60 MB，所以现在是时候一个写超过千兆字节的轮次。
// 轮次关闭，没有结束，如果快照真的回来，稍后得到一个。
const CLOSING_MS = 30_000;
/** `within` 在工作没有及时回来时给出什么。 */
const TOO_LONG = Symbol("too long");

/** 给出工作所给出的，或者 `ms` 之后没有回来的 `TOO_LONG`。工作本身继续。 */
async function within<T>(work: Promise<T>, ms: number): Promise<T | typeof TOO_LONG> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<typeof TOO_LONG>((resolve) => { timer = setTimeout(() => resolve(TOO_LONG), ms); })]);
  } finally {
    clearTimeout(timer);
  }
}

interface StoredPromptDetails {
  version: 1;
  wirePromptHash: string;
  prompt: string;
  source?: PromptSource;
  mentions: PluginMention[];
  references: PromptReference[];
  attachments: ConversationAttachment[];
  attachmentContext: string;
}

function promptWithReferences(prompt: string, references: PromptReference[]): string {
  if (references.length === 0) return prompt;
  return `${prompt}\n\n${REFERENCE_MARKER}\n${JSON.stringify(references.map(({ path }) => path))}\n</workspace-file-references>`;
}

/** 技能（Speechs） 消息名称，每个名称都作为块 Pi 本身为 `/skill:` 写，写在消息前。 */
export function skillBlocksPrompt(prompt: string, skills: ReadonlyArray<{ name: string; filePath: string; baseDir: string }>): string {
  const byName = new Map(skills.map((skill) => [skill.name, skill]));
  const blocks = invokedSkills(prompt, byName.keys()).flatMap((name) => {
    const skill = byName.get(name)!;
    try {
      const body = stripFrontmatter(readFileSync(skill.filePath, "utf8")).trim();
      return [`<skill name="${skill.name}" location="${skill.filePath}">\nReferences are relative to ${skill.baseDir}.\n\n${body}\n</skill>`];
    } catch {
      return [];
    }
  });
  return blocks.length ? `${blocks.join("\n\n")}\n\n${prompt}` : prompt;
}

/**
 * 其 Skill 块下的信息。 Pi 自身的 `/skill:` 扩展从消息中丢弃了名称，因此一个 Skill 消息不会以 `$name` 的名称返回。
 */
function withoutSkillBlocks(value: string): string {
  const names: string[] = [];
  let rest = value;
  for (let block = parseSkillBlock(rest); block; block = parseSkillBlock(rest)) {
    names.push(block.name);
    rest = block.userMessage ?? "";
  }
  if (!names.length) return value;
  const unnamed = names.filter((name) => !invokedSkills(rest, [name]).length).map((name) => `$${name}`);
  return [...unnamed, rest].filter(Boolean).join(" ");
}

function parseUserPrompt(value: string): { text: string; mentions: PluginMention[]; references: PromptReference[]; attachments: ConversationAttachment[]; attachmentContext: string } {
  const editorContext = splitPromptContext(value);
  const localAttachments = parseLocalAttachments(editorContext.rest);
  const source = withoutPlanModeText(localAttachments ? localAttachments.visible : editorContext.rest);
  const attachmentContext = `${localAttachments?.context ?? ""}${editorContext.block}`;
  const marker = `\n\n${REFERENCE_MARKER}\n`;
  const index = source.lastIndexOf(marker);
  const visible = index < 0 ? source : source.slice(0, index);
  const parsed = parsePluginMentions(withoutSkillBlocks(visible));
  const text = parsed.text;
  const attachments = localAttachments?.attachments ?? [];
  if (index < 0) return { text, mentions: parsed.mentions, references: [], attachments, attachmentContext };
  const closing = "\n</workspace-file-references>";
  const encoded = source.slice(index + marker.length, source.endsWith(closing) ? -closing.length : undefined);
  try {
    const paths: unknown = JSON.parse(encoded);
    return {
      text,
      mentions: parsed.mentions,
      references: Array.isArray(paths)
        ? paths.filter((item): item is string => typeof item === "string").map((path) => ({ type: "workspace-file", path }))
        : [],
      attachments,
      attachmentContext,
    };
  } catch {
    return { text, mentions: parsed.mentions, references: [], attachments, attachmentContext };
  }
}

function parseLocalAttachments(value: string): { visible: string; attachments: ConversationAttachment[]; context: string } | undefined {
  const marker = `\n\n${LOCAL_ATTACHMENTS_MARKER}\n`;
  const index = value.lastIndexOf(marker);
  if (index >= 0) {
    const closing = "\n</local-attachments>";
    const closingIndex = value.indexOf(closing, index + marker.length);
    if (closingIndex >= 0) {
      const encoded = value.slice(index + marker.length, closingIndex);
      try {
        const parsed: unknown = JSON.parse(encoded);
        const files = parsed && typeof parsed === "object" ? (parsed as { files?: unknown }).files : undefined;
        if (Array.isArray(files)) {
          return { visible: `${value.slice(0, index)}${value.slice(closingIndex + closing.length)}`, attachments: files.filter(isConversationAttachment), context: value.slice(index, closingIndex + closing.length) };
        }
      } catch {
        // 保留无法解析的私人上下文，退出用户可见的消息。
      }
      return { visible: `${value.slice(0, index)}${value.slice(closingIndex + closing.length)}`, attachments: [], context: value.slice(index, closingIndex + closing.length) };
    }
  }
  return undefined;
}

function isConversationAttachment(value: unknown): value is ConversationAttachment {
  if (!value || typeof value !== "object") return false;
  const attachment = value as Partial<ConversationAttachment>;
  return typeof attachment.name === "string"
    && typeof attachment.relativePath === "string"
    && typeof attachment.size === "number"
    && (attachment.kind === "image" || attachment.kind === "text" || attachment.kind === "document" || attachment.kind === "audio" || attachment.kind === "video" || attachment.kind === "model" || attachment.kind === "archive" || attachment.kind === "binary")
    && (attachment.mediaType === undefined || typeof attachment.mediaType === "string");
}

function parseStoredPromptDetails(value: unknown): StoredPromptDetails | undefined {
  if (!value || typeof value !== "object") return undefined;
  const details = value as Partial<StoredPromptDetails>;
  if (details.version !== 1 || typeof details.wirePromptHash !== "string" || typeof details.prompt !== "string" || typeof details.attachmentContext !== "string") return undefined;
  if (!Array.isArray(details.mentions) || !details.mentions.every(isPluginMention)) return undefined;
  if (!Array.isArray(details.references) || !details.references.every(isPromptReference)) return undefined;
  if (!Array.isArray(details.attachments) || !details.attachments.every(isConversationAttachment)) return undefined;
  if (details.source !== undefined && (!details.source || typeof details.source !== "object" || typeof details.source.plugin !== "string" || !/^[a-z0-9-]+\/[a-z0-9-]+$/.test(details.source.plugin))) return undefined;
  return details as StoredPromptDetails;
}

function isPluginMention(value: unknown): value is PluginMention {
  if (!value || typeof value !== "object") return false;
  const mention = value as Partial<PluginMention>;
  return typeof mention.name === "string" && typeof mention.displayName === "string" && typeof mention.marketplaceId === "string";
}

function isPromptReference(value: unknown): value is PromptReference {
  if (!value || typeof value !== "object") return false;
  const reference = value as Partial<PromptReference>;
  return reference.type === "workspace-file" && typeof reference.path === "string";
}

function lastUserPrompt(project: ProjectState, sessionPath: string): {
  id: string;
  mentions: PluginMention[];
  references: PromptReference[];
  images: PromptImage[];
  attachments: ConversationAttachment[];
  attachmentContext: string;
} | undefined {
  const entries = SessionManager.open(sessionPath, sessionDirectory(project), project.workspacePath).getBranch();
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry.type !== "message" || entry.message.role !== "user") continue;
    const parsed = parseUserPrompt(textContent(entry.message.content));
    const details = storedPromptBefore(entries, index, textContent(entry.message.content));
    return {
      id: entry.id,
      mentions: details?.mentions ?? parsed.mentions,
      references: details?.references ?? parsed.references,
      images: imageContent(entry.message.content),
      attachments: details?.attachments ?? parsed.attachments,
      attachmentContext: details?.attachmentContext ?? parsed.attachmentContext,
    };
  }
  return undefined;
}

function storedPromptBefore(entries: readonly SessionEntry[], userIndex: number, wirePrompt: string): StoredPromptDetails | undefined {
  for (let index = userIndex - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry.type === "message" && entry.message.role === "user") return undefined;
    if (entry.type !== "custom" || entry.customType !== USER_PROMPT_ENTRY) continue;
    const details = parseStoredPromptDetails(entry.data);
    return details?.wirePromptHash === promptHash(wirePrompt) ? details : undefined;
  }
  return undefined;
}

function sessionDirectory(project: ProjectState): string {
  return path.join(project.storagePath ?? path.dirname(project.workspacePath), "session");
}

function conversationKey(projectId: string, conversationId: string): string {
  return `${projectId}:${conversationId}`;
}

function isCancelling(turn: ActiveTurn): boolean {
  return turn.status === "cancelling";
}

function eventScope(turn: ActiveTurn): { conversationId: string; turnId: string } {
  return { conversationId: turn.conversationId, turnId: turn.turnId };
}

function textContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((item): item is { type: "text"; text: string } => Boolean(
      item && typeof item === "object" &&
      (item as { type?: unknown }).type === "text" &&
      typeof (item as { text?: unknown }).text === "string",
    ))
    .map((item) => item.text)
    .join("");
}

function assistantBlockPhase(content: unknown): AgentMessagePhase | undefined {
  if (!content || typeof content !== "object" || (content as { type?: unknown }).type !== "text") return undefined;
  const direct = (content as { phase?: unknown }).phase;
  if (direct === "commentary" || direct === "final_answer") return direct;
  const signature = (content as { textSignature?: unknown }).textSignature;
  if (typeof signature !== "string" || !signature.startsWith("{")) return undefined;
  try {
    const phase = (JSON.parse(signature) as { phase?: unknown }).phase;
    return phase === "commentary" || phase === "final_answer" ? phase : undefined;
  } catch {
    return undefined;
  }
}

function assistantMessagePhase(content: unknown, stopReason: string): AgentMessagePhase | undefined {
  const explicit = assistantBlockPhase(content);
  if (explicit) return explicit;
  if (stopReason === "toolUse") return "commentary";
  return stopReason === "stop" || stopReason === "length" ? "final_answer" : undefined;
}

function imageContent(content: unknown): PromptImage[] {
  if (!Array.isArray(content)) return [];
  return content.flatMap((item) => {
    if (!item || typeof item !== "object" || (item as { type?: unknown }).type !== "image") return [];
    const mediaType = (item as { mimeType?: unknown }).mimeType;
    const data = (item as { data?: unknown }).data;
    if (!isPromptImageMediaType(mediaType) || typeof data !== "string") return [];
    const url = (item as { url?: unknown }).url;
    return [{ mediaType, data, ...(typeof url === "string" ? { url } : {}) }];
  });
}

function isPromptImageMediaType(value: unknown): value is PromptImage["mediaType"] {
  return value === "image/png" || value === "image/jpeg" || value === "image/webp" || value === "image/gif";
}

function toPiImage(image: PromptImage): PiPromptImage {
  return { type: "image", mimeType: image.mediaType, data: image.data };
}

type StoredPromptSource = Pick<ActiveTurn, "prompt" | "mentions" | "references" | "attachments" | "attachmentContext" | "source">;

function appendPromptDetails(sessionManager: CodingSession["sessionManager"], value: StoredPromptSource, wirePrompt: string): void {
  if (!sessionManager || (value.references.length === 0 && value.attachments.length === 0 && !value.attachmentContext.trim() && !value.source)) return;
  const details: StoredPromptDetails = {
    version: 1,
    wirePromptHash: promptHash(wirePrompt),
    prompt: value.prompt,
    ...(value.source ? { source: value.source } : {}),
    mentions: value.mentions,
    references: value.references,
    attachments: value.attachments,
    attachmentContext: value.attachmentContext,
  };
  sessionManager.appendCustomEntry(USER_PROMPT_ENTRY, details);
}

function promptHash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

async function replayQueue(
  session: CodingSession,
  steering: readonly QueuedPrompt[],
  pending: readonly QueuedPrompt[],
): Promise<void> {
  session.clearQueue!();
  for (const item of steering) {
    await session.steer!(item.wirePrompt, item.images.length ? item.images.map(toPiImage) : undefined);
  }
  for (const item of pending) {
    await session.followUp!(item.wirePrompt, item.images.length ? item.images.map(toPiImage) : undefined);
  }
}

function threadItemStatus(stopReason: string): "completed" | "cancelled" | "failed" {
  if (stopReason === "error") return "failed";
  if (stopReason === "aborted") return "cancelled";
  return "completed";
}

function isAssistantMessage(message: unknown): message is {
  role: "assistant";
  content: unknown;
  stopReason: string;
  errorMessage?: string;
} {
  return Boolean(message && typeof message === "object" && (message as { role?: unknown }).role === "assistant");
}

function isUserMessage(message: unknown): message is { role: "user"; content: unknown } {
  return Boolean(message && typeof message === "object" && (message as { role?: unknown }).role === "user");
}

function partialToolCall(message: unknown, contentIndex: number): { id: string; name: string } | undefined {
  if (!message || typeof message !== "object") return undefined;
  const content = (message as { content?: unknown }).content;
  if (!Array.isArray(content)) return undefined;
  const block = content[contentIndex];
  if (!block || typeof block !== "object" || (block as { type?: unknown }).type !== "toolCall") return undefined;
  const id = (block as { id?: unknown }).id;
  const name = (block as { name?: unknown }).name;
  return {
    id: typeof id === "string" ? id : "",
    name: typeof name === "string" ? name : "",
  };
}

const MAX_GENERIC_TOOL_ARGUMENTS = 2_000;

function toolArguments(toolName: string, args: unknown): unknown {
  const values = record(args);
  if (!values) return boundedValue(args);

  switch (toolName) {
    case "bash": return boundedValue(compactRecord(values, ["command", "timeout"]));
    case "read": return boundedValue(compactRecord(values, ["path", "offset", "limit"]));
    case "write":
    case "edit": return boundedValue(compactRecord(values, ["path", "file_path"]));
    case "mcp": return mcpToolArguments(values);
    default: return boundedValue(args);
  }
}

function toolThreadItem(
  turnId: string,
  itemId: string,
  toolCallId: string,
  toolName: string,
  args: unknown,
  status: "preparing" | "inProgress",
): Extract<ThreadItem, { type: "dynamicToolCall" | "mcpToolCall" }> {
  const mcp = parseMcpToolIdentity(toolName, args);
  return mcp ? {
    id: itemId,
    turnId,
    type: "mcpToolCall",
    toolCallId,
    server: mcp.server,
    tool: mcp.tool,
    status,
    arguments: mcpToolInput(args),
  } : {
    id: itemId,
    turnId,
    type: "dynamicToolCall",
    toolCallId,
    tool: toolName,
    status,
    arguments: args,
  };
}

function mcpToolArguments(values: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = Object.fromEntries(
    ["server", "tool", "connect", "describe", "instructions", "search", "action"]
      .filter((key) => typeof values[key] === "string")
      .map((key) => [key, (values[key] as string).slice(0, 300)]),
  );
  if (values.args !== undefined) result.args = boundedValue(values.args, 1_000);
  return result;
}

function compactRecord(values: Record<string, unknown>, keys: string[]): Record<string, unknown> | undefined {
  const result = Object.fromEntries(keys.filter((key) => values[key] !== undefined).map((key) => [key, values[key]]));
  return Object.keys(result).length > 0 ? result : undefined;
}

function boundedValue(value: unknown, maxLength = MAX_GENERIC_TOOL_ARGUMENTS): unknown {
  if (value === undefined) return undefined;
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(value);
  } catch {
    return String(value).slice(0, maxLength);
  }
  if (serialized === undefined) return String(value).slice(0, maxLength);
  if (serialized.length <= maxLength) return JSON.parse(serialized) as unknown;
  return `${serialized.slice(0, maxLength)}\n... arguments truncated ...`;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function toolOutput(result: unknown, includeFullOutput = false): Pick<
  Extract<ThreadItem, { type: "dynamicToolCall" }>,
  "output" | "truncated" | "artifact" | "images" | "webSearch" | "lineChanges" | "fileDiff" | "exitCode"
> {
  const details = record(record(result)?.details);
  const artifact = toolArtifact(result);
  const webSearch = toolWebSearch(result);
  const images = result && typeof result === "object" && "content" in result
    ? imageContent((result as { content?: unknown }).content)
    : [];
  const media = {
    ...fileChangeMetadata(details),
    ...(typeof details?.exitCode === "number" && Number.isInteger(details.exitCode) ? { exitCode: details.exitCode } : {}),
    ...(artifact ? { artifact } : {}),
    ...(images.length ? { images } : {}),
    ...(webSearch ? { webSearch } : {}),
  };
  const value = result && typeof result === "object" && "content" in result
    ? textContent((result as { content?: unknown }).content)
    : stringify(result);
  if (!value) return media;
  if (includeFullOutput || value.length <= MAX_TOOL_OUTPUT) return { output: value, ...media };
  return { output: boundToolOutput(value), truncated: true, ...media };
}

function toolWebSearch(result: unknown): Extract<ThreadItem, { type: "dynamicToolCall" }>["webSearch"] {
  const details = result && typeof result === "object" && "details" in result ? (result as { details?: unknown }).details : undefined;
  const value = details && typeof details === "object" && "webSearch" in details ? (details as { webSearch?: unknown }).webSearch : undefined;
  if (!value || typeof value !== "object") return undefined;
  const metadata = value as { provider?: unknown; providerName?: unknown; fallbackFrom?: unknown };
  if ((metadata.provider !== "exa" && metadata.provider !== "parallel" && metadata.provider !== "custom") || typeof metadata.providerName !== "string") return undefined;
  const fallbackFrom = metadata.fallbackFrom;
  return { provider: metadata.provider, providerName: metadata.providerName, ...(fallbackFrom === "exa" || fallbackFrom === "parallel" || fallbackFrom === "custom" ? { fallbackFrom } : {}) };
}

function toolArtifact(result: unknown): ToolArtifact | undefined {
  const details = result && typeof result === "object" && "details" in result ? (result as { details?: unknown }).details : undefined;
  const artifact = details && typeof details === "object" && "artifact" in details ? (details as { artifact?: unknown }).artifact : undefined;
  if (!artifact || typeof artifact !== "object") return undefined;
  const value = artifact as Partial<ToolArtifact>;
  if (typeof value.path !== "string" || !value.path) return undefined;
  if (value.type === "image" && (value.mediaType === "image/png" || value.mediaType === "image/jpeg" || value.mediaType === "image/webp")) {
    return { type: "image", path: value.path, mediaType: value.mediaType };
  }
  if (value.type === "model" && value.mediaType === "model/gltf-binary") {
    return { type: "model", path: value.path, mediaType: value.mediaType };
  }
  if (value.type === "video" && (value.mediaType === "video/mp4" || value.mediaType === "video/webm")) {
    return { type: "video", path: value.path, mediaType: value.mediaType };
  }
  return undefined;
}

/** 本地智能体从他呼吁的论据中提出这个计划。 */
function proposedPlanItem(turnId: string, callId: string, args: unknown): Extract<ThreadItem, { type: "proposedPlan" }> | undefined {
  const markdown = args && typeof args === "object" && "plan" in args ? (args as { plan?: unknown }).plan : undefined;
  return typeof markdown === "string" && markdown.trim() ? { id: `${turnId}:proposed-plan:${callId}`, turnId, type: "proposedPlan", markdown: markdown.trim() } : undefined;
}

function toolPlan(result: unknown): PlanState | undefined {
  const details = result && typeof result === "object" && "details" in result ? (result as { details?: unknown }).details : undefined;
  const value = details && typeof details === "object" && "plan" in details ? (details as { plan?: unknown }).plan : undefined;
  if (!value || typeof value !== "object" || !Array.isArray((value as { steps?: unknown }).steps)) return undefined;
  const candidate = value as { explanation?: unknown; steps: unknown[] };
  const steps: PlanState["steps"] = candidate.steps.flatMap((step) => {
    if (!step || typeof step !== "object") return [];
    const item = step as { step?: unknown; status?: unknown };
    if (typeof item.step !== "string" || !item.step.trim()) return [];
    const status = item.status;
    if (status !== "pending" && status !== "in_progress" && status !== "completed") return [];
    return [{ step: item.step, status }];
  });
  if (steps.length !== candidate.steps.length) return undefined;
  return {
    ...(typeof candidate.explanation === "string" && candidate.explanation ? { explanation: candidate.explanation } : {}),
    steps,
  };
}

function stringify(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined || value === null) return "";
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

/** 规划的转折告诉 Pi 除了个人信息之外，土著智能体们用他们自己的计划模式来规划。 */
const PLANNING_CONTEXT = `[PLAN MODE]
Explore the project and propose a concrete implementation plan. You may only read files.
Ask up to three concise questions with questionnaire only when a high-impact choice cannot be resolved from the project or user request.
Do not modify files, run commands, or begin implementation. End your reply with the complete plan in Markdown; the user carries it out in a later turn.`;

function validateQuestionnaire(questions: QuestionnaireInput["questions"]): void {
  if (!questions.length || questions.length > 4) throw new Error("Ask between one and four questions");
  if (new Set(questions.map((question) => question.id)).size !== questions.length) throw new Error("Question identifiers must be unique");
  for (const question of questions) {
    if (!question.id.trim() || !question.prompt.trim()) throw new Error("Questions must have an id and prompt");
    if (!question.options.length && question.allowOther === false) throw new Error("A question requires options or a text answer");
    if (question.options.some((option) => !option.value.trim() || !option.label.trim())) throw new Error("Options cannot be blank");
    if (new Set(question.options.map((option) => option.value)).size !== question.options.length) throw new Error("Question option values must be unique");
    if (question.options.filter((option) => option.recommended).length > 1) throw new Error("A question can have at most one recommended option");
  }
}

function questionnaireAnswers(questions: QuestionnaireQuestion[], answers: QuestionnaireResponse[]): QuestionnaireAnswer[] {
  const byQuestion = new Map(answers.map((answer) => [answer.questionId, answer]));
  if (byQuestion.size !== questions.length || answers.length !== questions.length) throw new Error("Every question requires one answer");
  return questions.map((question) => {
    const answer = byQuestion.get(question.id);
    const values = answer?.values ?? (answer ? [answer.value] : []);
    if (!values.length || values.some((value) => !value.trim())) throw new Error("Question answers cannot be blank");
    if (new Set(values).size !== values.length) throw new Error("Duplicate selections are not allowed");
    if (!question.multiSelect && values.length > 1) throw new Error("This question allows only one answer");
    const options = values.map((value) => question.options.find((option) => option.value === value));
    if (options.some((option) => !option) && !question.allowOther) throw new Error("Custom answers are not allowed for this question");
    return {
      questionId: question.id, value: values.join(", "),
      label: values.map((value, index) => options[index]?.label ?? value).join(", "),
      custom: options.some((option) => !option),
      ...(question.multiSelect ? { values } : {}),
    };
  });
}

function questionnaireThreadItem(
  turnId: string,
  toolCallId: string,
  input: unknown,
  timestamp?: number,
): Extract<ThreadItem, { type: "userInputRequest" }> | undefined {
  const questions = record(input)?.questions;
  if (!Array.isArray(questions)) return undefined;
  const parsed = questions.flatMap((value): QuestionnaireQuestion[] => {
    const question = record(value);
    if (typeof question?.id !== "string" || typeof question.prompt !== "string" || !Array.isArray(question.options)) return [];
    const options = question.options.flatMap((value) => {
      const option = record(value);
      if (typeof option?.value !== "string" || typeof option.label !== "string") return [];
      return [{
        value: option.value,
        label: option.label,
        ...(typeof option.description === "string" ? { description: option.description } : {}),
        ...(option.recommended === true ? { recommended: true } : {}),
      }];
    });
    if (options.length !== question.options.length) return [];
    return [{ id: question.id, prompt: question.prompt, options, allowOther: question.allowOther !== false, ...(question.multiSelect === true ? { multiSelect: true } : {}) }];
  });
  if (parsed.length !== questions.length) return undefined;
  try { validateQuestionnaire(parsed); } catch { return undefined; }
  return {
    id: `${turnId}:input:${toolCallId}`,
    turnId,
    type: "userInputRequest",
    requestId: toolCallId,
    questions: parsed,
    status: "inProgress",
    timestamp,
  };
}

function questionnaireResult(message: unknown): QuestionnaireResult | undefined {
  const details = record(record(message)?.details);
  if (!details || typeof details.cancelled !== "boolean" || !Array.isArray(details.answers)) return undefined;
  const answers = details.answers.flatMap((value): QuestionnaireAnswer[] => {
    const answer = record(value);
    if (typeof answer?.questionId !== "string" || typeof answer.value !== "string" || typeof answer.label !== "string" || typeof answer.custom !== "boolean") return [];
    return [{ questionId: answer.questionId, value: answer.value, label: answer.label, custom: answer.custom, ...(Array.isArray(answer.values) && answer.values.every((value) => typeof value === "string") ? { values: answer.values as string[] } : {}) }];
  });
  if (answers.length !== details.answers.length) return undefined;
  return { cancelled: details.cancelled, answers, ...(details.autoAnswered === true ? { autoAnswered: true } : {}) };
}

// compat：自β.5.12起，从β.7和2026-12-25中删除。规划指令前保存的信息与用户的文字相邻，它们被包；只显示他们写的东西。
const OLD_PLANNING_HEADER = `[PLAN MODE]
Explore the project and produce a concrete implementation plan. You may only read files and update the structured plan.
Ask up to three concise questions with questionnaire only when a high-impact choice cannot be resolved from the project or user request.
Plan steps must describe implementation work only. Do not add approval, confirmation, or waiting for the user as a plan step.
Do not modify files, run commands, or begin implementation. End after the plan is ready for user approval.

`;
const OLD_APPROVED_PLAN_MARKER = "\n\nApproved plan:\n";
const OLD_EXECUTION_FOOTER = "\n\nExecute the plan and keep update_plan current as steps complete.";

function withoutPlanModeText(value: string): string {
  const planned = value.startsWith(OLD_PLANNING_HEADER) ? value.slice(OLD_PLANNING_HEADER.length) : value;
  if (!planned.endsWith(OLD_EXECUTION_FOOTER)) return planned;
  const index = planned.lastIndexOf(OLD_APPROVED_PLAN_MARKER);
  return index < 0 ? planned : planned.slice(0, index);
}

const BASE_TOOL_NAMES = ["read", "write", "edit", "bash"];

const assistantThinkingSanitizerExtension: ExtensionFactory = (pi) => {
  pi.on("message_end", (event) => {
    if (event.message.role !== "assistant") return;
    const message = normalizeAssistantMessage(event.message);
    return message === event.message ? undefined : { message };
  });
};

export async function createPiSession(
  project: Pick<ProjectState, "workspacePath"> & Partial<Pick<ProjectState, "storagePath">> & AgentPromptProject,
  sessionManager: SessionManager,
  customTools: ToolDefinition[] = [],
  modelRuntime?: ModelRuntime,
  model?: RuntimeModel,
  agentDir = process.env.PI_CODING_AGENT_DIR ?? path.resolve(process.cwd(), ".data", "pi-agent"),
  resolvePluginSkills?: () => Promise<PluginSkillRegistration[]>,
  mcp?: { factory: ExtensionFactory; host: PluginMcpHost },
  responsesTransport?: (provider: string) => ResponsesTransportMode,
  snapshotBeforeMessage?: () => Promise<string>,
  toolHooks?: { hooks: HostedToolHooks; mcpTools: ReadonlySet<string> },
): Promise<CodingSession> {
  const historyEntries = () => {
    const branch = sessionManager.getBranch();
    // 上下文编辑可以删除或替换一个项目。召回时不能曝光旧版本。
    const edited = new Set(branch.flatMap((entry) => entry.type === "context_edit" ? [entry.targetId] : []));
    return branch.filter((entry) => !edited.has(entry.id));
  };
  const history = sessionManager.getBranch().some((entry) => entry.type === "message" && isNativeAssistant(entry.message))
    ? createHistoryTool(() => {
      const entries = historyEntries();
      // 当前的请求中经常包含查询短语。请搜索前面的轮次。
      const current = entries.findLastIndex((entry) => entry.type === "message" && entry.message.role === "user");
      // 重回已保存的输出的页面，包括时间段预览隐藏的中间。
      return conversationItems(current < 0 ? entries : entries.slice(0, current), false, undefined, true);
    }) : undefined;
  let toolController = new AbortController();
  /** 这个轮次的背景，开始运行现在听到的人的信息。 */
  let turnContext: string | undefined;
  let checkpointFailure: { cause: unknown } | undefined;
  let stopForCheckpointFailure: () => void = () => {};
  const failCheckpoint = (cause: unknown) => {
    checkpointFailure ??= { cause };
    stopForCheckpointFailure();
  };
  const assertCheckpoint = () => {
    if (checkpointFailure) throw checkpointFailure.cause;
  };
  const guardedCheckpoints: ExtensionFactory = async (pi) => {
    pi.on("agent_start", () => { if (toolController.signal.aborted) toolController = new AbortController(); });
    pi.on("agent_end", () => toolController.abort());
    pi.on("session_shutdown", () => toolController.abort());
    pi.on("before_agent_start", async (event) => {
      try {
        const notice = await readWorkspaceNotice(project);
        return notice ? { systemPrompt: `${event.systemPrompt}\n\nWorkspace restore notice (inspect current files before continuing):\n${notice}` } : undefined;
      } catch (cause) { failCheckpoint(cause); }
    });
    // Pi 的转折方式：模型在人物之后读到的信息，对话中不显示。
    pi.on("before_agent_start", (event) => event.messageType === "user" && turnContext
      ? { message: { customType: TURN_CONTEXT_MESSAGE, content: turnContext, display: false } } : undefined);
    // 轮次的背景为这个轮次：模型不会重读一个较早的轮次，比如计划模式一旦运行，则只读规则。会话保存所有的规则。
    pi.on("context", (event) => {
      const contexts = event.messages.flatMap((message, index) =>
        message.role === "custom" && message.customType === TURN_CONTEXT_MESSAGE ? [index] : []);
      // 上下文的转折，最近的是它自己的。
      const current = turnContext ? contexts.at(-1) : undefined;
      const stale = new Set(contexts.filter((index) => index !== current));
      return stale.size ? { messages: event.messages.filter((_message, index) => !stale.has(index)) } : undefined;
    });
    pi.on("tool_call", () => checkpointFailure
      ? { block: true, reason: "Workspace checkpoint failed; no tools may run." } : undefined);
    if (snapshotBeforeMessage) await checkpointExtension(async () => {
      if (checkpointFailure) throw checkpointFailure.cause;
      return snapshotBeforeMessage();
    }, failCheckpoint)(pi);
    if (toolHooks) await toolHooksExtension(toolHooks.hooks, () => toolController.signal, toolHooks.mcpTools)(pi);
  };
  // 信任-局部阶段：cwd引导 Pi，但不是 OS 安全边界。
  const { resourceLoader, sessionSettings, pluginSkills } = await createPiResourceLoader(project.workspacePath, agentDir, {
    resolvePluginSkills,
    appendSystemPrompt: [...appendSystemPromptForProject(project), ...(history ? [HISTORY_GUIDANCE] : [])],
    mcpFactory: mcp?.factory,
    checkpointFactory: guardedCheckpoints,
  });
  const images = new SessionImages(sessionManager, path.join(agentDir, "request-image-previews"));
  const { session } = await createAgentSession({
    cwd: project.workspacePath,
    agentDir,
    customTools: [createTrackedWriteTool(project.workspacePath) as ToolDefinition, createProviderImageReadTool(project.workspacePath, sessionSettings) as ToolDefinition, createBashToolDefinition(project.workspacePath, {
      shellPath: sessionSettings.getShellPath(),
      commandPrefix: sessionSettings.getShellCommandPrefix(),
      spawnHook: (context) => ({ ...context, env: projectProcessEnvironment(context.env) }),
    }) as ToolDefinition, images.recallTool as ToolDefinition, ...(history ? [history as ToolDefinition] : []), ...customTools],
    model: model ? compatibleRuntimeModel(model) : undefined,
    // Pi 仅在分支包含消息后恢复所选的尝试。
    thinkingLevel: savedConversationReasoningLevel(sessionManager),
    modelRuntime,
    resourceLoader,
    sessionManager,
    settingsManager: sessionSettings,
  });
  stopForCheckpointFailure = () => { void session.abort().catch(() => {}); };
  const streamFunction = session.agent.streamFunction;
  session.agent.streamFunction = (...args) => {
    // Pi 吞噬扩展例外，并可能以中止信号呼叫提供者。
    assertCheckpoint();
    return streamFunction(...args);
  };
  const convertToLlm = session.agent.convertToLlm;
  const handoffMemo: NativeHandoffMemo = {};
  session.agent.convertToLlm = async (messages) => {
    const handoffSource = () => {
      const entries = historyEntries();
      const lastNative = entries.findLastIndex((entry) => entry.type === "message" && isNativeAssistant(entry.message));
      const nextTurn = entries.findIndex((entry, index) => index > lastNative && entry.type === "message" && entry.message.role === "user");
      const earlier = nextTurn < 0 ? entries : entries.slice(0, nextTurn);
      const original = earlier.find((entry) => entry.type === "message" && entry.message.role === "user");
      const request = original?.type === "message" && original.message.role === "user" ? original.message : undefined;
      // Pi 的扩展运行器可以克隆消息。
      const inContext = request && messages.some((candidate) => candidate === request || (candidate.role === "user"
        && candidate.timestamp === request.timestamp && JSON.stringify(candidate.content) === JSON.stringify(request.content)));
      const includeOriginal = !!request && !inContext;
      const key = JSON.stringify([earlier.at(-1)?.id, includeOriginal, session.model?.provider, session.model?.id,
        ...entries.filter((entry) => entry.type === "context_edit").map((entry) => entry.id)]);
      return { earlier, includeOriginal, key };
    };
    let source: ReturnType<typeof handoffSource> | undefined;
    const getSource = () => source ??= handoffSource();
    const converted = await convertToLlm(replayNativeMessages(messages, (budget, included) => {
      const { earlier, includeOriginal } = getSource();
      return codingAgentHandoff(conversationItems(earlier, false), includeOriginal, budget, included);
    }, (retained) => handoffCharacterBudget(session.model?.contextWindow, session.model?.maxTokens ?? 0,
      retained.reduce((total, message) => total + estimateTokens(message), 0)),
    { memo: handoffMemo, key: () => getSource().key }));
    return converted.map((message) => message.role === "assistant" ? normalizeAssistantMessage(message) : message);
  };
  installDeepSeekImageFiles(session, agentDir);
  installSessionImageRequests(session, images, agentDir, { transportMode: responsesTransport, hasCliHistory: !!history });
  mcp?.host.manage(session);
  try { await session.bindExtensions({ mode: "rpc" }); } catch (cause) { session.dispose(); throw cause; }
  // MCP 主机已经为它管理的会话做了这个。
  if (!mcp) shutDownExtensionsOnDispose(session);
  const abort = session.abort.bind(session);
  session.abort = async () => { toolController.abort(); await abort(); };
  const prompt = session.prompt.bind(session);
  const followUp = session.followUp.bind(session);
  const steer = session.steer.bind(session);
  // Pi 只扩展一个主音 `/skill:`，所以会话扩展每个Skill一个消息名称。
  const withSkills = (text: string) => skillBlocksPrompt(text, resourceLoader.getSkills().skills);
  return Object.assign(session, {
    emitsInitialUserMessage: true,
    prompt: async (text: string, { context, ...options }: NonNullable<Parameters<typeof prompt>[1]> & { context?: string } = {}) => {
      checkpointFailure = undefined;
      toolController = new AbortController();
      turnContext = context;
      try {
        await prompt(withSkills(text), options);
      } finally {
        turnContext = undefined;
      }
      assertCheckpoint();
    },
    followUp: (text: string, images?: Parameters<typeof followUp>[1], options?: Parameters<typeof followUp>[2]) => followUp(withSkills(text), images, options),
    steer: (text: string, images?: Parameters<typeof steer>[1], options?: Parameters<typeof steer>[2]) => steer(withSkills(text), images, options),
    getSkills: () => skillCatalog(resourceLoader.getSkills().skills, pluginSkills),
  });
}

export async function loadPiSkills(
  workspacePath: string,
  agentDir = process.env.PI_CODING_AGENT_DIR ?? path.resolve(process.cwd(), ".data", "pi-agent"),
  resolvePluginSkills?: () => Promise<PluginSkillRegistration[]>,
): Promise<SkillCatalogItem[]> {
  const { resourceLoader, pluginSkills } = await createPiResourceLoader(workspacePath, agentDir, { resolvePluginSkills });
  return skillCatalog(resourceLoader.getSkills().skills, pluginSkills);
}

export async function loadPiSkillCatalog(
  workspacePath: string,
  agentDir = process.env.PI_CODING_AGENT_DIR ?? path.resolve(process.cwd(), ".data", "pi-agent"),
  resolvePluginSkills?: () => Promise<PluginSkillRegistration[]>,
): Promise<SkillCatalogItem[]> {
  await ensureOhMyGamePiEnvironment(agentDir);
  const pluginSkills = await resolvePluginSkills?.() ?? [];
  return skillCatalog(loadSkills({
    cwd: workspacePath,
    agentDir,
    skillPaths: pluginSkills.map((skill) => skill.path),
    includeDefaults: true,
  }).skills, pluginSkills);
}

/** OhMyGame 的自有技能，来自插件和 Pi 智能体目录，这些智能体目录为编码智能体 CLI 所设置。 */
export async function loadOhMyGameSkills(
  workspacePath: string,
  agentDir: string,
  resolvePluginSkills: () => Promise<PluginSkillRegistration[]>,
): Promise<SkillCatalogItem[]> {
  await ensureOhMyGamePiEnvironment(agentDir);
  const pluginSkills = await resolvePluginSkills();
  return skillCatalog(loadSkills({
    cwd: workspacePath,
    agentDir,
    skillPaths: [...pluginSkills.map((skill) => skill.path), path.join(agentDir, "skills")],
    includeDefaults: false,
  }).skills, pluginSkills);
}

async function createPiResourceLoader(
  workspacePath: string,
  agentDir: string,
  options: {
    resolvePluginSkills?: () => Promise<PluginSkillRegistration[]>;
    appendSystemPrompt?: readonly string[];
    mcpFactory?: ExtensionFactory;
    checkpointFactory?: ExtensionFactory;
  } = {},
): Promise<{ resourceLoader: DefaultResourceLoader; sessionSettings: SettingsManager; pluginSkills: PluginSkillRegistration[] }> {
  await ensureOhMyGamePiEnvironment(agentDir);
  const persistedSettings = SettingsManager.create(workspacePath, agentDir);
  const sessionSettings = SettingsManager.inMemory(persistedSettings.getGlobalSettings());
  sessionSettings.applyOverrides(persistedSettings.getProjectSettings());
  sessionSettings.setPackages(withoutOhMyGameManagedPiPackages(sessionSettings.getPackages()).filter(entry => {
    const source = typeof entry === "string" ? entry : entry.source;
    return !source.replace(/\\/g, "/").endsWith("/pi-mcp-adapter");
  }));
  const pluginSkills = await options.resolvePluginSkills?.() ?? [];
  const resourceLoader = new DefaultResourceLoader({
    cwd: workspacePath,
    agentDir,
    settingsManager: sessionSettings,
    extensionFactories: [{ name: "openrouter-attribution", factory: openRouterAttributionExtension, hidden: true },
      { name: "assistant-thinking-sanitizer", factory: assistantThinkingSanitizerExtension, hidden: true },
      ...(options.checkpointFactory ? [{ name: "checkpoints", factory: options.checkpointFactory, hidden: true }] : []),
      ...(options.mcpFactory ? [{ name: "plugin-mcp", factory: options.mcpFactory, hidden: true }] : [])],
    additionalSkillPaths: pluginSkills.map((skill) => skill.path),
    appendSystemPrompt: options.appendSystemPrompt
      ? [...options.appendSystemPrompt]
      : [],
    agentsFilesOverride: ({ agentsFiles }) => ({ agentsFiles: projectContextFiles(agentsFiles, workspacePath, agentDir) }),
  });
  await resourceLoader.reload();
  return { resourceLoader, sessionSettings, pluginSkills };
}

/**
 * Pi 也从工作区的每个祖先中加载 AGENTS.md 和 CLAUDE.md。这些描述任意一个寄存器或目录都恰好包含游戏（在开发中，这个寄存器），所以只有工作区自己的文件和 OhMyGame 智能体目录的计数。
 */
export function projectContextFiles<File extends { path: string }>(files: readonly File[], workspacePath: string, agentDir: string): File[] {
  const roots = [path.resolve(workspacePath), path.resolve(agentDir)];
  return files.filter((file) => {
    const resolved = path.resolve(file.path);
    return roots.some((root) => resolved === root || resolved.startsWith(`${root}${path.sep}`));
  });
}

function skillCatalog(
  skills: Array<{ name: string; description: string; filePath: string }>,
  pluginSkills: readonly PluginSkillRegistration[],
): SkillCatalogItem[] {
  const sources = new Map(pluginSkills.map((skill) => [path.resolve(skill.path), skill]));
  return skills.map(({ name, description, filePath }) => {
    const source = sources.get(path.resolve(filePath));
    return {
      name,
      description,
      ...(source?.pluginDisplayName ? { pluginDisplayName: source.pluginDisplayName } : {}),
      ...(source?.marketplaceDisplayName ? { marketplaceDisplayName: source.marketplaceDisplayName } : {}),
    };
  });
}

export function lastAssistantError(messages: readonly unknown[]): ThreadItemError | undefined {
  const message = messages.findLast(isAssistantMessage);
  return message?.stopReason === "error" ? assistantMessageError(message) : undefined;
}
