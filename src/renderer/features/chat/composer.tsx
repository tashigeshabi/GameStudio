import { DangerCircle, FileText, InfoCircle, X } from "@/renderer/icons.js";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { AgentModel, AgentModelRef, AgentReasoningLevel, ConversationCapabilities, NativeTask, PendingPrompt, PlanState, PluginMention, PromptAttachment, PromptContext, PromptImage, PromptMode, PromptReference, ScheduledMessage } from "@/shared/contracts/contracts.js";
import { AttachmentStrip, appendAttachments, attachmentFiles, uploadAttachments, type ComposerAttachment } from "./composer-attachments.js";
import type { AgentModelCatalogStatus } from "@/renderer/features/model/model-selector.js";
import { MessageQueue, ScheduledMessages } from "./message-queue.js";
import { NativeTasks } from "@/renderer/features/agent/native-tasks.js";
import { isLaterCommand, laterCommand, parseLaterCommand } from "@/renderer/utils/later-command.js";
import { PromptBox, type DroppedFile, type PromptInput, type PromptSelection } from "./prompt-box.js";
import { ComposerActions } from "./composer-actions.js";
import { PlanStatus } from "@/renderer/features/agent/plan-status.js";
import { compactInstructions, matchesCompactCommand, matchesPlanCommand, PlanModeIndicator } from "@/renderer/features/agent/plan-mode-control.js";
import { createPromptHistory, nextPrompt, previousPrompt, recordPrompt } from "./prompt-history.js";
import { formatChatPrompt, PromptContextIcon, type ChatContextChip } from "./chat-reference.js";
import { useComposerContextMenu, type ComposerPluginCommands } from "./composer-context-menu.js";
import type { ProjectPluginCommand } from "@/shared/plugins/plugins.js";
import { activePluginMentions, formatPluginInvocation, formatSkillInvocation, insertMention, parseSkillInvocation, type ComposerMention, type ComposerMentionQuery } from "./composer-mentions.js";
import { getCanvasDocument } from "@/renderer/features/canvas/canvas-api.js";
import { canvasDocumentPath } from "@/shared/canvas/canvas-document.js";
import { composerDrafts, type ComposerDraft } from "./composer-drafts.js";
import { skillRequestContext, type SkillRequestKind } from "@/shared/agent/skill-request.js";
import { t } from "@/renderer/i18n.js";
import type { AgentContextUsage } from "@/shared/contracts/contracts.js";
import { ComposerStatus } from "./composer-status.js";
import { isAgentRuntimeId } from "@/shared/agent/agent-runtimes.js";

export type { ComposerDraft } from "./composer-drafts.js";

interface ComposerProps {
  projectId?: string;
  conversationId?: string;
  supportsDesign?: boolean;
  conversationReady: boolean;
  running: boolean;
  stopping: boolean;
  pendingPrompts: PendingPrompt[];
  scheduledMessages: ScheduledMessage[];
  /** 智能体自己的子智能体和背景终端。 */
  nativeTasks?: NativeTask[];
  onCancelNativeTask?: (taskId: string) => Promise<void>;
  plan?: PlanState;
  notice?: string;
  /** 某种知道这不是失败的东西，比如一个信息放回盒子里。 */
  status?: string;
  /** 此人在继续武装时开始写作，或者从通知中更改了智能体的设置。 */
  /** 这种对话在使用限制后将自行继续，直到被人们开始写作。 */
  limitResumeArmed?: boolean;
  onSkipLimitResume?: () => void;
  models: AgentModel[];
  modelStatus: AgentModelCatalogStatus;
  model?: AgentModelRef;
  reasoningLevel?: AgentReasoningLevel;
  nativeReasoningLevel?: string;
  fastMode?: boolean;
  accountProfileId?: string;
  modelChanging: boolean;
  promptHistory: Array<{ prompt: string; mentions: PluginMention[] }>;
  capabilities: ConversationCapabilities;
  initialDraft?: ComposerDraft;
  onInitialDraftHandled?: () => void;
  onSubmit: (prompt: string, mentions: PluginMention[], images: PromptImage[], mode: PromptMode, attachments: PromptAttachment[], references: PromptReference[], contexts: PromptContext[]) => Promise<boolean>;
  onCompact: (instructions?: string) => Promise<void>;
  /** `passive` 不加载智能体会话而读取已知的。 */
  onContextUsage: (passive?: boolean) => Promise<AgentContextUsage | undefined>;
  /** 采摘者最后使用这个模型的是： Pi 的级别或智能体的自身，以及快速模式。 */
  onModelChange: (model: AgentModel, rememberedLevel?: string, rememberedFastMode?: boolean) => void;
  onReasoningChange: (level: AgentReasoningLevel) => void;
  onNativeReasoningChange?: (level: string) => void;
  onFastModeChange?: (enabled: boolean) => void;
  onStop: () => void;
  onRemovePending: (turnId: string) => Promise<boolean>;
  onSteerPending: (turnId: string) => Promise<boolean>;
  onEditPending: (item: PendingPrompt) => Promise<boolean>;
  onScheduleMessage: (prompt: string, at: number) => Promise<boolean>;
  onRemoveScheduled: (id: string) => Promise<boolean>;
  /** 编辑器上下文下一封消息，如打开节点。 */
  contexts?: ChatContextChip[];
  onRemoveContext?: (key: string) => void;
  canPublish?: boolean;
  onPublish?: () => void;
  /** 提供"/技能"，它要求智能体用信息保存一个技能。 */
  canSaveSkill?: boolean;
  /** “ /” 列表和 + 菜单的插件命令；项目 shell 运行它们。 */
  pluginCommands?: ComposerPluginCommands;
  onPluginCommand?: (command: ProjectPluginCommand) => void;
  /** 空盒求之，以代替游戏的改变。 */
  placeholder?: string;
  /** 浮点滴滴在盒子上方，比如回到最新消息的路。 */
  above?: ReactNode;
}

