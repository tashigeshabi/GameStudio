import { Lightbulb, Spinner, ArrowUp } from "@/renderer/icons.js";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { isAppProjectType } from "./project-types.js";
import type { BuiltinProjectType, AgentModel, AgentModelRef, AgentReasoningLevel, ConversationCapabilities, PluginMention } from "@/shared/contracts/contracts.js";
import { clampReasoningLevel, parseReasoningLevel } from "@/shared/agent/reasoning.js";
import { appWidePluginSuits } from "@/shared/project/project-runtime.js";
import { preferredAgentModel } from "@/shared/agent/agent-models.js";
import { isAgentRuntimeId, nativeEffort } from "@/shared/agent/agent-runtimes.js";
import { generateGameIdea, getHomeComposerCapabilities, updateAgentDefaults, waitForRuntime } from "@/renderer/api/api.js";
import { AttachmentStrip, appendAttachments, attachmentFiles, type ComposerAttachment } from "@/renderer/features/chat/composer-attachments.js";
import { composerDrafts, homeDraftScope, type SavedComposerDraft } from "@/renderer/features/chat/composer-drafts.js";
import { ModelSelector, useAgentModels } from "@/renderer/features/model/model-selector.js";
import { OptionRow } from "@/renderer/ui/option-row.js";
import { Code as AgentIcon, Layers3 as PlanIcon, ChevronDown as ModeArrow } from "@/renderer/icons.js";
import { matchesPlanCommand, PlanModeIndicator } from "@/renderer/features/agent/plan-mode-control.js";
import { PromptBox, type DroppedFile, type PromptInput, type PromptSelection } from "@/renderer/features/chat/prompt-box.js";
import type { FirstMessage } from "./project-create-dialog.js";
import { newProjectKind } from "./project-type-choices.js";
import { Button, Popover } from "@/renderer/ui/index.js";
import { useComposerContextMenu } from "@/renderer/features/chat/composer-context-menu.js";
import { activePluginMentions, insertMention, type ComposerMention, type ComposerMentionQuery } from "@/renderer/features/chat/composer-mentions.js";
import { createPromptHistory, loadHomePromptHistory, nextPrompt, previousPrompt } from "@/renderer/features/chat/prompt-history.js";
import { t } from "@/renderer/i18n.js";

const EMPTY_CAPABILITIES: ConversationCapabilities = { plugins: [], skills: [] };

type Plugin = ConversationCapabilities["plugins"][number];

// 随机创意按钮会向模型请求一个适合当前类型的创意。离线或没有可用模型时，改用下面的预设。插件提示词面向已打开的项目，首页单独维护提示词。
const WEB_IDEAS = ["home.ideas.web.dungeon", "home.ideas.web.merge", "home.ideas.web.racing"] as const;
const GODOT_IDEAS = ["home.ideas.godot.thirdPerson", "home.ideas.godot.shooter", "home.ideas.godot.physics"] as const;
const GENERAL_IDEAS = ["home.ideas.general.platformer", "home.ideas.general.puzzle", "home.ideas.studio.towerDefense", "home.ideas.studio.cards"] as const;
const ASSET_IDEAS = ["home.ideas.assets.knight", "home.ideas.assets.forest", "home.ideas.assets.effects"] as const;
type IdeaKey = (typeof WEB_IDEAS | typeof GODOT_IDEAS | typeof GENERAL_IDEAS | typeof ASSET_IDEAS)[number];
const TYPE_IDEAS: Record<BuiltinProjectType, readonly IdeaKey[]> = {
  general: GENERAL_IDEAS,
  "web-game": WEB_IDEAS,
  "godot-game": GODOT_IDEAS,
  "asset-canvas": ASSET_IDEAS,
};

/** 确定创意类型。内置类型沿用自身类型，Godot 插件使用 Godot，其余插件使用通用游戏类型。 */
function ideaType(type: string): BuiltinProjectType {
  if (type === "ohmygame/godot:godot-game") return "godot-game";
  return isAppProjectType(type) ? type : "general";
}

