import {gameInstructions} from "./modules/project/workbench.js";
import { WorkflowEngine } from "./modules/workflow/engine.js";
import { registerWorkflowRoutes } from "./modules/workflow/routes.js";
import { BusinessStore } from "./database/business-store.js";
import { registerUnreal } from "./modules/engines/unreal/unreal.routes.js";
import { registerWeChat } from "./modules/platforms/wechat/wechat.routes.js";
import { isBrowserUrl } from "@/shared/contracts/browser.js";
import { QuestionnaireSettingsStore } from "./services/questionnaire-settings.js";
import { FileHistorySettingsStore } from "./modules/history/file-history-settings.js";
import { migratedAudioSelection, type MediaMigrationState } from "./modules/media/media-model-migration.js";
import { SettingsWrites } from "./storage/settings-writes.js";
import { PluginSessions } from "./modules/plugin/plugin-sessions.js";
import type { BrowserDriver } from "@/shared/contracts/browser-use.js";
import { CodexImageProvider } from "./agent-runtimes/codex-image-provider.js";
import { CheckpointStore } from "./modules/history/checkpoints.js";
import { GameTuning } from "./modules/project/game-tuning.js";
import { ProjectWriteError, ProjectWrites } from "./modules/project/project-writes.js";
import { registerCheckpointRoutes } from "./modules/history/checkpoint-routes.js";
import { readWorkspaceNotice, readWorkspaceVersion } from "./modules/project/workspace-notice.js";
import { createCanvasWatches } from "./modules/canvas/canvas-watch.js";
import { withCanvasLock } from "./modules/canvas/canvas-workspace.js";
import { previewPageUrl } from "@/shared/preview/preview-page.js";
import { PluginSetupManager, registerPluginSetupRoutes } from "./modules/plugin/plugin-setup.js";
import { readPluginIconAsset, readPluginScreenshot, registerPluginIconRoutes } from "./modules/plugin/plugin-icons.js";
import { PluginMediaProviders } from "./modules/plugin/plugin-media-providers.js";
import { PluginModelProviders } from "./modules/plugin/plugin-model-providers.js";
import { pluginAgentDefinitions, pluginAgentIconFile } from "./modules/plugin/plugin-agents.js";
import { setPluginAgentDefinitions } from "./agent-runtimes/definitions.js";
import type { EffectiveMcpConfig, McpGuard } from "./modules/plugin/plugin-mcp-host.js";
import { sniffImageType } from "./modules/media/image-format.js";
import { registerModelThumbnailRoutes } from "./modules/model/model-thumbnail-routes.js";
import { randomUUID } from "node:crypto";
import { lstat, realpath, rm } from "node:fs/promises";
import { OnboardingStore } from "./services/onboarding.js";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual, toUSVString } from "node:util";
import { ModelRuntime, SettingsManager } from "@earendil-works/pi-coding-agent";
import Fastify, { LogController, type FastifyReply, type FastifyRequest } from "fastify";
import { daemonLoggerOptions, logFailedRequests } from "./middleware/request-log.js";
import { ActivityLog } from "./services/activity-log.js";
import { AgentNoticeLog } from "./modules/agent/agent-notices.js";
import { diagnosticSection, registerDiagnosticsRoutes } from "./diagnostics.js";
import { registerUsageRoutes, UsageIndex } from "./services/usage-stats.js";
import { AGENT_REASONING_LEVELS, PROJECT_TYPE_IDS, TOOL_IDS, type AgentModel, type AgentModelRef, type AgentReasoningLevel, type ConversationAgentSettings, type ConversationCapabilities, type CreateConversationRequest, type ProjectState, type PromptImage, type RunImageToolRequest, type RunVideoToolRequest, type SetConversationModelRequest } from "@/shared/contracts/contracts.js";
import { preferredAgentModel } from "@/shared/agent/agent-models.js";
import { appWidePluginSuits, pluginAppliesTo, projectEngaged } from "@/shared/project/project-runtime.js";
import { RuntimeEventBus } from "@/shared/contracts/events.js";
import { ScheduledMessages } from "./modules/chat/scheduled-messages.js";
import { clampReasoningLevel, parseReasoningLevel, supportedReasoningLevels } from "@/shared/agent/reasoning.js";
import { registerAuth } from "./middleware/auth.js";
import { AgentManager, createPiSession, loadOhMyGameSkills, loadPiSkills, type RuntimeModel, type SessionFactory } from "./modules/agent/agent.js";
import { referencedSnapshots } from "./modules/history/checkpoint-extension.js";
import { AgentMediaModels } from "./modules/agent/agent-media-models.js";
import { MediaRequests, preferredModel } from "./modules/media/media-requests.js";
import { createAgentTools, offersGameUse, projectPiToolNames } from "./modules/agent/agent-tools.js";
import { AgentRuntimeService } from "./agent-runtimes/service.js";
import { LimitContinuations } from "./modules/agent/limit-continuation.js";
import { LIMIT_RESUME_PROMPT } from "@/shared/agent/limit-resume.js";
import { skillFolders } from "./agent-runtimes/skills.js";
import { loadProjectSkills } from "./agent-runtimes/project-skills.js";
import { SkillMarket } from "./modules/skills/skill-market.js";
import { appendSystemPromptForProject } from "./modules/agent/agent-prompts.js";
import { AgentInstructionsStore } from "./modules/agent/agent-instructions.js";
import { BrowserSettingsStore, ProjectBrowserStore } from "./modules/preview/browser-store.js";
import { type AgentInstructionsView } from "@/shared/agent/agent-instructions.js";
import { LocalMultiplayerRuntime } from "./modules/multiplayer/local-multiplayer.js";
import { moveLocalGameServices, moveWorkspaceMultiplayer, readWorkspaceMultiplayer } from "./modules/multiplayer/multiplayer-workspace.js";
import { ACCOUNT_RUNTIME_IDS, isAccountRuntimeId, isAgentRuntimeId, isBuiltInAgentRuntimeId, nativeEffort, type AccountProfileIds, type AgentRuntimeId } from "@/shared/agent/agent-runtimes.js";
import { ConversationManager, sessionDirectory, type StoredConversation } from "./modules/chat/conversations.js";
import { ConversationImageStore } from "./modules/chat/conversation-images.js";
import { OwnedPlaytestDriver } from "./modules/preview/owned-playtest.js";
import { createGameUseTool } from "./modules/preview/playtest-tools.js";
import { ExternalMcpService } from "./modules/mcp/external-mcp.js";
import { generateProjectName } from "./modules/model/text-generation.js";
import { TextModels } from "./modules/model/text-models.js";
import { ProjectNaming, type ProjectNameGenerator } from "./modules/project/project-naming.js";
import { registerCanvasRoutes } from "./modules/canvas/canvas-routes.js";
import { canvasPluginRunner } from "./modules/canvas/canvas-plugin-runner.js";
import { registerAgentRuntimeRoutes } from "./modules/agent/agent-runtime-routes.js";
import { registerMediaRoutes } from "./modules/media/media-routes.js";
import { LibrarySources } from "./modules/media/library-sources.js";
import { AssetSearch } from "./modules/media/asset-search.js";
import { LIBRARY_UPLOAD_MAX_BYTES } from "@/shared/media/media-files.js";
import { registerProviderSettingsRoutes } from "./modules/model/provider-settings-routes.js";
import { projectToolMedia } from "./modules/canvas/canvas-assets.js";
import { ArtifactBuilder, PublishError, type GameArchive } from "./publish/archive.js";
import { gameServiceUrlFor } from "./publish/game-service.js";
import { isGameAccountConfig, type GameAccountConfig } from "@ohmygame/game-sdk/account-protocol";
import { isCloudConfig } from "@ohmygame/game-sdk/cloud-protocol";
import { RemotePublisher } from "./clients/publish-client.js";
import { registerCommunityRoutes } from "./publish/community-routes.js";
import { LocalPublisher } from "./publish/local.js";
import { PreviewManager } from "./modules/preview/preview.js";
import { ProjectManager, resolveStartupDirectory } from "./modules/project/project.service.js";
import { ExampleError, ExampleStore } from "./modules/project/examples.js";
import { ModelCatalogRefresh } from "./modules/model/model-catalog-refresh.js";
import { ModelAuthManager } from "./modules/model/model-auth.js";
import { ModelEndpointSettingsStore } from "./modules/model/model-endpoint-settings.js";
import { OpenAIImageSettingsStore } from "./providers/openai/openai-image-settings.js";
import { openAIImageConnection, registerOpenAIImageRoutes } from "./providers/openai/openai-image-routes.js";
import { NetworkSettingsService } from "./services/network-settings.js";
import { migrateAzureProviderId } from "./providers/azure-provider-migration.js";
import { ProviderModelSettingsStore } from "./modules/model/provider-model-settings.js";
import { customModelCatalog } from "./modules/model/custom-model-capabilities.js";
import { CUSTOM_IMAGE_MODEL_APIS, isMediaGenerationOff } from "@/shared/contracts/contracts.js";
import { Model3DGenerationError, type Model3DGenerator } from "./modules/model3d/model3d.js";
import { CloudModelsClient } from "./clients/cloud-models.js";
import { MeshyProvider } from "./providers/meshy-provider.js";
import { MediaProviderKeyStore } from "./modules/media/media-provider-settings.js";
import { TripoProvider } from "./providers/tripo-provider.js";
import { Hyper3DProvider } from "./providers/hyper3d-provider.js";
import { NativeModel3DRecovery } from "./modules/model3d/model3d-native-recovery.js";
import type { CommittedModel3DMigration } from "./modules/model3d/model3d-settings-transaction.js";
import { checkModel3DMigrationPackage } from "./modules/model3d/model3d-migration-package.js";
import { providerPlugin, reviewedVendorPlugin } from "./modules/plugin/vendor-plugins.js";
import type { ImageGenerator } from "./providers/openai/openai-image.js";
import { ProviderImages } from "./modules/model/provider-images.js";
import { ProviderModels3D } from "./modules/model/provider-models3d.js";
import { modelUsageList } from "@/shared/media/custom-models.js";
import { ToolRunner, ToolRunError } from "./services/tools.js";
import type { VideoGenerator } from "./modules/media/video-generation.js";
import { ProviderVideos } from "./modules/model/provider-videos.js";
import { ProviderAudio, type AudioGenerator } from "./modules/media/audio-generation.js";
import { DoubaoVoiceSettingsStore } from "./providers/doubao/doubao-voice-settings.js";
import { ElevenLabsSettingsStore } from "./providers/elevenlabs/elevenlabs-settings.js";
import { DoubaoSpeechProvider } from "./providers/doubao/doubao-speech-provider.js";
import { ElevenLabsAudioProvider, ELEVENLABS_PROVIDER_NAME } from "./providers/elevenlabs/elevenlabs-audio-provider.js";
import { AUDIO_KINDS, DOUBAO_SPEECH_PROVIDER_ID, DOUBAO_SPEECH_PROVIDER_NAME, type AudioGenerationRequest } from "@/shared/media/audio.js";
import { SEEDANCE_PROVIDER_IDS, SEEDANCE_PROVIDERS } from "./providers/volcengine/seedance-models.js";
import { SeedanceSettingsStore } from "./providers/volcengine/seedance-settings.js";
import { MINIMAX_PROVIDER_IDS, MINIMAX_PROVIDERS } from "./providers/minimax/minimax-models.js";
import { MinimaxSettingsStore } from "./providers/minimax/minimax-settings.js";
import { PreinstalledPluginManager } from "./modules/plugin/preinstalled-plugins.js";
import { keepRetiredPluginOff, PreinstalledSkillManager } from "./modules/skills/preinstalled-skills.js";
import { pluginSkillFolders } from "./modules/plugin/plugin-runtime.js";
import { BUNDLED_PLUGINS_OFF, PluginCommandInputError, PluginServices, PluginToolSchemaError, type ProjectPanel } from "./modules/plugin/plugin-services.js";
import { PluginHooks } from "./modules/plugin/plugin-hooks.js";
import { PluginToolApprovals } from "./modules/plugin/plugin-tool-approvals.js";
import { pluginToolApprovalRequest } from "./modules/agent/tool-hooks.js";
import { HOOK_CHANGES_MAX } from "@/shared/plugins/plugin-hooks.js";
import { ProjectFileWatches } from "./modules/project/project-file-watch.js";
import { localizePluginString, type PluginIndexEntry, type PluginLocale } from "./modules/plugin/plugin-index.js";
import { panelStateIssue } from "@/shared/plugins/plugin-panel-state.js";
import { isPluginId, networkCovers, pluginApiIssue } from "@/shared/plugins/plugin-manifest.js";
import { PageToolError, PluginPageTools } from "./modules/plugin/plugin-page-tools.js";
import { PanelScreenshots } from "./modules/preview/panel-screenshots.js";
import { deletePluginFile, writePluginFile } from "./modules/plugin/plugin-files.js";
import { ownedFolders, PluginPendingWrites } from "./modules/plugin/plugin-pending-writes.js";
import { PluginChangeError, PluginWrites } from "./modules/plugin/plugin-writes.js";
import { PluginConfigurationError } from "./modules/plugin/plugin-values.js";
import { PluginReleaseError, type PluginReleaseKeys } from "./modules/plugin/plugin-releases.js";
import { PluginMarket, type PluginMarketOptions } from "./modules/plugin/plugin-market.js";
import { PluginMarketSettingsStore } from "./modules/plugin/plugin-market-settings.js";
import { PluginMediaModelChoices } from "./modules/plugin/plugin-media-models.js";
import { PluginDevelopment } from "./modules/plugin/plugin-development.js";
import { GitHubAccount } from "./modules/plugin/plugin-github.js";
import { PluginSourceError, PluginSources, type PluginSourceNetwork } from "./modules/plugin/plugin-sources.js";
import { capabilityGrants, missingGrants, projectFolderKey, readProjectFile, type ProjectKind } from "./modules/project/project-plugins.js";
import { startPluginUiServer, type PluginUiServer } from "./modules/plugin/plugin-ui-server.js";
import { PluginPageStorage } from "./modules/plugin/plugin-page-storage.js";
import { type PluginDraftRun } from "@/shared/plugins/plugin-setup.js";
import { ExtensionHostError } from "./extension-hosts.js";
import { buildWebPreview, projectGameHooks, projectGameUse, projectKindAt } from "./modules/project/project-types.js";
import { PluginGameRuntime } from "./modules/plugin/plugin-game-runtime.js";
import { PluginGameBridge } from "./modules/plugin/plugin-game-bridge.js";
import { ConnectionService } from "./services/connections.js";
import { PluginConfigurationStore } from "./modules/plugin/plugin-configuration.js";
import { PluginMcpHost } from "./modules/plugin/plugin-mcp-host.js";
import { registerConnectionRoutes } from "./services/connection-routes.js";
import { SkillLibrary } from "./modules/skills/skill-library.js";
import { registerSkillRoutes } from "./modules/skills/skill-routes.js";
import type { PluginMention } from "@/shared/contracts/contracts.js";
import { PLUGIN_ARCHIVE_MAX_BYTES, type PluginSourceUpdate } from "@/shared/plugins/plugins.js";
import { manifestAdds, pluginRoles } from "@/shared/plugins/plugin-roles.js";
import { CORE_PROJECT_TYPES, projectTypePlugin } from "@/shared/project/project-file.js";
import { MAX_PROJECT_COVER_BYTES } from "./modules/project/project-covers.js";
import { PROJECT_ARCHIVE_CONTENT_TYPE, PROJECT_ARCHIVE_MAX_BYTES } from "@/shared/project/project-archive.js";
import { AgentAttachmentStore, MAX_AGENT_ATTACHMENT_BYTES } from "./modules/agent/agent-attachments.js";
import { WEB_GAME_USE_CAPABILITIES, type GameRuntimeAdapter, type GameUseOpenTarget } from "@/shared/preview/playtest.js";
import { EXTERNAL_MCP_PATH, type ExternalAgentSettings, type ExternalMcpLauncher } from "@/shared/contracts/external-mcp.js";
import { WebSearchSettingsStore } from "./services/web-search-settings.js";
import { WebSearchService } from "./services/web-search.js";
import { type PluginFileParams } from "./modules/plugin/plugin-file.types.js";
import { BUILT_IN_INSTRUCTION_TYPES } from "./modules/settings/settings.schema.js";

/** 插件的页面为项目的媒体每分钟添加多少个文件。 */
const PLUGIN_LIBRARY_ADDS_PER_MINUTE = 20;

export interface AppOptions {
  cloudApiUrl?: string;
  cloudFetch?: typeof fetch;
  dataDirectory?: string;
  /** 验证已承诺的 MiniMax 设置迁移，由启动所有者提供。 */
  minimaxSettingsMigrated?: boolean;
  /** 验证已承诺的种子设置迁移，由启动所有者提供。 */
  seedanceSettingsMigrated?: boolean;
  /** 启动已验证已承诺的 ElevenLabs 设置交易。 */
  elevenlabsSettingsMigrated?: boolean;
  /** 启动已验证已承诺的 Doubao 设置交易。 */
  doubaoSettingsMigrated?: boolean;
  /** 承诺目录共享的3D所有权，保存引用和任务恢复。 */
  model3DMigrations?: readonly CommittedModel3DMigration[];
  piAgentDirectory?: string;
  logger?: boolean;
  /** 桌面应用在日志中写入诊断导出的内容。 */
  logDirectory?: string;
  accessToken?: string;
  allowedOrigins?: string[];
  /** 可能设置插件页面的页面，作为 CSP 源；未设置时允许的源头。 */
  pluginFrameAncestors?: string[];
  publishApiUrl?: string;
  publishFetch?: typeof fetch;
  /** 只有在产品认证未配置时，才被开发切入点启用。 */
  localDebug?: boolean;
  createSession?: SessionFactory;
  generateProjectName?: ProjectNameGenerator;
  imageGenerator?: ImageGenerator;
  imageFetch?: typeof fetch;
  model3DGenerator?: Model3DGenerator;
  model3DFetch?: typeof fetch;
  /** 多久的梅希，特里波和Hyper3D 等待在看着一代人之间，在测试中。 */
  model3DPollIntervalMs?: number;
  videoGenerator?: VideoGenerator;
  videoFetch?: typeof fetch;
  audioGenerator?: AudioGenerator;
  audioFetch?: typeof fetch;
  modelDiscoveryFetch?: typeof fetch;
  createModelRuntime?: () => Promise<ModelRuntime>;
  bundledPluginsDirectory?: string;
  /** 插件页的 `@ohmygame/plugin-ui` 包加载他们的样式和桥段。 */
  pluginUiDirectory?: string;
  /** 插件页面端口，桌面应用选择该端口，使其可以保持其帧。 */
  pluginUiPort?: number;
  /** 签名可以安装的钥匙，出版商每个签名都使用。 */
  pluginReleaseKeys?: PluginReleaseKeys;
  /** 市场编号 `index.json`；没有一条浏览器只列出安装的。 */
  pluginIndexUrl?: string;
  /** 技能市场是 `index.json`，没有关闭。 */
  skillIndexUrl?: string;
  /** 替换市场发行键，用于测试。 */
  pluginMarketKeys?: PluginMarketOptions["keys"];
  /** 替换网络，用于在测试中从市场和 GitHub 中添加插件。 */
  pluginSourceNetwork?: PluginSourceNetwork;
  /** 开发中的插件等待编辑后多久，在测试中解决。 */
  pluginDevelopmentSettleMs?: number;
  preinstalledPluginsDirectory?: string;
  /** 安全模式：每个插件都关闭了，它自己的选择保留在应用正常启动时。 */
  pluginSafeMode?: boolean;
  /** 与应用捆绑在一起的目录和封面；省略表示没有实例。 */
  examplesDirectory?: string;
  /** 开发检查中已经准备的完整示例目录。 */
  preparedExamplesDirectory?: string;
  playtestDriver?: GameRuntimeAdapter;
  browserDriver?: BrowserDriver;
  webSearchFetch?: typeof fetch;
  networkSettings?: NetworkSettingsService;
  /** Claude 代码和 Codex 如何启动 `ohmygame-mcp` 发射装置；桌面应用提供。 */
  externalMcpLauncher?: ExternalMcpLauncher;
  /** 技能人手抄给客户；默认为寄存器的。 */
  externalAgentSkillDirectory?: string;
}