export function Composer({
  projectId,
  conversationId,
  supportsDesign = false,
  placeholder: idlePlaceholder,
  above,
  conversationReady,
  running,
  stopping,
  pendingPrompts,
  scheduledMessages,
  nativeTasks,
  onCancelNativeTask,
  plan,
  notice,
  status,
  limitResumeArmed,
  onSkipLimitResume,
  models,
  modelStatus,
  model,
  reasoningLevel,
  nativeReasoningLevel,
  fastMode,
  accountProfileId,
  modelChanging,
  promptHistory,
  capabilities,
  initialDraft,
  onInitialDraftHandled,
  onSubmit,
  onCompact,
  onContextUsage,
  onModelChange,
  onReasoningChange,
  onNativeReasoningChange,
  onFastModeChange,
  onStop,
  onRemovePending,
  onSteerPending,
  onEditPending,
  onScheduleMessage,
  onRemoveScheduled,
  contexts = [],
  onRemoveContext,
  canPublish,
  onPublish,
  canSaveSkill = false,
  pluginCommands,
  onPluginCommand,
}: ComposerProps) {
  const [draftSession] = useState(() => composerDrafts.get(
    projectId && conversationId ? { projectId, conversationId } : undefined,
    initialDraft,
  ));
  const draft = useSyncExternalStore(draftSession.subscribe, draftSession.getSnapshot, draftSession.getSnapshot);
  const { prompt, mentions: pluginMentions, attachments, uploaded: carried = [], designReference, skillRequest, reference, planning, submitting } = draft;
  const updateDraft = draftSession.update;
  const [referencingDesign, setReferencingDesign] = useState(false);
  const [attachmentError, setAttachmentError] = useState<string>();
  const [history, setHistory] = useState(() => createPromptHistory(promptHistory.map((entry) => entry.prompt)));
  const [mentionHistory, setMentionHistory] = useState(() => new Map(promptHistory.map((entry) => [entry.prompt, entry.mentions])));
  const [runtimeUsage, setRuntimeUsage] = useState<AgentContextUsage>();
  const contextPercent = runtimeUsage?.percent == null ? undefined : Math.round(Math.max(0, Math.min(100, runtimeUsage.percent)));
  const [mentionCursor, setMentionCursor] = useState(0);
  const input = useRef<PromptInput>(null);
  useEffect(() => {
    // compat：自β.5.1，从β.7和2026-12-03。中删除。草稿与 selectedPlugin。当一个插件在文本被送回文本之前，即其发送时的Skill 之后，插件坐在一个插槽中时，草稿就被保存了。
    const legacy = draftSession.getSnapshot().selectedPlugin;
    if (legacy) updateDraft((current) => {
      const skill = parseSkillInvocation(current.prompt);
      return {
        prompt: formatSkillInvocation(skill?.name, formatPluginInvocation(legacy, skill?.prompt ?? current.prompt)),
        selectedPlugin: undefined,
        mentions: [...current.mentions, legacy],
      };
    });
    if (!initialDraft) return;
    focusAt(draftSession.getSnapshot().prompt.length);
    onInitialDraftHandled?.();
  }, []);

  function focusAt(cursor: number): void {
    setMentionCursor(cursor);
    requestAnimationFrame(() => input.current?.focus(cursor));
  }

  async function submit() {
    const value = prompt.trim();
    if (!conversationReady || (!value && attachments.length === 0 && carried.length === 0 && !skillRequest) || stopping || draftSession.getSnapshot().submitting || !projectId) return;
    setAttachmentError(undefined);
    updateDraft({ submitting: true });
    try {
      const batchId = crypto.randomUUID();
      let uploaded: PromptAttachment[];
      try {
        uploaded = [...carried, ...await uploadAttachments(projectId, batchId, attachments)];
      } catch (error) {
        setAttachmentError(error instanceof Error ? error.message : String(error));
        return;
      }
      const submitted = await onSubmit(
        reference ? formatChatPrompt(reference, value) : value,
        activePluginMentions(value, pluginMentions),
        [],
        planning ? "planning" : "normal",
        uploaded,
        designReference?.references ?? [],
        [...skillRequest ? [skillRequestContext(skillRequest, skillRequestLabel(skillRequest))] : [], ...designReference ? [designReference.context] : []],
      );
      if (submitted) {
        setHistory((current) => recordPrompt(current, value));
        setMentionHistory((current) => new Map(current).set(value, activePluginMentions(value, pluginMentions)));
        if (draftSession.clearSubmitted(draft)) setMentionCursor(0);
        setAttachmentError(undefined);
        input.current?.focus();
      }
    } finally {
      updateDraft({ submitting: false });
    }
  }

  async function referenceDesign(): Promise<void> {
    if (!projectId || inputDisabled) return;
    setAttachmentError(undefined);
    setReferencingDesign(true);
    try {
      const result = await getCanvasDocument(projectId);
      if (!result) throw new Error(t("composer.noDesign"));
      updateDraft({ designReference: {
        references: [{ type: "workspace-file", path: canvasDocumentPath(result.document.id) }],
        context: {
          kind: "design-document",
          label: result.document.title || t("composer.gameDesign"),
          text: "Reference the saved game design document for this message.",
        },
      } });
      input.current?.focus();
    } catch (cause) {
      setAttachmentError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setReferencingDesign(false);
      requestAnimationFrame(() => input.current?.focus());
    }
  }

  function browseHistory(direction: "previous" | "next") {
    const result = direction === "previous" ? previousPrompt(history, prompt) : nextPrompt(history);
    if (!result) return;
    setHistory(result.history);
    updateDraft({ prompt: result.prompt, mentions: mentionHistory.get(result.prompt) ?? [] });
    focusAt(result.prompt.length);
  }

  function changePrompt(value: string, mentions = pluginMentions) {
    updateDraft({ prompt: value, mentions: activePluginMentions(value, mentions) });
    setHistory((current) => current.index === current.entries.length
      ? current
      : { ...current, index: current.entries.length, draft: value });
  }

  function addAttachments(next: ComposerAttachment[]): void {
    setAttachmentError(undefined);
    try { updateDraft({ attachments: appendAttachments(attachments, next) }); }
    catch (cause) { setAttachmentError(cause instanceof Error ? cause.message : String(cause)); return; }
    input.current?.focus();
  }

  function addFiles(files: DroppedFile[]): void {
    addAttachments(attachmentFiles(files));
  }

  function selectMention(mention: ComposerMention, query?: ComposerMentionQuery) {
    // 插件和技能都放在打字的地方，每个插件和技能的任意编号。
    const inserted = insertMention(prompt, query ?? { start: mentionCursor, end: mentionCursor, trigger: "@", query: "" }, mention, capabilities.plugins);
    const selected = inserted.plugin;
    if (selected) {
      changePrompt(inserted.value, [...pluginMentions.filter((item) => item.name !== selected.name || item.marketplaceId !== selected.marketplaceId), selected]);
    } else {
      changePrompt(inserted.value);
    }
    focusAt(inserted.cursor);
  }

  const showStop = running && !prompt.trim() && attachments.length === 0 && carried.length === 0 && !skillRequest;
  const canTogglePlanning = conversationReady && !running && !stopping;
  const showPlanCommand = canTogglePlanning && matchesPlanCommand(prompt);
  const showCompactCommand = conversationReady && !running && !stopping && matchesCompactCommand(prompt);
  // 规划转折不需要后续：它的信息等待到结束。
  const planInputLocked = planning && running;
  const textareaDisabled = !conversationReady || planInputLocked;
  // 一个被禁用的字段将焦点降到页面，其中布景快捷键如Backspace(删除选定的节点)将取下键键中键。
  const textareaReadOnly = submitting || referencingDesign;
  const inputDisabled = textareaDisabled || textareaReadOnly;
  const skillNames = useMemo(() => capabilities.skills.map((skill) => skill.name), [capabilities.skills]);
  const publishAvailable = Boolean(canPublish && onPublish && !running && !stopping);
  useEffect(() => {
    const requestId = draft.focusRequestId;
    if (!requestId || inputDisabled) return;
    const frame = requestAnimationFrame(() => {
      const current = draftSession.getSnapshot();
      if (!input.current || current.focusRequestId !== requestId) return;
      const cursor = current.prompt.length;
      input.current.focus(cursor);
      setMentionCursor(cursor);
      updateDraft({ focusRequestId: undefined });
    });
    return () => cancelAnimationFrame(frame);
  }, [draft.focusRequestId, inputDisabled]);

  const contextMenu = useComposerContextMenu({
    prompt,
    cursor: mentionCursor,
    input,
    disabled: inputDisabled,
    capabilities,
    planning,
    canTogglePlanning,
    onFiles: addAttachments,
    onDesignReference: supportsDesign ? () => { void referenceDesign(); } : undefined,
    onTogglePlanning: () => { togglePlanning(false); },
    onCompact: conversationReady && !running && !stopping ? () => { void runCompact(compactInstructions(prompt) ?? undefined); } : undefined,
    onLater: later,
    onSaveSkill: canSaveSkill ? () => updateDraft({ skillRequest: "conversation" }) : undefined,
    onPublish,
    onMention: selectMention,
    onChange: changePrompt,
    onSelectionChange: setMentionCursor,
    contextPercent,
    canPublish: publishAvailable,
    usageLimits: isAgentRuntimeId(model?.provider) ? runtimeUsage?.limits : undefined,
    pluginCommands,
    onPluginCommand,
  });

  useEffect(() => {
    if (!showCompactCommand && !isAgentRuntimeId(model?.provider)) {
      setRuntimeUsage(undefined);
      return;
    }
    let disposed = false;
    setRuntimeUsage(undefined);
    void onContextUsage().then((usage) => {
      if (!disposed) setRuntimeUsage(usage);
    }).catch(() => {
      if (!disposed) setRuntimeUsage(undefined);
    });
    return () => { disposed = true; };
  }, [showCompactCommand, running, modelStatus, model?.provider, model?.id, conversationId, accountProfileId, contextMenu.open]);

  // 作曲家下的地位线遵循每个完成的响应。
  const [statusUsage, setStatusUsage] = useState<AgentContextUsage>();
  useEffect(() => {
    if (!conversationId || running) return;
    let disposed = false;
    void onContextUsage(true).then((usage) => { if (!disposed) setStatusUsage(usage); }).catch(() => {});
    return () => { disposed = true; };
  }, [conversationId, running, model?.provider, model?.id]);
  useEffect(() => setStatusUsage(undefined), [conversationId]);

  const writing = Boolean(prompt.trim()) || attachments.length > 0;
  useEffect(() => {
    if (writing && limitResumeArmed) onSkipLimitResume?.();
  }, [writing, limitResumeArmed]);

  function togglePlanning(clearDraft = true) {
    updateDraft((current) => ({
      planning: !current.planning,
      ...(clearDraft ? { prompt: "", mentions: [] } : {}),
    }));
    if (clearDraft) setMentionCursor(0);
    input.current?.focus();
  }

  function submitOrRunCommand() {
    if (isLaterCommand(prompt)) {
      later();
      return;
    }
    if (publishAvailable && !inputDisabled && prompt.trim().toLowerCase() === "/publish") {
      changePrompt("");
      setMentionCursor(0);
      onPublish?.();
      return;
    }
    const instructions = compactInstructions(prompt);
    if (showCompactCommand && instructions !== null && !running && !stopping) {
      void runCompact(instructions ?? undefined);
      return;
    }
    if (showPlanCommand) {
      togglePlanning();
      return;
    }
    void submit();
  }

  /** 提供时间，先于任何已经写好的，然后一旦有读到的日程安排。 */
  function later(): void {
    if (/^\s*\/later\s/i.test(prompt)) {
      void scheduleLater();
      return;
    }
    changePrompt(`/later ${prompt.replace(/^\s*\/\S*\s*/, "")}`);
    focusAt("/later ".length);
  }

  async function scheduleLater(): Promise<void> {
    if (!conversationReady || draftSession.getSnapshot().submitting) return;
    const scheduled = parseLaterCommand(prompt);
    const textOnly = !attachments.length && !carried.length && !reference && !designReference && !skillRequest && !activePluginMentions(prompt, pluginMentions).length;
    const problem = planning ? t("later.planning") : !textOnly ? t("later.textOnly") : scheduled ? undefined : t("later.invalid");
    setAttachmentError(problem);
    if (problem || !scheduled) return;
    updateDraft({ submitting: true });
    try {
      if (!await onScheduleMessage(scheduled.prompt, scheduled.at)) return;
      setHistory((current) => recordPrompt(current, prompt.trim()));
      if (draftSession.clearSubmitted(draft)) setMentionCursor(0);
      input.current?.focus();
    } finally {
      updateDraft({ submitting: false });
    }
  }

  async function editScheduled(item: ScheduledMessage): Promise<void> {
    if (inputDisabled || !(await onRemoveScheduled(item.id))) return;
    // 漏掉的消息会回来发送，或者重新出现。
    const command = item.missed ? item.prompt : laterCommand(item);
    updateDraft({ prompt: command, mentions: [], attachments: [], uploaded: undefined, reference: undefined, designReference: undefined });
    setAttachmentError(undefined);
    focusAt(command.length);
  }

  async function runCompact(instructions?: string) {
    updateDraft({ prompt: "" });
    setMentionCursor(0);
    input.current?.focus();
    await onCompact(instructions);
  }

  async function editPending(item: PendingPrompt): Promise<void> {
    if (inputDisabled || !(await onEditPending(item))) return;
    const nextPrompt = item.prompt;
    const referencedDesign = item.references.find((reference) => reference.type === "workspace-file" && /^canvas\/documents\/[a-zA-Z0-9_-]+\.md$/.test(reference.path));
    const skill = item.contexts?.find((context) => context.kind === "skill-request");
    updateDraft({ prompt: nextPrompt, mentions: item.mentions,
      skillRequest: skill ? skill.label === skillRequestLabel("style") ? "style" : "conversation" : undefined,
      attachments: [], reference: undefined, designReference: referencedDesign ? {
      references: [referencedDesign],
      context: {
        kind: "design-document",
        label: t("composer.gameDesign"),
        text: "The user explicitly referenced this saved design document.",
      },
    } : undefined });
    setAttachmentError(undefined);
    focusAt(nextPrompt.length);
  }

  function handleCommandKeyDown(event: KeyboardEvent, selection: PromptSelection): boolean {
    setMentionCursor(selection.start);
    return contextMenu.handleKeyDown(event);
  }

  return (
    <div className="composer">
      {above}
      <PlanStatus
        plan={plan}
      />
      {nativeTasks && onCancelNativeTask ? <NativeTasks
        tasks={nativeTasks}
        running={running}
        disabled={!conversationReady}
        onCancel={onCancelNativeTask}
      /> : null}
      <MessageQueue
        prioritizeOnly={isAgentRuntimeId(model?.provider)}
        items={pendingPrompts}
        disabled={!running || stopping}
        onRemove={(turnId) => { void onRemovePending(turnId); }}
        onSteer={(turnId) => { void onSteerPending(turnId); }}
        onEdit={(item) => { void editPending(item); }}
      />
      <ScheduledMessages
        items={scheduledMessages}
        disabled={!conversationReady}
        editDisabled={inputDisabled}
        onEdit={(item) => { void editScheduled(item); }}
        onRemove={(id) => { void onRemoveScheduled(id); }}
      />
      {status ? <div className="composer-notice composer-info" role="status">
        <InfoCircle size="sm" aria-hidden="true" />
        <span>{status}</span>
      </div> : null}
      {notice || attachmentError ? <div className="composer-notice composer-error" role="alert">
        <DangerCircle size="sm" aria-hidden="true" />
        <span>{attachmentError ?? notice}</span>
      </div> : null}
      <PromptBox
        actions={<ComposerActions
          models={models} status={modelStatus} value={model} reasoningLevel={reasoningLevel}
          nativeReasoningLevel={nativeReasoningLevel} onNativeReasoningChange={onNativeReasoningChange}
          fastMode={fastMode} onFastModeChange={onFastModeChange}
          disabled={!conversationReady || running || stopping || modelChanging}
          onChange={(selected, _level, rememberedLevel, rememberedFastMode) => onModelChange(selected, rememberedLevel, rememberedFastMode)} onReasoningChange={onReasoningChange}
          showStop={showStop} stopping={stopping} onStop={onStop}
          sendDisabled={inputDisabled || (!prompt.trim() && attachments.length === 0 && carried.length === 0 && !skillRequest) || stopping}
          sendLabel={running ? t("composer.queue") : t("composer.send")}
          usage={<ComposerStatus usage={runtimeUsage ?? statusUsage} />}
        />}
        content={<>
          {skillRequest || contexts.length ? <div className="composer-contexts" aria-label={t("composer.contexts")}>
            {skillRequest ? <div className="composer-context is-skill-request" title={t("skillRequest.commandHint")}>
              <PromptContextIcon kind="skill-request" />
              <span>{skillRequestLabel(skillRequest)}</span>
              <button type="button" onClick={() => updateDraft({ skillRequest: undefined })} aria-label={t("composer.removeContext", { label: skillRequestLabel(skillRequest) })}><X size="xs" /></button>
            </div> : null}
            {contexts.map((context) => <div className={`composer-context is-${context.kind}`} key={context.key} title={context.detail ?? context.label}>
              <PromptContextIcon kind={context.kind} />
              <span>{context.label}</span>
              {context.detail ? <small>{context.detail}</small> : null}
              <button type="button" onClick={() => onRemoveContext?.(context.key)} aria-label={t("composer.removeContext", { label: context.label })}><X size="xs" /></button>
            </div>)}
          </div> : null}
          {reference ? <div className="composer-reference">
            <div className="composer-reference-label">{t("composer.selectedText")}</div>
            <div className="composer-reference-text">{reference.text}</div>
            <button type="button" className="composer-reference-remove" onClick={() => updateDraft({ reference: undefined })} aria-label={t("composer.removeSelectedText")}>×</button>
          </div> : null}
          {designReference ? <div className="composer-contexts" aria-label={t("composer.referencedDesign")}>
            <div className="composer-context is-design-document" title={designReference.context.label}>
              <FileText size="xs" />
              <span>{designReference.context.label}</span>
              <small>{t("composer.gameDesign")}</small>
              <button type="button" onClick={() => updateDraft({ designReference: undefined })} aria-label={t("composer.removeDesign")}><X size="xs" /></button>
            </div>
          </div> : null}
          <AttachmentStrip items={attachments} uploaded={carried} onRemove={(id) => updateDraft((current) => ({
            attachments: current.attachments.filter((attachment) => attachment.id !== id),
            uploaded: current.uploaded?.filter((attachment) => attachment.id !== id),
          }))} />
        </>}
        disabled={textareaDisabled}
        readOnly={textareaReadOnly}
        leading={(
          <>
            {contextMenu.button}
            {planning ? (
              <PlanModeIndicator disabled={running || stopping} onExit={() => { togglePlanning(); }} />
            ) : null}
          </>
        )}
        onChange={changePrompt}
        onCommandKeyDown={handleCommandKeyDown}
        onHistoryNext={() => browseHistory("next")}
        onHistoryPrevious={() => browseHistory("previous")}
        onDropFiles={inputDisabled ? undefined : addFiles}
        onDropError={(error) => setAttachmentError(t("composer.droppedFolder", { error: error.message }))}
        onSubmit={submitOrRunCommand}
        suggestions={contextMenu.suggestions}
        overlay={contextMenu.open ? contextMenu.overlay : null}
        placeholder={planning ? t("creator.planPlaceholder") : skillRequest ? t("skillRequest.placeholder") : running ? t("composer.placeholder.followUp") : idlePlaceholder ?? t("composer.placeholder.change")}
        inputRef={input}
        onSelectionChange={setMentionCursor}
        value={prompt}
        variant="project"
        mentions={pluginMentions}
        plugins={capabilities.plugins}
        skills={skillNames}
      />
    </div>
  );
}

/** 谈话中显示的是一个要求保存技能的信息。 */
export function skillRequestLabel(kind: SkillRequestKind): string {
  return t(kind === "style" ? "skillRequest.styleLabel" : "skillRequest.label");
}