/** 从当前类型的预设中选取一个与输入框内容不同的创意。 */
function presetIdea(type: string, current: string): string {
  const ideas = TYPE_IDEAS[ideaType(type)].map((key) => t(key)).filter((idea) => idea !== current.trim());
  return ideas[Math.floor(Math.random() * ideas.length)] ?? t(TYPE_IDEAS.general[0]);
}

/**
 * 首页提示词输入框。提交时将提示词作为首条消息交给新建项目窗口，项目创建成功后清空草稿。
 */
export function ProjectPromptCreator({ below, draftKey, placeholder, disabled: creating = false, type, typePending = false, autoFocus = false, onConnectModel, onSubmit }: {
  /** 各创作页面分别保留未发送的草稿，方便用户切换项目后继续编辑。 */
  below?: (insert:(text:string)=>void)=>React.ReactNode;
  draftKey: string;
  placeholder: string;
  disabled?: boolean;
  type: string;
  typePending?: boolean;
  autoFocus?: boolean;
  /** 没有可用模型时，显示连接模型的入口。 */
  onConnectModel?: () => void;
  /** 项目创建成功后，调用 `clearDraft` 清空输入框。 */
  onSubmit: (message: FirstMessage, clearDraft: () => void) => void;
}) {
  const draftSession = composerDrafts.get(homeDraftScope(draftKey));
  const draft = useSyncExternalStore(draftSession.subscribe, draftSession.getSnapshot, draftSession.getSnapshot);
  const { prompt, mentions: pluginMentions, planning, attachments } = draft;
  function draftSetter<K extends keyof SavedComposerDraft>(field: K) {
    return (value: SavedComposerDraft[K] | ((current: SavedComposerDraft[K]) => SavedComposerDraft[K])) => draftSession.update((current) => ({
      [field]: typeof value === "function" ? (value as (current: SavedComposerDraft[K]) => SavedComposerDraft[K])(current[field]) : value,
    }));
  }
  const setPrompt = draftSetter("prompt");
  const setPluginMentions = draftSetter("mentions");
  const modeAnchor = useRef<HTMLButtonElement>(null);
  const [modeOpen, setModeOpen] = useState(false);
  const setPlanning = draftSetter("planning");
  const setAttachments = draftSetter("attachments");
  const [capabilities, setCapabilities] = useState(EMPTY_CAPABILITIES);
  const [mentionCursor, setMentionCursor] = useState(0);
  const [savingDefaults, setSavingDefaults] = useState(false);
  const [error, setError] = useState<string>();
  const [model, setModel] = useState<AgentModelRef>();
  const [reasoningLevel, setReasoningLevel] = useState<AgentReasoningLevel>();
  const [nativeReasoningLevel, setNativeReasoningLevel] = useState<string>();
  const [storedHistory] = useState(() => loadHomePromptHistory());
  const [history, setHistory] = useState(() => createPromptHistory(storedHistory.map((entry) => entry.prompt)));
  const mentionHistory = new Map(storedHistory.map((entry) => [entry.prompt, entry.mentions]));
  // 记录未发送草稿引用的插件，从历史记录返回时恢复。
  const draftMentions = useRef<PluginMention[]>([]);
  const promptRef = useRef<PromptInput>(null);
  const modelCatalog = useAgentModels({ agentRuntimes: true });
  const selectedModel = preferredAgentModel(modelCatalog.models, model, modelCatalog.defaultModel);
  const needsModel = !!onConnectModel && modelCatalog.status === "ready" && modelCatalog.models.length === 0;
  // 仅允许引用支持当前项目类型的插件。
  const kind = newProjectKind(type);
  const offered = useMemo(() => ({
    plugins: capabilities.plugins.filter((plugin) => appWidePluginSuits(plugin.appliesTo, kind)),
    skills: capabilities.skills,
  }), [capabilities, kind.type, kind.pluginType?.id]);
  const contextMenu = useComposerContextMenu({
    prompt,
    cursor: mentionCursor,
    input: promptRef,
    disabled: creating,
    capabilities: offered,
    planning,
    canTogglePlanning: !creating,
    onFiles: addAttachments,
    onTogglePlanning: () => togglePlanning(false),
    onMention: selectMention,
    onChange: changePrompt,
    onSelectionChange: setMentionCursor,
  });

  useEffect(() => {
    let disposed = false;
    void waitForRuntime()
      .then(() => getHomeComposerCapabilities())
      .then((result) => { if (!disposed) setCapabilities(result); })
      .catch((cause) => { if (!disposed) setError(errorMessage(cause)); });
    return () => { disposed = true; };
  }, []);

  useEffect(() => {
    if (!selectedModel) return;
    if (isAgentRuntimeId(selectedModel.provider)) {
      const next = nativeEffort(selectedModel, nativeReasoningLevel, modelCatalog.defaultNativeReasoningLevel);
      if (next !== nativeReasoningLevel) setNativeReasoningLevel(next);
      return;
    }
    const next = clampReasoningLevel(reasoningLevel ?? modelCatalog.defaultReasoningLevel, selectedModel.reasoningLevels);
    if (next && next !== reasoningLevel) setReasoningLevel(next);
  }, [selectedModel, modelCatalog.defaultReasoningLevel, modelCatalog.defaultNativeReasoningLevel, reasoningLevel, nativeReasoningLevel]);

  const [ideaLoading, setIdeaLoading] = useState(false);
  const ideaRequest = useRef(0);
  useEffect(() => {
    setIdeaLoading(false);
    return () => { ideaRequest.current += 1; };
  }, [type]);

  /** 向输入框填入新创意。优先使用模型生成的内容，无法生成时使用当前类型的预设。 */
  async function randomIdea(): Promise<void> {
    const request = ++ideaRequest.current;
    const current = prompt;
    setError(undefined);
    setIdeaLoading(true);
    let idea: string | undefined;
    if (modelCatalog.models.length) {
      try { idea = await generateGameIdea({ type: ideaType(type), model: selectedModel, avoid: current.trim() || undefined }); }
      catch { /* 使用当前类型的预设创意。 */ }
    }
    if (request !== ideaRequest.current) return;
    setIdeaLoading(false);
    if (draftSession.getSnapshot().prompt !== current) return;
    const next = idea ?? presetIdea(type, current);
    changePrompt(next, []);
    setMentionCursor(next.length);
    focusAt(next.length);
  }

  useEffect(() => {
    if (!autoFocus) return;
    const frame = requestAnimationFrame(() => promptRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [autoFocus]);
  const skillNames = useMemo(() => capabilities.skills.map((skill) => skill.name), [capabilities.skills]);

  /** 找出提示词中提及且适用于当前项目类型，但尚未全局启用的插件。创建项目时会一并启用。 */
  function pluginsToTurnOn(text: string): Plugin[] {
    const mentioned = activePluginMentions(text, pluginMentions);
    return offered.plugins.filter((plugin) => plugin.off && mentioned.some((mention) => mention.name === plugin.name && mention.marketplaceId === plugin.marketplaceId));
  }

  function submit(): void {
    if (matchesPlanCommand(prompt)) {
      togglePlanning();
      return;
    }
    if ((!prompt.trim() && attachments.length === 0) || creating || typePending || needsModel) return;
    const submittedPrompt = prompt.trim();
    const turnOn = pluginsToTurnOn(submittedPrompt);
    const submittedDraft = draft;
    onSubmit({
      prompt: submittedPrompt,
      mentions: activePluginMentions(submittedPrompt, pluginMentions),
      attachments,
      mode: planning ? "planning" : "normal",
      type,
      ...(turnOn.length ? { turnOn } : {}),
    }, () => { draftSession.clearSubmitted(submittedDraft); });
  }

  function addAttachments(next: ComposerAttachment[]): void {
    setError(undefined);
    try { setAttachments(appendAttachments(attachments, next)); }
    catch (cause) { setError(errorMessage(cause)); }
    promptRef.current?.focus();
  }
  function addFiles(files: DroppedFile[]): void { addAttachments(attachmentFiles(files)); }

  /** 保存模型和 Pi 的推理级别。对于编程智能体，保存其自身的推理强度。 */
  async function saveDefaults(nextModel: AgentModel, choice: { reasoningLevel?: AgentReasoningLevel; nativeReasoningLevel?: string } = {}): Promise<void> {
    if (savingDefaults) return;
    const modelRef = { provider: nextModel.provider, id: nextModel.id };
    setSavingDefaults(true);
    setError(undefined);
    try {
      if (isAgentRuntimeId(nextModel.provider)) {
        const effort = nativeEffort(nextModel, choice.nativeReasoningLevel, nativeReasoningLevel);
        await updateAgentDefaults({ model: modelRef, ...(effort ? { nativeReasoningLevel: effort } : {}) });
        setNativeReasoningLevel(effort);
      } else {
        const level = choice.reasoningLevel ?? clampReasoningLevel(reasoningLevel ?? modelCatalog.defaultReasoningLevel, nextModel.reasoningLevels);
        await updateAgentDefaults({ model: modelRef, reasoningLevel: level });
        setReasoningLevel(level);
      }
      setModel(modelRef);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSavingDefaults(false);
    }
  }

  /** 切换回某个模型时，恢复上次为它选择的推理级别。 */
  function changeModel(nextModel: AgentModel, rememberedLevel?: string): void {
    void saveDefaults(nextModel, isAgentRuntimeId(nextModel.provider)
      ? { nativeReasoningLevel: rememberedLevel }
      : { reasoningLevel: parseReasoningLevel(rememberedLevel) });
  }

  function togglePlanning(clearDraft = true): void {
    setPlanning((value) => !value);
    if (clearDraft) {
      setPrompt("");
      setPluginMentions([]);
      setMentionCursor(0);
    }
    promptRef.current?.focus();
  }

  function changePrompt(value: string, mentions = pluginMentions): void {
    setPrompt(value);
    setPluginMentions(activePluginMentions(value, mentions));
    setHistory((current) => current.index === current.entries.length
      ? current
      : { ...current, index: current.entries.length, draft: value });
  }

  function browseHistory(direction: "previous" | "next"): void {
    const result = direction === "previous" ? previousPrompt(history, prompt) : nextPrompt(history);
    if (!result) return;
    if (history.index === history.entries.length) draftMentions.current = pluginMentions;
    const historicalMentions = mentionHistory.get(result.prompt)
      ?? (result.history.index === result.history.entries.length ? draftMentions.current : []);
    setHistory(result.history);
    setPrompt(result.prompt);
    setPluginMentions(activePluginMentions(result.prompt, historicalMentions));
    setMentionCursor(result.prompt.length);
    focusAt(result.prompt.length);
  }

  function selectMention(mention: ComposerMention, query?: ComposerMentionQuery): void {
    const inserted = insertMention(prompt, query ?? { start: mentionCursor, end: mentionCursor, trigger: "@", query: "" }, mention, capabilities.plugins);
    const selected = inserted.plugin;
    if (selected) {
      changePrompt(inserted.value, [...pluginMentions.filter((item) => item.name !== selected.name || item.marketplaceId !== selected.marketplaceId), selected]);
    } else {
      changePrompt(inserted.value);
    }
    setMentionCursor(inserted.cursor);
    focusAt(inserted.cursor);
  }

  function focusAt(cursor: number): void {
    requestAnimationFrame(() => promptRef.current?.focus(cursor));
  }

  function handleCommandKeyDown(event: KeyboardEvent, selection: PromptSelection): boolean {
    setMentionCursor(selection.start);
    return contextMenu.handleKeyDown(event);
  }

  return (
    <>
      <PromptBox
        actions={(
          <>
            <ModelSelector
              placement="below"
              models={modelCatalog.models}
              status={modelCatalog.status}
              value={selectedModel}
              reasoningLevel={reasoningLevel}
              nativeReasoningLevel={nativeReasoningLevel}
              disabled={creating || savingDefaults}
              onChange={(next, _level, rememberedLevel) => changeModel(next, rememberedLevel)}
              onReasoningChange={(next) => { if (selectedModel) void saveDefaults(selectedModel, { reasoningLevel: next }); }}
              onNativeReasoningChange={(next) => { if (selectedModel) void saveDefaults(selectedModel, { nativeReasoningLevel: next }); }}
            />
            <button
              className="icon-button send-button"
              type="submit"
              disabled={(!prompt.trim() && attachments.length === 0) || creating || typePending || needsModel}
              title={t("creator.create")}
              aria-label={t("creator.create")}
            >
              {creating ? <Spinner size="sm" /> : <ArrowUp size="sm" />}
            </button>
          </>
        )}
        content={<>
          {needsModel && !below ? <div className="creator-connect-model" role="status">
            <span>{t("newGame.connectModel")}</span>
            <Button size="sm" variant="primary" onClick={onConnectModel}>{t("newGame.connectModelAction")}</Button>
          </div> : null}
          <AttachmentStrip items={attachments} onRemove={(id) => setAttachments((items) => items.filter((attachment) => attachment.id !== id))} />
        </>}
        disabled={creating}
        leading={(
          <>
            {contextMenu.button}
            <button
              className="icon-button composer-attach-button creator-idea-button"
              type="button"
              disabled={creating || ideaLoading}
              aria-busy={ideaLoading || undefined}
              aria-label={t("home.randomIdea")}
              title={t("home.randomIdea")}
              onClick={() => void randomIdea()}
            >{ideaLoading ? <Spinner size="md" /> : <Lightbulb size="md" />}</button>
            {below ? <>
              <button type="button" className="home-mode-button" ref={modeAnchor} disabled={creating}
                aria-label={t("agentHome.modeLabel")} aria-expanded={modeOpen} onClick={()=>setModeOpen(!modeOpen)}>
                {planning ? t("planMode.mode") : "Agent"} <ModeArrow size="sm"/>
              </button>
              <Popover open={modeOpen} fitSide label={t("agentHome.modeLabel")} anchor={modeAnchor}
                className="agent-options agent-options-mode" onClose={()=>setModeOpen(false)}>
                {[false,true].map(plan=><OptionRow key={String(plan)} selected={plan===planning}
                  label={plan?t("planMode.mode"):"Agent"} icon={plan?<PlanIcon size="sm"/>:<AgentIcon size="sm"/>}
                  onSelect={()=>{setModeOpen(false); if(plan!==planning)togglePlanning(false); else modeAnchor.current?.focus()}}/>)}
              </Popover>
            </> : planning ? <PlanModeIndicator disabled={creating} onExit={() => togglePlanning()} /> : null}
          </>
        )}
        onChange={changePrompt}
        onCommandKeyDown={handleCommandKeyDown}
        onHistoryNext={() => browseHistory("next")}
        onHistoryPrevious={() => browseHistory("previous")}
        onSubmit={() => void submit()}
        suggestions={contextMenu.suggestions}
        overlay={contextMenu.open ? contextMenu.overlay : null}
        placeholder={planning ? t("creator.planPlaceholder") : placeholder}
        inputRef={promptRef}
        onSelectionChange={setMentionCursor}
        value={prompt}
        variant="home"
        mentions={pluginMentions}
        plugins={capabilities.plugins}
        skills={skillNames}
        onDropFiles={creating ? undefined : addFiles}
        onDropError={(cause) => setError(cause.message)}
      />
      {below?.((text)=>{
        const next=prompt.trim()?prompt+"\n"+text:text;
        changePrompt(next);
        focusAt(next.length);
      })}
      {error ? <p className="home-notice" role="alert">{error}</p> : null}
    </>
  );
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