/** 当守护进程运行时，不使用桌面应用，列出外部智能体的 game_use。 */
const UNAVAILABLE_GAME_RUNTIME: GameRuntimeAdapter = {
  available: false,
  capabilities: { ...WEB_GAME_USE_CAPABILITIES, projectTypes: [] },
  request: async () => { throw new Error("Game use is not available in this environment"); },
  close: () => {},
};

/** 为什么一个在网络故事之前的故事还没有播放、构建或发表。 */
const CHECKPOINT_PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** 插件页在检查再使用后很快打开，所以每次访问时都没有询问 npm 和 GitHub。 */
const PLUGIN_UPDATE_CHECK_REUSE_MS = 5 * 60 * 1000;

/** 失败的草稿运行，执行不可撤销的更改，更改被保留为失败。 */
class DraftRunFailure extends Error {
  constructor(readonly run: PluginDraftRun) { super(run.error ?? "The draft's code failed"); }
}

export type AppServices = ReturnType<typeof createAppServices>;

export function createAppServices(options: AppOptions) {
  const model3DMigrations = structuredClone(options.model3DMigrations ?? []);
  const retiredNative3D = model3DMigrations.map(({ references }) => references.source);
  const mediaMigrations: MediaMigrationState = {
    elevenlabs: options.elevenlabsSettingsMigrated === true,
    doubao: options.doubaoSettingsMigrated === true,
    minimax: options.minimaxSettingsMigrated === true,
    seedance: options.seedanceSettingsMigrated === true,
    model3D: model3DMigrations.map(({ references }) => references),
  };
  const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const dataDirectory = options.dataDirectory ?? path.join(repositoryRoot, ".data");
  const piAgentDirectory = options.piAgentDirectory ?? process.env.PI_CODING_AGENT_DIR ?? path.join(dataDirectory, "pi-agent");
  const conversationImages = new ConversationImageStore(path.join(dataDirectory, "cache", "conversation-images"));
  const events = new RuntimeEventBus(1_000, (event) => conversationImages.event(event));
  const activityStreams = new Set<(snapshot: string) => void>();
  let activityPending = false;
  const notifyProjectActivity = () => {
    if (activityPending || !activityStreams.size) return;
    activityPending = true;
    setImmediate(() => {
      activityPending = false;
      if (!activityStreams.size) return;
      const snapshot = JSON.stringify(projectActivity());
      for (const send of activityStreams) send(snapshot);
    });
  };
  const business = new BusinessStore((err) => app.log.warn({ err }, "Business database sync failed"));
  const workflow = new WorkflowEngine(event=>business.workflowEvent(event));
  const projects = new ProjectManager(dataDirectory, notifyProjectActivity, mediaMigrations, (id, state) => business.projectChanged(id, state));
  const notices = new AgentNoticeLog((projectId) => projects.get(projectId)?.name ?? null);
  events.subscribeAll((event) => notices.event(event));
  const attachments = new AgentAttachmentStore();
  const conversations = new ConversationManager(conversationImages, (runtime, id) => agentRuntimes.settings.resolveProfileId(runtime, id));
  const agentPlaytests = new Map<string, OwnedPlaytestDriver>();
  const publishing = new Set<string>();
  // 正在输出其网页建设的项目；一个建筑和一个出版单位共享建筑产出。
  const building = new Set<string>();
  const artifacts = new ArtifactBuilder({
    dataDirectory,
    account: publishedGameAccount(process.env.OHMYGAME_ACCOUNT_ISSUER ?? options.publishApiUrl ?? process.env.CLOUD_API_URL ?? process.env.PUBLISH_API_URL),
    gameServiceUrl: publishedGameService(gameServiceUrlFor(process.env, options.publishApiUrl ?? process.env.CLOUD_API_URL ?? process.env.PUBLISH_API_URL)),
  });
  const localMultiplayer = new LocalMultiplayerRuntime();
  /**
   * 本地服务及其注册以 OhMyGame 结束，因此一个早期设置的游戏在游戏播放或发布前会得到它的部署。最佳努力：游戏本身的连接和发布检查报告剩下的内容。
   */
  /** 游戏本身的多人规则，在其启动目录中的 server/rules.ts。 */
  const gameRulesFile = async (project: ProjectState) => {
    const [{ findGameRules }, { absolutePath }] = await Promise.all([
      import("@ohmygame/server"),
      resolveStartupDirectory(project.workspacePath, project.startupDirectory ?? "."),
    ]);
    return findGameRules(absolutePath);
  };
  const restoreLocalMultiplayer = async (project: ProjectState) => {
    if (project.type !== "web-game" && project.type !== "general") return;
    try {
      const config = await readWorkspaceMultiplayer(project);
      const restored = config && await localMultiplayer.restore(project.id, config, await gameRulesFile(project));
      if (config && restored && restored.serverUrl !== config.serverUrl) await moveWorkspaceMultiplayer(project, config, restored);
    } catch {}
    // 本地登录，保存和领导板都跟随本地服务到其当前地址。
    try {
      await moveLocalGameServices(project, () => localMultiplayer.gameServices(project.id));
    } catch {}
  };
  const examples = new ExampleStore(options.examplesDirectory, dataDirectory, options.preparedExamplesDirectory);
  const localPublisher = options.localDebug ? new LocalPublisher() : undefined;
  const cloudModels = new CloudModelsClient(options.cloudApiUrl ?? options.publishApiUrl ?? process.env.CLOUD_API_URL ?? process.env.PUBLISH_API_URL ?? "http://127.0.0.1:43130", options.cloudFetch);
  const publisher = localPublisher ?? new RemotePublisher({
    apiUrl: options.publishApiUrl ?? process.env.CLOUD_API_URL ?? process.env.PUBLISH_API_URL ?? "http://127.0.0.1:43130",
    fetch: options.publishFetch,
  });
  // 喜欢自2026-12年起需要一个账户，因此这里所保存的匿名访客没有使用。2027-06年，一旦保存该账户的释放更新，就移除此清理。
  void rm(path.join(dataDirectory, "community-visitor.json"), { force: true }).catch(() => undefined);
  // 插件服务如下；仅待应用启动后才会运行。
  const gameTuning = new GameTuning({
    push: (project, values) => previews.setTuning(project, values),
    publish: (project, state) => events.publish(project.id, "preview.tuning", state),
  });
  const previews = new PreviewManager(events, {
    tuning: gameTuning,
    webBuild: (project, signal, log) => buildWebPreview({ folder: project.workspacePath, services: pluginServices, signal, onProgress: log }),
  });
  const checkpoints = new CheckpointStore((workspace, commit) => business.snapshotSaved(workspace, commit));
  const projectWrites = new ProjectWrites();
  const webSearchSettings = new WebSearchSettingsStore(dataDirectory);
  const browserSettings = new BrowserSettingsStore(dataDirectory);
  const projectBrowsers = new ProjectBrowserStore();
  const questionnaireSettings = new QuestionnaireSettingsStore(dataDirectory);
  const fileHistorySettings = new FileHistorySettingsStore(dataDirectory);
  const agentInstructions = new AgentInstructionsStore(dataDirectory);
  const onboarding = new OnboardingStore(dataDirectory);
  const networkSettings = options.networkSettings ?? new NetworkSettingsService(dataDirectory);
  const meshySettings = new MediaProviderKeyStore(dataDirectory, "meshy", "Meshy");
  const tripoSettings = new MediaProviderKeyStore(dataDirectory, "tripo", "Tripo");
  const hyper3dSettings = new MediaProviderKeyStore(dataDirectory, "hyper3d", "Hyper3D");
  const native3DProviders = [["meshy", "Meshy", meshySettings], ["tripo", "Tripo", tripoSettings], ["hyper3d", "Hyper3D", hyper3dSettings]] as const;
  const settingsWrites = new SettingsWrites();
  const seedanceSettings = new SeedanceSettingsStore(dataDirectory, settingsWrites);
  const minimaxSettings = new MinimaxSettingsStore(dataDirectory, settingsWrites);
  const doubaoVoiceSettings = new DoubaoVoiceSettingsStore(dataDirectory);
  const elevenLabsSettings = new ElevenLabsSettingsStore(dataDirectory);
  const providerModelSettings = new ProviderModelSettingsStore(dataDirectory, piAgentDirectory, settingsWrites);
  // 编码智能体只有在无法控制自己管子时，才能通过回回回回路到达 OhMyGame 的工具。
  const agentRuntimes = new AgentRuntimeService(dataDirectory, () => {
    const address = app.server.address();
    return address && typeof address === "object" ? `http://127.0.0.1:${address.port}` : undefined;
  });
  /** 模型的提供者是否在：提供者中的 Pi 提供者，或者编码智能体打开了那里。 */
  const modelProviderEnabled = (provider: string) => isAgentRuntimeId(provider) ? agentRuntimes.has(provider) && agentRuntimes.settings.get(provider).enabled : providerEnabled(provider);
  const webSearch = new WebSearchService(webSearchSettings, options.webSearchFetch);
  const openAIEndpoint = new ModelEndpointSettingsStore(
    dataDirectory,
    "openai-endpoint.json",
    "https://api.openai.com/v1",
    "OpenAI",
  );
  // 自定义 Base URL 仅用于 OpenAI API 密钥。 ChatGPT 的签名签名符必须直接到 OpenAI，绝不通过代理，因此在证书存储时，取消该覆盖。
  let openAIEndpointRegistered = false;
  const syncOpenAIEndpoint = async (runtime: ModelRuntime) => {
    const baseUrl = openAIEndpoint.override();
    const signedIn = baseUrl
      ? (await runtime.listCredentials()).some((credential) => credential.providerId === "openai" && credential.type === "oauth")
      : false;
    if (baseUrl && !signedIn) {
      runtime.registerProvider("openai", { baseUrl });
      openAIEndpointRegistered = true;
    } else if (openAIEndpointRegistered) {
      runtime.unregisterProvider("openai");
      openAIEndpointRegistered = false;
    }
  };
  const catalogRefresh = new ModelCatalogRefresh((id) => providerEnabled(id) && !providerModelSettings.isCustom(id));
  let modelRuntimePromise: Promise<ModelRuntime> | undefined;
  const getModelRuntime = () => modelRuntimePromise ??= (async () => {
    const runtime = await (options.createModelRuntime ?? (() => ModelRuntime.create({
      authPath: path.join(piAgentDirectory, "auth.json"),
      modelsPath: path.join(piAgentDirectory, "models.json"),
    })))();
    await syncOpenAIEndpoint(runtime);
    catalogRefresh.schedule(runtime);
    return runtime;
  })();
  const resolveModels = (runtime: ModelRuntime, models: RuntimeModel[]) => {
    if (!models.some((model) => model.reasoning && providerModelSettings.isCustom(model.provider))) return models;
    const catalog = customModelCatalog(runtime.getModels());
    return models.map((model) => providerModelSettings.resolveModel(model, catalog));
  };
  const resolveModel = (runtime: ModelRuntime, model: RuntimeModel | undefined) => model ? resolveModels(runtime, [model])[0] : undefined;
  const availableModel = async (provider: string, id: string) => {
    if (!providerEnabled(provider)) return undefined;
    const runtime = await getModelRuntime();
    return resolveModel(runtime, (await runtime.getAvailable(provider)).find((model) => model.id === id));
  };
  // 哪些画布文本，项目名称，游戏创意和插件会用： Pi 的模型和可以运行封存的编码智能体来回答。
  const textModels = new TextModels({
    runtime: getModelRuntime,
    piModels: async (runtime) => resolveModels(runtime, (await runtime.getAvailable()).filter((model) => providerEnabled(model.provider)))
      .filter((model) => providerModelSettings.isVisible(model)),
    piDefault: () => configuredDefaultModel(dataDirectory, piAgentDirectory),
    // 项目设置的任意一个字段都会使默认成为自己的；另一个可能来自应用的。
    projectDefault: (workspacePath) => {
      const own = SettingsManager.create(workspacePath, piAgentDirectory).getProjectSettings();
      return own.defaultProvider || own.defaultModel ? configuredDefaultModel(workspacePath, piAgentDirectory) : undefined;
    },
    agents: {
      models: () => agentRuntimes.models(),
      model: (ref) => agentRuntimes.model(ref.provider as AgentRuntimeId, ref.id),
      run: (request) => agentRuntimes.run(request),
      defaultModel: () => agentRuntimes.settings.defaultModel(),
    },
  });
  const publishConversationRenamed = (conversation: StoredConversation["summary"]) => {
    events.publish(
      conversation.projectId,
      "conversation.renamed",
      { conversation },
      { conversationId: conversation.id },
    );
  };
  const publishProjectRenamed = (project: ProjectState) => {
    events.publish(project.id, "project.renamed", { project: { ...project } });
  };
  const projectNaming = new ProjectNaming(projects, options.generateProjectName ?? (async (prompt, model, signal) => {
    // 对话的模型当它可以回答它之外，否则默认。
    const selected = (model && await textModels.choose(model)) || await textModels.choose(undefined);
    if (!selected || signal.aborted) return undefined;
    return generateProjectName(textModels, selected, prompt, signal);
  }), publishProjectRenamed);
  const openAIImages = new OpenAIImageSettingsStore(dataDirectory);
  const imageConnection = openAIImageConnection(openAIImages, getModelRuntime);
  const modelAuth = new ModelAuthManager(getModelRuntime, {
    // 相同的 ID Pi 自身的 CLI 用途，持续在智能体目录的全球设置中。
    getDeviceId: () => SettingsManager.create(piAgentDirectory, piAgentDirectory).getOrCreateDeviceId(),
    onCredentialsChanged: async (runtime, providerId) => {
      await syncOpenAIEndpoint(runtime);
      catalogRefresh.invalidate(providerId);
      void catalogRefresh.refresh(runtime, providerId, true).catch(() => {});
    },
  });
  // compat：自β.5.12起，从β.7和2026-12-31中移除内置的供应商连接。该人是否仍然通过内置连接使用供应商，由现在提供该连接的官方插件（`src/shared/plugins/vendor-plugins.ts`）。
  const vendorConnections: Readonly<Record<string, () => boolean>> = {
    "ohmygame/meshy": () => !retiredNative3D.includes("meshy") && meshySettings.get().configured,
    "ohmygame/tripo": () => !retiredNative3D.includes("tripo") && tripoSettings.get().configured,
    "ohmygame/minimax": () => !mediaMigrations.minimax && MINIMAX_PROVIDER_IDS.some((id) => minimaxSettings.get(id).configured),
    "ohmygame/seedance": () => !mediaMigrations.seedance && SEEDANCE_PROVIDER_IDS.some((id) => seedanceSettings.get(id).configured),
    "ohmygame/doubao-voice": () => !mediaMigrations.doubao && doubaoVoiceSettings.get().configured,
    "ohmygame/elevenlabs": () => !mediaMigrations.elevenlabs && Boolean(elevenLabsSettings.key()),
  };
  // 在使用内置连接时，供应商的插件供应商开启了移动，在发射移动其钥匙之前，不要靠近。
  const waitingVendorProvider = (id: string): boolean => {
    const inUse = vendorConnections[providerPlugin(id) ?? ""];
    return Boolean(inUse?.() && !pluginModelProviders.list().some((item) => item.id === id && item.configured));
  };
  const providerEnabled = (id: string) => {
    if (waitingVendorProvider(id)) return false;
    if (mediaMigrations.elevenlabs && id === "elevenlabs") return false;
    if (mediaMigrations.doubao && (id === DOUBAO_SPEECH_PROVIDER_ID || id === "volcengine-seed-audio")) return false;
    if (retiredNative3D.some((source) => source === id)) return false;
    if (!retiredNative3D.includes("hyper3d") && (id === "hyper3d" || id === "cloud-hyper3d"))
      return providerModelSettings.isEnabled("hyper3d") && providerModelSettings.isEnabled("cloud-hyper3d");
    return providerModelSettings.isEnabled(id);
  };
  const codexImages = new CodexImageProvider(path.join(dataDirectory, "agent-runtimes"), (recheck) => agentRuntimes.codexImageConnection(recheck));
  const providerImages = new ProviderImages(getModelRuntime, options.imageFetch, () => seedanceSettings.key("volcengine-ark"), providerEnabled, {
    seedanceSettingsMigrated: options.seedanceSettingsMigrated,
    codexImages,
    openAIConnection: () => imageConnection.resolve(),
    customProviders: () => providerModelSettings.customProviderCatalog(),
    migrateLegacyModels: (id, models) => providerModelSettings.migrateLegacyImageModels(id, models, async () => { await (await getModelRuntime()).refresh({ allowNetwork: false, providers: [id] }); }),
    defaultModel: () => providerModelSettings.defaultImageModel(),
    // 在任何请求来之前，使用下面的插件服务制作。
    pluginImages: {
      imageProviders: (locale) => pluginMediaProviders.imageProviders(locale),
      generateImage: (model, input, signal, recovery) => pluginMediaProviders.generateImage(model, input, signal, recovery),
      backgroundRemovalModels: () => pluginMediaProviders.backgroundRemovalModels(),
      removeBackground: (model, bytes, signal, journal) => pluginMediaProviders.removeBackground(model, bytes, signal, journal),
      waitingForKey: (kind) => pluginMediaProviders.waitingForKey(kind),
    },
  });
  const providerVideos = new ProviderVideos(getModelRuntime, options.videoFetch, (providerId) => seedanceSettings.key(providerId), providerEnabled, {
    customProviders: () => providerModelSettings.customProviderCatalog(), defaultModel: () => providerModelSettings.defaultVideoModel(),
    minimaxSettingsMigrated: options.minimaxSettingsMigrated,
    seedanceSettingsMigrated: options.seedanceSettingsMigrated,
    minimaxApiKey: (providerId) => minimaxSettings.key(providerId),
    // 在任何请求来之前，使用下面的插件服务制作。
    pluginVideos: {
      videoProviders: () => pluginMediaProviders.videoProviders(),
      generateVideo: (model, input, signal, journal) => pluginMediaProviders.generateVideo(model, input, signal, journal),
      waitingForKey: (kind) => pluginMediaProviders.waitingForKey(kind),
    },
  });
  const providerModels3D = new ProviderModels3D({
    runtime: getModelRuntime,
    meshy: { generator: new MeshyProvider(() => meshySettings.key(), options.model3DFetch, options.model3DPollIntervalMs, () => providerEnabled("meshy")), configured: () => meshySettings.get().configured },
    tripo: { generator: new TripoProvider(() => tripoSettings.key(), options.model3DFetch, options.model3DPollIntervalMs, () => providerEnabled("tripo")), configured: () => tripoSettings.get().configured },
    hyper3d: { generator: new Hyper3DProvider(() => hyper3dSettings.key(), options.model3DFetch, options.model3DPollIntervalMs, () => providerEnabled("hyper3d")), configured: () => hyper3dSettings.get().configured },
    customProviders: () => providerModelSettings.customProviderCatalog(),
    nativeModels: (id) => providerModelSettings.models3D(id), isVisible: (model) => providerModelSettings.isVisible(model),
    isEnabled: providerEnabled, request: options.model3DFetch, pollIntervalMs: options.model3DPollIntervalMs, defaultModel: () => providerModelSettings.defaultModel3D(), cloud: cloudModels,
    plugins: { waitingForKey: (kind) => pluginMediaProviders.waitingForKey(kind), balance3D: (provider, signal) => pluginMediaProviders.balance3D(provider, signal), model3DProviders: () => pluginMediaProviders.model3DProviders(), animationActions: (model, options, signal) => pluginMediaProviders.animationActions(model, options, signal), animate3D: (model, input, signal) => pluginMediaProviders.animate3D(model, input, signal), generate3D: (model, input, signal, journal) => pluginMediaProviders.generate3D(model, input, signal, journal) },
  });
  const doubaoSpeechProvider = new DoubaoSpeechProvider({
    key: (service) => doubaoVoiceSettings.key(service),
    defaultVoiceId: () => doubaoVoiceSettings.defaultVoiceId(),
    enabled: () => providerEnabled(DOUBAO_SPEECH_PROVIDER_ID),
    request: options.audioFetch,
  });
  const elevenLabsProvider = new ElevenLabsAudioProvider(
    () => elevenLabsSettings.key(), options.audioFetch, () => providerEnabled("elevenlabs"),
  );
  const providerAudio = new ProviderAudio(async () => [...(mediaMigrations.doubao ? [] : [doubaoSpeechProvider]), ...(mediaMigrations.elevenlabs ? [] : [elevenLabsProvider]), ...await pluginMediaProviders.audioAdapters(providerEnabled)], () => Object.fromEntries(AUDIO_KINDS.flatMap((kind) => {
    const model = providerModelSettings.defaultMediaModel(kind);
    return model ? [[kind, model]] : [];
  })));
  const mediaRequests = new MediaRequests({
    image: options.imageGenerator ? undefined : (signal) => providerImages.catalog(signal),
    video: options.videoGenerator ? undefined : (signal) => providerVideos.catalog(signal),
  }, (media) => providerModelSettings.defaultMediaModel(media));
  const mediaModelsFor = (projectId: string) => new AgentMediaModels(
    mediaRequests,
    options.audioGenerator ? undefined : () => providerAudio.catalog(),
    () => projects.get(projectId)?.mediaModelDefaults,
    options.model3DGenerator ? undefined : {
      models: async (operation) => (operation === "image" || operation === "text" ? (await providerModels3D.catalog()).models : await providerModels3D.operationModels())
        .filter((model) => (model.operations ?? ["image"]).includes(operation)),
      // 由于没有连接到3D模型，没有报告。
      resolve: (operation, model) => tools.model3D(operation, model, projectId).catch((cause) => {
        if (cause instanceof ToolRunError && cause.statusCode === 503) return {};
        throw cause;
      }),
      actions: (model, rig) => tools.animationActions(model, rig),
    },
    (usage) => isMediaGenerationOff(usage, projects.get(projectId), providerModelSettings.mediaGenerationOff()),
    (model, kind) => migratedAudioSelection(model, kind, mediaMigrations),
  );
  const tools = new ToolRunner(
    dataDirectory,
    options.imageGenerator ?? providerImages,
    options.model3DGenerator ?? providerModels3D,
    options.videoGenerator ?? providerVideos,
    projectToolMedia(projects),
    async (toolId, input, projectId) => {
      if (toolId === "animate-3d" || toolId === "remove-image-background") return input;
      const project = projectId ? projects.get(projectId) : undefined;
      if (projectId && !project) throw new ToolRunError("Project not found", 404);
      if (toolId === "generate-audio") {
        const { model: explicit, kind } = input as AudioGenerationRequest;
        const selected = await providerAudio.resolveModel(explicit, kind, project?.mediaModelDefaults);
        if (!selected) {
          if (options.audioGenerator) return input;
          throw new ToolRunError(`No ${kind ? `${kind.replace("-", " ")} ` : ""}audio model is available. Connect an audio provider first.`, 503);
        }
        return { ...input, model: { provider: selected.provider, id: selected.id } };
      }
      if (toolId === "generate-image" || toolId === "generate-video") {
        const usage = toolId === "generate-image" ? "image" : "video";
        const resolved = usage === "image"
          ? await mediaRequests.image(input as RunImageToolRequest, project?.mediaModelDefaults?.image)
          : await mediaRequests.video(input as RunVideoToolRequest, project?.mediaModelDefaults?.video);
        if (resolved) return resolved;
        if (usage === "image" ? options.imageGenerator : options.videoGenerator) return input;
        throw new ToolRunError(`No ${usage} model is available. Connect a provider and choose a default model in Providers or Project settings.`, 503);
      }
      const explicit = (input as { model?: AgentModelRef }).model;
      let selected = preferredModel(explicit, project?.mediaModelDefaults?.["3d"], providerModelSettings.defaultMediaModel("3d"));
      if (!selected) {
        if (options.model3DGenerator) return input;
        const processing3D = "operation" in input && (input.operation === "retexture" || input.operation === "remesh");
        const catalog = processing3D ? { models: (await providerModels3D.operationModels()).filter((model) => model.operations?.includes(input.operation!)) } : await providerModels3D.catalog();
        const first = catalog.models[0];
        if (first) selected = { provider: first.provider, id: first.id };
      }
      if (!selected) throw new ToolRunError("No 3D model is available. Connect a provider and choose a default model in Providers or Project settings.", 503);
      return { ...input, model: { ...selected } };
    },
    options.audioGenerator ?? providerAudio,
    mediaMigrations,
    new NativeModel3DRecovery(dataDirectory, model3DMigrations, async ({ references }, url) => {
      const unavailable = () => new Model3DGenerationError("Enable the reviewed 3D plugin and configure its original API key to resume this task", 409);
      if (!providerEnabled(references.target) || (await checkModel3DMigrationPackage(dataDirectory, references.source)).issue) throw unavailable();
      const provider = (await pluginMediaProviders.providers()).find((item) => item.id === references.target);
      if (url && !networkCovers(provider?.entry.manifest.capabilities?.network, url))
        throw new Model3DGenerationError("The native 3D recovery address is not on an approved plugin host", 409);
      const key = provider?.provider.apiKey && pluginServices.values.secret(provider.entry, provider.provider.apiKey);
      if (!key) throw unavailable();
      return key;
    }, options.model3DFetch),
  );
  /** 插件：他们的索引，人物的决定，以及运行本地代码的主机。 */
  // 保留明确的遗留包，用于迁移固定装置和自定义主机。
  const bundledPlugins = options.bundledPluginsDirectory;
  // 插件的 `appliesTo` 匹配了应用中目录的项目（一个网页游戏，一个素材坎瓦），它的 `ohmygame.json` 并没有区分。
  const projectFolderKeys = new Map<string, string>();
  /** 目录中的项目，作为路径或真实路径。 */
  const projectAtFolder = async (folder: string): Promise<ProjectState | undefined> => {
    for (const project of projects.list()) {
      if (project.workspacePath === folder) return project;
      let key = projectFolderKeys.get(project.workspacePath);
      if (!key) {
        key = await realpath(project.workspacePath).catch(() => path.resolve(project.workspacePath));
        projectFolderKeys.set(project.workspacePath, key);
      }
      if (key === folder) return project;
    }
    return undefined;
  };
  /** 项目是否在目录中，作为路径给出，或者，一旦 `projectAtFolder` 看到，其真实路径给出。 */
  const projectIsAt = (project: ProjectState, folder: string) =>
    project.workspacePath === folder || projectFolderKeys.get(project.workspacePath) === folder;
  const projectKindAtFolder = async (folder: string): Promise<ProjectKind | undefined> => {
    const project = await projectAtFolder(folder);
    return project ? projectKindOf(project) : undefined;
  };
  const preinstalledDirectory = options.preinstalledPluginsDirectory ?? (bundledPlugins ? undefined : path.join(repositoryRoot, ".runtime", "preinstalled-plugins"));
  const preinstalledPlugins = new PreinstalledPluginManager(preinstalledDirectory, dataDirectory);
  /** 建于同一目录，在 `skills/` 下。 */
  const preinstalledSkills = new PreinstalledSkillManager(preinstalledDirectory && path.join(preinstalledDirectory, "skills"), dataDirectory);
  const pluginServices = new PluginServices({
    settingsWrites,
    directory: path.join(dataDirectory, "plugin-store"),
    bundled: bundledPlugins,
    bundledOff: BUNDLED_PLUGINS_OFF,
    bundledReplacements: () => preinstalledPlugins.bundledReplacements(),
    projectKind: projectKindAtFolder,
    // 一个不是个人项目之一的目录，比如一个草稿的游乐场，没有携带它运行的任何东西。
    projectEngaged: async (folder) => {
      const project = await projectAtFolder(folder);
      return project ? projectEngaged(project) : false;
    },
    onBundledError: (err) => app.log.warn({ err }, "Could not index the bundled plugins"),
    ...(options.pluginSafeMode ? { safeMode: true } : {}),
  });
  // 索引捆绑的插件现在开始；插件服务的每一项使用都等待它。
  const pluginServicesReady = pluginServices.ready().catch((err: unknown) => app.log.warn({ err }, "Could not load the plugins"));
  projects.recognizesEngine = (folder) => pluginServices.recognizesFolder(folder);
  const pluginConfiguration = new PluginConfigurationStore(dataDirectory);
  const pluginMcpHost = new PluginMcpHost();
  const connections = new ConnectionService(dataDirectory, piAgentDirectory, pluginConfiguration, pluginMcpHost);
  const github = new GitHubAccount(pluginConfiguration);
  let agents: AgentManager;
  /** 记录此人在其它项目中的第一个Play或消息； true 当它是它时。 */
  const engageProject = async (project: ProjectState): Promise<boolean> => {
    try {
      if (!(await projects.engage(project.id))) return false;
    } catch (cause) {
      app.log.warn({ err: cause }, "Could not record the first run of a project");
      return false;
    }
    events.publish(project.id, "project.updated", { project: structuredClone(project) });
    // 它携带的插件现在可能运行。
    await pluginServices.changed(project.workspacePath).catch(() => {});
    return true;
  };
  const snapshotWorkspace = (project: ProjectState) => projectWrites.snapshot(project.id, async () => {
    if (!projects.get(project.id)) throw new Error("Project not found");
    if (await checkpoints.unfinished(project)) throw new Error("Recover the interrupted file restore before continuing.");
    // 一代人仍然没有运行：它保存输出为写法，这个快照排水。一个未录入的插件更改先进入，所以快照不算作轮次，轮次的写法不会在其中落地。
    await pluginWrites.settle(project);
    return withCanvasLock(project.workspacePath, () => checkpoints.snapshot(project));
  });
  const addingTargets=new Set<string>();
  const projectWorking = (id: string) => addingTargets.has(id)||publishing.has(id) || workflow.isBusy(id) || canvasStore.isProjectBusy(id);
  // 插件在轮次外写作得到自己的检查站和历史记录。
  const pluginWrites = new PluginWrites({
    writes: projectWrites, checkpoints,
    // 插件写着自己持有工作区，所以这个快照不会再被拿走。
    snapshot: async (project) => {
      if (await checkpoints.unfinished(project)) throw new Error("Recover the interrupted file restore before continuing.");
      return withCanvasLock(project.workspacePath, () => checkpoints.snapshot(project));
    },
    busy: (project) => agents.isProjectBusy(project.id) || projectWorking(project.id),
    announce: (project, version, changed) => events.publish(project.id, "workspace.restored", { version, changed }),
  });
  // 即时描述项目的对话和插件更改名称，清除历史保持完整。
  // 使用 `before`，只需输入该时间或以后的名称，以及插件的快照，就可以写到此时或之后。 `turns` 然后计算在它之前和任何更早的清晰之后开始的转折，这些转折丢失了它们的 Undo。
  const checkpointHistory = async (project: ProjectState, before?: number) => {
    const history = { turns: 0 };
    const checkpointIds: string[] = [];
    const clearedBefore = before === undefined ? 0 : (await checkpoints.cleared(project)) ?? 0;
    // 插件更改由它被作出时判断：它可以从比它本身老得多的快照开始。
    const plugins = await pluginWrites.snapshots(project, before);
    const named = new Set([
      ...await referencedSnapshots(sessionDirectory(project), before === undefined ? undefined : {
        before,
        turns: (taken, checkpointId) => {
          if (taken >= clearedBefore) {
            history.turns += 1;
            checkpointIds.push(checkpointId);
          }
        },
      }),
      ...plugins,
    ]);
    return { named, turns: history.turns, checkpointIds };
  };
  // 每天最多一次，在跑完一次之后，不再对话的快照名称会被删除。
  // 删除项目，撤消和恢复只保留工作区；轮到它的轮廓留待以后。
  // 当用户选择自动清除文件历史时，prune也清除了比它年长的东西。
  const pruneCheckpoints = async (project: ProjectState, interval = CHECKPOINT_PRUNE_INTERVAL_MS) => {
    const idle = () => !!projects.get(project.id) && !agents.isProjectBusy(project.id) && !projectWrites.isMutating(project.id);
    if (!idle()) return;
    try {
      const { autoClearDays } = await fileHistorySettings.get();
      const before = autoClearDays ? Date.now() - autoClearDays * 24 * 60 * 60 * 1000 : undefined;
      const earlier = await checkpoints.cleared(project);
      // 用户之前清除过的无法保存的被命名：其转折不能再被取消。只有在一个 prune 到期时才能读取，最多每天读一次：它会读取项目的每段对话。
      const result = await checkpoints.prune(project, async () => {
        const cleared = await checkpoints.cleared(project);
        const boundary = before === undefined ? cleared : Math.max(before, cleared ?? 0);
        return (await checkpointHistory(project, boundary)).named;
      }, {
        interval,
        // 与prune不同的是，一个清晰的，同样等待着其他任何持有工作区的东西，就像用户要求的那样。
        proceed: before === undefined ? idle : () => idle() && !projectWorking(project.id),
        before,
      });
      const cleared = await checkpoints.cleared(project);
      // 公开对话显示那个时代的转折，是无法再逆转的转折。
      if (result && cleared !== undefined && cleared !== earlier) events.publish(project.id, "history.cleared", { before: cleared });
    } catch (err) {
      app.log.warn({ err, projectId: project.id }, "Could not prune checkpoints");
    }
  };
  /** 每一个项目各一个棱镜，例如从现在开始文件历史将自动清除。 */
  const pruneAllCheckpoints = async (interval?: number) => {
    for (const project of projects.list()) await pruneCheckpoints(project, interval);
  };
  /** 每个项目的插件游戏运行时间，而其类型宣布为1；其对话分享。 */
  const pluginGames = new Map<string, PluginGameRuntime>();
  const closePluginGame = (projectId: string) => {
    pluginGames.get(projectId)?.close();
    pluginGames.delete(projectId);
  };
  /** `game_use` 的 `"native"` 类型插件的运行时间，当项目的类型更改它所宣布的内容时再次进行。 */
  const pluginGameRuntime = async (project: ProjectState): Promise<PluginGameRuntime | undefined> => {
    const found = project.pluginType?.preview === "native"
      ? await projectGameUse(project.workspacePath, pluginServices).catch(() => undefined)
      : undefined;
    const existing = pluginGames.get(project.id);
    if (existing && found && existing.provider === found.provider && existing.version === found.version && isDeepStrictEqual(existing.spec, found.spec)) return existing;
    closePluginGame(project.id);
    if (!found) return undefined;
    const runtime = new PluginGameRuntime({
      ...found,
      hooks: projectGameHooks(project.workspacePath, pluginServices, found),
    });
    pluginGames.set(project.id, runtime);
    return runtime;
  };
  /**
   * 一个对话会或外部会话本身对项目游戏运行时间的视图：其类型插件在它宣布一个时，否则应用的。
   */
  const ownedPlaytest = async (project: ProjectState, key: string) => {
    const plugin = await pluginGameRuntime(project);
    const runtime = plugin ?? options.playtestDriver;
    let owned = agentPlaytests.get(key);
    if (owned && (!runtime || !owned.wraps(runtime))) {
      agentPlaytests.delete(key);
      await owned.cleanup();
      owned = undefined;
    }
    if (!runtime) return undefined;
    if (!owned) {
      owned = new OwnedPlaytestDriver(runtime);
      agentPlaytests.set(key, owned);
    }
    return {
      driver: owned,
      resolveOpenTarget: plugin
        ? async (): Promise<GameUseOpenTarget> => ({ runtime: "plugin", provider: plugin.provider, projectPath: project.workspacePath })
        : (signal?: AbortSignal) => playtestTarget(project, signal),
      maxFrame: plugin?.spec.maxFrame,
    };
  };
  const projectForHostFolder = async (folder: string) => {
    const keys = await Promise.all(projects.list().map(async (project) => ({
      project,
      key: await projectFolderKey(project.workspacePath).catch(() => project.workspacePath),
    })));
    return keys.find((item) => item.key === folder)?.project;
  };
  /** 插件的 `context.game`：其主机所服务的项目的游戏，作为 game_use 播放。 */
  const pluginGamesForPlugins = new PluginGameBridge(async (folder) => {
    const project = await projectForHostFolder(folder);
    if (!project) return undefined;
    const plugin = await pluginGameRuntime(project);
    if (plugin) return {
      runtime: plugin,
      provider: plugin.provider,
      target: async () => ({ runtime: "plugin", provider: plugin.provider, projectPath: project.workspacePath }),
      projectId: project.id,
    };
    const web = options.playtestDriver;
    return web && offersGameUse(project, web) ? { runtime: web, target: (signal) => playtestTarget(project, signal), projectId: project.id } : undefined;
  });
  pluginServices.native.serveGame(pluginGamesForPlugins);
  pluginServices.hosts.serveBrowser(async (folder, plugin, request, signal) => {
    // 插件本身的一块面板，在每一个项目的开放窗口中显示，并注明其页面能听到。
    if (request.operation === "panel") {
      const issue = request.state === undefined ? undefined : panelStateIssue(request.state);
      if (issue) throw new Error(issue);
      const project = await projectForHostFolder(folder);
      if (!project) throw new Error("Project not found");
      await pluginServices.native.authorizePanelOpen(folder, plugin, request.panel, signal);
      // 显示，而不是仅仅声明：一个 `when` 可能隐藏在这个项目中。
      if (!(await pluginServices.panels(project.workspacePath)).some((item) => item.plugin === plugin && item.id === request.panel))
        throw new Error(`${plugin}'s panel ${request.panel} isn't shown in this project: its \`when\` may hide it here`);
      signal.throwIfAborted();
      if (!openStreams.get(project.id)) throw new Error("The project isn't open in OhMyGame, so its panels can't show. Ask the person to open it.");
      // 只待一时：一个后来重新连接的窗口不应该再次向前发展。
      events.publish(project.id, "plugin.panel.open", {
        plugin, panel: request.panel, expires: Date.now() + 15_000, ...(request.state !== undefined ? { state: request.state } : {}),
      });
      return;
    }
    const { url } = request;
    if (!isBrowserUrl(url)) throw new Error("A page needs a web address");
    const driver = options.browserDriver;
    if (!driver?.available) throw new Error("The browser is only in the desktop app");
    const project = await projectForHostFolder(folder);
    if (!project) throw new Error("Project not found");
    await pluginServices.native.authorizeBrowserOpen(folder, plugin, signal);
    signal.throwIfAborted();
    await driver.request({ projectId: project.id, operation: "open", url }, signal);
  });
  const librarySources = new LibrarySources(pluginServices, projects);
  const assetSearch = new AssetSearch(librarySources);
  /** 项目中是否启用一个插件提供素材；其智能体只在此时获得 `asset_search`。 */
  const hasAssetSources = async (project: ProjectState) => (await librarySources.list(project.workspacePath, "en")).length > 0;
  /** 屏幕截图，显示一个项目的插件面板，用于其智能体，打开桌面窗口时需要它。 */
  const panelScreenshots = new PanelScreenshots({
    publish: (projectId, type, data) => events.publish(projectId, type, data),
    windows: (projectId) => openStreams.get(projectId) ?? 0,
    panels: async (projectId) => {
      const project = projects.get(projectId);
      return project ? (await pagePanels(project)).map(({ plugin, id, title }) => ({ plugin, id, title })) : [];
    },
  });
  /** OhMyGame 的自有对话工具， Pi 和编码智能体工具相同。 */
  const projectAgentTools = async (project: ProjectState, conversation: StoredConversation) => {
    const playtest = await ownedPlaytest(project, `${project.id}:${conversation.summary.id}`);
    const sources = await hasAssetSources(project);
    return [...createAgentTools(
      project,
      tools,
      projects,
      (toolCallId, input, signal) => agents.askQuestionnaire(project.id, conversation.summary.id, toolCallId, input, signal),
      async (sourcePath) => {
        // 智能体不能允许任何人有任何行为；他们同意它的要求。
        const installed = await pluginServices.installPersonal(sourcePath, { consent: false });
        invalidatePluginSessions();
        return installed;
      },
      playtest,
      webSearch.enabled() ? (input, signal) => webSearch.search(conversation.summary.id, input, signal) : undefined,
      canvasStore,
      async (adapterId, options) => localMultiplayer.configure(
        project.id,
        adapterId,
        options,
        adapterId === "custom" ? await gameRulesFile(project) : undefined,
      ),
      () => localMultiplayer.gameServices(project.id),
      options.browserDriver,
      mediaModelsFor(project.id),
      sources ? (input, signal) => assetSearch.search(project.workspacePath, conversation.summary.id, input, signal) : undefined,
      sources ? (input, toolCallId, signal) => assetSearch.use(input, {
        conversation: conversation.summary.id,
        projectId: project.id,
        workspacePath: project.workspacePath,
        // 消息源的结果只有在被人允许在谈话中才能下载。
        approve: async (request, approvalSignal) => await agents.askApproval(project.id, conversation.summary.id, `asset:${toolCallId}`, request, approvalSignal) !== "deny",
      }, signal) : undefined,
      panelScreenshots,
      // 在轮次之内，它的快照"Undo"用。
      (id) => pluginServices.forkPlugin(project.workspacePath, id),
    ), ...await pluginSetup.agentTools(project)];
  };
  const playtestTarget = async (project: ProjectState, signal?: AbortSignal): Promise<GameUseOpenTarget> => {
    // 一个经纪人要求播放，为那个人：这就是正在使用的项目，就像Play一样。
    await engageProject(project);
    await restoreLocalMultiplayer(project);
    // 在播放测试页面连接并持有自己的租赁之前，这个页面不会将预览计算为未使用。
    const url = await previews.holdWhile(project, "playtest:opening", () => previews.ensureStarted(project, false), signal);
    return { runtime: "web", url: previewPageUrl(url, "playtest") };
  };
  /** OhMyGame 的智能体工具用于应用外；播放测试窗口属于他们的 MCP 会话。 */
  const externalMcp = new ExternalMcpService({
    dataDirectory,
    toolHooks: (project) => pluginHooks.tools(project.workspacePath),
    projects: () => projects.list(),
    tools: async (project, sessionId) => createAgentTools(
      project, tools, projects, undefined, undefined,
      await ownedPlaytest(project, `${project.id}:external:${sessionId}`),
      undefined, canvasStore, undefined, undefined, options.browserDriver, mediaModelsFor(project.id),
      await hasAssetSources(project) ? (input, signal) => assetSearch.search(project.workspacePath, `external:${sessionId}`, input, signal) : undefined,
      // 外线智能体没有 OhMyGame 对话，可以询问被问入的人，因此无法添加源的处理结果。
      undefined,
      panelScreenshots,
      // 不属于 OhMyGame 轮次，所以是自己的变化。
      async (id) => (await pluginWrites.run(project, { plugin: id, action: "fork", title: "Copy the plugin into the project" },
        () => pluginServices.forkPlugin(project.workspacePath, id))).result,
    ),
    // 外人拨打的电话不是 OhMyGame 轮次的一部分，所以是自己变换的。
    pluginTools: async (project) => (await pluginServices.agentTools(project.workspacePath)).map((tool) => ({
      ...tool,
      execute: async (...args: Parameters<typeof tool.execute>) => (await pluginWrites.run(
        project,
        { plugin: tool.namespace?.name.replace("__", "/") ?? tool.name, action: `tool:${tool.name}`, title: tool.label ?? tool.name },
        () => tool.execute(...args),
      )).result,
    })),
    catalog: () => {
      // 只有计划被读取。 game_use 列出任何运行时间需要的时间；一个项目本身接受一个子集。
      const placeholder: ProjectState = { id: "", name: "", type: "web-game", updatedAt: "", workspacePath: "", preview: { status: "stopped" } };
      return [
        ...createAgentTools(placeholder, tools, projects, undefined, undefined, undefined, undefined, canvasStore, undefined, undefined, options.browserDriver, mediaModelsFor(placeholder.id), (input, signal) => assetSearch.search(placeholder.workspacePath, "catalog", input, signal), undefined, panelScreenshots, () => Promise.reject(new Error("No project"))),
        createGameUseTool(options.playtestDriver ?? UNAVAILABLE_GAME_RUNTIME, () => playtestTarget(placeholder), { catalog: true }),
      ];
    },
    release: async (projectId, sessionId) => {
      const key = `${projectId}:external:${sessionId}`;
      await agentPlaytests.get(key)?.cleanup();
      agentPlaytests.delete(key);
    },
  });
  const externalAgentSettings = async (): Promise<ExternalAgentSettings> => ({
    enabled: externalMcp.enabled,
    ...(options.externalMcpLauncher ? { launcher: options.externalMcpLauncher } : {}),
    skillDirectory: options.externalAgentSkillDirectory ?? path.join(repositoryRoot, "integrations", "skills", "ohmygame-studio"),
    recent: externalMcp.recentClients(),
  });
  /** 个人安装的“技能”：数据目录中的每个项目，一个 `.agents/skills`。 */
  const skillLibrary = new SkillLibrary(path.join(dataDirectory, "skill-library"), {
    gitHubCommit: (repository, ref) => pluginSources.gitHubCommit(repository, ref),
    downloadGitHub: (repository, commit, file, maxBytes) => pluginSources.downloadGitHub(repository, commit, file, maxBytes),
  });
  /**
   * 从项目中插件上传的技能，然后为它尚未关闭的每个项目安装的技能。 Claude 代码和插件智能体也获得项目的 `.agents/skills`， Pi， Codex 和 OpenCode 发现了。
   */
  const projectPluginSkills = async (project: ProjectState, runtime?: AgentRuntimeId) => [
    ...await pluginServices.skills(project.workspacePath).catch(() => []),
    ...await skillLibrary.sessionSkills(project.workspacePath,
      runtime !== undefined && (runtime === "claude-code-cli" || !isBuiltInAgentRuntimeId(runtime)), projectKindOf(project)).catch(() => []),
  ];
  /** MCP 服务器一个项目的会话开始：人物的连接，然后是它的插件。 */
  const projectMcp = async (project: ProjectState): Promise<EffectiveMcpConfig> => ({
    mcpServers: { ...connections.effective(project.type).mcpServers, ...await pluginServices.mcpServers(project.workspacePath).catch(() => ({})) },
  });
  /** 一旦它开始的服务器之一被关闭或更改，则停止一个会话的 MCP 呼叫。 */
  const projectMcpGuard = (project: ProjectState, started: EffectiveMcpConfig): McpGuard => async () => {
    const now = (await projectMcp(project)).mcpServers;
    return Object.entries(started.mcpServers).some(([name, definition]) => !isDeepStrictEqual(now[name], definition))
      ? "The project's plugins changed during this turn, so their MCP tools are unavailable until the next message."
      : undefined;
  };
  const conversationToolHooks = (project: ProjectState, conversation: StoredConversation) => pluginHooks.tools(
    project.workspacePath,
    async (plugin, call, reason, signal, remember) => {
      const decision = await agents.askApproval(project.id, conversation.summary.id,
        `plugin:${plugin}:${call.callId}`, pluginToolApprovalRequest(plugin, call, reason, remember), signal);
      return decision === "allow-always" ? "allow-always" : decision === "allow";
    },
  );
  /**
   * 编码智能体 CLI 技能： OhMyGame，为其设置，然后由项目本身来读取此智能体。插件的智能体获得 Pi 找到的东西，因为其项目目录不为人所知。
   */
  const nativeSkills = async (project: ProjectState, runtime: AgentRuntimeId, resolvePlugins = () => projectPluginSkills(project, runtime)) => {
    if (!isBuiltInAgentRuntimeId(runtime))
      return { catalog: await loadPiSkills(project.workspacePath, piAgentDirectory, resolvePlugins), projectSkills: [] };
    const [ohmygame, own] = await Promise.all([
      loadOhMyGameSkills(project.workspacePath, piAgentDirectory, resolvePlugins),
      loadProjectSkills(runtime, project.workspacePath),
    ]);
    const names = new Set(ohmygame.map((skill) => skill.name));
    const projectSkills = own.filter((skill) => !names.has(skill.name));
    return {
      catalog: [...ohmygame, ...projectSkills.map(({ name, displayName, description }) => ({ name, ...(displayName ? { displayName } : {}), description, fromProject: true as const }))],
      projectSkills,
    };
  };
  /** 由编码智能体 CLI 公司负责的谈话，与 Pi 公司保存在同一会场文件和检查站中。 */
  const createNativeSession = async (project: ProjectState, conversation: StoredConversation, runtime: AgentRuntimeId, modelId: string) => {
    const registrations = projectPluginSkills(project, runtime);
    const [pluginSkills, ownSkills, skills, effectiveMcp, reasoningLevel, fastMode] = await Promise.all([
      registrations,
      skillFolders(path.join(piAgentDirectory, "skills")),
      nativeSkills(project, runtime, () => registrations).catch(() => ({ catalog: [], projectSkills: [] })),
      projectMcp(project),
      conversations.nativeReasoningLevel(project, conversation, { provider: runtime, id: modelId }),
      conversations.nativeFastMode(project, conversation, { provider: runtime, id: modelId }),
    ]);
    const profileId = isAccountRuntimeId(runtime) ? await conversations.accountProfileId(project, conversation, runtime) : undefined;
    const model = await agentRuntimes.model(runtime, modelId, profileId);
    const effort = nativeEffort(model, reasoningLevel);
    return agentRuntimes.createSession({
      runtime,
      ...(profileId ? { profileId } : {}),
      model: modelId,
      ...(effort ? { reasoningLevel: effort } : {}),
      ...(fastMode && model?.fastMode ? { fastMode: true } : {}),
      ...(model?.contextWindow ? { contextWindow: model.contextWindow } : {}),
      workspacePath: project.workspacePath,
      sessionManager: conversations.open(project, conversation),
      toolHooks: conversationToolHooks(project, conversation),
      tools: [...await projectAgentTools(project, conversation), ...await pluginServices.agentTools(project.workspacePath)],
      saveGeneratedImage: (fileName, bytes, prompt) => projects.addGeneratedAsset(project.id, fileName, bytes, { prompt }),
      pluginMcp: { config: effectiveMcp, host: pluginMcpHost, agentDir: piAgentDirectory, guard: projectMcpGuard(project, effectiveMcp) },
      skillDirectories: [...pluginSkillFolders(pluginSkills), ...ownSkills],
      instructions: appendSystemPromptForProject({ ...project, gameInstructions:await gameInstructions(project), pluginInstructions: await pluginServices.instructions(project.workspacePath), userInstructions: await agentInstructions.get() }).join("\n\n"),
      snapshotBeforeMessage: () => snapshotWorkspace(project),
      turnNotice: () => readWorkspaceNotice(project),
      requestUserInput: (input, { callId, signal, ...options }) => agents.askQuestionnaire(project.id, conversation.summary.id, callId, input, signal, { persist: true, ...options }),
      requestApproval: (details, toolCallId, signal) => agents.askApproval(project.id, conversation.summary.id, toolCallId, details, signal),
      onNativeActivity: (activity) => events.publish(project.id, "agent.nativeActivity.changed", { activity }, { conversationId: conversation.summary.id }),
      skills: () => skills.catalog,
      projectSkills: skills.projectSkills,
    });
  };
  const limitContinuations = new LimitContinuations(async (projectId, conversationId) => {
    const project = projects.get(projectId);
    const conversation = project && await conversations.get(project, conversationId);
    if (!project || !conversation) return undefined;
    const provider = (await conversations.model(project, conversation))?.provider;
    if (!isAgentRuntimeId(provider) || !modelProviderEnabled(provider)) return undefined;
    if (project.pluginType && !(await pluginServices.projectReady(project.workspacePath, project.pluginType.id, "en")).ready) return undefined;
    const profileId = isAccountRuntimeId(provider) ? await conversations.accountProfileId(project, conversation, provider) : undefined;
    return {
      account: `${provider}\n${profileId ?? ""}`,
      limits: agentRuntimes.cachedLimits(provider, profileId),
      enabled: agentRuntimes.settings.get(provider).autoContinue,
      projectBusy: agents.isProjectBusy(projectId),
      send: () => {
        agents.prompt(project, conversation, LIMIT_RESUME_PROMPT);
        void projects.touch(project.id).catch((cause: unknown) => app.log.warn({ err: cause }, "failed to record project activity"));
      },
    };
  });
  agentRuntimes.onLimitsReported = () => limitContinuations.limitsReported();
  const scheduledMessages = new ScheduledMessages(dataDirectory, async (projectId, conversationId, prompt) => {
    const project = projects.get(projectId);
    const conversation = project && await conversations.get(project, conversationId);
    if (!project || !conversation) return undefined;
    const model = await conversations.model(project, conversation);
    if (project.pluginType && !(await pluginServices.projectReady(project.workspacePath, project.pluginType.id, "en")).ready) return () => false;
    // 被安排的人，所以它从其他地方开始一个项目，作为他们发送的信息，在会议开始前，这样项目所携带的插件就能够启动。
    if (await engageProject(project)) void previews.automatic(project).catch(() => {});
    return () => {
      if ((model && !modelProviderEnabled(model.provider)) || agents.isProjectBusy(projectId)) return false;
      agents.prompt(project, conversation, prompt);
      // 消息已经消失，因此此后任何信息都可能不视为没有发出。
      void (async () => {
        const titled = conversations.setInitialTitle(project, conversationId, prompt);
        if (titled) publishConversationRenamed(titled);
        projectNaming.start(project, prompt, model);
        await projects.touch(project.id);
      })().catch((cause: unknown) => app.log.warn({ err: cause }, "failed to record a scheduled message"));
      return true;
    };
  }, (projectId, conversationId, messages) => events.publish(projectId, "scheduled.changed", { messages }, { conversationId }));
  agents = new AgentManager(events, {
    questionTimeoutSeconds: () => questionnaireSettings.seconds,
    onActivityChange: notifyProjectActivity,
    onMcpToolFailed: (server, tool, message) => {
      const plugin = pluginServices.mcpServerPlugin(server);
      if (plugin) pluginServices.logs.add(plugin, { level: "error", source: "mcp", text: `MCP tool ${tool} failed: ${message || "no details"}` });
    },
    errorDiagnostics: () => {
      const route = networkSettings.get().active;
      return { network: { source: route.source, ...(route.httpsProxy ? { proxyUrl: route.httpsProxy } : {}) } };
    },
    ...(options.createSession ? {} : {
      loadSkills: async (project, conversation) => {
        const provider = (await conversations.model(project, conversation))?.provider;
        return isAgentRuntimeId(provider)
          ? (await nativeSkills(project, provider)).catalog
          : loadPiSkills(project.workspacePath, piAgentDirectory, () => projectPluginSkills(project));
      },
    }),
    createSession: options.createSession ?? (async (project, conversation) => {
      const selected = await conversations.model(project, conversation);
      if (!selected) throw new Error("Select an available model before sending a prompt.");
      if (isAgentRuntimeId(selected.provider)) return createNativeSession(project, conversation, selected.provider, selected.id);
      const modelRuntime = await getModelRuntime();
      if (!providerEnabled(selected.provider)) throw new Error(`Provider ${selected.provider} is disabled. Enable it in Settings to continue.`);
      const model = resolveModel(modelRuntime, modelRuntime.getModel(selected.provider, selected.id));
      if (!model || !modelRuntime.hasConfiguredAuth(selected.provider)) {
        throw new Error(`The selected model ${selected.provider}/${selected.id} is not available`);
      }
      const effectiveMcp = await projectMcp(project);
      const toolHooks = conversationToolHooks(project, conversation);
      const mcpTools = new Set<string>();
      return createPiSession(
        { ...project, gameInstructions:await gameInstructions(project), pluginInstructions: await pluginServices.instructions(project.workspacePath), userInstructions: await agentInstructions.get() },
        conversations.open(project, conversation),
        [...await projectAgentTools(project, conversation), ...await pluginServices.agentTools(project.workspacePath)],
        modelRuntime,
        model,
        piAgentDirectory,
        () => projectPluginSkills(project),
        Object.keys(effectiveMcp.mcpServers).length ? { factory: await pluginMcpHost.extension(effectiveMcp, { guard: projectMcpGuard(project, effectiveMcp), toolHooks, toolNames: mcpTools }), host: pluginMcpHost } : undefined,
        (provider) => providerModelSettings.responsesTransport(provider),
        () => snapshotWorkspace(project),
        { hooks: toolHooks, mcpTools },
      );
    }),
    activeToolNames: (mode, session) => {
      const registered = session.getAllTools?.().map((tool) => tool.name) ?? [];
      return projectPiToolNames(mode, TOOL_IDS, registered, webSearch.enabled());
    },
    onLimitChange: (projectId, conversationId, limitReached) => limitContinuations.changed(projectId, conversationId, limitReached),
    onRunFinished: async (project, conversationId) => {
      await agentPlaytests.get(`${project.id}:${conversationId}`)?.cleanup();
    },
    checkpoints: {
      snapshot: snapshotWorkspace,
      changed: (project, from, to) => checkpoints.summarize(project, from, to),
    },
    onRunCompleted: (project) => {
      void previews.automatic(project, true).catch(() => {});
      void pluginServices.copiesMayHaveAppeared(project.workspacePath).catch(() => {});
      void pruneCheckpoints(project);
    },
    onTurnEnded: (project, end) => {
      // 一个写了项目自己技能的智能体，就像被要求保存一个：它的会话再次读到它们。
      if (end.changes.some(({ path }) => path.startsWith(".agents/skills/"))) agents.invalidateProjectSessions(project.id);
      void pluginHooks.notify(project.workspacePath, "turn.completed", {
        conversationId: end.conversationId,
        status: end.status,
        changes: end.changes.slice(0, HOOK_CHANGES_MAX).map(({ path, kind }) => ({ path, kind })),
      });
    },
  });
  const invalidatePluginSessions = () => {
    for (const project of projects.list()) agents.invalidateProjectSessions(project.id);
  };
  // 开始时会话插件工具被固定；更改它们开始新会话。
  pluginServices.onChange(invalidatePluginSessions);
  // 其技能也一样：每个项目都改变，重启每个项目的会话，一个项目是自己的。
  skillLibrary.onChange((folder) => {
    if (!folder) return invalidatePluginSessions();
    void projectAtFolder(folder).then((project) => project && agents.invalidateProjectSessions(project.id));
  });
  // 安装插件的模型提供者加入模型运行时间，并跟随其插件和键；一个项目的文件不会改变它们。
  const pluginModelProviders = new PluginModelProviders(pluginServices, options.modelDiscoveryFetch);
  const pluginMediaProviders = new PluginMediaProviders(pluginServices, options.imageFetch,
    (plugin, message) => app.log.info({ plugin }, `Media adapter: ${message}`), new PluginMediaModelChoices(dataDirectory), dataDirectory);
  const syncPluginModelProviders = async () => {
    // 现在就加入队列，所以在更改后需要列表等待它。
    const changed = await pluginModelProviders.sync(getModelRuntime());
    const runtime = await getModelRuntime();
    for (const id of changed) {
      catalogRefresh.invalidate(id);
      void catalogRefresh.refresh(runtime, id, true).catch(() => {});
    }
    if (changed.length) invalidatePluginSessions();
  };
  // 一旦启动，安装就已经加载了运行时间读取的提供方设置。
  let pluginModelProvidersReady: Promise<void> | undefined;
  pluginServices.onChange((folder) => {
    if (!folder && pluginModelProvidersReady) void syncPluginModelProviders().catch((err: unknown) => app.log.warn({ err }, "Could not update the plugins' model providers"));
  });
  // 安装插件的编码智能体以同样方式加入设置 ~ 智能体。
  let pluginAgentsQueue: Promise<void> = Promise.resolve();
  const syncPluginAgents = () =>
    agentRuntimes.pluginAgentsChanging(pluginAgentsQueue = pluginAgentsQueue.then(async () => {
      for (const id of setPluginAgentDefinitions(pluginAgentDefinitions(await pluginServices.installed())))
        agentRuntimes.forget(id);
    }).catch((err: unknown) => app.log.warn({ err }, "Could not update the plugins' coding agents")));
  pluginServices.onChange((folder) => {
    if (!folder) void syncPluginAgents();
  });
  // 软件包更新可以改变插件的项目类型预览方式。
  async function syncPluginType(project: ProjectState): Promise<void> {
    if (!project.pluginType) return;
    const recorded = await projectKindAt(project.workspacePath, pluginServices).catch(() => undefined);
    if (recorded?.pluginType) await projects.setPluginType(project.id, recorded.pluginType);
  }
  pluginServices.onChange((folder) => {
    for (const project of projects.list()) {
      if (folder && !projectIsAt(project, folder)) continue;
      void syncPluginType(project).catch((err) => app.log.warn({ err, projectId: project.id }, "Could not update the project's plugin type"));
    }
  });
  // 一个打开的项目再次读取其插件的面板和命令，就像编辑到它的 ohmygame.json 之后一样。这些读取等待捆绑的插件，因此在启动时将其索引不是项目需要听到的更改。
  void pluginServicesReady.then(() => pluginServices.onChange((folder) => {
    for (const project of projects.list())
      if (!folder || projectIsAt(project, folder)) events.publish(project.id, "project.plugins.changed", {});
  }));
  // 插件的钩子：通知，工具门和图像变化。
  const projectAt = (folder: string) => projects.list().find((project) => project.workspacePath === folder);
  const pluginToolApprovals = new PluginToolApprovals(dataDirectory);
  const pluginHooks = new PluginHooks({
    approvals: pluginToolApprovals,
    resolve: (folder) => pluginServices.resolve(folder),
    native: pluginServices.native,
    onNotice: (folder, notice) => {
      const project = projectAt(folder);
      if (project) events.publish(project.id, "plugin.notice", notice);
    },
    onError: (plugin, event, err) => {
      app.log.warn({ err, plugin, event }, "A plugin hook failed");
      // 扩展主机日志了其中失败的钩子；无法使用的应用的答案在这里被日志。
      if (!(err instanceof ExtensionHostError))
        pluginServices.logs.add(plugin, { level: "error", source: "call", text: `Hook ${event} failed: ${err instanceof Error ? err.message : String(err)}` });
    },
  });
  tools.setImageHook(async (input, projectId) => {
    const project = projects.get(projectId);
    return project ? pluginHooks.beforeImage(project.workspacePath, input) : input;
  });
  projects.onAssetAdded = (project, asset) => void pluginHooks.notify(project.workspacePath, "asset.added", asset);
  const fileWatches = new ProjectFileWatches((folder, change) => {
    const project = projectAt(folder);
    if (!project) return;
    events.publish(project.id, "project.files.changed", change);
    void pluginHooks.notify(folder, "files.changed", change);
  });
  /** 每个项目有多少个事件流是开放的：在应用中是开放的，而它有一个。 */
  const openStreams = new Map<string, number>();
  /** 监视一个打开的项目的文件，而它的插件之一想知道它们何时更改。 */
  const syncFileWatch = async (folder: string) => {
    const wanted = await pluginHooks.wantsFiles(folder);
    const project = projectAt(folder);
    if (project && openStreams.has(project.id)) fileWatches.set(folder, wanted);
    else fileWatches.close(folder);
  };
  pluginServices.onChange((folder) => {
    for (const project of projects.list())
      if ((!folder || projectIsAt(project, folder)) && (fileWatches.watching(project.workspacePath) || folder))
        void syncFileWatch(project.workspacePath);
  });
  /** 包装项目以导出或发布，并在前后告知其插件。 */
  /**
   * 告诉插件一个构建开始；结果报告它是如何结束的，一次。发布在游戏记录存在之前建立，然后是包，所以它的构建以两个步骤结束。
   */
  const startBuild = (project: ProjectState, purpose: "export" | "publish") => {
    void pluginHooks.notify(project.workspacePath, "build.started", { purpose });
    let ended = false;
    return {
      succeeded(artifact: GameArchive): GameArchive {
        if (!ended) void pluginHooks.notify(project.workspacePath, "build.completed", { purpose, status: "succeeded", bytes: artifact.byteLength });
        ended = true;
        return artifact;
      },
      failed(cause: unknown): void {
        if (!ended) void pluginHooks.notify(project.workspacePath, "build.completed", { purpose, status: "failed", error: cause instanceof Error ? cause.message : String(cause) });
        ended = true;
      },
    };
  };
  const buildArtifact = async (project: ProjectState, purpose: "export" | "publish", build: () => Promise<GameArchive>): Promise<GameArchive> => {
    const report = startBuild(project, purpose);
    try {
      return report.succeeded(await build());
    } catch (cause) {
      report.failed(cause);
      throw cause;
    }
  };
  const app = Fastify({
    logger: options.logger ? daemonLoggerOptions() : false,
    logController: new LogController({ disableRequestLogging: true }),
    // 第一运行插件提取可以超过 Windows 上的 Fastify 默认的10s。
    pluginTimeout: 60_000,
    // 插件的id，最多129个字符，是一个编码的路由参数。
    routerOptions: { maxParamLength: 300 },
    ajv: { customOptions: { coerceTypes: false } },
  });
  if (options.logger) {
    logFailedRequests(app);
    const activity = new ActivityLog(app.log);
    tools.setLogger(app.log);
    events.subscribeAll((event) => activity.event(event));
  }
  projectWrites.install(app);
  const canvasStore = registerCanvasRoutes(app, { workflow, projects, tools, mediaMigrations, writes: projectWrites, audio: options.audioGenerator ?? providerAudio, plugins: canvasPluginRunner({ native: pluginServices.native, projects }) });
  registerConnectionRoutes(app, { connections, invalidate: invalidatePluginSessions });
  registerSkillRoutes(app, {
    library: skillLibrary,
    leavingEveryProject: (name) => preinstalledSkills.markRemoved(name),
    market: new SkillMarket({
      url: options.skillIndexUrl,
      directory: path.join(dataDirectory, "skill-library"),
      ...(options.pluginSourceNetwork ? { fetch: options.pluginSourceNetwork.fetch } : {}),
      ...(options.pluginMarketKeys ? { keys: options.pluginMarketKeys } : {}),
    }),
    project: (id) => {
      const found = projects.get(id);
      return found && {
        folder: found.workspacePath,
        initialType: (CORE_PROJECT_TYPES as readonly string[]).includes(found.type) ? found.type : "general",
      };
    },
    // 插件构建器草稿也是项目，但不是人物的游戏。
    projects: () => projects.list().filter((project) => project.type !== "plugin").map((project) => project.id),
  });
  const pluginSetup = new PluginSetupManager(dataDirectory, piAgentDirectory, pluginMcpHost, pluginServices, invalidatePluginSessions, {
    create: (name, workspacePath) => projects.create(name, "plugin", workspacePath),
    get: (projectId) => projects.get(projectId),
    remove: async (project) => { await removeProject(project); },
    busy: (projectId) => agents.isProjectBusy(projectId),
    exclusive: (projectId, operation) => projectWrites.exclusive(projectId, operation),
  });
  registerPluginSetupRoutes(app, pluginSetup);
  pluginSetup.serveCaptures((projectId, data) => events.publish(projectId, "plugin.draft.capture", data));
  const pageTools = new PluginPageTools({
    publish: (projectId, type, data) => events.publish(projectId, type, data),
    windows: (projectId) => openStreams.get(projectId) ?? 0,
  });
  pluginServices.servePageTools(async (entry, tool, call) => {
    const project = await projectAtFolder(call.folder);
    if (!project) throw new PageToolError(`${entry.id}'s ${tool.name} runs in its panel, and this folder isn't a project in OhMyGame`, 409);
    return pageTools.call({
      projectId: project.id,
      plugin: entry.id,
      version: entry.version,
      panel: tool.panel,
      tool: tool.name,
      input: call.input ?? {},
      ...(call.signal ? { signal: call.signal } : {}),
      ...(tool.timeoutSeconds ? { timeoutMs: tool.timeoutSeconds * 1000 } : {}),
      ...(call.onProgress ? { onProgress: (message: string) => call.onProgress!(message) } : {}),
    });
  });
  pluginSetup.serveChanges((projectId) => events.publish(projectId, "project.plugins.changed", {}));
  registerPluginIconRoutes(app, async (id) => {
    if (!isPluginId(id)) return undefined;
    await pluginServices.ready();
    const entry = pluginServices.index.get(id);
    return entry?.manifest.icon ? readPluginIconAsset(entry.root, { type: "asset", path: entry.manifest.icon }) : undefined;
  }, async (id, index) => {
    if (!isPluginId(id)) return undefined;
    await pluginServices.ready();
    const entry = pluginServices.index.get(id);
    const screenshot = entry?.manifest.screenshots?.[index];
    return entry && screenshot ? readPluginScreenshot(entry.root, screenshot.path) : undefined;
  }, async (providerId) => {
    const file = pluginModelProviders.iconFile(providerId);
    return file ? readPluginIconAsset(file.root, { type: "asset", path: file.path }) : undefined;
  }, async (agentId) => {
    await pluginServices.ready();
    const file = pluginAgentIconFile(await pluginServices.installed(), agentId);
    return file ? readPluginIconAsset(file.root, { type: "asset", path: file.path }) : undefined;
  }, async (id, typeId) => {
    if (!isPluginId(id)) return undefined;
    await pluginServices.ready();
    const entry = pluginServices.index.get(id);
    if (!entry || pluginServices.grants.plugin(entry.id)?.enabled === false) return undefined;
    const cover = entry.manifest.contributes?.projectTypes?.find((type) => type.id === typeId)?.cover;
    return cover ? readPluginScreenshot(entry.root, cover) : undefined;
  });
  app.addContentTypeParser("image/webp", { parseAs: "buffer", bodyLimit: MAX_PROJECT_COVER_BYTES }, (_request, body, done) => {
    done(null, body);
  });
  app.addContentTypeParser("application/octet-stream", { parseAs: "buffer", bodyLimit: LIBRARY_UPLOAD_MAX_BYTES }, (_request, body, done) => {
    done(null, body);
  });
  app.addContentTypeParser("application/vnd.ohmygame.attachment", { bodyLimit: MAX_AGENT_ATTACHMENT_BYTES }, (_request, payload, done) => {
    done(null, payload);
  });
  // 项目归档流到磁盘； importProjectArchive 也算上传的字节，且没有长度。
  app.addContentTypeParser(PROJECT_ARCHIVE_CONTENT_TYPE, { bodyLimit: PROJECT_ARCHIVE_MAX_BYTES }, (_request, payload, done) => {
    done(null, payload);
  });
  // 损坏或更新的图像设置会回到默认连接，而不是阻断启动。
  const loadOpenAIImages = () => openAIImages.load().catch((err) => app.log.warn({ err }, "Could not load OpenAI image settings"));
  app.addHook("onReady", async () => {
    await questionnaireSettings.get();
    await networkSettings.load();
    // 在任何模式搜索之前运行，因此保存了 Azure 的签名在 Pi 当前的提供者 ID 下解析。
    await migrateAzureProviderId(piAgentDirectory, dataDirectory).catch((err) => app.log.warn({ err }, "Could not migrate Azure provider settings"));
    // 受欢迎的偏好受损，不得妨碍项目开工。
    await onboarding.load().catch((err) => app.log.warn({ err }, "Could not load onboarding state"));
    await Promise.all([projects.load((projectDirectory, cause) => {
      app.log.warn({ err: cause, projectDirectory }, "Could not load project; skipped during startup");
    }), tools.load(), pluginConfiguration.load(),
      pluginMarketSettings.load().then(() => {
        pluginMarket.setSources(pluginMarketSettings.sources());
        pluginMarket.setDownload(pluginMarketSettings.downloads());
      }, (err) => app.log.warn({ err }, "Could not load the plugin market's sources")),
      connections.load(), preinstalledPlugins.load(), webSearchSettings.load(), openAIEndpoint.load(), loadOpenAIImages(),
      ...native3DProviders.filter(([id]) => !retiredNative3D.includes(id)).map(([, , store]) => store.load()),
      seedanceSettings.load(), minimaxSettings.load(),
      ...(mediaMigrations.doubao ? [] : [doubaoVoiceSettings.load()]),
      ...(mediaMigrations.elevenlabs ? [] : [elevenLabsSettings.load()]),
      providerModelSettings.load(), externalMcp.load(), agentRuntimes.load().catch((err) => app.log.warn({ err }, "Could not load coding agent settings"))]);
    business.open(dataDirectory, projects.list());
    await Promise.all(projects.list().map(async (project) => { projectWrites.initialize(project.id, await readWorkspaceVersion(project)); }));
    // 在页面到达项目之前读取，并在知道插件后登陆，所以先检查一个面板的访问。
    await pendingWrites.load();
    void pluginServicesReady.then(() => pendingWrites.start());
    // 暂时没有运行的项目也清理完毕，最多每天清理一次，届时历史会自动清理。
    void fileHistorySettings.get().then(({ autoClearDays }) => autoClearDays ? pruneAllCheckpoints() : undefined);
    await Promise.all(projects.list().map((project) => syncPluginType(project).catch((err) => app.log.warn({ err, projectId: project.id }, "Could not update the project's plugin type"))));
    for (const error of await preinstalledPlugins.seed(pluginServices, pluginSources)) app.log.warn(error);
    for (const error of await preinstalledSkills.seed(skillLibrary, {
      // 已删除，没有添加，或关闭到任何地方，并且没有打开任何项目。
      off: async (id) => {
        if (!pluginServices.index.versions(id).length) return await preinstalledPlugins.wasRemoved(id.split("/")[1]!);
        if (pluginServices.grants.plugin(id)?.everyProject !== false) return false;
        for (const project of projects.list()) {
          const read = await readProjectFile(project.workspacePath).catch(() => undefined);
          if (read?.ok && read.file.plugins?.[id] !== undefined && read.file.plugins[id] !== false) return false;
        }
        return true;
      },
      keepOffWhereInherited: async (id) => {
        if (pluginServices.grants.plugin(id)?.everyProject !== false) return;
        await keepRetiredPluginOff(id, projects.list().map((project) => {
          // `setProjectPlugin` 所写的插件类型名称，安装的版本。
          const owner = project.pluginType ? projectTypePlugin(project.pluginType.id) : undefined;
          return {
            folder: project.workspacePath,
            initial: project.pluginType && owner
              ? { type: project.pluginType.id, plugins: { [owner]: pluginServices.index.get(owner)?.version ?? true } }
              : { type: (CORE_PROJECT_TYPES as readonly string[]).includes(project.type) ? project.type : "general" },
          };
        }));
      },
      uninstall: (id) => pluginServices.uninstall(id),
    })) app.log.warn(error);
    await moveVendorsToPlugins();
    // 插件在启动时和插件页打开时检查更新。那些来自市场，没有自己代码，现在不需要任何新更新；其余的则等待个人。
    void pluginUpdates.check().then(async (updates) => {
      const updated = await pluginSources.updateQuietly(updates, (id, err) => app.log.warn({ err, plugin: id }, "Could not update a plugin by itself"));
      if (!updated.length) return;
      pluginUpdates.last = undefined;
      app.log.info({ plugins: updated.map((entry) => `${entry.id}@${entry.version}`) }, "Updated plugins that ask for nothing new");
    }).catch((err: unknown) => app.log.warn({ err }, "Could not update the plugins"));
    await examples.load((message) => app.log.warn(message));
    // 项目结束后，因此可以找到保存的消息的对话。损坏的文件不能停止 OhMyGame 打开。
    await scheduledMessages.load().catch((err) => app.log.warn({ err }, "Could not load scheduled messages"));
    pluginModelProvidersReady = syncPluginModelProviders()
      .catch((err: unknown) => app.log.warn({ err }, "Could not add the plugins' model providers"));
    void syncPluginAgents();
    // 索引或连接缓慢，应用的备妥门不能被持有。
    void Promise.all([pluginServicesReady, pluginModelProvidersReady])
      .then(() => pluginServices.native.startPersistent(() => pluginServices.everyProject()))
      .catch((err: unknown) => app.log.warn({ err }, "Could not start app plugins"));
    // 开发中的目录在应用关闭时可能已经改变。
    void pluginDevelopment.sync({ refresh: true }).catch((err: unknown) => app.log.warn({ err }, "Could not watch the plugins in development"));
  });
  // compat：自β.5.12起，与内置的供应商连接从β.7和2026-12-31中删除。
  // 此人通过内置连接使用的供应商移动到其正式插件，该插件与应用同时出现：每个项目都打开插件，因为从市场中添加它，下一次发射的设置迁移会移动键和默认的插件。
  // 已经打开或关闭的插件，或移位尚未审查的版本，仍保留原样。
  async function moveVendorsToPlugins(): Promise<void> {
    if (pluginServices.safeMode) return;
    for (const [plugin, inUse] of Object.entries(vendorConnections)) {
      const versions = pluginServices.index.versions(plugin);
      if (!inUse() || versions.length !== 1 || !reviewedVendorPlugin(plugin, versions[0]!.version)) continue;
      if (pluginServices.grants.plugin(plugin)?.everyProject !== undefined) continue;
      try {
        await pluginServices.setEveryProject(plugin, true);
        app.log.info({ plugin }, "Turned on the vendor's plugin; its settings move to it at the next launch");
      } catch (err) {
        app.log.warn({ err, plugin }, "Could not turn on the vendor's plugin");
      }
    }
  }
  async function applyConversationModel(
    project: ProjectState,
    conversation: StoredConversation,
    selection: SetConversationModelRequest,
    authorize: () => Promise<void> = async () => {},
  ) {
    const accountProfiles = await conversations.accountProfiles(
      project,
      conversation,
    );
    const agentModel = isAgentRuntimeId(selection.provider)
      ? await agentRuntimes.model(
          selection.provider,
          selection.id,
          isAccountRuntimeId(selection.provider)
            ? (accountProfiles[selection.provider] ?? "system")
            : undefined,
        )
      : undefined;
    const model = agentModel
      ? undefined
      : await availableModel(selection.provider, selection.id);
    if (!model && !agentModel)
      throw Object.assign(new Error("Model is not available"), {
        statusCode: 400,
      });
    await authorize();
    const persist = () =>
      conversations.setModel(project, conversation, selection);
    // 会话运行一个智能体：移动到或从编码智能体开始在新会话中启动下一个消息。
    const current = agents.sessionRuntime(project.id, conversation.summary.id);
    if (agentModel || current)
      await agents.replaceSession(project.id, conversation.summary.id, persist);
    else
      await agents.setModel(project.id, conversation.summary.id, model!, persist);
    if (conversation.summary.messageCount > 0) {
      const itemId = randomUUID();
      events.publish(
        project.id,
        "conversation.model.changed",
        {
          item: {
            id: itemId,
            turnId: itemId,
            type: "modelChange",
            model: selection,
            name: agentModel?.name ?? model!.name,
          },
        },
        { conversationId: conversation.summary.id, turnId: itemId },
      );
    }
    if (agentModel) return nativeSettings(project, conversation, agentModel, accountProfiles);
    const levels = supportedReasoningLevels(model!);
    const stored = await conversations.reasoningLevel(project, conversation);
    const fallback = defaultReasoningLevel(
      project.workspacePath,
      piAgentDirectory,
    );
    return {
      ...(Object.values(accountProfiles).some((id) => id !== "system")
        ? { accountProfiles }
        : {}),
      model: selection,
      ...(levels.length
        ? { reasoningLevel: clampReasoningLevel(stored ?? fallback, levels) }
        : {}),
    } satisfies ConversationAgentSettings;
  }
  /** 对话时存储的编码智能体模型设置。 */
  async function nativeSettings(project: ProjectState, conversation: StoredConversation, model: AgentModel, accountProfiles: AccountProfileIds): Promise<ConversationAgentSettings> {
    const effort = nativeEffort(model, await conversations.nativeReasoningLevel(project, conversation, model));
    return {
      ...(Object.values(accountProfiles).some((id) => id !== "system") ? { accountProfiles } : {}),
      model: { provider: model.provider, id: model.id },
      ...(effort ? { nativeReasoningLevel: effort } : {}),
      ...await conversationFastMode(project, conversation, model),
    };
  }
  /** 快速模式，因为对话为这个模式存储，而模型仍然提供。 */
  async function conversationFastMode(project: ProjectState, conversation: StoredConversation, model: AgentModel | undefined): Promise<{ fastMode?: true }> {
    return model?.fastMode && await conversations.nativeFastMode(project, conversation, model) ? { fastMode: true } : {};
  }
  /** 快模式开始智能体的下一场会话，随它而开始；对话及其本土会话继续进行。 */
  async function applyConversationFastMode(project: ProjectState, conversation: StoredConversation, enabled: boolean) {
    const modelRef = await conversations.model(project, conversation);
    const model = modelRef && isAgentRuntimeId(modelRef.provider)
      ? await agentRuntimes.model(modelRef.provider, modelRef.id, isAccountRuntimeId(modelRef.provider) ? await conversations.accountProfileId(project, conversation, modelRef.provider) : undefined)
      : undefined;
    if (!modelRef || !model?.fastMode)
      throw Object.assign(new Error("Fast mode is not available for this model"), { statusCode: 400 });
    await agents.replaceSession(project.id, conversation.summary.id, () =>
      conversations.setNativeFastMode(project, conversation, model, enabled));
    return model;
  }
  async function applyConversationReasoning(
    project: ProjectState,
    conversation: StoredConversation,
    levelInput: string,
    authorize: () => Promise<void> = async () => {},
    expected?: AgentModelRef,
  ) {
    const modelRef = await conversations.model(project, conversation);
    if (!modelRef)
      throw Object.assign(new Error("Select a model before changing reasoning"), {
        statusCode: 409,
      });
    if (
      expected &&
      (expected.provider !== modelRef.provider || expected.id !== modelRef.id)
    )
      throw new Error("Model changed; refresh the settings");
    if (isAgentRuntimeId(modelRef.provider)) {
      const model = await agentRuntimes.model(
        modelRef.provider,
        modelRef.id,
        isAccountRuntimeId(modelRef.provider)
          ? await conversations.accountProfileId(
              project,
              conversation,
              modelRef.provider,
            )
          : undefined,
      );
      if (!model?.nativeReasoningLevels?.includes(levelInput))
        throw Object.assign(
          new Error("Reasoning level is not available for this model"),
          { statusCode: 400 },
        );
      await authorize();
      await agents.replaceSession(project.id, conversation.summary.id, () =>
        conversations.setNativeReasoningLevel(
          project,
          conversation,
          model,
          levelInput,
        ),
      );
      return { level: levelInput };
    }
    const model = await availableModel(modelRef.provider, modelRef.id);
    const level = parseReasoningLevel(levelInput);
    if (!model || !level || !supportedReasoningLevels(model).includes(level))
      throw Object.assign(
        new Error("Reasoning level is not available for this model"),
        { statusCode: 400 },
      );
    await authorize();
    const active = await agents.setReasoningLevel(
      project.id,
      conversation.summary.id,
      level,
      () => {
        conversations.setReasoningLevel(project, conversation, level);
      },
    );
    return { level: active ?? level };
  }
  const conversationSettingChanges = new Set<string>();
  async function withConversationSettings<T>(project: ProjectState, conversation: StoredConversation, work: () => Promise<T>): Promise<T> {
    const key = `${project.id}:${conversation.summary.id}`;
    if (conversationSettingChanges.has(key)) throw new Error("Conversation settings are changing; try again");
    conversationSettingChanges.add(key);
    try { return await work(); } finally { conversationSettingChanges.delete(key); }
  }
  function changeConversationModel(project: ProjectState, conversation: StoredConversation, selection: SetConversationModelRequest, authorize?: () => Promise<void>) {
    return withConversationSettings(project, conversation, async () => {
      const settings = await applyConversationModel(project, conversation, selection, authorize);
      events.publish(project.id, "conversation.settings.changed", { settings }, { conversationId: conversation.summary.id });
      return settings;
    });
  }
  function changeConversationReasoning(project: ProjectState, conversation: StoredConversation, level: string, authorize?: () => Promise<void>, expected?: AgentModelRef) {
    return withConversationSettings(project, conversation, async () => {
      const result = await applyConversationReasoning(project, conversation, level, authorize, expected);
      const model = (await conversations.model(project, conversation))!;
      const accountProfiles = await conversations.accountProfiles(project, conversation);
      const settings: ConversationAgentSettings = { model, accountProfiles, ...(isAgentRuntimeId(model.provider) ? { nativeReasoningLevel: result.level, ...await conversationFastMode(project, conversation, agentRuntimes.cachedModel(model.provider, model.id, isAccountRuntimeId(model.provider) ? accountProfiles[model.provider] ?? "system" : undefined)) } : { reasoningLevel: parseReasoningLevel(result.level)! }) };
      events.publish(project.id, "conversation.settings.changed", { settings }, { conversationId: conversation.summary.id });
      return result;
    });
  }
  function changeConversationFastMode(project: ProjectState, conversation: StoredConversation, enabled: boolean) {
    return withConversationSettings(project, conversation, async () => {
      const model = await applyConversationFastMode(project, conversation, enabled);
      const settings = await nativeSettings(project, conversation, model, await conversations.accountProfiles(project, conversation));
      events.publish(project.id, "conversation.settings.changed", { settings }, { conversationId: conversation.summary.id });
      return settings;
    });
  }
  async function conversationPluginSettings(project: ProjectState, conversation: StoredConversation) {
    const profiles = await conversations.accountProfiles(project, conversation);
    // 尚未设置的对话账户是指系统，而不是新对话的账户默认。
    for (const id of ACCOUNT_RUNTIME_IDS) profiles[id] ??= "system";
    const runtime = await getModelRuntime();
    const loading = catalogRefresh.schedule(runtime);
    const available = resolveModels(runtime, (await runtime.getAvailable()).filter((model) => providerEnabled(model.provider))).filter((model) => providerModelSettings.isVisible(model));
    const native = await agentRuntimes.models(profiles);
    const models = [
      ...available.map((model) => ({ provider: model.provider, id: model.id, name: model.name, providerName: runtime.getProvider(model.provider)?.name ?? model.provider, levels: supportedReasoningLevels(model) as string[] })),
      ...native.models.map((model) => ({ provider: model.provider, id: model.id, name: model.name, providerName: model.providerName, levels: model.nativeReasoningLevels ?? [] })),
    ];
    const selected = await conversations.model(project, conversation);
    const nativeModel = selected && native.models.find((m) => m.provider === selected.provider && m.id === selected.id);
    const model = selected && available.find((m) => m.provider === selected.provider && m.id === selected.id);
    const level = nativeModel ? nativeEffort(nativeModel, await conversations.nativeReasoningLevel(project, conversation, nativeModel)) : model ? effectiveReasoningLevel(model, await conversations.reasoningLevel(project, conversation), defaultReasoningLevel(project.workspacePath, piAgentDirectory)) : undefined;
    return { models: models.slice(0, 500), ...(selected ? { model: selected } : {}), ...(level ? { level } : {}), busy: agents.isProjectBusy(project.id), loading: Boolean(loading.length || native.loading.length), truncated: models.length > 500 };
  }
  pluginServices.native.serveSessions(new PluginSessions({
    projects, conversations, agents, events,
    settings: conversationPluginSettings,
    changeModel: changeConversationModel,
    changeReasoning: changeConversationReasoning,
    prepare: async (project, conversation) => {
      const selected = await conversations.model(project, conversation);
      if (selected && !modelProviderEnabled(selected.provider)) throw new Error("The selected provider is disabled. Enable it in Settings to continue.");
      if (!selected && !agents.sessionRuntime(project.id, conversation.summary.id) && !await startConversationOnDefault(project, conversation)) throw new Error("Choose a model in OhMyGame first");
      if (project.pluginType) {
        const ready = await pluginServices.projectReady(project.workspacePath, project.pluginType.id, "en");
        if (!ready.ready) throw new Error(ready.message ?? "Finish setting up this project in its panel first");
      }
    },
    sent: (project, conversation, text) => {
      void projects.touch(project.id).catch((err: unknown) => app.log.warn({ err }, "Could not update plugin project activity"));
      const titled = conversations.setInitialTitle(project, conversation.summary.id, text);
      if (titled) publishConversationRenamed(titled);
    },
  }));
  registerAuth(app, options);
  // 插件商店：安装什么，人物的决定，以及签名的发行。
  const storeReply = (reply: { code(status: number): { send(body: unknown): unknown } }, cause: unknown) =>
    reply.code(cause instanceof PluginReleaseError || cause instanceof PluginConfigurationError ? 400 : 409).send({ error: cause instanceof Error ? cause.message : String(cause) });
  // 捆绑插件在应用保存的地方进行索引，并在程序启动时回来，所以它们只关闭。
  const bundledPluginEntry = (root: string) => {
    if (!bundledPlugins) return false;
    const inside = path.relative(bundledPlugins, root);
    return !!inside && !inside.startsWith("..") && !path.isAbsolute(inside);
  };
  /** 插件的“ 技能”，由他们在软件包中的路径来选择。 */
  const storeSkills = (entry: PluginIndexEntry) => entry.skills.map(({ name, description, path: file }) => ({ id: path.posix.normalize(file), name, description }));
  /** 一个插件（`publisher/name`，其最新版本），作为读取技能的路径需要它。 */
  const storeSkillOwner = async (id: string) => {
    if (!isPluginId(id)) return undefined;
    await pluginServices.ready();
    const entry = pluginServices.index.get(id);
    return entry && { plugin: { id, skills: storeSkills(entry) }, root: entry.root };
  };
  /** 仅复制安装的应用：从其它地方索引的同一ID不是它带来的。 */
  const preinstalledFields = (entry: PluginIndexEntry) => {
    const origin = preinstalledPlugins.origin(entry.id, entry.version, entry.digest);
    const inside = path.relative(pluginServices.packagesDirectory, entry.root);
    return origin && inside && !inside.startsWith("..") && !path.isAbsolute(inside) ? { preinstalled: true, origin } : {};
  };
  /**
   * 作曲家提供的插件可以提及， `plugin://name@publisher`。
   * 有了一个项目，那些适合它的人，每个项目都标在它关闭时；提到一个打开它。
   * 没有了，像Home提供的，那些不添加项目类型（类型菜单选取）的人，除非他们在每个项目上都加入，否则就标记掉。
   */
  const mentionablePlugins = async (locale: string | undefined, project?: ProjectState): Promise<ConversationCapabilities["plugins"]> => {
    await pluginServices.ready();
    const resolved = project ? await pluginServices.resolve(project.workspacePath).catch(() => undefined) : undefined;
    const states = resolved?.ok ? resolved.plugins : [];
    const kind = project ? projectKindOf(project) : undefined;
    return [...new Set(pluginServices.index.entries().map((entry) => entry.id))].sort().flatMap((id) => {
      const entry = pluginServices.index.get(id);
      const grant = pluginServices.grants.plugin(id);
      if (!entry || pluginApiIssue(entry.manifest) || grant?.enabled === false) return [];
      const state = states.find((item) => item.id === id);
      if (kind ? !state?.providesType && !appWidePluginSuits(entry.manifest.appliesTo, kind) : entry.manifest.contributes?.projectTypes?.length) return [];
      const missing = missingGrants(capabilityGrants(entry.manifest), grant?.allowed ?? []);
      const on = project ? state?.status === "active" : pluginServices.onInEveryProject(id) && !missing.length;
      // 一个项目提供它里面的东西；家庭也提供一个新的项目会开的门。
      if (project && !on) return [];
      const text = (value: string) => localizePluginString(entry, value, locale === "zh-CN" ? "zh-CN" : "en");
      const [publisher, name] = id.split("/") as [string, string];
      const { appliesTo, icon, categories, contributes } = entry.manifest;
      return [{
        id,
        name,
        roles: pluginRoles({ adds: manifestAdds(contributes), categories }),
        displayName: text(entry.manifest.displayName),
        description: text(entry.manifest.description),
        marketplaceId: publisher,
        marketplaceDisplayName: publisher === "ohmygame" ? "OhMyGame" : publisher,
        ...(icon ? { icon: { type: "asset" as const, path: icon }, iconRevision: entry.digest } : {}),
        ...(appliesTo ? { appliesTo, projectTypes: PROJECT_TYPE_IDS.filter((type) => pluginAppliesTo(appliesTo, type)) } : {}),
        ...(on ? {} : { off: true as const, ...(missing.length ? { asks: missing } : {}) }),
      }];
    });
  };
  /** 已安装的插件中包含的名称。 */
  const mentionEntry = ({ marketplaceId, name }: PluginMention) => {
    const id = `${marketplaceId}/${name}`;
    return isPluginId(id) ? pluginServices.index.get(id) : undefined;
  };
  /** 提示的提及，每个插件都打开一次，应用会用个人语言显示插件的名称，所以要么留下，也可以和出版商一起使用，要么在另一个插件共享时，采件人会添加 ID。 */
  const validateMentions = async (mentions: readonly PluginMention[]): Promise<PluginMention[]> => {
    await pluginServices.ready();
    const validated: PluginMention[] = [];
    for (const mention of mentions) {
      const entry = mentionEntry(mention);
      if (!entry) throw new Error(`Plugin ${mention.displayName} is not installed`);
      if (pluginServices.grants.plugin(entry.id)?.enabled === false) throw new Error(`Plugin ${mention.displayName} is disabled`);
      const names = (["en", "zh-CN"] as const).map((locale) => localizePluginString(entry, entry.manifest.displayName, locale));
      if (!validated.some((other) => other.name === mention.name && other.marketplaceId === mention.marketplaceId)) {
        const labels = names.flatMap((name) => [name, `${name} (${mention.marketplaceId})`, `${name} (${entry.id})`]);
        validated.push({ name: mention.name, marketplaceId: mention.marketplaceId, displayName: labels.includes(mention.displayName) ? mention.displayName : names[0]! });
      }
    }
    return validated;
  };
  const pluginMarketSettings = new PluginMarketSettingsStore(dataDirectory, options.pluginIndexUrl || undefined);
  const pluginMarket = new PluginMarket({
    url: options.pluginIndexUrl,
    directory: path.dirname(pluginServices.packagesDirectory),
    ...(options.pluginSourceNetwork ? { fetch: options.pluginSourceNetwork.fetch } : {}),
    ...(options.pluginMarketKeys ? { keys: options.pluginMarketKeys } : {}),
  });
  const pluginSources = new PluginSources(pluginServices, path.join(path.dirname(pluginServices.packagesDirectory), "origins.json"), options.pluginSourceNetwork, pluginMarket);
  const pluginDevelopment = new PluginDevelopment(pluginServices, pluginSources, options.pluginDevelopmentSettleMs === undefined ? {} : { settleMs: options.pluginDevelopmentSettleMs });
  // 添加或取消开发中的插件开始或停止查看其目录。
  pluginServices.onChange(() => void pluginDevelopment.sync().catch(() => undefined));
  // 最后一个检查，由启动检查共享，并在它之后几分钟内打开每个插件页。
  const pluginUpdates = {
    last: undefined as { at: number; result: Promise<PluginSourceUpdate[]> } | undefined,
    check(): Promise<PluginSourceUpdate[]> {
      if (!this.last || Date.now() - this.last.at > PLUGIN_UPDATE_CHECK_REUSE_MS)
        this.last = { at: Date.now(), result: pluginSources.updates().catch(() => []) };
      return this.last.result;
    },
  };
  const pluginSourceBody = {
    type: "object",
    required: ["type"],
    oneOf: [
      {
        required: ["id", "version"], additionalProperties: false,
        properties: { type: { const: "market" }, id: { type: "string", minLength: 3, maxLength: 300 }, version: { type: "string", minLength: 1, maxLength: 256 } },
      },
      {
        required: ["url"], additionalProperties: false,
        properties: { type: { const: "github" }, url: { type: "string", minLength: 1, maxLength: 500 }, commit: { type: "string", pattern: "^[0-9a-f]{40}$" } },
      },
      {
        required: ["path"], additionalProperties: false,
        properties: { type: { const: "directory" }, path: { type: "string", minLength: 1, maxLength: 4096 }, development: { const: true } },
      },
    ],
  } as const;
  const pluginDigest = { type: "string", pattern: "^[0-9a-f]{64}$" } as const;
  const pluginLocaleQuery = { type: "object", additionalProperties: false, properties: { locale: { type: "string", maxLength: 16 } } } as const;
  const sourceReply = (reply: FastifyReply, cause: unknown) => {
    if (cause instanceof PluginSourceError) return reply.code(cause.statusCode).send({ error: cause.message, ...(cause.code ? { code: cause.code } : {}) });
    throw cause;
  };
  app.addContentTypeParser("application/gzip", { parseAs: "buffer", bodyLimit: PLUGIN_ARCHIVE_MAX_BYTES }, (_request, body, done) => done(null, body));
  // 插件的页面：由自己的服务器服务，服务器从显示的第一个面板开始。
  let pluginUi: Promise<PluginUiServer> | undefined;
  const pluginUiServer = () => {
    pluginUi ??= pluginServices.ready().then(() => startPluginUiServer({
      index: pluginServices.index,
      sdkDirectory: options.pluginUiDirectory ?? path.join(repositoryRoot, "packages", "plugin-ui"),
      frameAncestors: options.pluginFrameAncestors ?? options.allowedOrigins ?? [],
      ...(options.pluginUiPort ? { port: options.pluginUiPort } : {}),
      projectCopy: async (projectId, id) => {
        const project = projects.get(projectId);
        const entry = project && await pluginServices.projectPlugin(project.workspacePath, id).catch(() => undefined);
        return entry?.source === "project" ? { root: entry.root, manifest: entry.manifest } : undefined;
      },
      draftPackage: async (setupId) => {
        const runtime = await pluginSetup.draftRuntimeOf(setupId);
        return runtime && { root: runtime.entry.root, manifest: runtime.entry.manifest };
      },
    }));
    pluginUi.catch(() => (pluginUi = undefined));
    return pluginUi;
  };
  const pageStorage = new PluginPageStorage();
  const projectStorage = (project: ProjectState) => project.storagePath ?? path.dirname(project.workspacePath);
  /** 一个项目显示的页面； `root` 是它的文件请求到达的目录，除非它另有说明，属于项目自己的。 */
  type PagePanel = Pick<ProjectPanel, "id" | "plugin" | "version" | "title" | "area" | "capabilities" | "commands"> & { root?: string };
  /**
   * 每个页面都显示一个项目，可能要它的主机做一些事情：插件的面板，然后在一个插件构建器的工作区，它的草稿，其文件是工作区的操场。
   */
  const pagePanels = async (project: ProjectState, locale: "en" | "zh-CN" = "en"): Promise<PagePanel[]> => [
    ...await pluginServices.panels(project.workspacePath, locale),
    ...await draftPagePanels(project, locale),
  ];
  /** 草稿的面板在工作区；他们的页面通过自己的路线（`/plugins/setup-sessions/:id/page-commands`）运行草稿的命令。 */
  const draftPagePanels = async (project: ProjectState, locale: "en" | "zh-CN") => project.type === "plugin"
    ? (await pluginSetup.draftPanels(project.id, locale)).map(({ playground, ...panel }) => ({ ...panel, root: playground }))
    : [];
  /**
   * 在页面的项目模块中，重新询问其导入时：仅在项目使用该插件时，才会在该版本（任何草稿），并读取其文件，目录现在会声明其显示内容。
   */
  const pageModules = (projectId: string, plugin: string, version: string | undefined) => async () => {
    const [publisher, name] = plugin.split("/") as [string, string];
    const found = await pagePluginFiles({ projectId, publisher, name }, "read");
    if (!found || (version !== undefined && found.version !== version)) return undefined;
    const manifest = version === undefined
      ? (await pluginSetup.draftRuntime(projectId, { fresh: true }))?.entry.manifest
      : (await pluginServices.projectPlugin(found.project.workspacePath, plugin).catch(() => undefined))?.manifest;
    const folders = ownedFolders(manifest?.ui?.projectModules);
    return folders.length ? { root: found.root, folders } : undefined;
  };
  const usageIndex = new UsageIndex(() => projects.list());
  // 插件页可能读到它的项目，每个都以它自己的能力为后盾。
  const pagePluginData = async (params: { projectId: string; publisher: string; name: string }, need: "project.history" | "project.usage" | "models" | "library" | "media") => {
    const project = projects.get(params.projectId);
    if (!project) return undefined;
    const id = `${params.publisher}/${params.name}`;
    const panel = (await pagePanels(project)).find((item) => item.plugin === id);
    return panel?.capabilities[need] ? project : undefined;
  };
  // 插件页面使用其项目文件。app的帧拒绝一个没有 `project.files` 的页面；此选项将保存到这里的其它任何文件。
  const pluginFileBase = "/projects/:projectId/plugin-files/:publisher/:name";
  const pagePluginFiles = async (params: PluginFileParams, need: "read" | "write") => {
    const project = projects.get(params.projectId);
    if (!project) return undefined;
    const id = `${params.publisher}/${params.name}`;
    const panel = (await pagePanels(project)).find((item) => item.plugin === id);
    const allowed = panel?.capabilities["project.files"];
    if (allowed !== "write" && allowed !== need) return undefined;
    // 项目的目录只代表它，而它是其中的一个，永远不能成为项目的一个链接。
    if (panel!.root && !(await lstat(panel!.root).catch(() => undefined))?.isDirectory()) return undefined;
    // 它在项目中留下的目录，在一个智能体工作时它的页面可能会改变（`pendingWrites`）。
    const owned = panel!.root ? [] : ownedFolders((await pluginServices.projectPlugin(project.workspacePath, id).catch(() => undefined))?.manifest.projectFiles);
    return { project, id, version: panel!.version, root: panel!.root ?? project.workspacePath, owned };
  };
  // 页面写到自己的目录，而项目正忙于等待，。
  const pendingWrites = new PluginPendingWrites({
    projects: () => projects.list(),
    project: (id) => projects.get(id),
    busy: (project) => pluginWrites.busy(project),
    allowed: async (project, id) => {
      const [publisher, name] = id.split("/") as [string, string];
      const found = await pagePluginFiles({ projectId: project.id, publisher, name }, "write");
      return !!found && found.root === project.workspacePath;
    },
    run: async (project, plugin, title, apply) => { await pluginWrites.run(project, { plugin, action: "files:pending", title, inPlace: true }, apply); },
    write: async (project, file, contents) => { await writePluginFile(project.workspacePath, file, contents); },
    remove: (project, file) => deletePluginFile(project.workspacePath, file),
    warn: (err, message) => app.log.warn({ err }, message),
  });
  // 插件命令，以及插件在轮次外改变的历史。
  const pluginChangeReply = (reply: { code(status: number): { send(body: unknown): unknown } }, cause: unknown) => {
    if (cause instanceof PluginChangeError || cause instanceof ProjectWriteError || cause instanceof PluginToolSchemaError || cause instanceof PluginCommandInputError || cause instanceof PageToolError) return reply.code(cause.statusCode).send({ error: cause.message });
    if (cause instanceof ExtensionHostError) return reply.code(cause.code === "unavailable" ? 409 : 503).send({ error: cause.message, code: cause.code });
    if (cause instanceof PublishError) return reply.code(cause.statusCode).send({ error: cause.message });
    throw cause;
  };
  registerCheckpointRoutes(app, {
    store: checkpoints,
    snapshot: snapshotWorkspace, settle: (project) => pluginWrites.settle(project), writes: projectWrites, projects, conversations, agents, previews, events, history: checkpointHistory,
    pageToolRunning: (projectId, plugin, panel) => pageTools.running(projectId, plugin, panel),
    busy: projectWorking,
  });
  // 个人对每个项目的指示，以及 OhMyGame 在每种项目中告诉智能体，用于设置 QQ智能体 QQ指令。
  const agentInstructionsView = async (): Promise<AgentInstructionsView> => {
    const [custom, problem] = await Promise.all([agentInstructions.get(), agentInstructions.problem()]);
    return {
      maxCharacters: await agentInstructions.maxCharacters(),
      custom,
      ...(problem ? { problem } : {}),
      builtIn: BUILT_IN_INSTRUCTION_TYPES.map((type) => ({
        type,
        // 启动时的普通项目：启用其网页预览。
        text: appendSystemPromptForProject(type === "general" ? { type, webPreviewEnabled: true } : { type }).join("\n\n"),
      })),
    };
  };
  const exampleErrorReply = (request: FastifyRequest, reply: FastifyReply, cause: unknown) => {
    if (!(cause instanceof ExampleError)) throw cause;
    if (cause.code) request.log.warn({ err: cause }, "Could not prepare example");
    return reply.code(cause.statusCode).send({ error: cause.message, code: cause.code });
  };
  registerWorkflowRoutes(app, id=>projects.get(id),workflow,business,id=>agents.isProjectBusy(id)||projectWorking(id),addingTargets);
  const finishUnrealTasks = registerUnreal(app, id => projects.get(id), id => agents.isProjectBusy(id) || projectWorking(id), business, canvasStore, workflow);
  registerWeChat(app, id => projects.get(id), id => agents.isProjectBusy(id) || projectWorking(id), business,workflow);
  const projectActivity = () => ({
    activity: agents.projectActivity(),
    names: projects.list().map(({ id, name, nameSource }) => ({ id, name, nameSource })),
  });
  // 事件流会一直打开直到客户端离开，所以 app.close () 会等待它们。关闭结束每个流，在服务器停止前释放它的订阅和心跳。
  const eventStreams = new Set<() => void>();
  const openEventStream = (request: FastifyRequest, reply: FastifyReply) => {
    for (const [name, value] of Object.entries(reply.getHeaders())) {
      if (value !== undefined) reply.raw.setHeader(name, value);
    }
    reply.hijack();
    reply.raw.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    reply.raw.write(": connected\n\n");
    /** 使溪流保持生命，直到两边都关闭，然后叫解脱。 */
    return (release: () => void) => {
      const heartbeat = setInterval(() => reply.raw.write(": heartbeat\n\n"), 15_000);
      const close = () => {
        if (!eventStreams.delete(close)) return;
        clearInterval(heartbeat);
        release();
        reply.raw.end();
      };
      eventStreams.add(close);
      request.raw.once("close", close);
    };
  };
  app.addHook("preClose", async () => {
    examples.stopDownloads();
    for (const close of [...eventStreams]) close();
  });
  const watchCanvas = createCanvasWatches();
  /** 在项目文件开始前，让我们先检查一下应用所持有的所有文件。 */
  async function forgetProject(project: ProjectState): Promise<void> {
    await previews.forget(project);
    gameTuning.forget(project);
    agents.forgetProject(project.id);
    conversations.forget(project);
    for (const [key, driver] of agentPlaytests) {
      if (!key.startsWith(`${project.id}:`)) continue;
      await driver.cleanup();
      agentPlaytests.delete(key);
    }
    closePluginGame(project.id);
    await conversationImages.removeProject(project.id);
    await canvasStore.cancelProject(project.id);
    await canvasStore.waitForProject(project.id);
    // 仍然在被带入的快照会写到即将删除的目录中。
    await checkpoints.settled(project);
    await pluginServices.closeProject(project.workspacePath).catch(() => {});
    fileWatches.close(project.workspacePath);
  }
  function removeProject(project: ProjectState, keep = false) {
    return projectWrites.exclusive(project.id, async () => {
      const release = await pluginServices.hosts.editors.guardRemoval(project.workspacePath);
      try {
        await forgetProject(project);
        if (keep) return await projects.remove(project.id);
        await projects.delete(project.id);
      } finally {
        release();
      }
    });
  }
  registerCommunityRoutes(app, publisher, projects);
  registerMediaRoutes(app, {
    projects, sources: librarySources,
    addFromSource: (projectId, source, item, signal) => assetSearch.addFromSource({ projectId, workspacePath: projects.get(projectId)!.workspacePath }, source, item, signal),
  });
  registerModelThumbnailRoutes(app, path.join(dataDirectory, "cache", "model-thumbnails"), projects);
  const providerSummaries = async (locale: PluginLocale = "en") => {
    await pluginModelProvidersReady;
    await pluginModelProviders.settled();
    const [piProviders, customProviders] = await Promise.all([
      modelAuth.providers(),
      providerModelSettings.customProviderCatalog(),
    ]);
    const customModels = new Map(customProviders.map((provider) => [provider.id, provider]));
    const customImageProviders = new Set(customProviders
      .filter((provider) => CUSTOM_IMAGE_MODEL_APIS.some((api) => api === provider.api)).map((provider) => provider.id));
    const image = openAIImages.get();
    const providers = piProviders
      .map((provider) => {
        const custom = customModels.get(provider.id);
        const plugin = pluginModelProviders.info(provider.id, locale);
        const imageConfigured = provider.id === "openai" && (image.mode === "separate" ? image.configured : image.mode === "connection" && provider.configured && provider.credentialType !== "oauth");
        const configured = provider.configured || imageConfigured;
        return {
          ...provider,
          // 设置在插件的页面上，而不是在这里签名。
          ...(plugin ? { name: pluginModelProviders.title(provider.id, locale) ?? provider.name, methods: [], plugin } : {}),
          configured,
          ...(provider.id === "openai" ? { languageConfigured: provider.configured, imageConfigured } : {}),
          enabled: providerEnabled(provider.id),
          custom: providerModelSettings.isCustom(provider.id),
          ...(custom?.preset ? { preset: custom.preset } : {}),
          status: configured ? "connected" as const : "not_configured" as const,
          capabilities: plugin ? pluginModelProviders.capabilities(provider.id)
            : custom?.modelConfigurationVersion === 2
            ? [...new Set(custom.models.flatMap(modelUsageList))]
            : provider.id === "openrouter"
            ? ["language", "image", "video"] as const
            : provider.id === "openai" || customImageProviders.has(provider.id) ? ["language", "image"] as const : ["language"] as const,
        };
      })
      .sort((left, right) => left.name.localeCompare(right.name));
    // 插件的提供者等待它的键尚未进入模型运行时间。
    const pluginProviders = pluginModelProviders.list()
      .filter((item) => !piProviders.some((provider) => provider.id === item.id) && !waitingVendorProvider(item.id))
      .map((item) => ({
        // 仅让媒体从未加入模式运行时间的游戏：它的关键就是它所需要的一切。
        id: item.id, name: pluginModelProviders.title(item.id, locale) ?? item.id, configured: item.configured,
        enabled: providerEnabled(item.id), custom: false, status: item.configured ? "connected" as const : "not_configured" as const,
        methods: [], capabilities: pluginModelProviders.capabilities(item.id), plugin: pluginModelProviders.info(item.id, locale)!,
      }));
    const directProviders = [...pluginProviders, ...native3DProviders.filter(([id]) => !retiredNative3D.includes(id)).map(([id, name, settings]) => ({
      id, name, enabled: providerEnabled(id), custom: false, configured: settings.get().configured,
      status: settings.get().configured ? "connected" as const : "not_configured" as const,
      methods: [{ type: "api_key" as const, label: `${name} API key` }],
      credentialType: "api_key" as const, capabilities: ["3d"] as const,
    })), ...(options.seedanceSettingsMigrated ? [] : SEEDANCE_PROVIDER_IDS).map((providerId) => {
      const definition = SEEDANCE_PROVIDERS[providerId];
      const configured = seedanceSettings.get(providerId).configured;
      return {
        id: definition.id,
        name: definition.name,
        configured,
        enabled: providerEnabled(providerId),
        custom: false,
        status: configured ? "connected" as const : "not_configured" as const,
        methods: [{ type: "api_key" as const, label: `${definition.name} API key` }],
        credentialType: "api_key" as const,
        capabilities: providerId === "volcengine-ark" ? ["image", "video"] as const : ["video"] as const,
      };
    }), ...(options.minimaxSettingsMigrated ? [] : MINIMAX_PROVIDER_IDS).map((providerId) => {
      const definition = MINIMAX_PROVIDERS[providerId];
      const configured = minimaxSettings.get(providerId).configured;
      return {
        id: definition.id,
        name: definition.name,
        configured,
        enabled: providerEnabled(providerId),
        custom: false,
        status: configured ? "connected" as const : "not_configured" as const,
        methods: [{ type: "api_key" as const, label: `${definition.name} API key` }],
        credentialType: "api_key" as const,
        capabilities: ["video"] as const,
      };
    }), ...(mediaMigrations.doubao ? [] : [{
      id: DOUBAO_SPEECH_PROVIDER_ID,
      name: DOUBAO_SPEECH_PROVIDER_NAME,
      configured: doubaoVoiceSettings.get().configured,
      enabled: providerEnabled(DOUBAO_SPEECH_PROVIDER_ID),
      custom: false,
      status: doubaoVoiceSettings.get().configured ? "connected" as const : "not_configured" as const,
      methods: [{ type: "api_key" as const, label: `${DOUBAO_SPEECH_PROVIDER_NAME} API key` }],
      credentialType: "api_key" as const,
      capabilities: ["audio"] as const,
    }]), ...(mediaMigrations.elevenlabs ? [] : [{
      id: "elevenlabs",
      name: ELEVENLABS_PROVIDER_NAME,
      configured: Boolean(elevenLabsSettings.key()),
      enabled: providerEnabled("elevenlabs"),
      custom: false,
      status: elevenLabsSettings.key() ? "connected" as const : "not_configured" as const,
      methods: [{ type: "api_key" as const, label: `${ELEVENLABS_PROVIDER_NAME} API key` }],
      credentialType: "api_key" as const,
      capabilities: ["audio"] as const,
    }])];
    // Cloud quota/catalog 校验需要数十秒。重新刷新背景并服务最后已知的快照，因此打开设置不会等待云服务。
    void cloudModels.refresh();
    const codex = codexImages.summarySnapshot(providerEnabled("codex-cli"));
    return [...providers, ...directProviders, codex, ...cloudModels.providersSnapshot(providerEnabled)].sort((left, right) => left.name.localeCompare(right.name));
  };
  registerUsageRoutes(app, usageIndex, () => providerSummaries());
  registerDiagnosticsRoutes(app, {
    logDirectory: options.logDirectory,
    summary: async () => {
      const [providers, agents, installed, projectTypes] = await Promise.all([
        diagnosticSection(async () => (await providerSummaries()).filter((provider) => provider.configured)
          .map(({ id, enabled, custom, capabilities }) => ({ id, enabled: enabled !== false, custom: custom === true, capabilities }))),
        diagnosticSection(async () => (await agentRuntimes.statuses())
          .map(({ id, enabled, installed, version, auth }) => ({ id, enabled, installed, ...(version ? { version } : {}), auth: auth.status }))),
        diagnosticSection(async () => {
          await pluginServices.ready();
          return [
            ...[...new Set(pluginServices.index.entries().map((entry) => entry.id))].flatMap((id) => {
              const entry = pluginServices.index.get(id);
              return entry ? [{ id, version: entry.version, enabled: pluginServices.grants.plugin(id)?.enabled !== false, everyProject: pluginServices.onInEveryProject(id), ...(entry.manifest.beta ? { beta: true } : {}) }] : [];
            }),
          ];
        }),
        diagnosticSection(() => {
          const counts: Record<string, number> = {};
          for (const project of projects.list()) counts[project.type] = (counts[project.type] ?? 0) + 1;
          return counts;
        }),
      ]);
      return { providers, agents, plugins: installed, projects: projectTypes };
    },
  });
  registerOpenAIImageRoutes(app, openAIImages, imageConnection, options.modelDiscoveryFetch);
  registerProviderSettingsRoutes(app, {
    providerSummaries,
    providerModelSettings,
    catalogRefresh,
    getModelRuntime,
    projects,
    agents,
    modelDiscoveryFetch: options.modelDiscoveryFetch,
    native3DProviders,
    retiredNative3D,
    elevenlabsSettingsMigrated: mediaMigrations.elevenlabs,
    doubaoSettingsMigrated: mediaMigrations.doubao,
    openAIEndpoint,
    seedanceSettings,
    minimaxSettings,
    minimaxSettingsMigrated: options.minimaxSettingsMigrated,
    seedanceSettingsMigrated: options.seedanceSettingsMigrated,
    doubaoVoiceSettings,
    syncOpenAIEndpoint,
    openAIImages,
    doubaoSpeechProvider,
    providerEnabled,
    cloudModels,
    modelAuth,
    pluginModelProviders,
  });
  // 模型是一款与自己没有任何用途的对话，按拾取者的顺序：保存的默认， Pi 的首选模型，然后是第一个编码智能体的。
  async function defaultPiModel(): Promise<RuntimeModel | undefined> {
    const runtime = await getModelRuntime();
    return preferredAgentModel(
      resolveModels(runtime, (await runtime.getAvailable()).filter((model) => providerEnabled(model.provider) && providerModelSettings.isVisible(model))),
      undefined,
      configuredDefaultModel(dataDirectory, piAgentDirectory),
    );
  }
  async function firstAgentModel(): Promise<AgentModelRef | undefined> {
    const first = (await agentRuntimes.models()).models[0];
    return first && { provider: first.provider, id: first.id };
  }
  /** 给一个没有模特儿的对话一个新的对话开始，努力和核算。 */
  async function startConversationOnDefault(project: ProjectState, conversation: StoredConversation): Promise<AgentModelRef | undefined> {
    const defaults = agentRuntimes.settings.defaultModel();
    const native = defaults ? await agentRuntimes.model(defaults.model.provider, defaults.model.id) : undefined;
    const pi = native ? undefined : await defaultPiModel();
    const model = native ? defaults!.model : pi ? { provider: pi.provider, id: pi.id } : await firstAgentModel();
    if (!model) return undefined;
    conversations.setModel(project, conversation, model);
    if (pi) conversations.setReasoningLevel(project, conversation, effectiveReasoningLevel(pi, undefined, defaultReasoningLevel(dataDirectory, piAgentDirectory)));
    if (isAccountRuntimeId(model.provider)) conversations.setAccountProfile(project, conversation, model.provider, agentRuntimes.settings.get(model.provider).defaultProfileId ?? "system");
    if (native && defaults?.nativeReasoningLevel && native.nativeReasoningLevels?.includes(defaults.nativeReasoningLevel)) {
      conversations.setNativeReasoningLevel(project, conversation, model, defaults.nativeReasoningLevel);
    }
    return model;
  }
  registerAgentRuntimeRoutes(app, { agentRuntimes, projects, agents });
  app.addHook("onListen", async () => {
    const address = app.server.address();
    if (address && typeof address === "object") await externalMcp.listening(`http://127.0.0.1:${address.port}${EXTERNAL_MCP_PATH}`);
  });
  app.addHook("onClose", async () => {
    // 一步失败不能让智能体，他们的 CLIs 或预览服务器运行，所以其余的仍然运行。
    const failures: unknown[] = [];
    const step = async (run: () => unknown) => {
      try {
        await run();
      } catch (err) {
        failures.push(err);
        app.log.warn({ err }, "A step of closing the daemon failed");
      }
    };
    await step(() => pendingWrites.stop());
    await step(() => pluginMediaProviders.close());
    await step(() => pluginServices.native.stopPersistent());
    await step(() => limitContinuations.close());
    await step(() => scheduledMessages.close());
    // 索引写入插件存储并重新启动会话；它会在关闭前完成。
    await step(() => pluginServicesReady);
    await step(() => catalogRefresh.close());
    await step(() => externalMcp.close());
    await step(() => codexImages.close());
    await step(() => projectNaming.close());
    await step(() => pluginMcpHost.close());
    await step(() => pluginDevelopment.close());
    await step(() => fileWatches.dispose());
    await step(() => pluginServices.close());
    await step(async () => (await pluginUi?.catch(() => undefined))?.close());
    await step(() => cloudModels.setSession(null));
    await step(() => canvasStore.close());
    await step(() => modelAuth.close());
    await step(() => agents.close());
    await step(() => agentRuntimes.close());
    await step(() => setPluginAgentDefinitions([]));
    await step(() => Promise.allSettled([...agentPlaytests.values()].map((driver) => driver.cleanup())));
    await step(() => pluginGamesForPlugins.close());
    await step(() => { for (const projectId of [...pluginGames.keys()]) closePluginGame(projectId); });
    await step(() => options.playtestDriver?.close());
    await step(() => options.browserDriver?.close());
    await step(() => conversationImages.flush());
    await step(() => previews.stopAll());
    await step(() => localMultiplayer.close());
    await step(() => artifacts.close());
    await step(() => examples.close());
    await step(() => localPublisher?.close());
    await step(finishUnrealTasks);
    await step(() => business.close());
    // 关闭守护魔的人仍然知道它没有完全关闭。
    if (failures.length) throw failures[0];
  });
  return {
    app: Object.assign(app, {
      prepareEditorShutdown: () => pluginServices.hosts.editors.prepareShutdown(),
      cancelEditorShutdown: () => pluginServices.hosts.editors.cancelShutdown(),
    }),
    business,
    DraftRunFailure,
    PLUGIN_LIBRARY_ADDS_PER_MINUTE,
    activityStreams,
    addConversationImageToProject,
    agentInstructions,
    agentInstructionsView,
    agentRuntimes,
    agents,
    artifacts,
    attachments,
    availableModel,
    browserSettings,
    buildArtifact,
    building,
    bundledPluginEntry,
    canvasStore,
    catalogRefresh,
    changeConversationFastMode,
    changeConversationModel,
    changeConversationReasoning,
    checkpoints,
    cloudModels,
    codexImages,
    configuredDefaultModel,
    conversationFastMode,
    conversationImages,
    conversations,
    dataDirectory,
    defaultPiModel,
    defaultReasoningLevel,
    effectiveReasoningLevel,
    elevenLabsSettings,
    engageProject,
    events,
    exampleErrorReply,
    examples,
    externalAgentSettings,
    externalMcp,
    fileHistorySettings,
    fileWatches,
    firstAgentModel,
    firstHeader,
    gameTuning,
    getModelRuntime,
    github,
    invalidatePluginSessions,
    isCreateConversationRequest,
    isWebp,
    limitContinuations,
    localPublisher,
    mediaMigrations,
    mediaModelsFor,
    mentionablePlugins,
    modelAuth,
    modelProviderEnabled,
    networkSettings,
    notices,
    onboarding,
    openEventStream,
    openStreams,
    options,
    pageModules,
    pagePanels,
    pagePluginData,
    pagePluginFiles,
    pageStorage,
    pageTools,
    panelScreenshots,
    pendingWrites,
    piAgentDirectory,
    pluginChangeReply,
    pluginDevelopment,
    pluginDigest,
    pluginFileBase,
    pluginLocaleQuery,
    pluginMarket,
    pluginMarketSettings,
    pluginMcpHost,
    pluginMediaProviders,
    pluginServices,
    pluginSetup,
    pluginSourceBody,
    pluginSources,
    pluginToolApprovals,
    pluginUiServer,
    pluginUpdates,
    pluginWrites,
    preinstalledFields,
    preinstalledPlugins,
    previews,
    projectActivity,
    projectBrowsers,
    projectForHostFolder,
    projectKindOf,
    projectNaming,
    projectStorage,
    projectWrites,
    projectZipDisposition,
    projects,
    providerAudio,
    providerEnabled,
    providerImages,
    providerModelSettings,
    providerModels3D,
    providerSummaries,
    providerVideos,
    pruneAllCheckpoints,
    publishConversationRenamed,
    publishProjectRenamed,
    publisher,
    publishing,
    questionnaireSettings,
    removeProject,
    resolveModel,
    resolveModels,
    restoreLocalMultiplayer,
    scheduledMessages,
    skillLibrary,
    sourceReply,
    startBuild,
    startConversationOnDefault,
    storeReply,
    storeSkillOwner,
    storeSkills,
    syncFileWatch,
    syncPluginType,
    textModels,
    tools,
    usageIndex,
    validateMentions,
    watchCanvas,
    webSearchSettings,
  };
}

