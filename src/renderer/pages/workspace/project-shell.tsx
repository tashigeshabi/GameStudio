import { ProjectMediaModelSettings } from "@/renderer/features/model/media-model-defaults.js";
import {workbench} from "@/shared/project/workbench.js";
import { WorkflowPanel } from "@/renderer/features/workflow/workflow-panel.js";
import { features } from "@/shared/config/index.js";
import { ProjectPublishMenu } from "@/renderer/features/project/project-publish-menu.js";
import { UnrealLauncher } from "@/renderer/features/engines/unreal/unreal.js";
import { useWeChatStatus } from "@/renderer/features/platforms/wechat/wechat-publish.js";
import type { GameTuningState } from "@/shared/contracts/game-tuning.js";
import { HOOK_FILES_MAX } from "@/shared/plugins/plugin-hooks.js";
import { isAccountRuntimeId, isAgentRuntimeId, type ApprovalDecision, type AgentAccountProfileStatus } from "@/shared/agent/agent-runtimes.js";
import { parseReasoningLevel } from "@/shared/agent/reasoning.js";
import {
  Play,
  Plug,
  ArrowLeft,
  Download,
  FolderOpen,
  Spinner,
  MessageSquarePlus,
  ArrowDown,
  ChatSquare,
  Code,
  FileDocument,
  GalleryWide,
  Gamepad2,
  Layers3,
  LayoutGrid,
  Settings,
  RefreshCw,
  Share2,
  Upload,
  TriangleAlert,
  Package,
  WindowFrame,
  UsersGroupRounded,
  Trash2,
} from "@/renderer/icons.js";
import { createPortal } from "react-dom";
import { observeWorkspaceVersion, workspaceVersion } from "@/renderer/features/workspace/workspace-version.js";
import { scrollMotion } from "@/renderer/ui/motion.js";
import {
  Activity,
  useEffect,
  useLayoutEffect,
  useCallback,
  useMemo,
  useReducer,
  useRef,
  useState,
  lazy,
  Suspense,
  type ReactNode,
} from "react";
import { previewElementContext } from "@/shared/preview/preview-element-context.js";
import { isProgressLink } from "@/shared/contracts/extension-host-protocol.js";
import { publicationOf } from "@/shared/contracts/publish-v1.js";
import { isAppProjectType } from "@/renderer/features/project/project-types.js";
import type { AgentContextUsage, AgentModel, AgentReasoningLevel, CheckpointChangeItem, ConversationCapabilities, ConversationDetail, ConversationSummary, LimitResume, PendingPrompt, PluginMention, PromptAttachment, PromptContext, PromptImage, PromptMode, PromptReference, QuestionnaireResponse, RuntimeEvent, RuntimeEventData, ThreadItem } from "@/shared/contracts/contracts.js";
import { findAgentModel, preferredAgentModel } from "@/shared/agent/agent-models.js";
import { isWebRuntimeProjectType, supportsWebPreview } from "@/shared/project/project-runtime.js";
import {
  ApiError,
  acquirePreview,
  deleteProject,
  saveProjectDownload,
  renameProject,
  releasePreview,
  stopPreview,
  answerApproval,
  cancelNativeTask,
  answerQuestionnaire,
  holdQuestionnaire,
  cancelPrompt,
  compactConversation,
  createConversation,
  branchConversation,
  getConversation,
  getConversationContextUsage,
  getConversationCapabilities,
  setProjectPlugin,
  getCheckpointChanges,
  getCheckpointFile,
  getProject,
  getUnfinishedChanges,
  getUnfinishedRestore,
  listConversations,
  publishProject,
  removePendingPrompt,
  removeScheduledMessage,
  scheduleMessage,
  renameConversation,
  archiveConversation,
  listArchivedConversations,
  unarchiveConversation,
  deleteArchivedConversation,
  reapplyCheckpoint,
  restoreUnfinished,
  reviseLastPrompt,
  sendPrompt,
  steerPendingPrompt,
  setConversationModel,
  setConversationAccountProfile,
  listAccountProfiles,
  MODELS_CHANGED_EVENT,
  setConversationFastMode,
  setConversationReasoning,
  startPreview,
  subscribeToProject,
  undoCheckpoint,
  waitForRuntime,
  createPluginFolder,
  deletePluginFile,
  getPluginPageValue,
  listPluginFiles,
  getPluginHistory,
  getPluginUsage,
  listPluginModels,
  completePluginModel,
  listPluginGenerationModels,
  generatePluginMedia,
  runPluginAssistant,
  getPluginAssistantHistory,
  clearPluginAssistant,
  addPluginAsset,
  movePluginFile,
  readPluginFile,
  writePluginFile,
  setPluginPageValue,
  runPluginCommand,
  pluginNetFetch,
  reportPluginPanelError,
  reportProjectPluginError,
  undoProjectPluginChange,
  type PluginPanel,
  skipLimitResume,
  updateAgentRuntime,
  makeProjectPluginShared,
  answerDraftCapture,
  answerPluginPanelCapture,
  answerPluginPageTool,
  runDraftPageCommand,
  listProjectSkills,
} from "@/renderer/api/api.js";
import type { SkillRequestKind } from "@/shared/agent/skill-request.js";
import { skillDisplayName } from "@/renderer/features/chat/composer-mentions.js";
import { AgentAccountMenu } from "@/renderer/features/agent/agent-account-menu.js";
import { PluginLogDialog } from "@/renderer/features/plugin/plugin-log.js";
import { ConversationMenu, conversationTitle } from "@/renderer/features/chat/conversation-menu.js";
import { ConversationInstructionsDialog } from "@/renderer/features/chat/conversation-instructions-dialog.js";
import { ProjectPluginsSheet } from "@/renderer/features/project/project-plugins-sheet.js";
import { ProjectSettings, type ProjectSettingsSlot, type ProjectSettingsTab } from "@/renderer/pages/settings/project-settings.js";
import { AgentTimeline } from "@/renderer/features/agent/agent-timeline.js";
import type { TurnChangesControls } from "@/renderer/features/agent/turn-changes.js";
import { AssetsPanel, CodingWorkspace, WorkspaceCodeView } from "./coding-workspace.js";
import { Composer, type ComposerDraft } from "@/renderer/features/chat/composer.js";
import { useViewedProjectResult } from "@/renderer/features/project/project-attention.js";
import { FloatingChat } from "@/renderer/features/chat/floating-chat.js";
import { composerDrafts } from "@/renderer/features/chat/composer-drafts.js";
import { appendAttachments, attachmentFiles, imageAttachment } from "@/renderer/features/chat/composer-attachments.js";
import { canvasDocumentPath } from "@/shared/canvas/canvas-document.js";
import { QuestionnaireCard } from "@/renderer/features/agent/questionnaire-card.js";
import { ApprovalCard } from "@/renderer/features/agent/approval-card.js";
import { notifyPromptSent, useNotificationView } from "@/renderer/features/agent/agent-notifications.js";
import { initialRendererState, rendererReducer } from "@/renderer/app/state.js";
import { useAgentModels } from "@/renderer/features/model/model-selector.js";
import { useAuth } from "@/renderer/features/auth/auth.js";
import { forgetPendingPublish, rememberPendingPublish, takePendingPublish } from "@/renderer/features/publish/pending-publish.js";
import type { PluginUiConfirm } from "@/shared/plugins/plugin-ui-protocol.js";
import type { PublishDetails } from "@/renderer/features/publish/publish-dialog.js";
import { useRuntimeConnection } from "@/renderer/features/desktop/runtime-connection.js";
import { ErrorBoundary } from "@/renderer/app/error-boundary.js";
import { createPanelNodes, PanelLayout, PanelMount, place, releasePanelNodes, showPanel, visiblePanels, areaOf, type Layout, type PanelNodes } from "@/renderer/layouts/panel-layout.js";
import { PanelTool, PanelTools } from "@/renderer/features/workspace/panel-tools.js";
import { fitLayout, gamePanelAddable, homeOf, keepLayout, panelTitle, loadingLayout, openingLayout, panelsOf, presetLayout, presetsFor, saveLayout, typeOnRequest, type OnRequestPanels, type PanelHomes, type PanelId, type SavedLayout, type WorkspacePanel } from "@/renderer/layouts/workspace-layout.js";
import { announceProjectPluginsChanged, commandPrompt, commandsForSlot, pageCommand, type PluginCommandTarget, pluginPanelId, PluginPanelToolbar, PluginSlotsContext, slashCommands, useProjectPluginContributions } from "@/renderer/features/project/project-plugin-contributions.js";
import { currentTheme, PluginFrame, PLUGIN_TOAST_LIMIT, PLUGIN_TOAST_WINDOW_MS, rateLimit, type CommandProgress, type PageToolHost, type PluginToolbarRun } from "@/renderer/features/plugin/plugin-frame.js";
import { draftSetupId, PANEL_SCREENSHOT_CAPTURE_MS, type PanelCapture } from "@/shared/plugins/plugin-setup.js";
import { blobBase64, captureElement, nextPaint } from "@/renderer/features/preview/page-capture.js";

import { pluginHash, skillsHash } from "@/renderer/app/routes.js";
import type { ProjectPluginCommand } from "@/shared/plugins/plugins.js";
import type { CodingView } from "./coding-workspace.js";
import { ProjectRail, reloadProjectLists, type RailConversations } from "@/renderer/layouts/app-sidebar.js";
import { refreshSidebarProject } from "@/renderer/layouts/sidebar-projects.js";
import { ProjectRemovalDialog } from "@/renderer/features/project/project-card.js";
import { desktopSave } from "@/renderer/features/desktop/desktop-save.js";
import { ProjectFrame, ProjectTop, publishAction } from "@/renderer/features/project/project-frame.js";
import { Button, Dialog, Empty, IconButton, Loading, useConfirm, useToast, type Command, type MenuEntry } from "@/renderer/ui/index.js";
import { openPluginWorkspace } from "@/renderer/pages/plugins/plugin-builder-navigation.js";
import { leave, useLeaveGuard } from "@/renderer/app/app-navigation.js";
import { useCommands } from "@/renderer/app/command-menu.js";
import type { IconComponent } from "@/renderer/icons.js";
import { BrowserPanel, type BrowserOpenRequest } from "@/renderer/features/preview/browser-panel.js";
import type { AppNavigationTarget } from "@/renderer/app/routes.js";
import { language, t } from "@/renderer/i18n.js";
import { SKILLS_ENTRY_VISIBLE } from "@/renderer/pages/skills/skills-entry.js";

/** 插件面板显示后，智能体抓取它之前，需要绘制多长时间。 */
const PANEL_CAPTURE_SETTLE_MS = 600;
/** 插件面板的捕捉最宽处是像素。 */
const PANEL_CAPTURE_MAX_WIDTH = 1600;
/** 守护进程要等多久才能找到答案为何它没有图像。 */
const PANEL_CAPTURE_ANSWER_MARGIN_MS = 1500;
/** 窗口读取一个没有列出的智能体名的面板要多久？ */
const PANEL_CAPTURE_LIST_MS = 3_000;

