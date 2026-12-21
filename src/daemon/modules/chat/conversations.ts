import { mapConcurrent } from "../../utils/map-concurrent.js";
import { isAccountRuntimeId, type AccountRuntimeId, type AccountProfileIds } from "../../../shared/agent/agent-runtimes.js";
import path from "node:path";
import { mkdir, readdir, rename, rm } from "node:fs/promises";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import type { AgentModelRef, AgentReasoningLevel, AgentResponseStats, ConversationSummary, ProjectState } from "../../../shared/contracts/contracts.js";
import { parseReasoningLevel } from "../../../shared/agent/reasoning.js";
import { ConversationCache, type ConversationInfo } from "./conversation-cache.js";
import type { ConversationImageStore } from "./conversation-images.js";

const UNTITLED_CONVERSATION = "New conversation";
const TITLE_MAX_LENGTH = 80;

export interface StoredConversation {
  summary: ConversationSummary;
  sessionPath: string;
}

export const NATIVE_REASONING_ENTRY = "ohmygame-native-reasoning";
export const NATIVE_FAST_MODE_ENTRY = "ohmygame-native-fast-mode";

export function savedConversationReasoningLevel(manager: SessionManager): AgentReasoningLevel | undefined {
  const entry = manager.getBranch().findLast((candidate) => candidate.type === "thinking_level_change");
  return parseReasoningLevel(entry?.thinkingLevel);
}

export class ConversationManager {
  readonly #pending = new Map<string, { stored: StoredConversation; manager: SessionManager; titled: boolean }>();
  /** 每次对话上的文件操作，一个接一个地进行，所以重命名从不写到正在移动的文件。 */
  readonly #fileOperations = new Map<string, Promise<unknown>>();
  readonly #cache: ConversationCache;