/**
 * 已发布游戏通过 OhMyGame 云签名玩家，该云也主机他们的页面。Plain HTTP 上的一个开发云不提供登录。
 */
function publishedGameAccount(issuer: string | undefined): GameAccountConfig | undefined {
  const account = issuer ? { issuer: issuer.replace(/\/+$/, "") } : undefined;
  return isGameAccountConfig(account) ? account : undefined;
}

/** 游戏服务发布游戏保持云保存；只有 HTTPS 源有限定条件。 */
function publishedGameService(url: string | undefined): string | undefined {
  if (!url) return undefined;
  const origin = url.replace(/\/+$/, "") + "/";
  return isCloudConfig({ serverUrl: origin, gameId: "check" }) ? origin : undefined;
}

function projectZipDisposition(name: string): string {
  return `attachment; filename="${encodeURIComponent(toUSVString(name))}.zip"`;
}

function firstHeader(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function isWebp(value: unknown): value is Buffer {
  return Buffer.isBuffer(value) && sniffImageType(value) === "image/webp";
}

/** 将一个图像作为项目参考之一保存在对话中，仅存在于此计算机上。 */
async function addConversationImageToProject(
  projects: ProjectManager,
  projectId: string,
  image: PromptImage,
  index: number,
): Promise<void> {
  const contents = Buffer.from(image.data, "base64");
  const extension = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/webp": ".webp",
    "image/gif": ".gif",
  }[image.mediaType];
  const originalName = path.basename(image.name ?? `Image ${index + 1}`);
  const stem = path.basename(originalName, path.extname(originalName)).trim() || `Image ${index + 1}`;
  await projects.addMedia(projectId, `${stem}${extension}`, { bytes: contents }, { placement: "reference" });
}