/** `get` 的值一旦有，则检查每100 ms，直到 `deadline` (epoch milli seconds)。 */
async function waitFor<T>(get: () => T | undefined, deadline: number): Promise<T | undefined> {
  for (;;) {
    const value = get();
    if (value !== undefined || Date.now() >= deadline) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

interface ProjectShellProps {
  projectId: string;
  conversationId?: string;
  view?: "design";
  onViewChange?: (view: "design" | "workspace", options?: { replace?: boolean }) => void;
  initialPrompt?: { generation: number; prompt: string; mentions: PluginMention[]; images: PromptImage[]; mode: PromptMode; attachments?: PromptAttachment[] };
  initialDraft?: ComposerDraft;
  onInitialPromptHandled?: () => void;
  onInitialDraftHandled?: () => void;
  onOpenConversation: (conversationId: string, replace?: boolean) => void;
  /** 铁路走向的地方：家，其他页面和设置。 */
  onNavigate: (page: AppNavigationTarget) => void;
  onHome: () => void;
  homeLabel?: string;
  /** 一个插件工作区自己的铁路，顶部栏和概览，围绕项目聊天和文件。 */
  workspace?: ProjectWorkspace;
}

/** 工作区不是游戏围绕项目聊天。 */
export interface ProjectWorkspace {
  /** 以公开项目的对话来看其项目悬浮列表。 */
  rail: (conversations: RailConversations) => ReactNode;
  placeholder: string;
  /** 顶部栏和 `plugin` 面板，制成给定的节点。 */
  render: (view: ProjectWorkspaceView) => ReactNode;
}

export interface ProjectWorkspaceView {
  /** 项目智能体是否工作。 */
  busy: boolean;
  /** 工作区文件可能改变时更改。 */
  revision: number;
  /** 将一个提示输入聊天框中。 */
  ask: (text: string) => void;
  openFile: (path: string) => void;
  top: HTMLElement;
  panel: PanelNodes;
}

const CanvasWorkspace = lazy(() => import("@/renderer/features/canvas/canvas-workspace.js").then((module) => ({ default: module.CanvasWorkspace })));
const PANEL_ICONS: Record<WorkspacePanel, IconComponent> = {
  chat: ChatSquare,
  game: Gamepad2,
  design: FileDocument,
  code: Code,
  assets: Layers3,
  canvas: GalleryWide,
  plugin: Package,
  browser: WindowFrame,
};
const EMPTY_CAPABILITIES: ConversationCapabilities = { plugins: [], skills: [] };
/** 这些文件中有多少在只被计算之前就被命名了。 */
const NAMED_UNFINISHED_FILES = 10;

const MAX_PREVIEW_PICKS = 6;
/** 一个消息最多包含12个上下文；插件面板' 取剩下的，最多这些。 */
const MAX_PROMPT_CONTEXTS = 12;
const MAX_PANEL_CONTEXTS = 3;
/** 扇窗一旦打开，一个面板的页面要加载呼叫器需要多长时间才能打开。 */
const PAGE_TOOL_LOAD_MS = 20_000;
/** 一个页面工具最可能用 JSON 回答，在守护进程所要的内。 */
const PAGE_TOOL_RESULT_MAX_CHARS = 1_000_000;

/** 一个面板上下文的标签， `Panel: label`，在上下文上的标签可能拥有的200个字符内；面板的标题让位。 */
export function panelContextLabel(title: string, label: string): string {
  const room = 200 - label.length - 2;
  return `${room >= title.length ? title : `${title.slice(0, Math.max(1, room - 1))}…`}: ${label}`.slice(0, 200);
}

/** 流派文字的频率如何：往往足够在它到达时阅读，远远少于一次的象征。 */
const TEXT_INTERVAL_MS = 50;

export function ProjectShell({
  projectId,
  conversationId,
  view,
  onViewChange,
  initialPrompt,
  initialDraft,
  onInitialPromptHandled,
  onInitialDraftHandled,
  onOpenConversation,
  onNavigate,
  onHome,
  homeLabel = t("navigation.backTo", { page: t("sidebar.projects") }),
  workspace,
}: ProjectShellProps) {
  const auth = useAuth();
  const runtime = useRuntimeConnection();
  const openedGeneration = useRef(runtime.generation);
  // 这条路现在打开的谈话，对于在人移动后到达的答案。
  const routeConversation = useRef(conversationId);
  routeConversation.current = conversationId;
  const previewPaused = runtime.generation !== openedGeneration.current || runtime.status !== "ready";
  const [state, dispatch] = useReducer(rendererReducer, initialRendererState);
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const latestConversations = useRef(conversations);
  latestConversations.current = conversations;
  const [sendingInitialPrompt, setSendingInitialPrompt] = useState(false);
  /** 说为什么新项目的第一个消息会回到输入框中，直到发送消息。 */
  const [initialPromptReturned, setInitialPromptReturned] = useState<string>();
  const [creatingConversation, setCreatingConversation] = useState(false);
  const [instructionsOpen, setInstructionsOpen] = useState(false);
  // 工作区的面板，在其中，每个项目共享的布局（见 workspace-layout.ts）。每个面板的视图会变成自己的节点，面板会显示。当项目插件改变时跳出，所以聊天会提供他们的技能和命令，面板会来来去。
  const [capabilitiesRevision, setCapabilitiesRevision] = useState(0);
  const [workspaceRevision, setWorkspaceRevision] = useState(0);
  // 插件的面板遵循类型本身，在它们命名的区域；项目本身的插件是文件，所以文件更改时会再次读取。
  const plugins = useProjectPluginContributions(state.project, capabilitiesRevision, workspaceRevision);
  useEffect(() => { if (capabilitiesRevision) announceProjectPluginsChanged(); }, [capabilitiesRevision]);
  const pluginPanels = new Map(plugins.panels.map((panel) => [pluginPanelId(panel), panel]));
  const homes: PanelHomes = Object.fromEntries(plugins.panels.map((panel) => [pluginPanelId(panel), panel.area]));
  const onRequest: OnRequestPanels = new Set([
    ...(state.project ? typeOnRequest(state.project) : []),
    ...plugins.panels.filter((panel) => panel.opens === "onRequest").map(pluginPanelId),
  ]);
  // 一个没有Web预览的通用项目将游戏面板离开，直到被个人添加，这里并只用于此项目。
  const [gameAddedTo, setGameAddedTo] = useState<string>();
  const gameAddable = !!state.project && gamePanelAddable(state.project);
  const offered: PanelId[] = state.project ? [...panelsOf(state.project, gameAddedTo === state.project.id), ...pluginPanels.keys()] : [];
  /** 面板菜单列出的内容：项目提供的内容，以及它可以添加的游戏面板。 */
  const listed: PanelId[] = state.project ? [...panelsOf(state.project, gameAddable), ...pluginPanels.keys()] : [];
  const [saved, setSaved] = useState<SavedLayout | undefined>();
  const opening = useMemo(() => state.project ? openingLayout(state.project.id, offered, homes, onRequest) : undefined, [!!state.project]);
  const current = saved ?? opening;
  const layout = state.project && current ? fitLayout(current, offered, presetLayout("default", offered, homes, onRequest), onRequest) : undefined;
  // 仅控制本次进入工作台时的展示，不把收起状态写进用户的分屏布局。
  const [toolsOpen, setToolsOpen] = useState(view === "design");
  const chatOnly = listed.includes("canvas") && !toolsOpen;
  const visible = chatOnly ? ["chat"] : layout ? visiblePanels(layout, new Set(offered)) : [];
  const chatShown = !layout || visible.includes("chat");
  const [nodes] = useState(() => Object.fromEntries(Object.keys(PANEL_ICONS).map((id) => [id, createPanelNodes()])) as Record<WorkspacePanel, PanelNodes>);
  // 插件页面一旦其面板被首次放置就获得其节点，并保留它们，所以移动或关闭面板永远不会重新加载页面。
  const pluginNodes = useRef(new Map<PanelId, PanelNodes>()).current;
  // 如何通过请求调用每个连接的插件页面的工具，以及运行中的呼叫。
  const pageToolHosts = useRef(new Map<PanelId, PageToolHost>()).current;
  const pageToolCalls = useRef(new Map<string, AbortController>()).current;
  /** 小组根据请求抓住了这个窗口的智能体所以有一个智能体放弃了拦截。 */
  const panelCaptures = useRef(new Map<string, AbortController>()).current;
  // 每个插件页都说这个人正在看什么，以及他从作曲家那里移除了什么。
  const [panelContexts, setPanelContexts] = useState<ReadonlyMap<PanelId, { label: string; text: string }>>(() => new Map());
  const [dismissedPanelContexts, setDismissedPanelContexts] = useState<ReadonlySet<string>>(() => new Set());
  // 每一个插件面板打开了最新的状态，每次打开一个新的对象，其页面一次听到它。
  const [panelOpens, setPanelOpens] = useState<Readonly<Partial<Record<PanelId, { state: unknown }>>>>({});
  for (const id of pluginPanels.keys())
    if (layout && areaOf(layout, id) && !pluginNodes.has(id)) pluginNodes.set(id, createPanelNodes());
  // 浏览器一旦在项目中被人首次打开便会启动其标签，并保存到项目关闭时。
  const [browserOpenedIn, setBrowserOpenedIn] = useState<string>();
  const [browserOpenRequests, setBrowserOpenRequests] = useState<Array<BrowserOpenRequest & { projectId: string }>>([]);
  const browserPlaced = !chatOnly && !!layout && !!areaOf(layout, "browser");
  useEffect(() => { if (browserPlaced && state.project) setBrowserOpenedIn(state.project.id); }, [browserPlaced, state.project?.id]);
  useEffect(() => window.ohMyGameDesktop?.browser?.onCommand((id, command) => {
    if (command === "reveal" && id === state.project?.id) revealPanel("browser");
  }), [state.project?.id]);
  const latestLayout = useRef({ current, offered, layout, homes });
  latestLayout.current = { current, offered, layout, homes };
  function changeLayout(next: Layout): void {
    const { current, offered, layout } = latestLayout.current;
    if (!offered.length || !layout) return;
    setToolsOpen(true);
    const value = keepLayout(current, next, offered);
    latestLayout.current = { ...latestLayout.current, current: value, layout: next };
    setSaved(value);
    saveLayout(projectId, value);
  }
  /** 显示插件的面板；带有 `state`，其页面听到它以此打开。 */
  function openPluginPanel(plugin: string, panel: string, state?: unknown): void {
    const id = pluginPanelId({ plugin, id: panel });
    if (state !== undefined) setPanelOpens((opens) => ({ ...opens, [id]: { state } }));
    revealPanel(id);
  }
  /** 带一个面板向前，如果关闭，打开它所属的地方。 */
  function revealPanel(id: PanelId): void {
    if (id === "chat" && chatOnly) return;
    const { layout, offered, homes } = latestLayout.current;
    if (layout && offered.includes(id)) changeLayout(showPanel(layout, id, homeOf(id, homes)));
    // 游戏面板加入后会加入一次，然后在下一个渲染时显示。
    else if (id === "game" && gameAddable && state.project) setGameAddedTo(state.project.id);
  }
  const browserProjectId = window.ohMyGameDesktop?.browser ? state.project?.id : undefined;
  const openInBrowserPanel = useCallback((url: string): void => {
    if (!browserProjectId) return;
    setBrowserOpenRequests((requests) => [...requests, { projectId: browserProjectId, url }]);
    revealPanel("browser");
  }, [browserProjectId]);
  useEffect(() => { if (gameAddedTo && gameAddedTo === state.project?.id) revealPanel("game"); }, [gameAddedTo]);
  /** +菜单列出一个项目可以添加的游戏面板；选择它先添加。 */
  function changeLayoutOrAddGame(next: Layout): void {
    if (gameAddable && !latestLayout.current.offered.includes("game") && areaOf(next, "game")) revealPanel("game");
    else changeLayout(next);
  }
  /** 面板的名称和图标；插件面板显示其标题，并带有插件图标。 */
  function panelInfo(id: PanelId): { title: string; icon: IconComponent; source?: string } {
    const plugin = pluginPanels.get(id);
    if (plugin?.draft) return { title: t("pluginBuilder.previewPanel", { title: plugin.title }), icon: Plug };
    if (plugin) return { title: plugin.title, icon: Plug, source: plugin.plugin };
    return { title: panelTitle(id as WorkspacePanel), icon: PANEL_ICONS[id as WorkspacePanel] };
  }
  const [publishing, setPublishing] = useState(false);
  const [publishDialog, setPublishDialog] = useState<{ projectId: string; status: "open" | "success" }>();
  const [gameTuning, setGameTuning] = useState<GameTuningState>();
  const savedTuning = useRef<string | undefined>(undefined);
  const [workspaceEpoch, setWorkspaceEpoch] = useState(() => workspaceVersion(projectId));
  const [restoring, setRestoring] = useState(false);
  /** 设定时，已断开的恢复或撤销功能未被收回，除非用户将报价搁置。 */
  const [unfinishedRestore, setUnfinishedRestore] = useState(false);
  const [openFileRequest, setOpenFileRequest] = useState<{ path: string; id: number }>();
  const [modelChanging, setModelChanging] = useState(false);
  const [accountProfiles, setAccountProfiles] = useState<AgentAccountProfileStatus[]>([]);
  const [capabilities, setCapabilities] = useState<ConversationCapabilities>(EMPTY_CAPABILITIES);
  const saveDesign = useRef<(() => Promise<void>) | undefined>(undefined);
  const registerDesignSave = useCallback((save: (() => Promise<void>) | undefined) => { saveDesign.current = save; }, []);
  const [designContext, setDesignContext] = useState<PromptContext>();
  const [dismissedDesign, setDismissedDesign] = useState<string>();
  // 元素在游戏预览中选择，预览页则现在选择一个。
  const [previewPicks, setPreviewPicks] = useState<Array<{ key: string; context: PromptContext }>>([]);
  const [pickingClient, setPickingClient] = useState<string>();
  const pickingRef = useRef(pickingClient);
  pickingRef.current = pickingClient;
  const [workflowOpen,setWorkflowOpen]=useState(false);
  const [pluginsOpen, setPluginsOpen] = useState(false);
  const [playSlot, setPlaySlot] = useState<HTMLSpanElement | null>(null);
  // 项目的设置，打开时在此标签上。游戏会通过槽显示自己的标签。
  const [settingsTab, setSettingsTab] = useState<ProjectSettingsTab>();
  const [settingsNode, setSettingsNode] = useState<HTMLDivElement | null>(null);
  const [settingsBusy, setSettingsBusy] = useState(false);
  const closeSettings = useCallback(() => { setSettingsTab(undefined); setSettingsBusy(false); }, []);
  const settingsSlot = useMemo<ProjectSettingsSlot | undefined>(() => settingsNode ? { node: settingsNode, onBusyChange: setSettingsBusy, onClose: closeSettings } : undefined, [settingsNode, closeSettings]);
  /** 插件命令的链接，在打开前会与其主机一起显示。 */
  /** 链接插件命令要约，仅在人看到主机时打开； `message` 是插件的。 */
  const [pluginLink, setPluginLink] = useState<{ url: URL; message?: string }>();
  const [pluginProgress, setPluginProgress] = useState<CommandProgress>();
  /** 守护进程看到的最新文件有变化，用于阅读项目文件的页面。 */
  const [pluginFileChange, setPluginFileChange] = useState<{ paths: string[]; truncated?: boolean }>();
  /** 自上次听到的几页以来，已经到来的变动：在翻译之前可以出现若干变化。 */
  const pendingFileChange = useRef<{ paths: string[]; truncated?: boolean }>(undefined);
  useEffect(() => { pendingFileChange.current = undefined; }, [pluginFileChange]);
  /** 每个插件的钩子最多显示其页可能显示的土司的注意量。 */
  const noticeLimits = useRef(new Map<string, () => boolean>());
  const [pluginToolbarRuns] = useState(() => new Set<(run: PluginToolbarRun) => void>());
  const onPluginToolbarRun = useCallback((listener: (run: PluginToolbarRun) => void) => {
    pluginToolbarRuns.add(listener);
    return () => { pluginToolbarRuns.delete(listener); };
  }, [pluginToolbarRuns]);
  /** 插件页面在对话框中询问的问题。 */
  const [pluginConfirm, setPluginConfirm] = useState<{ panel: PanelId; plugin: string; request: PluginUiConfirm; answer: (yes: boolean) => void }>();
  // 日志打开的插件，因为它造成的错误。
  const [pluginLog, setPluginLog] = useState<string>();
  // 一块面板未发现的错误会转到它的日志；每个会话的第一个会说是这样的。
  const pluginErrorsShown = useRef(new Set<string>());
  const pluginConfirmOpen = useRef(false);
  // 一个被丢弃的面板上的问题没人能回答。
  useEffect(() => {
    if (pluginConfirm && !pluginPanels.has(pluginConfirm.panel)) answerPluginConfirm(false);
  }, [pluginConfirm, plugins.panels]);
  const toast = useToast();
  const [confirm, confirmDialog] = useConfirm();
  const accountRuntime = isAccountRuntimeId(state.settings.model?.provider) ? state.settings.model.provider : undefined;
  const storedProfileId = accountRuntime ? state.settings.accountProfiles?.[accountRuntime] ?? "system" : "system";
  const selectedProfileId = accountProfiles.length && !accountProfiles.some((profile) => profile.id === storedProfileId) ? "system" : storedProfileId;
  const modelCatalog = useAgentModels({
    enabled: Boolean(state.conversation),
    agentRuntimes: true,
    accountProfiles: {
      "claude-code-cli": state.settings.accountProfiles?.["claude-code-cli"] ?? "system",
      "codex-cli": state.settings.accountProfiles?.["codex-cli"] ?? "system",
    },
  });
  useEffect(() => {
    setAccountProfiles([]);
    if (!accountRuntime) return;
    let disposed = false;
    const load = () => void listAccountProfiles(accountRuntime).then((profiles) => { if (!disposed) setAccountProfiles(profiles); }).catch(() => {});
    load();
    window.addEventListener("focus", load);
    window.addEventListener(MODELS_CHANGED_EVENT, load);
    return () => { disposed = true; window.removeEventListener("focus", load); window.removeEventListener(MODELS_CHANGED_EVENT, load); };
  }, [accountRuntime]);
  const selectedModel = state.settings.model;
  const effectiveModel = selectedModel
    ? findAgentModel(modelCatalog.models, selectedModel) ?? findAgentModel(modelCatalog.hiddenModels ?? [], selectedModel) ?? selectedModel
    : preferredAgentModel(modelCatalog.models, undefined, modelCatalog.defaultModel);
  const initialPromptAttempted = useRef(false);
  const unsubscribeEvents = useRef<(() => void) | undefined>(undefined);
  const timeline = useRef<HTMLDivElement>(null);
  // 等待一个答案的卡片和作曲家将这个节点渲染成这个节点，它移动在聊天面板和浮列之间，因此在路上既未丢失半答的问题，也未丢失草稿。
  const [workspaceTop, setWorkspaceTop] = useState<HTMLElement | null>(null);
  const [chatInputNode] = useState(() => {
    const node = document.createElement("div");
    node.className = "chat-input";
    return node;
  });
  // 另一个项目得到新的节点；这些节点将文档留给这个，而不是在停车场等待一个已经消失的项目。
  useEffect(() => () => {
    chatInputNode.remove();
    for (const target of [...Object.values(nodes), ...pluginNodes.values()]) releasePanelNodes(target);
  }, [chatInputNode, nodes, pluginNodes]);
  useLayoutEffect(() => {
    if (chatShown && timeline.current) place(timeline.current, chatInputNode);
  }, [chatShown, chatInputNode]);
  const followTimeline = useRef(true);
  // 读得够清楚了最新消息已经无法见识了。
  const [awayFromLatest, setAwayFromLatest] = useState(false);

  // 游戏将画布放在其他面板旁边。它们路线的设计视图是画布，它带向前方，然后走向后方。一个素材画布是画布，其文件放在旁边的代码面板上。
  const canvasOnly = state.project?.type === "asset-canvas";
  // 插件工作区在它的概览旁边的代码面板中有它的文件。
  const codeBeside = canvasOnly || state.project?.type === "plugin";
  // 画布在暂停后保存其编辑，因此显示素材画布代码首先保存，然后再次读取文件。
  const canvasCode = canvasOnly && visible.includes("code");
  const [canvasCodeRevision, setCanvasCodeRevision] = useState(0);
  useEffect(() => {
    if (!canvasCode) return;
    let disposed = false;
    void (saveDesign.current?.() ?? Promise.resolve()).catch(() => {})
      .then(() => { if (!disposed) setCanvasCodeRevision((value) => value + 1); });
    return () => { disposed = true; };
  }, [canvasCode]);
  // 代码和素材并列：一个改变什么，另一个再次列出。
  const [panelFilesRevision, setPanelFilesRevision] = useState(0);
  const panelFilesChanged = () => setPanelFilesRevision((value) => value + 1);
  const coding = offered.includes("code") && !codeBeside;
  const panelled = offered.includes("code") && !codeBeside;
  const designShown = visible.includes("canvas");
  useEffect(() => { if (view === "design" && panelled && !designShown) revealPanel("canvas"); }, [view, panelled]);
  useEffect(() => {
    if (layout && panelled && designShown !== (view === "design")) onViewChange?.(designShown ? "design" : "workspace", { replace: true });
  }, [designShown, panelled]);

  useEffect(() => {
    const current = state.conversation;
    if (!current || state.connection !== "open") {
      setCapabilities(EMPTY_CAPABILITIES);
      return;
    }
    let disposed = false;
    void getConversationCapabilities(projectId, current.id).then((next) => {
      if (!disposed) setCapabilities(next);
    }).catch(() => {
      if (!disposed) setCapabilities(EMPTY_CAPABILITIES);
    });
    return () => { disposed = true; };
    // 每个智能体都列出项目自己读取的技能，因此另一个模型可能列出其他的。
  }, [projectId, state.conversation?.id, state.connection, capabilitiesRevision, state.settings.model?.provider]);

  function subscribe(detail: ConversationDetail): void {
    unsubscribeEvents.current?.();
    let disposed = false;
    setGameTuning(undefined);
    // 流线文本会给每个事件带来一个符号，应用一个使整个项目，大约10 ms的面板打开。文本会等待一起进入，最多是每个 TEXT_INTERVAL_MS 和一个框架；任何其他事件都会先应用它，所以事件仍然按顺序应用。
    let text: RuntimeEvent[] = [];
    let frame = 0;
    let applied = -Infinity;
    const applyText = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      if (!text.length) return;
      applied = performance.now();
      const pending = text;
      text = [];
      for (const event of pending) dispatch({ type: "runtime-event", event });
    };
    const awaitTextFrame = (now: number) => {
      if (now - applied < TEXT_INTERVAL_MS) frame = requestAnimationFrame(awaitTextFrame);
      else applyText();
    };
    const dropText = () => { cancelAnimationFrame(frame); frame = 0; text = []; };
    const selectedConversationId = detail.conversation.id;
    const unsubscribe = subscribeToProject(projectId, detail, {
      onEvent: (event) => {
        if (event.type === "item.agentMessage.delta" || event.type === "item.reasoning.textDelta") {
          text.push(event);
          frame ||= requestAnimationFrame(awaitTextFrame);
          return;
        }
        applyText();
        dispatch({ type: "runtime-event", event });
        if (event.type === "project.plugins.changed") setCapabilitiesRevision((value) => value + 1);
        if (event.type === "project.files.changed") {
          pendingFileChange.current = mergeFileChanges(pendingFileChange.current, event.data);
          setPluginFileChange(pendingFileChange.current);
        }
        if (event.type === "plugin.notice") {
          const limits = noticeLimits.current;
          if (!limits.has(event.data.plugin)) limits.set(event.data.plugin, rateLimit(PLUGIN_TOAST_LIMIT, PLUGIN_TOAST_WINDOW_MS));
          // 插件的ID下，如同其页面的敬酒。
          if (limits.get(event.data.plugin)!()) toast({ title: event.data.plugin, description: event.data.message, ...(event.data.tone === "danger" ? { tone: "danger" } : {}) });
        }
        if (event.type === "plugin.draft.capture") void draftCapture.current?.(event.data);
        if (event.type === "plugin.panel.capture") void panelCapture.current?.(event.data);
        if (event.type === "plugin.panel.capture.cancel") panelCaptures.get(event.data.request)?.abort();
        if (event.type === "plugin.page.tool") void pageToolCall.current?.(event.data);
        if (event.type === "plugin.page.tool.cancel") pageToolCalls.get(event.data.request)?.abort();
        // 已安装的插件的本地代码显示其一个面板；这个项目不会显示为单独。仅在新鲜的时候：一个重新连接的窗口不会再次显示它。
        if (event.type === "plugin.panel.open" && Date.now() <= event.data.expires) {
          const { plugin, panel, state: opened } = event.data;
          if (latestPanels.current.some((item) => !item.draft && item.plugin === plugin && item.id === panel)) openPluginPanel(plugin, panel, opened);
        }
        if (event.type === "plugin.command.progress") {
          setPluginProgress({ command: event.data.command, message: event.data.message });
          if (isProgressLink(event.data.url)) setPluginLink({ url: new URL(event.data.url), message: event.data.message });
        }
        if (event.type === "workspace.restored") {
          observeWorkspaceVersion(projectId, event.data.version);
          setWorkspaceEpoch(event.data.version);
          setWorkspaceRevision((value) => value + 1);
          void getProject(projectId).then((project) => {
            if (!disposed) dispatch({ type: "project-updated", project });
          }).catch(() => {});
          void getUnfinishedRestore(projectId).then((pending) => { if (!disposed) setUnfinishedRestore(pending); }).catch(() => {});
        }
        if (event.type === "agent.completed") setWorkspaceRevision((value) => value + 1);
        if (event.type === "preview.tuning") {
          setGameTuning(event.data);
          // 保存的值存在于一个文件，代码和 Git 视图都显示。
          const saved = JSON.stringify([event.data.file, event.data.values]);
          if (savedTuning.current !== saved) setWorkspaceRevision((value) => value + 1);
          savedTuning.current = saved;
        }
        if (event.type === "preview.picked") {
          // 只有这个窗口要求的选取；另一个窗口到它。
          const asked = pickingRef.current === event.data.client;
          setPickingClient((current) => current === event.data.client ? undefined : current);
          const pick = event.data.pick;
          if (pick && asked) {
            const key = `preview:${pick.path}:${pick.selector}`;
            // 信息最多包含12个背景，所以最古老的选手让位。
            setPreviewPicks((current) => current.some((item) => item.key === key) ? current : [...current, { key, context: previewElementContext(pick) }].slice(-MAX_PREVIEW_PICKS));
            revealPanel("chat");
          }
        }
        // 恢复的对话丢失了它后来的消息。撤消是事件标记的；重新加载它的对话可以掉下一个新开始的转折。
        if (event.type === "workspace.restored" && event.conversationId === selectedConversationId) {
          void getConversation(projectId, selectedConversationId, true)
            .then((detail) => { if (!disposed) dispatch({ type: "conversation-loaded", detail }); })
            .catch(() => {});
        }
        if (event.type === "conversation.renamed") {
          setConversations((current) => current.map((conversation) =>
            conversation.id === event.data.conversation.id ? event.data.conversation : conversation));
        }
        if (
          event.type === "agent.started" || event.type === "agent.completed" ||
          event.type === "agent.cancelled" || event.type === "agent.error"
        ) {
          void listConversations(projectId).then(setConversations).catch(() => {});
        }
      },
      onOpen: () => dispatch({ type: "connection", status: "open" }),
      onError: () => dispatch({ type: "connection", status: "reconnecting" }),
      onReset: async () => {
        const [project, detail] = await Promise.all([getProject(projectId), getConversation(projectId, selectedConversationId, true)]);
        if (disposed) return detail;
        // 重装的谈话已经保留了文本仍在等待中。
        dropText();
        setWorkspaceEpoch(workspaceVersion(projectId));
        void getUnfinishedRestore(projectId).then((pending) => { if (!disposed) setUnfinishedRestore(pending); }).catch(() => {});
        dispatch({ type: "initialized", project, detail });
        setWorkspaceRevision((value) => value + 1);
        return detail;
      },
    });
    unsubscribeEvents.current = () => { disposed = true; dropText(); unsubscribe(); };
  }

  useEffect(() => {
    if (runtime.status !== "ready") {
      dispatch({ type: "connection", status: "reconnecting" });
      return;
    }
    let disposed = false;

    async function bootstrap() {
      try {
        await waitForRuntime();
        const [project, availableConversations] = await Promise.all([getProject(projectId), listConversations(projectId)]);
        if (disposed) return;
        setWorkspaceEpoch(workspaceVersion(projectId));
        void getUnfinishedRestore(projectId).then((pending) => { if (!disposed) setUnfinishedRestore(pending); }).catch((cause: unknown) => { if (!disposed) dispatch({ type: "notice", message: errorMessage(cause) }); });
        if (project.workspaceAvailable === false) {
          dispatch({ type: "fatal", message: t("projectShell.folderMissing") });
          return;
        }
        setConversations(availableConversations);
        const requestedConversation = availableConversations.find((item) => item.id === conversationId);
        let selected = requestedConversation ?? availableConversations[0];
        if (!selected) {
          selected = await createConversation(projectId);
        }
        if (disposed) return;
        if (!requestedConversation) {
          if (availableConversations.length === 0) setConversations([selected]);
          onOpenConversation(selected.id, true);
        }
        const detail = await getConversation(projectId, selected.id);
        if (disposed) return;
        dispatch({
          type: "initialized",
          project,
          detail,
        });
        subscribe(detail);
        if (runtime.recovered) setWorkspaceRevision((value) => value + 1);
      } catch (error) {
        if (!disposed) dispatch({ type: "fatal", message: errorMessage(error) });
      }
    }

    void bootstrap();
    return () => {
      disposed = true;
      unsubscribeEvents.current?.();
      unsubscribeEvents.current = undefined;
    };
  }, [projectId, runtime.generation, runtime.status]);

  const previewSupported = supportsWebPreview(state.project);
  useEffect(() => {
    if (!previewSupported || unfinishedRestore || runtime.status !== "ready") return;
    const leaseId = crypto.randomUUID();
    void acquirePreview(projectId, leaseId, true, previewPaused).catch(() => {});
    const timer = setInterval(() => { void acquirePreview(projectId, leaseId).catch(() => {}); }, 20_000);
    return () => { clearInterval(timer); void releasePreview(projectId, leaseId).catch(() => {}); };
  }, [projectId, previewSupported, unfinishedRestore, runtime.generation, runtime.status]);

  useEffect(() => {
    if (!state.project || state.phase !== "ready" || !conversationId || state.conversation?.id === conversationId) return;
    let disposed = false;
    async function loadSelectedConversation() {
      try {
        unsubscribeEvents.current?.();
        unsubscribeEvents.current = undefined;
        dispatch({ type: "connection", status: "connecting" });
        const availableConversations = await listConversations(projectId);
        if (disposed) return;
        setConversations(availableConversations);
        const requestedConversation = availableConversations.find((item) => item.id === conversationId);
        if (!requestedConversation) {
          const selected = availableConversations[0];
          if (selected) onOpenConversation(selected.id, true);
          return;
        }
        const detail = await getConversation(projectId, requestedConversation.id);
        if (!disposed) dispatch({
          type: "conversation-loaded",
          detail,
        });
        if (!disposed) subscribe(detail);
      } catch (error) {
        if (!disposed) dispatch({ type: "fatal", message: errorMessage(error) });
      }
    }
    void loadSelectedConversation();
    return () => { disposed = true; };
  }, [projectId, conversationId, state.project?.id, state.phase, state.conversation?.id]);

  useEffect(() => {
    const project = state.project;
    const conversation = state.conversation;
    if (
      state.connection !== "open" || !project || !conversation || conversation.id !== conversationId ||
      !initialPrompt || initialPromptAttempted.current || initialPrompt.generation !== runtime.generation || runtime.status !== "ready"
    ) return;
    sendInitialPrompt();
  }, [state.connection, state.project?.id, state.conversation?.id, conversationId, initialPrompt, runtime.generation, runtime.status]);

  useEffect(() => {
    // 在服务重新启动时持有的消息从不单独发送：它会返回输入框。
    if (
      !state.project || !state.conversation || state.conversation.id !== conversationId ||
      !initialPrompt || initialPromptAttempted.current || initialPrompt.generation === runtime.generation
    ) return;
    initialPromptAttempted.current = true;
    returnInitialPrompt(state.conversation.id, t("projectShell.promptPaused"));
  }, [state.project?.id, state.conversation?.id, conversationId, initialPrompt, runtime.generation]);

  function sendInitialPrompt(): void {
    const project = state.project;
    const conversation = state.conversation;
    if (!initialPrompt || !project || !conversation || conversation.id !== conversationId || sendingInitialPrompt || runtime.status !== "ready") return;
    initialPromptAttempted.current = true;
    setSendingInitialPrompt(true);
    notifyPromptSent();
    // 计划是对话的输入框上的切换；第一个以计划模式发送的信息会在那里打开。
    if (initialPrompt.mode === "planning") composerDrafts.get({ projectId: project.id, conversationId: conversation.id }).update({ planning: true });
    void sendPrompt(project.id, conversation.id, initialPrompt.prompt, [], initialPrompt.images, initialPrompt.mode, initialPrompt.mentions, initialPrompt.attachments).then(() => {
      readStartingSettings(project.id, conversation.id);
      if (initialPrompt.images.length || initialPrompt.attachments?.length) setWorkspaceRevision((value) => value + 1);
      onInitialPromptHandled?.();
    }, (error) => {
      // 拒绝当然不是发出的，在路上丢失的请求可能已经开始了轮次，因此不再发出消息，发出消息将再次轮次。
      if (!(error instanceof ApiError)) {
        dispatch({ type: "notice", message: errorMessage(error) });
        onInitialPromptHandled?.();
        return;
      }
      // 一个没有被设置的项目会在其面板上说出该做什么；任何其他拒绝都显示为一体。
      const notReady = revealSetupPanel(error);
      returnInitialPrompt(conversation.id, notReady ? t("projectShell.promptReturnedBecause", { reason: errorMessage(error) }) : t("projectShell.promptReturned"));
      if (!notReady) dispatch({ type: "notice", message: errorMessage(error) });
    }).finally(() => setSendingInitialPrompt(false));
  }

  /** 将新项目的第一个未发送的消息放回输入框中，以便再次发送或更改。 */
  function returnInitialPrompt(target: string, reason: string): void {
    if (!initialPrompt) return;
    const { prompt, mentions, images, mode, attachments = [] } = initialPrompt;
    composerDrafts.get({ projectId, conversationId: target }).update((current) => ({
      prompt: current.prompt.trim() ? `${prompt}\n${current.prompt}` : prompt,
      mentions: [...mentions, ...current.mentions],
      planning: current.planning || mode === "planning",
      attachments: [...current.attachments, ...images.map(imageAttachment)],
      uploaded: attachments.length ? [...current.uploaded ?? [], ...attachments] : current.uploaded,
      focusRequestId: crypto.randomUUID(),
    }));
    setInitialPromptReturned(reason);
    onInitialPromptHandled?.();
  }

  useEffect(() => {
    const element = timeline.current;
    if (element && followTimeline.current && chatShown) {
      const frame = requestAnimationFrame(() => { element.scrollTop = element.scrollHeight; });
      return () => cancelAnimationFrame(frame);
    }
  }, [state.turns, chatShown]);

  useEffect(() => {
    const element = timeline.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      if (followTimeline.current) element.scrollTop = element.scrollHeight;
      // 答案会从读者的视线下发展出来也让读者无法看到最新消息。
      else setAwayFromLatest(element.scrollHeight - element.scrollTop - element.clientHeight > 400);
    });
    // 作曲家和牌子坐在一个节点上，没有自己的盒子；看他们。
    for (const child of element.children) {
      for (const box of child === chatInputNode ? child.children : [child]) observer.observe(box);
    }
    observer.observe(element);
    return () => observer.disconnect();
  }, [state.conversation?.id, state.agent.status, chatShown]);

  const [targetVersion,refreshTargets]=useState(0);
  const wechat = useWeChatStatus(state.project?.type === "general" ? state.project.id : undefined,targetVersion);
  const profile=workbench(state.project?.unreal,wechat);
  useEffect(() => {
    const project = state.project;
    const busy = sendingInitialPrompt ||
      state.agent.status === "running" || state.agent.status === "cancelling";
    if (runtime.recovered || !project || !isWebRuntimeProjectType(project.type) || auth.state.status !== "signed-in" || state.phase !== "ready" || publishing || busy) return;
    const pending = takePendingPublish(sessionStorage, project.id);
    if (pending) void publish(pending).catch(() => undefined);
  }, [auth.state.status, state.phase, state.project?.id, state.project?.type, state.agent.status, sendingInitialPrompt, publishing]);

  useNotificationView(state.project?.id, state.conversation?.id);
  const viewResult = useViewedProjectResult(projectId, state.conversation?.id, state.eventEpoch, state.lastEventId,
    state.phase === "ready" && state.connection === "open" && runtime.status === "ready" && chatShown, followTimeline);

  const project = state.project;
  const conversation = state.conversation;
  const publishDialogStatus = publishDialog?.projectId === project?.id ? publishDialog?.status : undefined;

  const displayedModel = state.settings.model ?? modelCatalog.defaultModel ?? modelCatalog.models[0];
  const activeTurn = state.turns.findLast((turn) => turn.status === "inProgress");
  const items = state.turns.flatMap((turn) => turn.items);
  const questionnaire = activeTurn?.items.find((item): item is Extract<ThreadItem, { type: "userInputRequest" }> => (
    item.type === "userInputRequest" && item.status === "inProgress"
  ));
  const approvals = (activeTurn?.items ?? []).filter((item): item is Extract<ThreadItem, { type: "approvalRequest" }> => (
    item.type === "approvalRequest" && item.status === "inProgress"
  ));
  const approval = approvals[0];
  const approvalAgent = approval ? modelCatalog.models.find((model) => model.provider === state.settings.model?.provider)?.providerName : undefined;
  const currentConversationBusy = Boolean(activeTurn);
  const agentBusy = sendingInitialPrompt || currentConversationBusy || state.agent.status === "running" || state.agent.status === "cancelling";
  const activePlanItem = activeTurn
    ? activeTurn.items.findLast((item) => item.type === "plan")
    : undefined;
  const activePlan = activePlanItem?.type === "plan" ? activePlanItem.plan : undefined;

  const canvasOpen = designShown || project?.type === "asset-canvas";
  // 画布的选择随消息而去，同时画布显示。
  const designChipKey = designContext ? `design:${designContext.text}` : undefined;
  const currentDesignContext = canvasOpen && designChipKey !== dismissedDesign ? designContext : undefined;
  // 显示插件板显示的人正在看什么，除非被人移除了。
  const shownPanelContexts = [...panelContexts].flatMap(([id, value]) => {
    const panel = pluginPanels.get(id);
    const key = `panel:${id}:${value.label}\n${value.text}`;
    return panel && visible.includes(id) && !dismissedPanelContexts.has(key)
      ? [{ key, context: { kind: "plugin-panel" as const, label: panelContextLabel(panel.title, value.label), text: value.text } }]
      : [];
  }).slice(0, MAX_PANEL_CONTEXTS);
  const chatContexts = [...(currentDesignContext ? [{ key: designChipKey!, kind: currentDesignContext.kind, label: currentDesignContext.label }] : []),
    ...previewPicks.map(({ key, context }) => ({ key, kind: context.kind, label: context.label })),
    ...shownPanelContexts.map(({ key, context }) => ({ key, kind: context.kind, label: context.label }))].filter((chip) => chip !== undefined);

  // 发送会让一个没有模型的谈话，被它所显示的；读回来，这样控制器就跟着它。
  function readStartingSettings(projectId: string, conversationId: string): void {
    if (state.settings.model) return;
    void getConversation(projectId, conversationId)
      .then((detail) => dispatch({ type: "conversation-settings", conversationId, settings: detail.settings }))
      .catch(() => undefined);
  }

  async function submitPrompt(nextPrompt: string, mentions: PluginMention[], images: PromptImage[], mode: PromptMode, attachments: PromptAttachment[] = [], references: PromptReference[] = [], designContexts: PromptContext[] = []): Promise<boolean> {
    if (!project || !conversation) return false;
    followTimeline.current = true;
    dispatch({ type: "notice", message: undefined });
    try {
      await saveDesign.current?.();
      notifyPromptSent();
      const picks = previewPicks;
      const sent = [...designContexts, ...(currentDesignContext ? [currentDesignContext] : []), ...picks.map((item) => item.context)];
      if (sent.some((context) => context.kind === "skill-request")) await watchSavedSkills(project.id, conversation.id);
      await sendPrompt(project.id, conversation.id, nextPrompt, references, images, mode, mentions, attachments, [...sent, ...shownPanelContexts.slice(0, Math.max(0, MAX_PROMPT_CONTEXTS - sent.length)).map((item) => item.context)]);
      readStartingSettings(project.id, conversation.id);
      if (picks.length) setPreviewPicks((current) => current.filter((item) => !picks.includes(item)));
      if (images.length || attachments.length) setWorkspaceRevision((value) => value + 1);
      setInitialPromptReturned(undefined);
      return true;
    } catch (error) {
      revealSetupPanel(error);
      dispatch({ type: "notice", message: errorMessage(error) });
      return false;
    }
  }

  /** 在插件类型项目设置之前，拒绝启动设置它的面板。 */
  function revealSetupPanel(error: unknown): boolean {
    if (!(error instanceof ApiError) || error.code !== "project-not-ready" || !error.panel) return false;
    const at = error.panel.lastIndexOf(":");
    revealPanel(pluginPanelId({ plugin: error.panel.slice(0, at), id: error.panel.slice(at + 1) }));
    return true;
  }

  async function compactCurrentConversation(instructions?: string): Promise<void> {
    if (!project || !conversation || agentBusy || state.connection !== "open") return;
    dispatch({ type: "notice", message: undefined });
    try {
      await compactConversation(project.id, conversation.id, instructions);
    } catch (error) {
      dispatch({ type: "notice", message: errorMessage(error) });
    }
  }

  async function currentContextUsage(passive = false): Promise<AgentContextUsage | undefined> {
    if (!project || !conversation) return undefined;
    return getConversationContextUsage(project.id, conversation.id, passive);
  }

  const limitProvider = state.settings.model?.provider;
  const [limitResume, setLimitResume] = useState<LimitResume>();
  const [limitResumeRevision, reviseLimitResume] = useReducer((revision: number) => revision + 1, 0);
  // 任何这些都可以结束持续，所以在读完之后就不再保留了。
  const limitResumeKey = JSON.stringify([conversation?.id, state.turns.findLast((turn) => turn.status === "failed")?.id, currentConversationBusy, restoring, limitProvider, selectedProfileId]);
  useEffect(() => setLimitResume(undefined), [limitResumeKey]);
  useEffect(() => {
    let disposed = false;
    void currentContextUsage(true).then((usage) => { if (!disposed) setLimitResume(usage?.limitResume); }).catch(() => {});
    return () => { disposed = true; };
  }, [limitResumeKey, limitResumeRevision]);

  const changeLimitResume = useCallback((change: Promise<unknown>): void => {
    void change.then(reviseLimitResume).catch((error) => dispatch({ type: "notice", message: errorMessage(error) }));
  }, []);
  const onLimitResumeChange = useCallback((on: boolean): void => {
    if (isAgentRuntimeId(limitProvider)) changeLimitResume(updateAgentRuntime(limitProvider, { autoContinue: on }));
  }, [limitProvider, changeLimitResume]);

  const openConversationId = conversation?.id;
  const cancelNativeTaskOf = useCallback(async (taskId: string) => {
    if (!openConversationId) return;
    try { await cancelNativeTask(projectId, openConversationId, taskId); }
    catch (error) { dispatch({ type: "notice", message: errorMessage(error) }); }
  }, [projectId, openConversationId]);

  const nativeApproval = state.nativeActivity?.approvals[0];
  async function respondToApproval(decision: ApprovalDecision, requestId = approval?.requestId): Promise<boolean> {
    if (!project || !conversation || !requestId) return false;
    try {
      await answerApproval(project.id, conversation.id, requestId, decision);
      return true;
    } catch (error) {
      dispatch({ type: "notice", message: errorMessage(error) });
      return false;
    }
  }

  async function respondToQuestionnaire(answers: QuestionnaireResponse[], cancelled = false): Promise<boolean> {
    if (!project || !conversation || !questionnaire) return false;
    try {
      await answerQuestionnaire(project.id, conversation.id, {
        requestId: questionnaire.requestId,
        ...(cancelled ? { cancelled: true } : { answers }),
      });
      return true;
    } catch (error) {
      dispatch({ type: "notice", message: errorMessage(error) });
      return false;
    }
  }

  const revisePrompt = useCallback(async (nextPrompt: string): Promise<boolean> => {
    if (!project || !conversation || agentBusy || state.pendingPrompts.length > 0 || state.connection !== "open") return false;
    followTimeline.current = true;
    dispatch({ type: "notice", message: undefined });
    try {
      // 计划是输入框上的切换；在它显示的模式中编辑或重试运行。
      const planning = composerDrafts.peek({ projectId: project.id, conversationId: conversation.id })?.planning;
      await reviseLastPrompt(project.id, conversation.id, nextPrompt, planning ? "planning" : "normal");
      return true;
    } catch (error) {
      dispatch({ type: "notice", message: errorMessage(error) });
      return false;
    }
  }, [project, conversation, agentBusy, state.pendingPrompts.length, state.connection]);

  const loadedConversationId = conversation?.id;
  const turnChangesDisabled = agentBusy || restoring || unfinishedRestore || publishing || state.connection !== "open";
  const turnChanges = useMemo((): TurnChangesControls | undefined => {
    if (loadedConversationId === undefined) return undefined;
    const change = (operation: typeof undoCheckpoint): TurnChangesControls["undo"] => async (checkpointId, conflicts, expected) => {
      setRestoring(true);
      try {
        await saveDesign.current?.();
        return { status: "done", ...await operation(projectId, loadedConversationId, checkpointId, conflicts, expected) };
      } catch (error) {
        if (error instanceof ApiError && error.status === 409 && error.conflicts) {
          return { status: "conflicts", conflicts: error.conflicts, blocked: Boolean(error.blocked) };
        }
        if (leftUnfinished(error)) setUnfinishedRestore(true);
        return { status: "failed", message: errorMessage(error) };
      } finally { setRestoring(false); }
    };
    return {
      disabled: turnChangesDisabled,
      load: (checkpointId) => getCheckpointChanges(projectId, loadedConversationId, checkpointId),
      file: (checkpointId, path) => getCheckpointFile(projectId, loadedConversationId, checkpointId, path),
      undo: change(undoCheckpoint),
      reapply: change(reapplyCheckpoint),
    };
  }, [projectId, loadedConversationId, turnChangesDisabled]);

  async function stopAgent() {
    const turnId = activeTurn?.id;
    if (!project || !conversation || !turnId || !currentConversationBusy) return;
    try {
      await cancelPrompt(project.id, conversation.id, turnId);
    } catch (error) {
      dispatch({ type: "notice", message: errorMessage(error) });
    }
  }

  async function conversationAction(action: (projectId: string, conversationId: string) => Promise<void>): Promise<boolean> {
    if (!project || !conversation) return false;
    try {
      await action(project.id, conversation.id);
      return true;
    } catch (error) {
      dispatch({ type: "notice", message: errorMessage(error) });
      return false;
    }
  }

  function removeFollowUp(turnId: string): Promise<boolean> {
    return conversationAction((projectId, conversationId) => removePendingPrompt(projectId, conversationId, turnId));
  }

  function steerFollowUp(turnId: string): Promise<boolean> {
    return conversationAction((projectId, conversationId) => steerPendingPrompt(projectId, conversationId, turnId));
  }

  async function editFollowUp(item: PendingPrompt): Promise<boolean> {
    return removeFollowUp(item.turnId);
  }

  async function restartPreview(updated = project, reinstall = false) {
    if (!updated || updated.preview.status === "starting") return;
    dispatch({ type: "notice", message: undefined });
    try {
      await startPreview(updated.id, reinstall);
    } catch (error) {
      if (error instanceof ApiError && error.code === "PREVIEW_CANCELLED") return;
      dispatch({ type: "notice", message: errorMessage(error) });
    }
  }

  async function publish(details: PublishDetails): Promise<boolean> {
    if (!project || publishing || agentBusy) return false;
    const resumeAfterWebSignIn = !window.ohMyGameDesktop && auth.state.status !== "signed-in";
    if (resumeAfterWebSignIn) rememberPendingPublish(sessionStorage, project.id, details);
    setPublishing(true);
    dispatch({ type: "notice", message: undefined });
    try {
      const accessToken = await auth.requestAccessToken();
      if (!accessToken) {
        if (resumeAfterWebSignIn) forgetPendingPublish(sessionStorage);
        return false;
      }
      forgetPendingPublish(sessionStorage);
      const result = await publishProject(project.id, accessToken, details);
      const publication = publicationOf(result.game);
      dispatch({ type: "publication-updated", projectId: project.id, publication });
      setPublishDialog({ projectId: project.id, status: "success" });
      return true;
    } catch (error) {
      dispatch({ type: "notice", message: errorMessage(error) });
      throw error;
    } finally {
      setPublishing(false);
    }
  }

  async function newConversation() {
    if (!project || creatingConversation) return;
    setCreatingConversation(true);
    dispatch({ type: "notice", message: undefined });
    try {
      // 与被申请人使用的编码智能体保持新的对话；否则它需要默认模式。
      const current = state.settings.model;
      const created = await createConversation(project.id, current && isAgentRuntimeId(current.provider) ? current : undefined);
      setCreatingConversation(false);
      onOpenConversation(created.id);
    } catch (error) {
      dispatch({ type: "notice", message: errorMessage(error) });
      setCreatingConversation(false);
    }
  }

  async function changeAccountProfile(profileId: string) {
    if (!project || !conversation || !accountRuntime || agentBusy || modelChanging) return;
    setModelChanging(true);
    try {
      const changed = await setConversationAccountProfile(project.id, conversation.id, accountRuntime, profileId);
      dispatch({ type: "conversation-settings", settings: {
        ...state.settings,
        accountProfiles: { ...state.settings.accountProfiles, [accountRuntime]: profileId },
        ...(changed.model ? { model: changed.model, nativeReasoningLevel: changed.nativeReasoningLevel, fastMode: changed.fastMode } : {}),
      } });
    } catch (error) { dispatch({ type: "notice", message: errorMessage(error) }); }
    finally { setModelChanging(false); }
  }

  /** 使用这个模型的最后一个（它的级别，快模式）是遵循模型变化的。 */
  async function changeModel(model: AgentModel, rememberedLevel?: string, rememberedFastMode?: boolean) {
    if (!project || !conversation || agentBusy || modelChanging) return;
    setModelChanging(true);
    dispatch({ type: "notice", message: undefined });
    try {
      let settings = await setConversationModel(project.id, conversation.id, model);
      const native = isAgentRuntimeId(model.provider);
      if (rememberedLevel && rememberedLevel !== (native ? settings.nativeReasoningLevel : settings.reasoningLevel)) {
        const level = await setConversationReasoning(project.id, conversation.id, rememberedLevel);
        settings = native ? { ...settings, nativeReasoningLevel: level } : { ...settings, reasoningLevel: parseReasoningLevel(level) };
      }
      if (rememberedFastMode !== undefined && rememberedFastMode !== !!settings.fastMode) settings = await setConversationFastMode(project.id, conversation.id, rememberedFastMode);
      dispatch({ type: "conversation-settings", settings });
    } catch (error) {
      dispatch({ type: "notice", message: errorMessage(error) });
    } finally {
      setModelChanging(false);
    }
  }

  const branchChat = useCallback(async (entryId: string) => {
    if (!project || !conversation || creatingConversation) return;
    if (!(await confirm({ title: t("timeline.branchChat"), description: t("timeline.branchConfirm"), confirmLabel: t("timeline.branchAction") }))) return;
    setCreatingConversation(true);
    dispatch({ type: "notice", message: undefined });
    try {
      const created = await branchConversation(project.id, conversation.id, entryId);
      onOpenConversation(created.id);
    } catch (error) {
      dispatch({ type: "notice", message: errorMessage(error) });
    } finally { setCreatingConversation(false); }
  }, [project?.id, conversation?.id, creatingConversation, onOpenConversation, confirm]);

  async function changeReasoning(level: AgentReasoningLevel) {
    if (!project || !conversation || agentBusy || modelChanging) return;
    setModelChanging(true);
    dispatch({ type: "notice", message: undefined });
    try {
      const reasoningLevel = await setConversationReasoning(project.id, conversation.id, level);
      if (!displayedModel) return;
      dispatch({ type: "conversation-settings", settings: { model: displayedModel, reasoningLevel } });
    } catch (error) {
      dispatch({ type: "notice", message: errorMessage(error) });
    } finally {
      setModelChanging(false);
    }
  }

  async function changeNativeReasoning(level: string) {
    if (!project || !conversation || !displayedModel || agentBusy || modelChanging) return;
    setModelChanging(true);
    try {
      const nativeReasoningLevel = await setConversationReasoning(project.id, conversation.id, level);
      dispatch({ type: "conversation-settings", settings: { model: displayedModel, nativeReasoningLevel, ...(state.settings.fastMode ? { fastMode: true } : {}) } });
    } catch (error) { dispatch({ type: "notice", message: errorMessage(error) }); }
    finally { setModelChanging(false); }
  }

  async function changeFastMode(enabled: boolean) {
    if (!project || !conversation || !displayedModel || agentBusy || modelChanging) return;
    setModelChanging(true);
    dispatch({ type: "notice", message: undefined });
    try {
      dispatch({ type: "conversation-settings", settings: await setConversationFastMode(project.id, conversation.id, enabled) });
    } catch (error) { dispatch({ type: "notice", message: errorMessage(error) }); }
    finally { setModelChanging(false); }
  }

  async function rename(conversationId: string, title: string): Promise<void> {
    if (!project) return;
    const renamed = await renameConversation(project.id, conversationId, title);
    setConversations((items) => items.map((item) => item.id === renamed.id ? renamed : item));
  }

  // 存档对话留下列表；打开的列表移动到下一个列表。
  async function archive(conversationId: string): Promise<void> {
    if (!project) return;
    await archiveConversation(project.id, conversationId);
    setConversations((items) => items.filter((item) => item.id !== conversationId));
    // 另一段对话打开了而这个被存档保持开放。
    if (conversationId !== routeConversation.current) return;
    const next = latestConversations.current.find((item) => item.id !== conversationId);
    if (next) onOpenConversation(next.id, true);
    else await newConversation();
  }

  async function unarchive(conversationId: string): Promise<void> {
    if (!project) return;
    const restored = await unarchiveConversation(project.id, conversationId);
    setConversations((items) => [restored, ...items.filter((item) => item.id !== restored.id)].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
  }

  useLeaveGuard(() => saveDesign.current?.(), (cause) => {
    dispatch({ type: "notice", message: errorMessage(cause) });
  });

  const [exporting, setExporting] = useState<"project" | "web">();
  const openProjectFile = window.ohMyGameDesktop?.openProjectFile;
  // 项目菜单中的项目文件，或来自Publishing的网页构建。
  async function exportFile(kind: "project" | "web"): Promise<void> {
    if (!project || exporting) return;
    setExporting(kind);
    // 编辑保存时恢复会让构建失败，而不是构建恢复的文件。
    const version = workspaceVersion(project.id);
    try {
      // 两者均从磁盘读取，所以待编辑部分先保存。
      await saveDesign.current?.();
      await desktopSave.flush();
      const fileName = kind === "web" ? `${project.name} (${t("workspace.webBuildSuffix")}).zip` : `${project.name}.zip`;
      // 项目文件是读作现在的工作区；网页构建必须与刚刚保存的编辑匹配。
      await saveProjectDownload(kind, project.id, fileName, kind === "web" ? version : undefined);
    } catch (cause) {
      dispatch({ type: "notice", message: errorMessage(cause) });
    } finally {
      setExporting(undefined);
    }
  }
  const [removing, setRemoving] = useState(false);
  // 从内部移除，项目先行，后行页，所以一个删除守护进程拒绝，比如智能体工作时，会让其打开。
  async function removeThisProject(): Promise<void> {
    setRemoving(false);
    if (!project) return;
    try {
      await deleteProject(project.id);
    } catch (cause) {
      dispatch({ type: "notice", message: errorMessage(cause) });
      return;
    }
    void reloadProjectLists().catch(() => undefined);
    onNavigate("home");
  }
  async function renameTo(input: string): Promise<void> {
    const name = input.trim();
    if (!project || !name || name === project.name) return;
    try {
      const updated = await renameProject(project.id, name);
      dispatch({ type: "project-updated", project: updated });
      refreshSidebarProject(updated);
    } catch (cause) {
      dispatch({ type: "notice", message: errorMessage(cause) });
    }
  }
  /**
   * 运行一个插件命令，其内容为：聊天、面板、页面、链接或插件代码。解决其代码返回的内容，或它已经显示的失败原因。
   */
  async function runProjectPluginCommand(command: ProjectPluginCommand, target?: PluginCommandTarget): Promise<{ result?: unknown; error?: string }> {
    if (!project) return {};
    const run = command.run;
    if ("prompt" in run) {
      const prompt = commandPrompt(run);
      if (run.insert) requestPrompt(prompt);
      else if (await submitPrompt(prompt, [], [], "normal")) revealPanel("chat");
      else return { error: "The message wasn't sent" };
      return {};
    }
    if ("openPanel" in run) {
      openPluginPanel(command.plugin, run.openPanel, run.state);
      return {};
    }
    if ("openSettings" in run) {
      window.location.hash = pluginHash(command.plugin);
      return {};
    }
    if ("url" in run) {
      // 单曲从 https://. 开始
      const url = URL.canParse(run.url) ? new URL(run.url) : undefined;
      if (url) setPluginLink({ url });
      else {
        toast({ title: command.title, description: t("pluginCommands.badLink"), tone: "danger" });
        return { error: "The command's link isn't a valid web address" };
      }
      return {};
    }
    try {
      await saveBeforeBuild(command);
      const input = "native" in run && run.input ? target?.input : undefined;
      const { result, change } = await runPluginCommand(project.id, command.id, input);
      showPluginChange(command.title, change);
      return { result };
    } catch (cause) {
      const error = errorMessage(cause);
      toast({ title: command.title, description: t("pluginLog.commandFailed", { plugin: command.plugin, error }), tone: "danger",
        action: { label: t("pluginLog.viewLog"), onClick: () => setPluginLog(command.plugin) } });
      return { error };
    }
  }
  /** 在此项目中关闭一个插件，如从一个停止响应的面板中关闭。 */
  function turnPluginOff(plugin: string): void {
    void setProjectPlugin(projectId, plugin, false).then(
      () => setCapabilitiesRevision((value) => value + 1),
      (cause: unknown) => toast({ title: plugin, description: errorMessage(cause), tone: "danger" }),
    );
  }
  /** 构建从磁盘中读取，所以等待编辑的文本首先被保存，如同用于导出网页构建。 */
  async function saveBeforeBuild(command: ProjectPluginCommand | undefined): Promise<void> {
    if (!command || !("native" in command.run) || command.run.build !== "web") return;
    await saveDesign.current?.();
    await desktopSave.flush();
  }
  /** 回答插件页的问题，然后让另一个被问到。 */
  function answerPluginConfirm(yes: boolean): void {
    pluginConfirmOpen.current = false;
    pluginConfirm?.answer(yes);
    setPluginConfirm(undefined);
  }
  /** 表示插件的代码运行，当文件更改时会使用 Undo。 */
  function showPluginChange(title: string, change: { id: string; changed: string[] } | undefined): void {
    if (!project) return;
    const projectId = project.id;
    if (change?.changed.length) setWorkspaceRevision((value) => value + 1);
    toast({
      title: t("pluginCommands.done", { title }),
      ...(change?.changed.length ? {
        description: t("pluginChanges.files", { count: change.changed.length }),
        action: { label: t("pluginChanges.undo"), onClick: () => void undoProjectPluginChange(projectId, change.id).then(
          () => setWorkspaceRevision((value) => value + 1),
          (cause: unknown) => toast({ title: t("pluginChanges.undo"), description: errorMessage(cause), tone: "danger" }),
        ) },
      } : {}),
    });
  }
  /** 插件的菜单项命令一个插槽显示。 */
  function pluginCommandEntries(slot: string): MenuEntry[] {
    const commands = commandsForSlot(plugins.commands, slot, plugins.when);
    return commands.length ? ["separator", ...commands.map((command): MenuEntry => ({ label: command.title, icon: <Plug size="sm" />, onSelect: () => void runProjectPluginCommand(command) }))] : [];
  }
  /** 一旦页面更改后，更新项目文件的视图。 */
  async function changedFiles<T>(change: Promise<T>): Promise<T> {
    const result = await change;
    setWorkspaceRevision((value) => value + 1);
    return result;
  }
  /** 一个插件的页面在其面板中，通过它的帧与应用交谈。 */
  function pluginPanelContent(panel: PluginPanel, shown: boolean) {
    const current = project!;
    // 草稿在制作地点被预览，所以它没有安装的插件控制器。
    const draft = panel.draft === true;
    // 草稿的文件是工作区的游乐场，所以工作区的改变路径不是它自己的；它只听到文件的改变。
    const id = pluginPanelId(panel);
    return <PluginFrame url={panel.url!} title={panel.title} visible={shown} progress={pluginProgress}
      open={panelOpens[id]} onOpenHeard={(heard) => setPanelOpens((opens) => {
        if (opens[id] !== heard) return opens;
        const { [id]: _heard, ...rest } = opens;
        return rest;
      })} filesRevision={workspaceRevision} fileChange={draft ? undefined : pluginFileChange} onToolbarRun={onPluginToolbarRun}
      // 只有一个已安装的插件的工具被调用；一个草稿运行在它制作的地方。
      onTools={draft ? undefined : (host) => { if (host) pageToolHosts.set(id, host); else pageToolHosts.delete(id); }}
      context={{
      plugin: { id: panel.plugin, version: panel.version, panel: panel.id },
      browserQuotaProject: draft ? undefined : current.id,
      ...(panel.accent ? { accent: panel.accent } : {}),
      // 在插件的ID下，它不能选择这个，因为它可以选择一个面板的标题。
      toast: (message, tone) => toast({ title: draft ? t("pluginBuilder.previewPanel", { title: panel.title }) : panel.plugin, description: message, ...(tone ? { tone } : {}) }),
      reportError: (message) => {
        // 项目所携带的插件也保留了项目中的页面错误，其智能体读取时；一个项目为自己制作的插件没有可以显示的插件日志。
        if (panel.copy) {
          void reportProjectPluginError(current.id, panel.plugin, message).catch(() => {});
          if (panel.plugin.startsWith("project/")) return;
        }
        void reportPluginPanelError(panel.plugin, `${panel.title}: ${message}`).catch(() => {});
        // 草稿的错误会转到日志，工作区的智能体读到它们。
        if (draft || pluginErrorsShown.current.has(panel.plugin)) return;
        pluginErrorsShown.current.add(panel.plugin);
        toast({ title: panel.plugin, description: t("pluginLog.panelError", { plugin: panel.plugin }), tone: "danger",
          action: { label: t("pluginLog.viewLog"), onClick: () => setPluginLog(panel.plugin) } });
      },
      // 该类型自己的插件在其项目中无法关闭；重新加载是左侧的。
      ...(panel.capabilities.net?.length ? { fetch: (request: Parameters<typeof pluginNetFetch>[2]) => pluginNetFetch(current.id, panel.plugin, request) } : {}),
      ...(draft || panel.plugin === current.pluginType?.plugin ? {} : { turnOff: () => turnPluginOff(panel.plugin) }),
      confirm: (request) => new Promise<boolean>((resolve, reject) => {
        if (pluginConfirmOpen.current) {
          reject(new Error("Another question is waiting for an answer"));
          return;
        }
        pluginConfirmOpen.current = true;
        setPluginConfirm({ panel: pluginPanelId(panel), plugin: draft ? t("pluginBuilder.previewPanel", { title: panel.title }) : panel.plugin, request, answer: resolve });
      }),
      ...(browserProjectId ? { openBrowser: openInBrowserPanel } : {}),
      // 它自己的插件的面板，仅此项目所显示的。
      panelIds: plugins.panels.filter((item) => item.plugin === panel.plugin && item.draft === panel.draft).map((item) => item.id),
      openPanel: (target, opened) => {
        if (!latestPanels.current.some((item) => item.plugin === panel.plugin && item.id === target && item.draft === panel.draft))
          throw new Error(`${panel.plugin} has no panel named ${target} in this project`);
        openPluginPanel(panel.plugin, target, opened);
      },
      locale: language,
      capabilities: panel.capabilities,
      commands: panel.commands,
      project: () => ({ name: current.name, type: current.pluginType?.id ?? current.type }),
      fillComposer: (text, files) => {
        if (!state.conversation) throw new Error("There is no conversation to fill");
        // 任何事情发生前都查过了所以一个页面的文件不适合让作曲家留下原样。
        const draft = composerDrafts.get({ projectId, conversationId: state.conversation.id });
        const attachments = files.length ? appendAttachments(draft.getSnapshot().attachments, attachmentFiles(files)) : undefined;
        if (attachments) draft.update({ attachments });
        if (text) requestPrompt(text);
        else revealPanel("chat");
      },
      setContext: (value) => setPanelContexts((contexts) => {
        const next = new Map(contexts);
        if (value) next.set(id, value);
        else next.delete(id);
        return next;
      }),
      history: (limit) => getPluginHistory(current.id, panel.plugin, limit),
      usage: () => getPluginUsage(current.id, panel.plugin),
      // 每个文件都添加了这样的内容，一个草稿的预览不会给项目添加内容。
      ...(draft ? {} : { assets: {
        add: async (name: string, contents: Blob, prompt?: string) => {
          const asset = await addPluginAsset(current.id, panel.plugin, name, contents, prompt);
          toast({ title: panel.plugin, description: t("pluginLibrary.added", { name: asset.name }), tone: "success" });
          return asset;
        },
      } }),
      models: {
        list: () => listPluginModels(current.id, panel.plugin),
        complete: (body, signal) => completePluginModel(current.id, panel.plugin, body, signal),
      },
      media: {
        models: (media, kind) => listPluginGenerationModels(current.id, panel.plugin, media, kind),
        generate: (body, signal) => generatePluginMedia(current.id, panel.plugin, body, signal),
      },
      // 守护进程用插件的工具运行，并保持其对话，而草稿没有这种对话。
      ...(draft ? {} : { assistant: {
        run: (body: Record<string, unknown>, onEvent: Parameters<typeof runPluginAssistant>[4], signal: AbortSignal) => runPluginAssistant(current.id, panel.plugin, panel.id, body, onEvent, signal),
        history: () => getPluginAssistantHistory(current.id, panel.plugin, panel.id),
        clear: () => clearPluginAssistant(current.id, panel.plugin, panel.id),
      } }),
      storage: {
        get: (key) => getPluginPageValue(current.id, panel.plugin, key),
        set: (key, value) => setPluginPageValue(current.id, panel.plugin, key, value),
      },
      files: {
        list: (options) => listPluginFiles(current.id, panel.plugin, options, panel.id),
        read: (filePath) => readPluginFile(current.id, panel.plugin, filePath, panel.id),
        // 页面的更改在应用的视图和历史中表现得如何，就像其他的更改一样。
        write: (filePath, contents) => changedFiles(writePluginFile(current.id, panel.plugin, filePath, contents, panel.id)),
        createFolder: (folderPath) => changedFiles(createPluginFolder(current.id, panel.plugin, folderPath, panel.id)),
        move: (from, to) => changedFiles(movePluginFile(current.id, panel.plugin, from, to, panel.id)),
        delete: (filePath) => changedFiles(deletePluginFile(current.id, panel.plugin, filePath, panel.id)),
      },
      runCommand: async (command, input) => {
        const id = `${panel.plugin}:${command}`;
        // 草稿没有安装，所以它的指令会随面板而来，它的代码会运行在工作区中。
        if (draft) return runDraftCommand(panel, command, input);
        const found = plugins.commands.find((item) => item.id === id);
        // 应用中运行的命令在这里运行；页面只得到他们所做的回转。
        const action = pageCommand(panel, found);
        if (input !== undefined && action.kind !== "plugin") throw new Error(`${id} runs in the app and takes no input`);
        if (action.kind === "fill") requestPrompt(action.text);
        else if (action.kind === "app") await runProjectPluginCommand(action.command);
        if (action.kind !== "plugin") return null;
        await saveBeforeBuild(found);
        const { result, change } = await runPluginCommand(current.id, id, input);
        if (change?.changed.length) showPluginChange(found?.title ?? command, change);
        return result;
      },
    }} />;
  }
  /**
   * 一个插件构建器草稿的页面运行草稿的其中一个命令，因为一个安装的插件的页面运行自己的：应用在这里的类型，它在草稿的工作区中的代码，一旦被人允许在那里。
   */
  async function runDraftCommand(panel: PluginPanel, command: string, input: unknown): Promise<unknown> {
    const setupId = draftSetupId(panel.plugin);
    const found = panel.draftCommands?.find((item) => item.id === `${panel.plugin}:${command}`);
    if (!setupId || !found) throw new Error(`${panel.plugin} has no command ${command}`);
    const action = pageCommand(panel, found);
    if (input !== undefined && action.kind !== "plugin") throw new Error(`${command} runs in the app and takes no input`);
    if (action.kind === "fill") requestPrompt(action.text);
    else if (action.kind === "app") {
      if ("openSettings" in found.run) throw new Error("A draft's settings are filled in once it is installed");
      await runProjectPluginCommand(action.command);
    }
    if (action.kind !== "plugin") return null;
    const { result, change } = await runDraftPageCommand(setupId, command, input);
    if (change?.changed.length) showPluginChange(found.title, change);
    return result;
  }
  /** 插件面板在工具栏中的命令；页面会听到每个都是如何走的。 */
  function pluginPanelToolbar(panel: PluginPanel) {
    const commands = commandsForSlot(plugins.commands, "panel.toolbar", plugins.when).filter((command) => command.plugin === panel.plugin);
    const toolbar = <PluginPanelToolbar commands={commands} onRun={async (command) => {
      const outcome = await runProjectPluginCommand(command);
      for (const listener of pluginToolbarRuns) listener({ command: command.id, ...outcome });
    }} />;
    // 项目为自己制作的插件可以成为每个项目的插件。
    if (!panel.plugin.startsWith("project/")) return toolbar;
    return <>
      <PanelTool id="make-shared" menu={[{ label: t("projectPlugins.makeShared"), icon: <Package size="sm" />, onSelect: () => void makeSharedPlugin(panel.plugin) }]}>
        <IconButton size="sm" label={t("projectPlugins.makeShared")} onClick={() => void makeSharedPlugin(panel.plugin)}><Package size="sm" /></IconButton>
      </PanelTool>
      {toolbar}
    </>;
  }
  /** 从项目为自己制作的插件开始插件构建器工作区，并等待智能体请求；但每次点击一次。Name。 */
  async function makeSharedPlugin(plugin: string): Promise<void> {
    if (!project || makingPlugin.current) return;
    makingPlugin.current = true;
    try {
      const { id, prompt } = await makeProjectPluginShared(project.id, plugin);
      openPluginWorkspace(id, prompt);
    } catch (cause) {
      toast({ title: t("projectPlugins.makeShared"), description: errorMessage(cause), tone: "danger" });
    } finally {
      makingPlugin.current = false;
    }
  }
  // Web 项目在项目设置中添加了自己的标签。
  const workspaceSettingsTab = project && coding && project.pluginType?.preview !== "native" && isWebRuntimeProjectType(project.type) ? t("projectSettings.tab.preview") : undefined;
  const projectMenu: MenuEntry[] = [
    { label:"工作流与运行记录", icon:<Play size="sm" />,disabled:!project,onSelect:()=>setWorkflowOpen(true) },
    { label: t("projectShell.settings"), icon: <Settings size="sm" />, disabled: !project, onSelect: () => setSettingsTab("general") },
    { label: t(SKILLS_ENTRY_VISIBLE ? "projectPlugins.menu" : "projectPlugins.pluginsTab"), icon: <Plug size="sm" />, disabled: !project, onSelect: () => setPluginsOpen(true) },
    "separator",
    ...(openProjectFile && project ? [{ label: t("projectCard.openFolder"), icon: <FolderOpen size="sm" />, onSelect: () => {
      void openProjectFile(project.id, ".", "default").catch((cause: unknown) => dispatch({ type: "notice", message: errorMessage(cause) }));
    } }] : []),
    { label: exporting === "project" ? t("projectCard.exporting") : t("projectCard.export"), icon: <Download size="sm" />, disabled: !project || !!exporting, onSelect: () => void exportFile("project") },
    ...pluginCommandEntries("project.menu"),
    "separator",
    { label: t("projectCard.remove"), icon: <Trash2 size="sm" />, danger: true, disabled: !project, onSelect: () => setRemoving(true) },
  ];
  const publishCommands = project ? commandsForSlot(plugins.commands, "project.publish", plugins.when) : [];
  // 游戏工具栏和画布显示自己的槽，深处为工作区。
  const runCommandRef = useRef(runProjectPluginCommand);
  runCommandRef.current = runProjectPluginCommand;
  const pluginSlots = useMemo(() => ({
    commands: project ? plugins.commands : [], when: plugins.when,
    run: (command: ProjectPluginCommand, target?: PluginCommandTarget) => runCommandRef.current(command, target),
    waiting: project ? plugins.waiting : [],
    // 允许这里是项目中个人的选择，和它的插件工作表一样。
    allow: async (id: string) => {
      await setProjectPlugin(projectId, id, true);
      setCapabilitiesRevision((value) => value + 1);
    },
  }), [!!project, plugins.commands, plugins.when, plugins.waiting, projectId]);
  const wechatPublish = features.wechatPublishEntry && project && project.id === projectId && profile.wechat && wechat?.enabled
    ? { id: project.id, busy: agentBusy, tools: !!wechat.tools, initialAppid: wechat.appid, folder: wechat.folder, needsBuild: wechat.needsBuild }
    : undefined;
  const publishButton = project ? publishAction(project, { publishing, agentBusy, plugins: publishCommands.length + (wechatPublish ? 1 : 0) }) : undefined;

  // 代码面板打开文件，如果文件关闭了，就会回来。游戏的工作区会让文件自己向前看。
  const openWorkspaceFile = useCallback((path: string): void => {
    if (codeBeside) revealPanel("code");
    setOpenFileRequest((current) => ({ path, id: (current?.id ?? 0) + 1 }));
  }, [codeBeside]);
  const addToChat = useCallback((text: string) => {
    if (!conversation) return;
    composerDrafts.get({ projectId, conversationId: conversation.id }).update({ reference: { text } });
  }, [projectId, conversation?.id]);

  // 设计文件面板显示下一封信是否引用了它。
  const [referencedDocument, setReferencedDocument] = useState<string>();
  useEffect(() => {
    setReferencedDocument(undefined);
    if (!conversation) return;
    const scope = { projectId, conversationId: conversation.id };
    const read = () => setReferencedDocument(composerDrafts.peek(scope)?.designReference?.references[0]?.path);
    read();
    return composerDrafts.watch(scope, read);
  }, [projectId, conversation?.id]);
  const referenceDocument = useCallback((document: { id: string; title: string } | undefined) => {
    revealPanel("chat");
    if (!conversation) return;
    composerDrafts.get({ projectId, conversationId: conversation.id }).update({ designReference: document ? {
      references: [{ type: "workspace-file", path: canvasDocumentPath(document.id) }],
      context: { kind: "design-document", label: document.title || t("composer.gameDesign"), text: "Reference the saved game design document for this message." },
    } : undefined });
  }, [projectId, conversation?.id]);
  const quoteDocument = useCallback((text: string) => {
    revealPanel("chat");
    addToChat(text);
  }, [addToChat]);

  /** 将"保存为技能"写入下一条信息，如"/技能"命令。 */
  function requestSkill(kind: SkillRequestKind): void {
    revealPanel("chat");
    if (!conversation) return;
    composerDrafts.get({ projectId, conversationId: conversation.id }).update({ skillRequest: kind, focusRequestId: crypto.randomUUID() });
  }
  // 这个项目自己技能作为"保存为技能"的信息找到了他们，直到其对话的智能体完成。
  const skillsBefore = useRef<{ projectId: string; conversationId: string; sizes: Map<string, number> }>(undefined);
  async function watchSavedSkills(id: string, conversationId: string): Promise<void> {
    if (skillsBefore.current?.projectId === id && skillsBefore.current.conversationId === conversationId) return;
    const view = await listProjectSkills(id).catch(() => undefined);
    skillsBefore.current = { projectId: id, conversationId, sizes: new Map((view?.project ?? []).map((skill) => [skill.name, skill.size])) };
  }
  // 一旦智能体完成，一个技能它保存了"$"中的节目，并且可以打开。
  useEffect(() => {
    const before = skillsBefore.current;
    if (agentBusy || !before || before.projectId !== projectId || before.conversationId !== conversation?.id || state.pendingPrompts.length) return;
    skillsBefore.current = undefined;
    setCapabilitiesRevision((value) => value + 1);
    void listProjectSkills(projectId).then((view) => {
      for (const skill of view.project ?? []) {
        const size = before.sizes.get(skill.name);
        if (size === skill.size) continue;
        toast({
          title: t(size === undefined ? "skillRequest.saved" : "skillRequest.updated", { name: skillDisplayName(skill.name) }),
          action: { label: t("skillRequest.view"), onClick: () => { window.location.hash = skillsHash({ scope: "project", name: skill.name, project: projectId }); } },
        });
      }
    }, () => undefined);
  }, [agentBusy, projectId, conversation?.id, state.pendingPrompts.length]);

  function requestPrompt(text: string): void {
    revealPanel("chat");
    // 谈话开前，文字等一。
    if (!state.conversation) {
      waitingPrompt.current = text;
      return;
    }
    composerDrafts.get({ projectId, conversationId: state.conversation.id }).insertPrompt(text);
  }
  /** 智能体的抓获一次跑一次，所以每个都放回它找到的布局。 */
  const captureQueue = useRef<Promise<unknown>>(Promise.resolve());
  /**
   * 显示插件面板，等待其页面（`frame`，选择器） 已加载并绘制，并把它抓取为智能体。
   * 为智能体显示它不是人物对布局的选择，所以它会被放回后面，除非有别的东西同时改变布局，像人物可能拥有的那样。
   * 图像，或为什么没有，在 `deadline` (划时代毫秒)之前。
   */
  const capturePanel = (target: Pick<PluginPanel, "plugin" | "id">, frame: string, deadline: number, signal?: AbortSignal): Promise<{ image: PanelCapture } | { error: string }> => {
    const run = async (): Promise<{ image: PanelCapture } | { error: string }> => {
      if (signal?.aborted) return { error: "Cancelled" };
      const id = pluginPanelId(target);
      const before = latestLayout.current.current;
      revealPanel(id);
      const shown = latestLayout.current.current;
      try {
        // 面板的页面一旦放置，就会加载；一旦显示，就会被捕获。
        const loaded = await waitFor(() => signal?.aborted ? null : pluginNodes.get(id)?.body.querySelector<HTMLIFrameElement>(frame) ?? undefined, deadline);
        if (signal?.aborted) return { error: "Cancelled" };
        if (!loaded) return { error: "The panel didn't finish loading in time." };
        await nextPaint();
        await new Promise((resolve) => setTimeout(resolve, PANEL_CAPTURE_SETTLE_MS));
        if (signal?.aborted) return { error: "Cancelled" };
        const image = await captureElement(pluginNodes.get(id)!.body, PANEL_CAPTURE_MAX_WIDTH);
        if (!image) return { error: "The panel has no size to capture. Ask the person to show it." };
        return { image: {
          panel: target.id, mediaType: image.blob.type === "image/png" ? "image/png" : "image/webp", data: await blobBase64(image.blob),
          width: image.width, height: image.height, theme: currentTheme().appearance,
        } };
      } catch (cause) {
        return { error: `The panel couldn't be captured: ${errorMessage(cause)}` };
      } finally {
        if (before && shown !== before && latestLayout.current.current === shown) {
          latestLayout.current = { ...latestLayout.current, current: before };
          setSaved(before);
          saveLayout(projectId, before);
        }
      }
    };
    const result = captureQueue.current.then(run);
    captureQueue.current = result.catch(() => {});
    return result;
  };
  /**
   * 一旦预览显示已检查守护进程草稿，将为工作区智能体绘制插件构建器草稿的面板。
   * 只有窗口可以捕捉答案，所以浏览器在应用旁构建的打开从不先回答；一个过去的请求，作为一个重播的请求，被单独放。
   * 最新图解是，它可以看到面板和布局。
   */
  const draftCapture = useRef<((request: RuntimeEventData["plugin.draft.capture"]) => Promise<void>) | undefined>(undefined);
  const panelCapture = useRef<((request: RuntimeEventData["plugin.panel.capture"]) => Promise<void>) | undefined>(undefined);
  const pageToolCall = useRef<((request: RuntimeEventData["plugin.page.tool"]) => Promise<void>) | undefined>(undefined);
  const latestPanels = useRef(plugins.panels);
  latestPanels.current = plugins.panels;
  draftCapture.current = async ({ setupId, request, panel, revision, expires }) => {
    if (!window.ohMyGameDesktop?.capturePage || Date.now() > expires) return;
    const answer = (value: Parameters<typeof answerDraftCapture>[2]) => answerDraftCapture(setupId, request, value).catch(() => {});
    // 在守护魔停止等待之前就答了，所以一个缓慢的捕捉说明了为什么而不是什么。
    const deadline = expires - PANEL_CAPTURE_ANSWER_MARGIN_MS;
    const listed = () => latestPanels.current.find((item) => item.draft && (!panel || item.id === panel) && item.url?.includes(`revision=${revision}`));
    if (!listed()) setCapabilitiesRevision((value) => value + 1);
    const target = await waitFor(listed, deadline);
    if (!target) return void await answer({ error: "The workspace's preview hasn't loaded this draft yet. Try again in a moment." });
    await answer(await capturePanel(target, `iframe[data-ready][src*="revision=${revision}"]`, deadline));
  };
  /**
   * 为智能体的 `panel_screenshot` 抓取项目的插件面板。一个无法抓取，或者一旦再次读取面板后不显示面板的窗口会说原因；一个可以先声称请求，所以只有一个窗口显示它。
   */
  panelCapture.current = async ({ request, plugin, panel, expires }) => {
    if (Date.now() > expires || !state.project) return;
    const projectId = state.project.id;
    const answer = (value: Parameters<typeof answerPluginPanelCapture>[2]) => answerPluginPanelCapture(projectId, request, value);
    if (!window.ohMyGameDesktop?.capturePage)
      return void await answer({ declined: "Panels can only be captured in the desktop app; this window is a browser." }).catch(() => {});
    // 守护进程可能知道这个窗口还没有读过一个面板，因为刚刚安装的插件添加了一个。
    const listed = () => latestPanels.current.find((item) => item.plugin === plugin && item.id === panel);
    if (!listed()) setCapabilitiesRevision((value) => value + 1);
    const target = await waitFor(listed, Math.min(expires - PANEL_CAPTURE_ANSWER_MARGIN_MS, Date.now() + PANEL_CAPTURE_LIST_MS));
    if (!target)
      return void await answer({ declined: `${plugin}'s panel ${panel} isn't available in this project's window: the plugin may be off here, or the panel hidden by its \`when\`.` }).catch(() => {});
    if (!await answer({ started: true }).catch(() => false)) return;
    const controller = new AbortController();
    panelCaptures.set(request, controller);
    try {
      const result = await capturePanel(target, "iframe[data-ready]", Date.now() + PANEL_SCREENSHOT_CAPTURE_MS - PANEL_CAPTURE_ANSWER_MARGIN_MS, controller.signal);
      if (controller.signal.aborted) return;
      // 无法发送的图像仍然是答案，所以智能体听到的原因而不是等待。
      await answer(result).catch((cause: unknown) => answer({ error: `The capture couldn't be sent: ${errorMessage(cause)}` }).catch(() => {}));
    } finally {
      panelCaptures.delete(request);
    }
  };
  /**
   * 一个插件的面板页面答案：显示面板，一旦连接就手动其页面，并回复守护进程。项目的另一窗口可能先接听；然后这个窗口就放走了。
   */
  pageToolCall.current = async ({ request, plugin, version, panel, tool, input, expires }) => {
    if (Date.now() > expires || !state.project) return;
    const projectId = state.project.id;
    const answer = (value: Parameters<typeof answerPluginPageTool>[2]) => answerPluginPageTool(projectId, request, value);
    const id = pluginPanelId({ plugin, id: panel });
    const listed = latestPanels.current.find((item) => pluginPanelId(item) === id && !item.draft);
    // 项目的另一窗口可能仍然使用；一旦每个窗口都说出原因，电话就失效。
    if (!listed) return void await answer({ declined: `${plugin}'s panel ${panel} isn't available in this project: the plugin may be off here, or the panel hidden by its \`when\`.` }).catch(() => {});
    if (listed.version !== version) return void await answer({ declined: `${plugin} is now ${listed.version} in this project; the call was for ${version}. Try again.` }).catch(() => {});
    // 在页面听到之前声称，所以只有一个窗口运行，页面的更改是从一开始的调用。
    if (!await answer({ started: true }).catch(() => false)) return;
    const controller = new AbortController();
    pageToolCalls.set(request, controller);
    let outcome: { result: unknown } | { error: string };
    try {
      revealPanel(id);
      const host = await waitFor(() => pageToolHosts.get(id), Date.now() + PAGE_TOOL_LOAD_MS);
      if (!host) throw new Error(`${plugin}'s panel ${panel} didn't load in time.`);
      const result = await host.call(tool, input, {
        onAccepted: () => {},
        onProgress: (message) => void answer({ progress: message }).catch(() => {}),
      }, controller.signal);
      const json = JSON.stringify(result ?? null);
      if (json === undefined) throw new Error(`${plugin}'s ${tool} returned something that isn't JSON`);
      outcome = json.length > PAGE_TOOL_RESULT_MAX_CHARS
        ? { error: `${plugin}'s ${tool} returned ${json.length.toLocaleString("en")} characters of JSON; a page tool's result is at most ${PAGE_TOOL_RESULT_MAX_CHARS.toLocaleString("en")}.` }
        : { result: JSON.parse(json) as unknown };
    } catch (cause) {
      outcome = { error: cause instanceof TypeError ? `${plugin}'s ${tool} returned something that isn't JSON` : errorMessage(cause) };
    } finally {
      pageToolCalls.delete(request);
    }
    // 召师弃之，故无所待答。
    if (controller.signal.aborted) return;
    try {
      await answer(outcome);
    } catch (cause) {
      // 说不要浪费时间，比如说，守护进程拒绝了一个答案。
      await answer({ error: `${plugin}'s ${tool} answered, but its answer couldn't be delivered: ${errorMessage(cause)}` }).catch(() => {});
    }
  };
  const waitingPrompt = useRef<string | undefined>(undefined);
  const makingPlugin = useRef(false);
  useEffect(() => {
    const text = waitingPrompt.current;
    if (!text || !state.conversation) return;
    waitingPrompt.current = undefined;
    composerDrafts.get({ projectId, conversationId: state.conversation.id }).insertPrompt(text);
  }, [state.conversation?.id]);

  // 命令菜单显示此项目的面板并应用其布局。
  useCommands(() => offered.length ? [
    ...listed.map((id): Command => {
      const { title, icon: Icon } = panelInfo(id);
      return { id: `panel-${id}`, group: t("commandMenu.panels"), label: t("commandMenu.showPanel", { panel: title }), keywords: id, icon: <Icon size={16} />, run: () => revealPanel(id) };
    }),
    ...presetsFor(offered).map((preset): Command => ({
      id: `layout-${preset}`, group: t("commandMenu.panels"), label: t("commandMenu.layout", { preset: t(`panels.preset.${preset}`) }), keywords: `layout ${preset}`, icon: <LayoutGrid size="md" />,
      run: () => changeLayout(presetLayout(preset, offered, homes, onRequest)),
    })),
    // 插件的布局，打开它们需要的面板。
    ...commandsForSlot(plugins.commands, "project.layout", plugins.when).map((command): Command => ({
      id: `plugin-layout-${command.id}`, group: t("commandMenu.panels"), label: command.title, keywords: `layout ${command.plugin}`, icon: <LayoutGrid size="md" />,
      run: () => void runProjectPluginCommand(command),
    })),
  ] : []);
  // 等待答案和作曲者的卡片：在聊天板上，或在板子关闭时在中间的浮吧中。
  const chatInput = createPortal(<>
    {approval ? (
      <ApprovalCard
        request={approval}
        agentName={approvalAgent}
        waiting={approvals.length - 1 + (state.nativeActivity?.approvals.length ?? 0)}
        onDecide={respondToApproval}
      />
    ) : nativeApproval ? (
      <ApprovalCard
        request={nativeApproval}
        agentName={nativeApproval.title}
        waiting={(state.nativeActivity?.approvals.length ?? 1) - 1}
        onDecide={(decision) => respondToApproval(decision, nativeApproval.requestId)}
      />
    ) : null}

    {questionnaire ? (
      <QuestionnaireCard
        request={questionnaire}
        onInteract={async () => {
          if (!project || !conversation) return false;
          try { await holdQuestionnaire(project.id, conversation.id, questionnaire.requestId); return true; }
          catch (error) { dispatch({ type: "notice", message: errorMessage(error) }); return false; }
        }}
        onSubmit={(answers) => respondToQuestionnaire(answers)}
        onSkip={() => respondToQuestionnaire([], true)}
      />
    ) : null}

    {unfinishedRestore ? <UnfinishedRestoreBanner
      projectId={projectId}
      disabled={agentBusy || state.connection !== "open"}
      workspaceRevision={workspaceRevision}
      onClose={() => setUnfinishedRestore(false)}
    /> : null}
    {!questionnaire || questionnaire.blocking === false ? <Composer
      key={conversation?.id}
      projectId={project?.id}
      conversationId={conversation?.id}
      supportsDesign={project?.type !== "asset-canvas" && !workspace}
      placeholder={workspace?.placeholder}
      above={chatShown && awayFromLatest ? <button type="button" className="chat-jump" onClick={() => {
        followTimeline.current = true;
        timeline.current?.scrollTo({ top: timeline.current.scrollHeight, behavior: scrollMotion() });
      }}><ArrowDown size="sm" />{t("projectShell.jumpToLatest")}</button> : undefined}
      conversationReady={Boolean(conversation) && state.connection === "open"}
      running={currentConversationBusy}
      stopping={state.agent.status === "cancelling" || sendingInitialPrompt}
      pendingPrompts={state.pendingPrompts}
      scheduledMessages={state.scheduledMessages}
      nativeTasks={state.nativeActivity?.tasks}
      onCancelNativeTask={cancelNativeTaskOf}
      plan={activePlan}
      notice={state.connection === "reconnecting" ? t("projectShell.reconnecting") : state.notice}
      status={initialPromptReturned}
      limitResumeArmed={limitResume?.state === "armed"}
      onSkipLimitResume={() => { if (project && conversation) changeLimitResume(skipLimitResume(project.id, conversation.id)); }}
      models={modelCatalog.models}
      modelStatus={modelCatalog.status}
      model={effectiveModel}
      reasoningLevel={state.settings.reasoningLevel}
      nativeReasoningLevel={state.settings.nativeReasoningLevel}
      fastMode={state.settings.fastMode}
      accountProfileId={accountRuntime ? selectedProfileId : undefined}
      modelChanging={modelChanging}
      promptHistory={[
        ...items.flatMap((item) => item.type === "userMessage" && item.text.trim()
          ? [{ prompt: item.text, mentions: item.mentions ?? [] }]
          : []),
        ...state.pendingPrompts.flatMap((item) => item.prompt.trim()
          ? [{ prompt: item.prompt, mentions: item.mentions }]
          : []),
      ]}
      capabilities={capabilities}
      initialDraft={conversation?.id === conversationId ? initialDraft : undefined}
      onInitialDraftHandled={onInitialDraftHandled}
      onSubmit={submitPrompt}
      contexts={chatContexts}
      onRemoveContext={(key) => {
        if (key === designChipKey) setDismissedDesign(key);
        else if (shownPanelContexts.some((item) => item.key === key)) setDismissedPanelContexts((current) => new Set(current).add(key));
        else if (previewPicks.some((item) => item.key === key)) setPreviewPicks((current) => current.filter((item) => item.key !== key));
      }}
      onCompact={compactCurrentConversation}
      onContextUsage={currentContextUsage}
      onModelChange={(model, rememberedLevel, rememberedFastMode) => void changeModel(model, rememberedLevel, rememberedFastMode)}
      onReasoningChange={(level) => void changeReasoning(level)}
      onNativeReasoningChange={(level) => void changeNativeReasoning(level)}
      onFastModeChange={(enabled) => void changeFastMode(enabled)}
      onStop={() => void stopAgent()}
      onRemovePending={removeFollowUp}
      onSteerPending={steerFollowUp}
      onEditPending={editFollowUp}
      onScheduleMessage={(prompt, at) => conversationAction((projectId, conversationId) => scheduleMessage(projectId, conversationId, { prompt, at }))}
      onRemoveScheduled={(id) => conversationAction((projectId, conversationId) => removeScheduledMessage(projectId, conversationId, id))}
      // 一个插件工作区会制作插件；一个技能是在项目或技能页面中制作的。
      canSaveSkill={SKILLS_ENTRY_VISIBLE && !workspace}
      canPublish={Boolean(project && isWebRuntimeProjectType(project.type) && !publishing && !agentBusy)}
      onPublish={project ? () => setPublishDialog({ projectId: project.id, status: "open" }) : undefined}
      pluginCommands={{ slash: slashCommands(plugins.commands, plugins.when), add: commandsForSlot(plugins.commands, "composer.add", plugins.when) }}
      onPluginCommand={(command) => void runProjectPluginCommand(command)}
    /> : null}
  </>, chatInputNode);
  const codingVisible = new Set(visible.flatMap((id): CodingView[] => id === "game" ? ["preview"] : id === "design" || id === "canvas" || id === "code" || id === "assets" ? [id] : []));

  // 每一个钩子之后，一个无法加载的项目就会产生相同的钩子。
  if (state.phase === "fatal") {
    return <FatalState message={state.notice ?? t("projectShell.runtimeUnreachable")} onHome={onHome} homeLabel={homeLabel} />;
  }
  const railConversations: RailConversations = {
    items: conversations,
    current: conversation?.id,
    onOpen: (id) => onOpenConversation(id),
    onNew: () => void newConversation(),
  };

  return (
    <PluginSlotsContext.Provider value={pluginSlots}>
    {chatInput}
    {pluginLink ? <Dialog open title={t("pluginCommands.openLinkTitle")} onClose={() => setPluginLink(undefined)} footer={<>
      <Button variant="ghost" onClick={() => setPluginLink(undefined)}>{t("common.cancel")}</Button>
      <Button variant="primary" onClick={() => { openExternalLink(pluginLink.url.href); setPluginLink(undefined); }}>{t("pluginCommands.openLink")}</Button>
    </>}>
      {pluginLink.message ? <p>{pluginLink.message}</p> : null}
      <p>{t("pluginCommands.openLinkHint", { host: pluginLink.url.host })}</p>
    </Dialog> : null}
    {pluginConfirm ? <Dialog open size="sm" title={pluginConfirm.request.title} onClose={() => answerPluginConfirm(false)} footer={<>
      <Button variant="ghost" onClick={() => answerPluginConfirm(false)}>{t("common.cancel")}</Button>
      <Button variant="primary" onClick={() => answerPluginConfirm(true)}>{pluginConfirm.request.confirmLabel ?? t("pluginCommands.confirm")}</Button>
    </>}>
      {pluginConfirm.request.message ? <p className="plugin-confirm-message">{pluginConfirm.request.message}</p> : null}
      <p className="plugin-confirm-source">{t("pluginCommands.askedBy", { plugin: pluginConfirm.plugin })}</p>
    </Dialog> : null}
    {pluginLog ? <PluginLogDialog plugin={pluginLog} displayName={pluginLog} onClose={() => setPluginLog(undefined)}
      onChanged={() => setCapabilitiesRevision((value) => value + 1)} /> : null}
    {project && settingsTab ? <ProjectSettings project={project} initialTab={settingsTab} workspaceTab={workspaceSettingsTab} workspaceRef={setSettingsNode} busy={settingsBusy}
      onRename={(name) => void renameTo(name)} onClose={closeSettings} /> : null}
    {project && workflowOpen && <WorkflowPanel key={project.id} id={project.id} close={()=>{setWorkflowOpen(false);refreshTargets(n=>n+1)}} />}
    <ProjectRemovalDialog project={removing ? project : undefined} onClose={() => setRemoving(false)} onConfirm={() => void removeThisProject()} />
    {project ? <ProjectPluginsSheet projectId={project.id} open={pluginsOpen} busy={agentBusy} onClose={() => setPluginsOpen(false)} onChanged={() => setCapabilitiesRevision((value) => value + 1)}
      onMakeSkill={() => { setPluginsOpen(false); requestSkill("conversation"); }}
      onUndone={() => setWorkspaceRevision((value) => value + 1)} onOpenPlugins={() => onNavigate("plugins")} /> : null}
    <ProjectFrame
      rail={workspace ? workspace.rail(railConversations) : <ProjectRail projectId={projectId} project={project} menu={projectMenu} onNavigate={onNavigate} onLeave={leave} conversations={railConversations} />}
      top={workspace ? <span className="project-top-slot" ref={setWorkspaceTop} /> : <ProjectTop name={project?.name ?? ""} menu={projectMenu}>
        {project ? <PluginPanelToolbar commands={commandsForSlot(plugins.commands, "project.toolbar", plugins.when)} onRun={runProjectPluginCommand} /> : null}
        {/* 播放从每个视图中保留位置。Web 预览会用 Play 在自己的窗口中填充槽；只能显示外部预览。 */}
        {project && project.id===projectId && profile.tools.length>0 && <Button size="sm" onClick={()=>setWorkflowOpen(true)}>{t("bench.tools")}</Button>}
        {profile.unreal && project?.unreal ? <UnrealLauncher key={project.id} id={project.id} version={project.unreal.version} /> : project && offered.includes("game") && !gameAddable ? previewSupported ? <span className="project-top-play" ref={setPlaySlot} />
          : <IconButton size="sm" label={t("workspace.play")} onClick={() => revealPanel("game")}><Play size="sm" /></IconButton> : null}
        {project && publishButton ? <ProjectPublishMenu key={project.id} wechat={wechatPublish} items={[
          ...(publishButton.builtIn ? [
            { label: t("workspace.publishToCommunity"), icon: <UsersGroupRounded size="sm" />, disabled: exporting === "web", onSelect: () => setPublishDialog({ projectId: project.id, status: "open" }) },
            "separator",
            { label: exporting === "web" ? t("workspace.exportingWebBuild") : t("workspace.exportWebBuild"), icon: <Upload size="sm" />, disabled: !!exporting, onSelect: () => void exportFile("web") },
          ] satisfies MenuEntry[] : []),
          // 插件的发布方式；构建游戏的方式等待导出。
          ...(publishButton.builtIn && publishCommands.length ? ["separator" as const] : []),
          ...publishCommands.map((command): MenuEntry => ({
            label: command.title,
            icon: <Plug size="sm" />,
            disabled: "native" in command.run && command.run.build === "web" && !!exporting,
            // 插件代码显示为发布直到结束；其余只打开或填充某物。
            onSelect: () => void ("native" in command.run || "tool" in command.run
              ? (setPublishing(true), runProjectPluginCommand(command).finally(() => setPublishing(false)))
              : runProjectPluginCommand(command)),
          })),
        ]} trigger={(props) => (
          <Button {...props} size="sm" variant="primary" icon={publishing || exporting === "web" ? <Spinner size="sm" /> : <Share2 size="sm" />}
            disabled={publishButton.disabled} title={publishButton.label}>{t("workspace.publish")}</Button>
        )} /> : null}
      </ProjectTop>}>
    {layout || !project ? <PanelLayout chatOnly={chatOnly} onCollapse={() => setToolsOpen(false)} floating={!!project && listed.includes("canvas")}
      modelSettings={project && listed.includes("canvas") ? <ProjectMediaModelSettings key={project.id} project={project}
        onSaved={updated => dispatch({type:"project-updated", project:updated})} /> : null}
      layout={layout ?? loadingLayout()} onChange={changeLayoutOrAddGame} onReset={project ? () => changeLayout(presetLayout("default", offered, homes, onRequest)) : undefined}
      panels={(project ? listed : ["chat" as const]).map((id) => {
        const { title, icon: Icon, source } = panelInfo(id);
        // 草稿的面板名称没有插件，但其页面是一个插件页，但都是相同的。
        const target = pluginPanels.has(id) ? pluginNodes.get(id) : nodes[id as WorkspacePanel];
        // 聊天卡片的首尾是它所显示的对话。
        const heading = id === "chat" && conversation?.title ? conversationTitle(conversation.title) : undefined;
        return { id, title, ...(heading ? { heading } : {}), icon: <Icon size={14} />, home: homeOf(id, homes), ...(source ? { source } : {}),
          content: target ? <PanelMount nodes={target} /> : null };
      })}
      overlay={project && !chatShown ? <FloatingChat
        key={conversation?.id}
        turnCount={state.turns.length}
        thread={(since) => (
          <ErrorBoundary label={t("errorBoundary.label.conversation")} resetKey={conversation?.id}>
            <AgentTimeline
              turns={state.turns.slice(since)}
              projectId={projectId}
              workspacePath={project.workspacePath}
              onOpenWorkspaceFile={openWorkspaceFile}
              onOpenInBrowser={browserProjectId ? openInBrowserPanel : undefined}
              waitingForInput={Boolean((questionnaire && questionnaire.blocking !== false) || approval)}
              changeControls={turnChanges}
              workspaceRevision={workspaceRevision}
              plugins={capabilities.plugins}
              limitResume={limitResume}
              onLimitResumeChange={onLimitResumeChange}
            />
          </ErrorBoundary>
        )}
        running={currentConversationBusy}
        attention={Boolean(approval || nativeApproval || questionnaire)}
        onExpand={() => revealPanel("chat")}
        input={chatInputNode}
      /> : undefined}
      empty={project ? <Empty title={t("panels.empty")} action={<Button onClick={() => changeLayout(presetLayout("default", offered, homes, onRequest))}>{t("panels.reset")}</Button>} />
        // 在项目加载时，其加载状态仅在需要时间时才会显示。
        : <Loading />} /> : null}
    {createPortal(<div className="chat-header-actions">
            {accountRuntime && accountProfiles.length > 1 ? <AgentAccountMenu
              runtime={accountRuntime} profiles={accountProfiles} value={selectedProfileId}
              disabled={agentBusy || modelChanging || state.connection !== "open"} onChange={(profileId) => void changeAccountProfile(profileId)}
              // 检查再次清除守护进程缓存；通常的重新加载后读取新鲜的账户和模型。
              onRefresh={async () => { await listAccountProfiles(accountRuntime, true); window.dispatchEvent(new Event(MODELS_CHANGED_EVENT)); }}
            /> : null}
            <ConversationMenu
              conversations={conversations}
              currentConversationId={conversation?.id}
              activeConversationId={activeTurn?.conversationId}
              disabled={!conversation}
              onRename={rename}
              onSelect={onOpenConversation}
              onArchive={archive}
              archive={project ? {
                list: () => listArchivedConversations(project.id),
                restore: unarchive,
                remove: (conversationId) => deleteArchivedConversation(project.id, conversationId),
              } : undefined}
              onShowInstructions={() => setInstructionsOpen(true)}
            />
            <IconButton size="sm"
              disabled={!project || creatingConversation}
              onClick={() => void newConversation()}
              label={t("projectShell.newConversation")}
            >
              {creatingConversation ? <Spinner size="sm" /> : <MessageSquarePlus size="sm" />}
            </IconButton>
    </div>, nodes.chat.toolbar)}
    {confirmDialog}
    {instructionsOpen && projectId && conversation ? <ConversationInstructionsDialog projectId={projectId} conversationId={conversation.id} onClose={() => setInstructionsOpen(false)} /> : null}
    {createPortal(<section className="agent-pane" aria-label={t("workspace.agent")}>
      <div className="agent-body" ref={timeline} onScroll={(event) => {
        const element = event.currentTarget;
        const below = element.scrollHeight - element.scrollTop - element.clientHeight;
        followTimeline.current = below < 80;
        setAwayFromLatest(below > 400);
        viewResult();
      }}>
          <div className="timeline" aria-live="polite">
            {state.phase === "loading" ? <TimelineSkeleton /> : null}
            {project && state.phase !== "loading" && state.turns.length === 0 && state.pendingPrompts.length === 0 ? <ChatStart type={project.type} description={workspace?.placeholder} /> : null}
            <Activity mode={chatShown ? "visible" : "hidden"}>
              <ErrorBoundary label={t("errorBoundary.label.conversation")} resetKey={conversation?.id}>
              <AgentTimeline
                turns={state.turns}
                projectId={projectId}
                workspacePath={project?.workspacePath}
                onOpenWorkspaceFile={project ? openWorkspaceFile : undefined}
                onOpenInBrowser={browserProjectId ? openInBrowserPanel : undefined}
                revisionDisabled={agentBusy || restoring || unfinishedRestore || state.pendingPrompts.length > 0 || state.connection !== "open"}
                waitingForInput={Boolean((questionnaire && questionnaire.blocking !== false) || approval)}
                onRevise={revisePrompt}
                changeControls={turnChanges}
                workspaceRevision={workspaceRevision}
                onAddToChat={addToChat}
                onBranch={branchChat}
                branchDisabled={creatingConversation || state.connection !== "open"}
                plugins={capabilities.plugins}
                limitResume={limitResume}
                onLimitResumeChange={onLimitResumeChange}
              />
              </ErrorBoundary>
            </Activity>
          </div>

      </div>
    </section>, nodes.chat.body)}
      <ErrorBoundary key={`${projectId}:${workspaceEpoch}`} label={t("errorBoundary.label.workspace")} resetKey={project?.id} onHome={onHome} homeLabel={homeLabel}>
      {!project ? null : coding ? (
        <CodingWorkspace
          project={project}
          publishing={publishing}
          workspaceRevision={workspaceRevision}
          gameTuning={gameTuning}
          previewPaused={previewPaused}
          openFileRequest={openFileRequest}
          onPublish={publish}
          publishDialog={publishDialogStatus}
          onClosePublish={() => setPublishDialog(undefined)}
          onRestart={restartPreview}
          onStop={async () => {
            try { await stopPreview(project.id); } catch (cause) { dispatch({ type: "notice", message: errorMessage(cause) }); }
          }}
          onAskAgent={requestPrompt}
          onDesignSaveReady={registerDesignSave}
          onDesignContextChange={setDesignContext}
          onSaveStyleSkill={SKILLS_ENTRY_VISIBLE ? () => requestSkill("style") : undefined}
          onProjectUpdated={(updated) => dispatch({ type: "project-updated", project: updated })}
          onGameRenamed={(renamed) => dispatch({ type: "game-renamed", projectId: project.id, renamed })}
          referencedDocument={referencedDocument}
          onReferenceDocument={referenceDocument}
          onQuoteDocument={quoteDocument}
          pickingClient={pickingClient}
          onPickingChange={setPickingClient}
          previewDevices={plugins.previewDevices}
          settingsSlot={settingsSlot}
          onOpenSettings={() => setSettingsTab("workspace")}
          previewFilters={plugins.previewFilters}
          inputMaps={plugins.inputMaps}
          panels={{
            nodes: { preview: nodes.game, design: nodes.design, canvas: nodes.canvas, code: nodes.code, assets: nodes.assets },
            visible: codingVisible,
            onShow: (view) => revealPanel(view === "preview" ? "game" : view),
            play: playSlot,
          }}
        />
      ) : canvasOnly ? createPortal(<ErrorBoundary label={panelTitle("canvas")} resetKey={project.id}><Suspense fallback={<Loading />}><CanvasWorkspace
        project={project}
        onProjectUpdated={(updated) => dispatch({ type: "project-updated", project: updated })}
        onSaveReady={registerDesignSave}
        onContextChange={setDesignContext}
        onSaveStyleSkill={SKILLS_ENTRY_VISIBLE ? () => requestSkill("style") : undefined}
        headerActionsTarget={nodes.canvas.toolbar}
      /></Suspense></ErrorBoundary>, nodes.canvas.body) : null}
      {project && browserOpenedIn === project.id && window.ohMyGameDesktop?.browser ? createPortal(<ErrorBoundary label={panelTitle("browser")} resetKey={project.id}>
        <BrowserPanel key={project.id} bridge={window.ohMyGameDesktop.browser} projectId={project.id} visible={visible.includes("browser")} pluginsRevision={capabilitiesRevision} openRequests={browserOpenRequests.filter((request) => request.projectId === project.id)} onOpened={(opened) => setBrowserOpenRequests((requests) => requests.filter((request) => request !== opened))} />
      </ErrorBoundary>, nodes.browser.body) : null}
      {project && workspace && workspaceTop ? workspace.render({
        busy: agentBusy, revision: workspaceRevision, ask: requestPrompt, openFile: openWorkspaceFile, top: workspaceTop, panel: nodes.plugin,
      }) : null}
      {project && codeBeside && visible.includes("code") ? createPortal(<main className="canvas-code-view" aria-label={panelTitle("code")}>
        <ErrorBoundary label={panelTitle("code")} resetKey={project.id}>
          <WorkspaceCodeView projectId={project.id} revision={workspaceRevision + canvasCodeRevision + panelFilesRevision} openFileRequest={openFileRequest} onFilesChanged={panelFilesChanged} />
        </ErrorBoundary>
      </main>, nodes.code.body) : null}
      {project && canvasOnly ? createPortal(<ErrorBoundary label={panelTitle("assets")} resetKey={project.id}>
        <AssetsPanel key={project.id} projectId={project.id} shown={visible.includes("assets")} revision={workspaceRevision + panelFilesRevision} onShowInCode={openWorkspaceFile} onFilesChanged={panelFilesChanged} />
      </ErrorBoundary>, nodes.assets.body) : null}
      </ErrorBoundary>
      {/* 在工作区的边界外，一个恢复重挂：一个页面跟随文件本身，重新加载会阻止其助手的运行。 */}
      {project ? [...pluginNodes].flatMap(([id, target]) => {
        const panel = pluginPanels.get(id);
        return panel ? [createPortal(<ErrorBoundary label={panel.title} resetKey={project.id}>{pluginPanelContent(panel, visible.includes(id))}</ErrorBoundary>, target.body, id), createPortal(<PanelTools from={target.toolbar}>{pluginPanelToolbar(panel)}</PanelTools>, target.toolbar, `${id}:toolbar`)] : [];
      }) : null}
    </ProjectFrame>
    </PluginSlotsContext.Provider>
  );
}