  constructor(
    images?: ConversationImageStore,
    private readonly resolveProfileId: (runtime: AccountRuntimeId, profileId: string) => string = (_runtime, id) => id,
  ) { this.#cache = new ConversationCache(images); }

  forget(project: ProjectState): void {
    for (const [id, pending] of this.#pending) if (pending.stored.summary.projectId === project.id) this.#pending.delete(id);
    this.#cache.forgetDirectory(sessionDirectory(project));
  }

  async view(project: ProjectState, stored: StoredConversation): Promise<SessionManager> {
    return await this.#cache.read(project, stored.sessionPath)
      ?? this.#pending.get(key(project.id, stored.summary.id))?.manager
      ?? SessionManager.inMemory(project.workspacePath);
  }

  async list(project: ProjectState): Promise<ConversationSummary[]> {
    const persisted = (await this.#sessions(project)).map((session) => summary(project.id, session));
    const persistedIds = new Set(persisted.map((conversation) => conversation.id));
    for (const conversationId of persistedIds) this.#pending.delete(key(project.id, conversationId));
    const pending = [...this.#pending.values()]
      .map(({ stored }) => stored.summary)
      .filter((conversation) => conversation.projectId === project.id && !persistedIds.has(conversation.id));
    return [...persisted, ...pending].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async create(project: ProjectState, model?: AgentModelRef, reasoningLevel?: AgentReasoningLevel): Promise<StoredConversation> {
    const manager = SessionManager.create(project.workspacePath, sessionDirectory(project));
    if (model) manager.appendModelChange(model.provider, model.id);
    if (reasoningLevel) manager.appendThinkingLevelChange(reasoningLevel);
    const sessionPath = manager.getSessionFile();
    if (!sessionPath) throw new Error("Pi did not create a persistent session");
    const stored = {
      sessionPath,
      summary: {
        id: manager.getSessionId(),
        projectId: project.id,
        title: UNTITLED_CONVERSATION,
        createdAt: manager.getHeader()?.timestamp ?? new Date().toISOString(),
        updatedAt: manager.getHeader()?.timestamp ?? new Date().toISOString(),
        messageCount: 0,
      },
    };
    this.#pending.set(key(project.id, stored.summary.id), { stored, manager, titled: false });
    return stored;
  }

  /** 只通过已完成的助理消息复制当前路径。绝不改变源管理器。 */
  async branch(project: ProjectState, stored: StoredConversation, entryId: string): Promise<StoredConversation> {
    const source = SessionManager.open(stored.sessionPath, sessionDirectory(project), project.workspacePath);
    const entry = source.getBranch().find((candidate) => candidate.id === entryId);
    if (entry?.type !== "message" || entry.message.role !== "assistant" || !["stop", "length"].includes(entry.message.stopReason) ||
      !entry.message.content.some((block) => block.type === "text" && block.text.trim())) {
      throw new Error("Choose a completed agent response on the current conversation branch");
    }
    const sessionPath = source.createBranchedSession(entry.id);
    if (!sessionPath) throw new Error("Could not create a persistent conversation branch");
    const suffix = " (branch)";
    source.appendSessionInfo(normalizeTitle(`${stored.summary.title.slice(0, TITLE_MAX_LENGTH - suffix.length)}${suffix}`));
    return (await this.get(project, source.getSessionId()))!;
  }

  async get(project: ProjectState, conversationId: string): Promise<StoredConversation | undefined> {
    const directory = sessionDirectory(project);
    const files = await this.#sessionFiles(directory);
    // Pi 将 ID 置入文件名中。校验标题并保留 renamed/imported 会话的发现。
    const matches = files.filter((file) => file.endsWith(`_${conversationId}.jsonl`));
    let session = matches.length === 1 ? await this.#cache.info(project, matches[0]!) : undefined;
    if (session?.id !== conversationId) {
      session = (await this.#sessions(project, directory, files)).find((item) => item.id === conversationId);
    }
    if (session) {
      this.#pending.delete(key(project.id, conversationId));
      return { summary: summary(project.id, session), sessionPath: session.path };
    }
    return this.#pending.get(key(project.id, conversationId))?.stored;
  }

  /**
   * 存档将对话的会话文件移到一边，从列表中退出；它可以回来，或者永远从存档中删除。
   */
  archive(project: ProjectState, conversationId: string): Promise<boolean> {
    return this.#serially(project, conversationId, () => this.#archive(project, conversationId));
  }

  async #archive(project: ProjectState, conversationId: string): Promise<boolean> {
    const stored = await this.get(project, conversationId);
    if (!stored) return false;
    // 没有消息的对话还没有文件；归档会丢弃它。
    if (this.#pending.delete(key(project.id, conversationId))) return true;
    await mkdir(archiveDirectory(project), { recursive: true });
    await rename(stored.sessionPath, path.join(archiveDirectory(project), path.basename(stored.sessionPath)));
    return true;
  }

  async archived(project: ProjectState): Promise<ConversationSummary[]> {
    return (await this.#sessions(project, archiveDirectory(project)))
      .map((session) => summary(project.id, session))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  unarchive(project: ProjectState, conversationId: string): Promise<ConversationSummary | undefined> {
    return this.#serially(project, conversationId, () => this.#unarchive(project, conversationId));
  }

  async #unarchive(project: ProjectState, conversationId: string): Promise<ConversationSummary | undefined> {
    const session = (await this.#sessions(project, archiveDirectory(project))).find((candidate) => candidate.id === conversationId);
    if (!session) return undefined;
    await rename(session.path, path.join(sessionDirectory(project), path.basename(session.path)));
    return (await this.get(project, conversationId))?.summary;
  }

  /** 删除存档对白；列表中仍然有要先存档的对白。 */
  deleteArchived(project: ProjectState, conversationId: string): Promise<boolean> {
    return this.#serially(project, conversationId, () => this.#deleteArchived(project, conversationId));
  }

  async #deleteArchived(project: ProjectState, conversationId: string): Promise<boolean> {
    const session = (await this.#sessions(project, archiveDirectory(project))).find((candidate) => candidate.id === conversationId);
    if (!session) return false;
    await rm(session.path, { force: true });
    return true;
  }

  /** 在列表中重命名一个对白；同时找不到存档的对白。 */
  rename(project: ProjectState, conversationId: string, title: string): Promise<ConversationSummary | undefined> {
    return this.#serially(project, conversationId, () => this.#rename(project, conversationId, title));
  }

  #serially<T>(project: ProjectState, conversationId: string, operation: () => Promise<T>): Promise<T> {
    const id = key(project.id, conversationId);
    const result = (this.#fileOperations.get(id) ?? Promise.resolve()).then(operation, operation);
    const settled = result.catch(() => {});
    this.#fileOperations.set(id, settled);
    void settled.then(() => { if (this.#fileOperations.get(id) === settled) this.#fileOperations.delete(id); });
    return result;
  }

  setInitialTitle(project: ProjectState, conversationId: string, prompt: string): ConversationSummary | undefined {
    const pending = this.#pending.get(key(project.id, conversationId));
    if (!pending || pending.titled) return undefined;
    const title = normalizeTitle(prompt);
    if (!title) return undefined;
    pending.titled = true;
    pending.manager.appendSessionInfo(title);
    pending.stored = {
      ...pending.stored,
      summary: {
        ...pending.stored.summary,
        title,
        updatedAt: new Date().toISOString(),
      },
    };
    return pending.stored.summary;
  }

  async #rename(
    project: ProjectState,
    conversationId: string,
    title: string,
    stored?: StoredConversation,
  ): Promise<ConversationSummary | undefined> {
    stored ??= await this.get(project, conversationId);
    if (!stored) return undefined;
    const normalized = normalizeTitle(title);
    if (!normalized) throw new Error("Conversation title must not be empty");
    const pending = this.#pending.get(key(project.id, conversationId));
    const manager = pending?.manager ?? SessionManager.open(stored.sessionPath, sessionDirectory(project), project.workspacePath);
    manager.appendSessionInfo(normalized);
    if (pending) {
      pending.titled = true;
      pending.stored = {
        ...pending.stored,
        summary: { ...pending.stored.summary, title: normalized, updatedAt: new Date().toISOString() },
      };
      return pending.stored.summary;
    }
    return (await this.get(project, conversationId))?.summary;
  }

  open(project: ProjectState, stored: StoredConversation): SessionManager {
    const pending = this.#pending.get(key(project.id, stored.summary.id));
    if (pending) return pending.manager;
    return SessionManager.open(stored.sessionPath, sessionDirectory(project), project.workspacePath);
  }

  async model(project: ProjectState, stored: StoredConversation): Promise<AgentModelRef | undefined> {
    const model = (await this.view(project, stored)).buildSessionContext().model;
    return model?.provider && model.modelId ? { provider: model.provider, id: model.modelId } : undefined;
  }

  setModel(project: ProjectState, stored: StoredConversation, model: AgentModelRef): void {
    this.open(project, stored).appendModelChange(model.provider, model.id);
  }

  /**
   * 最新响应的速度和缓存使用，以及它从提供者报告的使用中填充的上下文。上下文只算到对话结束后的压缩。
   */
  async lastResponse(project: ProjectState, stored: StoredConversation): Promise<(AgentResponseStats & { contextTokens?: number }) | undefined> {
    const branch = (await this.view(project, stored)).getBranch();
    const index = branch.findLastIndex((entry) => entry.type === "message" && entry.message.role === "assistant" &&
      (Boolean(entry.message.usage?.output) || codexTurnFigures(entry.message) !== undefined));
    const entry = branch[index];
    if (entry?.type !== "message" || entry.message.role !== "assistant") return undefined;
    const { usage, timestamp } = entry.message;
    const prompt = usage.input + usage.cacheRead + usage.cacheWrite;
    const seconds = (Date.parse(entry.timestamp) - timestamp) / 1000;
    const compacted = branch.slice(index + 1).some((later) => later.type === "compaction");
    // Codex 报告只在请求完成后使用，所以消息的长度会测量错误的窗口；轮次测量结束时的数字，消息会随附。
    // 轮次无法测量的 Codex 信息——在第一次报告之前或数字存在之前就已中止——隐藏其速度，而不是用冲浪尾巴分割；其按要求的缓存份额仍然是真实的，因此情况不变。
    // 每隔一段时间，它都会保持它一直使用的跨度。
    const measured = codexTurnFigures(entry.message);
    return {
      outputTokens: usage.output,
      ...(measured?.responseTokensPerSecond !== undefined
        ? { tokensPerSecond: measured.responseTokensPerSecond, speedScope: "turn" as const }
        : measured === undefined && entry.message.provider !== "codex-cli" && seconds >= 0.5
          ? { tokensPerSecond: Math.round(usage.output / seconds) }
          : {}),
      ...(measured?.cacheHitPercent !== undefined
        ? { cacheHitPercent: measured.cacheHitPercent, cacheScope: "turn" as const }
        : prompt > 0
          ? { cacheHitPercent: Math.round((usage.cacheRead / prompt) * 100) }
          : {}),
      ...(compacted ? {} : { contextTokens: prompt + usage.output }),
    };
  }

  async reasoningLevel(project: ProjectState, stored: StoredConversation): Promise<AgentReasoningLevel | undefined> {
    return savedConversationReasoningLevel(await this.view(project, stored));
  }

  setReasoningLevel(project: ProjectState, stored: StoredConversation, level: AgentReasoningLevel): void {
    this.open(project, stored).appendThinkingLevelChange(level);
  }

  /** 如果为这个模型写，则该类型的最新条目。 */
  async #nativeEntry(project: ProjectState, stored: StoredConversation, type: string, model: AgentModelRef): Promise<Record<string, unknown> | undefined> {
    const entry = (await this.view(project, stored)).getBranch().findLast((candidate) => candidate.type === "custom" && candidate.customType === type);
    const data = entry?.type === "custom" ? entry.data as { version?: number; provider?: string; model?: string } | undefined : undefined;
    return data?.version === 1 && data.provider === model.provider && data.model === model.id ? data : undefined;
  }

  async nativeReasoningLevel(project: ProjectState, stored: StoredConversation, model: AgentModelRef): Promise<string | undefined> {
    const level = (await this.#nativeEntry(project, stored, NATIVE_REASONING_ENTRY, model))?.level;
    return typeof level === "string" ? level : undefined;
  }

  setNativeReasoningLevel(project: ProjectState, stored: StoredConversation, model: AgentModelRef, level: string): void {
    this.open(project, stored).appendCustomEntry(NATIVE_REASONING_ENTRY, { version: 1, provider: model.provider, model: model.id, level });
  }

  /** 快速模式被打开了这个模式；就像本土努力一样，选择另一个模式会留下它。 */
  async nativeFastMode(project: ProjectState, stored: StoredConversation, model: AgentModelRef): Promise<boolean> {
    return (await this.#nativeEntry(project, stored, NATIVE_FAST_MODE_ENTRY, model))?.enabled === true;
  }

  setNativeFastMode(project: ProjectState, stored: StoredConversation, model: AgentModelRef, enabled: boolean): void {
    this.open(project, stored).appendCustomEntry(NATIVE_FAST_MODE_ENTRY, { version: 1, provider: model.provider, model: model.id, enabled });
  }

  /**
   * 上次每次运行时选择的账户；一个删除的账户读作系统默认。
   * 属于对话而不是历史，所以编辑一个信息，它留下了它之后的东西在另一个分支，保持选择。
   * 原生的恢复标记会携带他们的账户，所以一个另一个或一个被删除的账户的上下文永远不会恢复，这个读作什么变化也没有。
   */
  async accountProfiles(project: ProjectState, stored: StoredConversation): Promise<AccountProfileIds> {
    const profiles: AccountProfileIds = {};
    for (const entry of (await this.view(project, stored)).getEntries()) {
      if (entry.type !== "custom" || entry.customType !== "ohmygame-account-profile") continue;
      const data = entry.data as { version?: unknown; runtime?: unknown; profileId?: unknown } | undefined;
      if (data?.version === 1 && isAccountRuntimeId(data.runtime) && typeof data.profileId === "string")
        profiles[data.runtime] = this.resolveProfileId(data.runtime, data.profileId);
    }
    return profiles;
  }

  async accountProfileId(project: ProjectState, stored: StoredConversation, runtime: AccountRuntimeId): Promise<string> {
    return (await this.accountProfiles(project, stored))[runtime] ?? "system";
  }

  setAccountProfile(project: ProjectState, stored: StoredConversation, runtime: AccountRuntimeId, profileId: string): void {
    this.open(project, stored).appendCustomEntry("ohmygame-account-profile", { version: 1, runtime, profileId });
  }

  async #sessionFiles(directory: string): Promise<string[]> {
    const names = await readdir(directory).catch((cause: NodeJS.ErrnoException) => {
      if (cause.code === "ENOENT") return [];
      throw cause;
    });
    return names.filter((name) => name.endsWith(".jsonl")).map((name) => path.join(directory, name));
  }

  async #sessions(project: ProjectState, directory = sessionDirectory(project), knownFiles?: string[]): Promise<ConversationInfo[]> {
    const files = knownFiles ?? await this.#sessionFiles(directory);
    const sessions = await mapConcurrent(files, 4, (file) => this.#cache.info(project, file));
    return sessions.filter((session) => session !== undefined);
  }
}

function codexTurnFigures(message: { provider: string }) {
  if (message.provider !== "codex-cli") return undefined;
  const figures = message as { responseTokensPerSecond?: number; cacheHitPercent?: number };
  return figures.responseTokensPerSecond !== undefined || figures.cacheHitPercent !== undefined
    ? figures
    : undefined;
}

function key(projectId: string, conversationId: string): string {
  return `${projectId}:${conversationId}`;
}

export function defaultConversationTitle(firstMessage: string): string {
  const normalized = normalizeTitle(firstMessage);
  return normalized && normalized !== "(no messages)" ? normalized : UNTITLED_CONVERSATION;
}

function summary(projectId: string, session: ConversationInfo): ConversationSummary {
  return {
    id: session.id,
    projectId,
    title: session.name?.trim() || defaultConversationTitle(session.firstMessage),
    createdAt: session.created.toISOString(),
    updatedAt: session.modified.toISOString(),
    messageCount: session.messageCount,
  };
}

/** 归档对话会话文件等待的地方，位于会话目录内。 */
function archiveDirectory(project: ProjectState): string {
  return path.join(sessionDirectory(project), "archived");
}

/** 保存项目对话会话文件的目录。 */
export function sessionDirectory(project: ProjectState): string {
  return path.join(project.storagePath ?? path.dirname(project.workspacePath), "session");
}

function normalizeTitle(value: string, maxLength = TITLE_MAX_LENGTH): string {
  const title = value.replace(/\s+/g, " ").trim();
  const characters = [...title];
  if (characters.length <= maxLength) return title;
  return `${characters.slice(0, maxLength - 3).join("").trimEnd()}...`;
}