function isCreateConversationRequest(value: unknown): value is CreateConversationRequest | undefined {
  if (value === undefined) return true;
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const body = value as Record<string, unknown>;
  if (Object.keys(body).some((key) => key !== "model" && key !== "reasoningLevel" && key !== "nativeReasoningLevel")) return false;
  if (body.nativeReasoningLevel !== undefined && (typeof body.nativeReasoningLevel !== "string" || !body.nativeReasoningLevel || body.nativeReasoningLevel.length > 100)) return false;
  if (body.reasoningLevel !== undefined && !AGENT_REASONING_LEVELS.includes(body.reasoningLevel as AgentReasoningLevel)) return false;
  if (body.model === undefined) return true;
  return isAgentModelRef(body.model);
}

function isAgentModelRef(value: unknown): value is AgentModelRef {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const model = value as Record<string, unknown>;
  return Object.keys(model).every((key) => key === "provider" || key === "id") &&
    typeof model.provider === "string" && model.provider.length > 0 && model.provider.length <= 100 &&
    typeof model.id === "string" && model.id.length > 0 && model.id.length <= 200;
}

function effectiveReasoningLevel(
  model: RuntimeModel,
  requested: AgentReasoningLevel | undefined,
  fallback: AgentReasoningLevel,
): AgentReasoningLevel {
  return clampReasoningLevel(requested ?? fallback, supportedReasoningLevels(model));
}

function defaultReasoningLevel(cwd: string, agentDir: string): AgentReasoningLevel {
  return parseReasoningLevel(SettingsManager.create(cwd, agentDir).getDefaultThinkingLevel()) ?? "medium";
}

function configuredDefaultModel(cwd: string, agentDir: string): AgentModelRef | undefined {
  const settings = SettingsManager.create(cwd, agentDir);
  const provider = settings.getDefaultProvider();
  const id = settings.getDefaultModel();
  return provider && id ? { provider, id } : undefined;
}

/** 匹配插件的 `appliesTo` 的项目是什么。 */
function projectKindOf(project: Pick<ProjectState, "type" | "pluginType">): ProjectKind {
  return { type: project.type, ...(project.pluginType ? { pluginType: { id: project.pluginType.id } } : {}) };
}