function TimelineSkeleton() {
  return (
    <div className="timeline-skeleton" aria-label={t("projectShell.loading")}>
      <span />
      <span />
      <span />
    </div>
  );
}

/**
 * 提议收回一个被切断的恢复或撤销。收回它也会恢复文件，所以它首先列出它对他们做了什么并询问。
 */
function UnfinishedRestoreBanner({ projectId, disabled, workspaceRevision, onClose }: {
  projectId: string;
  disabled: boolean;
  workspaceRevision: number;
  /** 任何条件都无法提供，否则用户就搁置报价。 */
  onClose: () => void;
}) {
  const [changes, setChanges] = useState<CheckpointChangeItem[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // 列表中保存着读取时所保存的文件，所以用户一旦更改就会再次被问到。
  useEffect(() => { setChanges(undefined); }, [workspaceRevision]);

  async function attempt(request: () => Promise<void>): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await request();
    } catch (cause) {
      // 任何事情都不再未完成：后来的恢复或取消都到此结束。
      if (cause instanceof ApiError && cause.status === 404) return onClose();
      setChanges(undefined);
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="unfinished-restore" role="status">
      <p>{t("checkpoints.unfinished.interrupted")}</p>
      {error ? <p className="unfinished-restore-error" role="alert">{error}</p> : null}
      {changes?.length === 0 ? <>
        <p>{t("checkpoints.unfinished.alreadyBack")}</p>
        <div className="unfinished-restore-actions">
          <Button size="sm" variant="primary" disabled={busy || disabled} onClick={() => void attempt(async () => { await restoreUnfinished(projectId); onClose(); })}>{t("checkpoints.unfinished.ok")}</Button>
        </div>
      </> : changes ? <>
        <p>{t("checkpoints.unfinished.willPutBack", { count: changes.length })}</p>
        <ul className="unfinished-restore-files">
          {changes.slice(0, NAMED_UNFINISHED_FILES).map((change) => <li key={change.path}><span>{t(`checkpoints.unfinished.kind.${change.kind}`)}</span>{change.path}</li>)}
          {changes.length > NAMED_UNFINISHED_FILES ? <li>{t("checkpoints.andMore", { count: changes.length - NAMED_UNFINISHED_FILES })}</li> : null}
        </ul>
        <div className="unfinished-restore-actions">
          <Button size="sm" variant="primary" disabled={busy || disabled} onClick={() => void attempt(async () => { await restoreUnfinished(projectId); onClose(); })}>{t("checkpoints.unfinished.putBack", { count: changes.length })}</Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={onClose}>{t("checkpoints.unfinished.notNow")}</Button>
        </div>
      </> : <div className="unfinished-restore-actions"><Button size="sm" variant="primary" disabled={busy || disabled} onClick={() => void attempt(async () => setChanges(await getUnfinishedChanges(projectId)))}>{t("checkpoints.unfinished.putFilesBack")}</Button></div>}
    </div>
  );
}

function FatalState({ message, onHome, homeLabel }: { message: string; onHome: () => void; homeLabel: string }) {
  return (
    <main className="fatal-state">
      <Empty fill tone="error" icon={<TriangleAlert size="md" />} title={t("projectShell.unavailable")} description={message} action={<>
        <Button variant="primary" icon={<ArrowLeft size="sm" />} onClick={onHome}>{homeLabel}</Button>
        <Button icon={<RefreshCw size="sm" />} onClick={() => window.location.reload()}>{t("common.reload")}</Button>
      </>} />
    </main>
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function openExternalLink(url: string): void {
  const external = window.ohMyGameDesktop?.openExternal;
  if (external) void external(url).catch(() => undefined);
  else window.open(url, "_blank", "noopener,noreferrer");
}

/** 复元或撤销是否部分失败，无法收回它已经改变的东西。 */
function leftUnfinished(error: unknown): boolean {
  return error instanceof ApiError && (error.code === "CHECKPOINT_INCOMPLETE" || error.code === "workspace_recovery");
}

/** 将两批更改的文件作为一集，仅带一个事件。 */
export function mergeFileChanges(
  earlier: { paths: string[]; truncated?: boolean } | undefined,
  later: { paths: string[]; truncated?: boolean },
): { paths: string[]; truncated?: boolean } {
  if (!earlier) return { ...later };
  const all = [...new Set([...earlier.paths, ...later.paths])].sort();
  const truncated = earlier.truncated || later.truncated || all.length > HOOK_FILES_MAX;
  return { paths: all.slice(0, HOOK_FILES_MAX), ...(truncated ? { truncated: true } : {}) };
}

/** 一个没有内容的谈话问了该做什么，并有一条线对于项目的类型会发生。 */
function ChatStart({ type, description }: { type: string; description?: string }) {
  const key = isAppProjectType(type) ? type : "other";
  return <div className="chat-start"><Empty fill title={t("projectShell.start.title")} description={description ?? t(`projectShell.start.${key}`)} /></div>;
}
