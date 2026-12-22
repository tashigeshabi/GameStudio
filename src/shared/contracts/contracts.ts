import type { ProjectPreviewSettings } from "@/shared/preview/preview-settings.js";
import type { PublishCommunityGame, PublishDeployment } from "./publish-v1.js";
import type { MultiplayerManifestConfig } from "@ohmygame/game-sdk/protocol";
import type { WebSearchToolMetadata } from "@/shared/types/web-search.js";
import type { DiffHunk } from "@/shared/utils/line-diff.js";
import type { GameTuningState } from "./game-tuning.js";
import type { MediaContentType } from "@/shared/media/media-files.js";
import type { AccountProfileIds, AgentRuntimeAuthStatus, AgentRuntimeId, ApprovalRequestDetails, StoredApprovalDecision } from "@/shared/agent/agent-runtimes.js";

export type PreviewStatus = "waiting" | "stopped" | "starting" | "ready" | "error";
export type AgentStatus = "idle" | "running" | "cancelling" | "error";
/** 一个人制作的项目的类型。 */
export const PROJECT_TYPE_IDS = ["general", "web-game", "asset-canvas", "godot-game"] as const;
export type BuiltinProjectType = (typeof PROJECT_TYPE_IDS)[number];
/** `plugin` 是 AI 插件工作区隐藏的项目：它从插件页面打开，没有项目列表显示。 */
export type ProjectType = BuiltinProjectType | "plugin";
export const PROJECT_PACKAGE_MANAGERS = ["npm", "pnpm", "yarn", "bun"] as const;
export type ProjectPackageManager = (typeof PROJECT_PACKAGE_MANAGERS)[number];
export const PREVIEW_VIEWPORTS = ["fit", "tablet", "mobile", "mobile-landscape"] as const;
export type BuiltinPreviewViewport = (typeof PREVIEW_VIEWPORTS)[number];
/** 内置预设，或插件的预览设备， `publisher/name:device`。 */
export type PreviewViewport = BuiltinPreviewViewport | `${string}/${string}:${string}`;
export const PLUGIN_PREVIEW_DEVICE_PATTERN = "^[a-z0-9]+(?:-[a-z0-9]+)*/[a-z0-9]+(?:-[a-z0-9]+)*:[a-z0-9]+(?:-[a-z0-9]+)*$";

export function isBuiltinPreviewViewport(value: unknown): value is BuiltinPreviewViewport {
  return PREVIEW_VIEWPORTS.some((viewport) => viewport === value);
}

/** `value` 是否命名了预览设备；插件可能已经无法安装。 */
export function isPreviewViewport(value: unknown): value is PreviewViewport {
  return isBuiltinPreviewViewport(value) ||
    (typeof value === "string" && value.length <= 200 && new RegExp(PLUGIN_PREVIEW_DEVICE_PATTERN).test(value));
}
export const PROJECT_FILE_OPEN_MODES = ["default", "reveal", "vscode", "zed", "text-editor"] as const;
export type ProjectFileOpenMode = (typeof PROJECT_FILE_OPEN_MODES)[number];
/** 代码编辑一个项目的文件打开，由人们知道的名字。 */
export const PROJECT_FILE_EDITORS = { vscode: "VS Code", zed: "Zed" } as const;
export type ProjectFileEditor = keyof typeof PROJECT_FILE_EDITORS;

/** 编码智能体账户的一个配额窗口，如其5小时或每周的限额。 */
export interface AgentUsageLimit {
  id: string;
  usedPercent: number;
  windowMinutes?: number;
  /** unix 秒，请说。 */
  resetsAt?: number;
}

/** 对话的最新模式反应，正如其用法所记录的。 */
export interface AgentResponseStats {
  outputTokens: number;
  /** 时间很长，可以告诉大家。 */
  tokensPerSecond?: number;
  /** 速度范围：整个轮次的输出在它的持续时间，包括等待。 */
  speedScope?: "turn";
  /** 提示符从提供者的缓存中读取，在所有提示符中作为共享。 */
  cacheHitPercent?: number;
  /** 股权范围：全轮次请求，不单是最新请求。 */
  cacheScope?: "turn";
}

/** 对话停止在已知时间重播的用法限制下进行。 */
export interface LimitResume {
  /** 当其继续（毫秒）。 */
  at: number;
  /** `off`：智能体的设定关闭。 `skipped`：被机人开始写信息。 */
  state: "armed" | "off" | "skipped";
}

export interface AgentContextUsage {
  tokens: number | null;
  contextWindow: number;
  percent: number | null;
  limits?: AgentUsageLimit[];
  limitResume?: LimitResume;
  lastResponse?: AgentResponseStats;
}

export interface ModelRef {
  provider: string;
  id: string;
}

export type AgentModelRef = ModelRef;

export interface AgentModel extends AgentModelRef {
  name: string;
  providerName: string;
  /** Pi 的推理级别；对于编码智能体的模型是空的，其提供者是智能体的 ID。 */
  reasoningLevels: AgentReasoningLevel[];
  /** 一个编码智能体模型自己的 effort/variant 值，与 Pi 的推理enum保持了分离。 */
  nativeReasoningLevels?: string[];
  /** 编码智能体可以快速模式运行这个模型：更快的回复，使用更多计划使用。 */
  fastMode?: boolean;
  contextWindow?: number;
  /**
   * 一个编码智能体的模型，也可以在对话之外回答，比如在画布上或者插件上，因为其智能体可以没有自己的工具运行。
   */
  standalone?: boolean;
}

export interface AgentModelCatalog {
  models: AgentModel[];
  hiddenModels?: AgentModel[];
  /** 其型号仍在加载的编码智能体；稍后再问一次，列出它们。 */
  loadingRuntimes?: AgentRuntimeId[];
  /** Pi 目录在后台刷新；现有模型仍然可用。 */
  loadingProviders?: string[];
  defaultModel?: AgentModelRef;
  /**
   * 加上编码智能体：在谈话之外（canvas text，ideas）无选择地回答的模型，在可以时为 `defaultModel`。
   */
  textDefaultModel?: AgentModelRef;
  defaultReasoningLevel: AgentReasoningLevel;
  defaultNativeReasoningLevel?: string;
}

export const AGENT_REASONING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type AgentReasoningLevel = (typeof AGENT_REASONING_LEVELS)[number];

export type ModelAuthMethod = "api_key" | "oauth";

export interface ModelProviderSummary {
  id: string;
  name: string;
  configured: boolean;
  source?: string;
  credentialType?: ModelAuthMethod;
  methods: Array<{ type: ModelAuthMethod; label: string }>;
}

export type ProviderStatus = "connected" | "not_configured" | "connecting" | "error";
export type ProviderCapability = "language" | "image" | "3d" | "video" | "audio";
/** 一种媒体，音频按它制造的东西来分割，因为大多数音频模型都是一种。 */
export const MEDIA_MODEL_USAGES = ["image", "video", "3d", "speech", "sound-effect", "music"] as const;
export type MediaModelUsage = (typeof MEDIA_MODEL_USAGES)[number];
/** 缺少的条目继承了这种世代的全球默认值。 */
export type MediaModelDefaults = Partial<Record<MediaModelUsage, ModelRef>>;

/**
 * 智能体是否生成此类媒体。项目的自建模式或“ 关闭” 获胜；否则将适用全局设置。个人的画布节点仍然以任意一种方式生成。
 */
export function isMediaGenerationOff(
  usage: MediaModelUsage,
  project: { mediaModelDefaults?: MediaModelDefaults; mediaGenerationOff?: readonly MediaModelUsage[] } | undefined,
  globalOff: readonly MediaModelUsage[],
): boolean {
  if (project?.mediaGenerationOff?.includes(usage)) return true;
  if (project?.mediaModelDefaults?.[usage]) return false;
  return globalOff.includes(usage);
}

export interface ProviderSummary extends ModelProviderSummary {
  /** 保存本地 CLI 提供者的登录状态。 */
  authStatus?: AgentRuntimeAuthStatus;
  /** OpenAI 可以独立连接聊天和图像。 */
  languageConfigured?: boolean;
  imageConfigured?: boolean;
  managed?: "free_cloud";
  cloud?: import("@/shared/media/cloud-models.js").CloudConnectionState;
  status: ProviderStatus;
  capabilities: ProviderCapability[];
  enabled?: boolean;
  custom?: boolean;
  preset?: CustomProviderPreset;
  /** 提供商添加一个已安装的插件；其键是插件的设置之一。 */
  plugin?: PluginProviderInfo;
  error?: string;
}

export interface PluginProviderInfo {
  /** 媒体适配器宣布只读提供者级3D信用查询。 */
  model3dBalance?: boolean;
  /** 插件的id， `publisher/name` 的代码。 */
  id: string;
  name: string;
  /** 它的聊天端点；一个只让媒体成为无线的提供者。 */
  baseUrl?: string;
  /** 插件的设置是按键，当它需要时。 */
  keySetting?: string;
  /** 那种设定的描述，比如在哪里得到钥匙。 */
  keyHint?: string;
  /** 随包变化，当提供者拥有自己的图标（`/plugin-providers/:id/icon`）时。 */
  icon?: string;
  /** 它通过一个关键来服务于许多公司的模型：它的插件有 `gateway` 类。 */
  gateway?: true;
}

export interface CustomProviderSettings {
  id: string;
  name: string;
  baseUrl: string;
  api: string;
  authentication: "api_key" | "none";
  preset?: CustomProviderPreset;
  modelConfigurationVersion?: 2;
}

export type CustomProviderPreset = "gateway" | "ollama" | "lmstudio" | "google" | "openrouter" | "seedance" | "meshy" | "tripo" | "hyper3d";

export interface CustomImageModelSettings {
  protocol: ImageProtocol;
  baseUrl?: string;
  resolutions: ImageResolution[];
  aspectRatios: ImageAspectRatio[];
  maxReferenceImages: number;
  maxOutputs: ImageOutputCount;
  /** OpenAI 图像；仅在 `endpoint` 时保存。 */
  outputFormat?: ImageOutputFormat;
}
/**
 * OpenAI 图像请求要求什么。 `webp` 发送 `output_format` ( PNG 为透明背景)； `endpoint` 为拒绝它的中继而留出。
 */
export type ImageOutputFormat = "webp" | "endpoint";
export const IMAGE_OUTPUT_FORMATS = ["webp", "endpoint"] as const satisfies readonly ImageOutputFormat[];

export type VideoProtocol = "openrouter-videos" | "seedance";
export interface CustomVideoModelSettings {
  protocol: VideoProtocol;
  baseUrl?: string;
  resolutions: VideoResolution[];
  aspectRatios: VideoAspectRatio[];
  durations: number[];
  maxReferenceImages: number;
  referenceModes: Array<"frame" | "reference">;
}

/** 宽 request/store 绑定；选中的模型执行自己的更严格的范围。 */
export const MODEL_3D_MIN_POLYCOUNT = 48;
export type Model3DOperation = "image" | "text" | "retexture" | "remesh" | "animate";
export type Model3DActionId = number | string;
export interface Model3DOptions {
  pose?: "a-pose" | "t-pose";
  textureModel?: string;
  textureQuality?: "fast" | "standard" | "detailed" | "extreme";
  rigModel?: "v1.0-20240301" | "v2.5-20260210" | "v3.0-20260909";
  rigType?: "biped" | "quadruped" | "hexapod" | "octopod" | "serpentine" | "aquatic";
  animateInPlace?: boolean;
}
export interface Model3DMetadata {
  triangles: number;
  textured: boolean;
  rigged: boolean;
  animations: string[];
  forwardAxis?: "+X" | "+Z";
  provider?: string;
  operation?: Model3DOperation;
}
export interface Model3DBalance { balance: number; frozen?: number; }

export interface CustomModel3DSettings {
  protocol: "meshy" | "tripo" | "hyper3d";
  baseUrl?: string;
  operation: "image-to-3d" | "multi-image-to-3d";
  /** 已明确启用此兼容的 API 连接的额外操作。 */
  operations?: Model3DOperation[];
  modelType: "standard" | "smart-topology";
  maxReferenceImages: number;
  polycount: Model3DModel["polycount"];
  supportsTexture: boolean;
  supportsPbr: boolean;
  defaults?: { texture: boolean; pbr: boolean };
}

export interface Model3DDefinition {
  id: string;
  name: string;
  settings: CustomModel3DSettings;
}

export interface CustomModelUsages {
  language?: boolean;
  image?: CustomImageModelSettings;
  video?: CustomVideoModelSettings;
  "3d"?: CustomModel3DSettings;
}

export interface SaveCustomProviderRequest extends Omit<CustomProviderSettings, "id"> {
  apiKey?: string;
  models?: CustomProviderModel[];
  hiddenModelIds?: string[];
}

export interface CustomProviderDetails extends CustomProviderSettings {
  models: CustomProviderModel[];
  hiddenModelIds: string[];
}

export type DiscoverProviderModelsRequest = Pick<SaveCustomProviderRequest, "baseUrl" | "api" | "authentication" | "apiKey" | "preset"> & { providerId?: string };

export interface DiscoveredProviderModel extends CustomProviderModel {
  /** 由端点本身提供的字段。 ID - 只有刷新必须保留先前的限度。 */
  reportedFields?: DiscoveredLanguageField[];
}
export interface DiscoveredProviderModels {
  models: DiscoveredProviderModel[];
  truncated?: boolean;
  warnings?: string[];
  source?: "provider" | "presets";
}

export interface ModelProviderEndpointSettings {
  baseUrl: string;
}

export type OpenAIImageConnectionMode = "connection" | "separate" | "disabled";
export interface OpenAIImageModelConfiguration {
  id: string;
  name: string;
  template: "gpt-image-1" | "gpt-image-2";
  enabled: boolean;
}
export interface OpenAIImageConnectionSettings {
  mode: OpenAIImageConnectionMode;
  baseUrl: string;
  configured: boolean;
  connectionAvailable: boolean;
  connectionBaseUrl?: string;
  models: OpenAIImageModelConfiguration[];
  outputFormat: ImageOutputFormat;
}
export interface SaveOpenAIImageConnectionRequest {
  mode: OpenAIImageConnectionMode;
  baseUrl: string;
  apiKey?: string;
  models: OpenAIImageModelConfiguration[];
  /** 外出保持 `webp` 状态。 */
  outputFormat?: ImageOutputFormat;
}
export type DiscoverOpenAIImageModelsRequest = Pick<SaveOpenAIImageConnectionRequest, "mode" | "baseUrl" | "apiKey">;
export interface DiscoveredOpenAIImageModels {
  models: OpenAIImageModelConfiguration[];
  warnings?: string[];
}

export const RESPONSES_TRANSPORT_MODES = ["auto", "sse", "websocket"] as const;
export type ResponsesTransportMode = typeof RESPONSES_TRANSPORT_MODES[number];
export interface ResponsesTransportSettings { mode: ResponsesTransportMode }

export const CUSTOM_MODEL_APIS = ["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai", "google-vertex"] as const;
export const CUSTOM_IMAGE_MODEL_APIS = ["openai-completions", "openai-responses"] as const;

export type CustomThinkingLevelMap = Partial<Record<AgentReasoningLevel, string | null>>;
export interface CustomReasoningCapabilities {
  source: "provider" | "catalog";
  thinkingLevelMap: CustomThinkingLevelMap;
  /** 当端点元数据变得僵化时，编辑器的目录倒置；从未存在。 */
  catalogThinkingLevelMap?: CustomThinkingLevelMap;
}

export const DISCOVERED_LANGUAGE_FIELDS = ["contextWindow", "maxTokens", "reasoning", "supportsImages"] as const;
export type DiscoveredLanguageField = typeof DISCOVERED_LANGUAGE_FIELDS[number];

export interface CustomProviderModel {
  id: string;
  name: string;
  api: string;
  baseUrl?: string;
  contextWindow: number;
  maxTokens: number;
  reasoning: boolean;
  /** 只有明确的用户覆盖被写入 SDK 模型定义。 */
  thinkingLevelMap?: CustomThinkingLevelMap;
  reasoningCapabilities?: CustomReasoningCapabilities;
  /** 明确 Anthropic 线条格式。自动删除先前保存的覆盖。 */
  thinkingMode?: "automatic" | "adaptive" | "budget";
  /** 配置的终点报告有人类能力。 */
  reportedAdaptiveThinking?: boolean;
  /** 输入手动配置的模型。只获取更新指定字段。 */
  automaticFields?: DiscoveredLanguageField[];
  supportsImages: boolean;
  // compat：自β.4.1起，从β.6和2026-11-08中删除。Custom professors before modelConfigurationVersion 2。
  /** 未定义是一个遗留语言模型；一个空对象被明确未指定。 */
  usages?: CustomModelUsages;
}

export interface ProviderModelSettings {
  canRefreshCatalog?: boolean;
  refreshingCatalog?: boolean;
  catalogDocsUrl?: string;
  models: Array<AgentModel & { visible: boolean; custom: boolean; capabilities?: ProviderCapability[];
    source?: "preset" | "custom" | "cloud"; model3d?: Model3DDefinition; description?: string }>;
  defaultApi: string;
  defaultBaseUrl?: string;
  canAddCustomModel: boolean;
  model3DProtocol?: CustomModel3DSettings["protocol"];
  catalogNotice?: string;
}

export type ModelAuthPrompt =
  | { type: "text" | "secret" | "manual_code"; message: string; placeholder?: string; optional?: boolean }
  | { type: "select"; message: string; options: Array<{ id: string; label: string; description?: string }> };

export type ModelAuthNotification =
  | { type: "info"; message: string; links?: Array<{ url: string; label?: string }> }
  | { type: "auth_url"; url: string; instructions?: string }
  | { type: "device_code"; userCode: string; verificationUri: string; intervalSeconds?: number; expiresInSeconds?: number }
  | { type: "progress"; message: string };

export type ModelAuthEvent = {
  id: number;
  operationId: string;
} & (
  | { type: "notification"; notification: ModelAuthNotification }
  | { type: "prompt"; promptId: string; prompt: ModelAuthPrompt }
  | { type: "completed" }
  | { type: "cancelled" }
  | { type: "error"; error: string }
);

export type ImageModelRef = ModelRef;

/** 为什么一个连接的提供者不提供媒体模型，所以画布可以这么说而不是隐藏。 */
export interface MediaProviderStatus {
  cloud?: import("@/shared/media/cloud-models.js").CloudConnectionState;
  provider: string;
  providerName: string;
  state: "ready" | "empty" | "error";
  message?: string;
  /** 人还须设什么，所以菜单可以用他们的语言来表示。 */
  setup?: "api-key";
}

export interface MediaModelCatalog<Model> {
  models: Model[];
  providers: MediaProviderStatus[];
  defaultModel?: ModelRef;
}

export type ImageModelCatalog = MediaModelCatalog<ImageModel> & { backgroundRemovalModels?: BackgroundRemovalModel[] };

export type Model3DModelRef = ModelRef;

export interface Model3DModel extends Model3DModelRef {
  /** 明确的处理限度；否则会使用协议中现有的remesh范围。 */
  remeshPolycount?: Model3DModel["polycount"];
  protocol?: CustomModel3DSettings["protocol"];
  operations?: Model3DOperation[];
  referenceImageLabels?: readonly string[];
  name: string;
  providerName: string;
  /** 一种物体的不同观点；第一种物体被作为前置物处理。 */
  maxReferenceImages: number;
  polycount: { min: number; max: number; default: number; presets: readonly number[] };
  supportsTexture?: boolean;
  supportsPbr?: boolean;
  defaults?: { texture: boolean; pbr: boolean };
  generationLabel?: string;
  estimatedCredits?: number;
}

/** 3D提供者动画库的预设动作。 */
export interface Model3DAnimationAction {
  id: Model3DActionId;
  name: string;
  category: string;
  subCategory: string;
  previewUrl?: string;
}

/** 专用图像处理，被排除在基因模型默认之外。 */
export interface BackgroundRemovalModel extends ImageModelRef {
  name: string;
  providerName: string;
}

/** 按键排列图像模型自身设置的值。 */
export type ImageModelParams = Record<string, string | number | boolean>;

export interface ImageModel extends ImageModelRef {
  name: string;
  providerName: string;
  sizes: readonly ImageSize[];
  generationOptions: readonly ImageGenerationOption[];
  supportsReferenceImage: boolean;
  maxReferenceImages?: number;
  /** 它需要多少参考图片；一个插件模型可以要求它们（API .230）。 */
  minReferenceImages?: number;
  /** 当没有文本提示时，参考图像可以提供主题（API 2.33）。 */
  promptOptionalWithReference?: boolean;
  /** 插件模型自己的设置，例如相机视图，用被请求的语言。 */
  params?: import("@/shared/plugins/plugins.js").PluginParamView[];
  /** 每个参考图片是用来，按顺序，用被问到的语言。 */
  referenceImageLabels?: string[];
  maxOutputs: ImageOutputCount;
  /** `plugin`：一个插件的媒体适配器制作。 */
  protocol: ImageProtocol | "codex-cli" | "plugin";
  supportsResolution?: boolean;
  supportsAspectRatio?: boolean;
}

export type ImageProtocol = "openai-images" | "gemini-generate-content" | "openrouter-images" | "volcengine-images";

export interface PublicationState {
  gameId: string;
  deploymentId: string;
  playUrl: string;
  publishedAt: string;
  title?: string;
  description?: string;
  /** 游戏的页面名称和地址；在云命名游戏之前缺失。 */
  name?: string;
  pageUrl?: string;
}

export type ProjectCoverMode = "auto" | "custom";

export interface ProjectCoverState {
  /** "海关"还冻结自动封面，或者在封面存在前禁用抓取。 */
  mode: ProjectCoverMode;
}

/** 个人在网页游戏预览中选择的元素，以指向智能体。 */
export interface PreviewPick {
  tag: string;
  /** 其可访问名称或文本，缩短。 */
  text?: string;
  /** 文档中的 CSS 路径。 */
  selector: string;
  /** 在页面的 CSS 像素中。 */
  box: { x: number; y: number; width: number; height: number };
  /** 上面的页子。 */
  path: string;
}

export interface PreviewRuntimeState {
  status: PreviewStatus;
  url?: string;
  error?: string;
  diagnostic?: import("@/shared/preview/preview-diagnostics.js").PreviewDiagnostic;
  diagnostics?: import("@/shared/preview/preview-diagnostics.js").PreviewDiagnostic[];
  phase?: "checking" | "building" | "installing" | "launching" | "connecting";
  startedAt?: string;
  logs?: string;
  command?: string;
  directory?: string;
  manager?: ProjectPackageManager;
  managerSource?: string;
  revision?: number;
  pages?: { client: string; source: import("@/shared/preview/preview-page.js").PreviewPageSource; path: string }[];
  stopReason?: "manual" | "idle" | "settings" | "recovery";
  /** 当应用知道时，等待或失败的预览的内容是什么：目录没有网络项目。 */
  issue?: "no-web-project";
}

export type ProjectNameSource = "default" | "ai" | "manual";

/** 项目如何在侧边栏及其卡片中显示，设置在项目设置中。 */
export interface ProjectAppearance {
  /** 默认的库图标，替换从 ID 项目中选择的。 */
  icon?: import("@/shared/project/project-appearance.js").ProjectIcon;
  /** 默认模板的背景语气，从0到3。 */
  tone?: number;
  /** 显示默认模板，而不是抓取或上传的封面。 */
  cover?: "template";
  /** 在项目有上传标志时设定。 */
  logo?: true;
}

/**
 * 其它项目来自何处：已经拥有文件的目录，或是导入的归档。 OhMyGame 中的项目没有。
 */
export type ProjectOrigin = "opened" | "imported";

export interface ProjectState extends ProjectPreviewSettings {
  unreal?: import("./unreal.js").UnrealProject;
  id: string;
  name: string;
  /** 缺少遗留项目，这些项目不会自动改名。 */
  nameSource?: ProjectNameSource;
  type: ProjectType;
  updatedAt: string;
  workspacePath: string;
  /**
   * 一个插件项目类型， `publisher/name:type`，以及它的游戏如何预览，记录在应用的屏幕上。 `ohmygame.json` 决定了运行的路线。
   */
  pluginType?: { id: string; plugin: string; preview: "web" | "web-build" | "native" };
  /** General Game 的明确的 Web 预览选择录；缺失表示禁用。 */
  webPreviewEnabled?: boolean;
  /** 目录，相对于工作区根，其中开始Web Game预览。 */
  startupDirectory?: string;
  /** 启动网页游戏预览的软件包脚本。默认为 `dev`。 */
  startupScript?: string;
  /** 覆盖Web Game预览和构建的自动包管理检测。 */
  packageManager?: ProjectPackageManager;
  /** 网页游戏预览开始时显示的路由。 */
  previewPath?: string;
  /** 网页游戏预览开始时预选设备。 */
  previewViewport?: PreviewViewport;
  mediaModelDefaults?: MediaModelDefaults;
  /** 智能体在这个项目中并不产生媒体，不管全球环境如何。 */
  mediaGenerationOff?: MediaModelUsage[];
  /** 内部 OhMyGame 数据与用户选择的工作区分开保存。 */
  storagePath?: string;
  /** OhMyGame 是否拥有工作区目录，还是只引用它。 */
  workspaceLocation?: "managed" | "external";
  /** 当磁盘上不再有以前选定的工作区时，错误。 */
  workspaceAvailable?: boolean;
  preview: PreviewRuntimeState;
  publication?: PublicationState;
  appearance?: ProjectAppearance;
  /** 仅保留在这部计算机上；参见 `projectEngaged`。 */
  origin?: ProjectOrigin;
  /** 当此人首次从别处播放或传递项目时。 */
  engagedAt?: string;
}

export interface ProjectRunSettings extends ProjectPreviewSettings {
  startupDirectory: string;
  startupScript: string;
  packageManager?: ProjectPackageManager;
  previewPath: string;
  previewViewport: PreviewViewport;
  webPreviewEnabled?: boolean;
}

export interface ProjectAgentActivity {
  projectId: string;
  status: Extract<AgentStatus, "running" | "cancelling">;
}

export interface ProjectActivitySnapshot {
  activity: ProjectAgentActivity[];
  names: Pick<ProjectState, "id" | "name" | "nameSource">[];
}

export type AssetCanvasNodeType = "text" | "image" | "video" | "audio" | "model-3d" | "animate-3d" | "asset" | "document" | "table" | "file" | "group" | "plugin";

export interface AssetCanvasPosition {
  x: number;
  y: number;
}

export interface AssetCanvasNodeLayout extends AssetCanvasPosition {
  width?: number;
  height?: number;
}

export interface AssetCanvasEditorLayout {
  version: 1;
  nodes: Record<string, AssetCanvasNodeLayout>;
  viewport: { x: number; y: number; zoom: number };
  /** 装上一个板子，这个计算机还没有显示一旦它的节点被测量，然后保存新的视图端口。 */
  fitView?: boolean;
  view: "canvas";
}

export type AssetCanvasReference =
  | { type: "library"; assetId: string }
  | { type: "node"; nodeId: string };

export interface AssetCanvasTextReference {
  type: "node";
  nodeId: string;
}

/** 模型认为： Pi 的级别对于 Pi 模型，智能体自己对于编码智能体。 */
export interface TextEffort {
  reasoningLevel?: AgentReasoningLevel;
  nativeReasoningLevel?: string;
}

export interface AssetCanvasTextGenerationRequest extends TextEffort {
  instruction: string;
  model?: AgentModelRef;
  referenceSource?: AssetCanvasTextGenerationSource;
}

export interface AssetCanvasTextGenerationSource {
  boardId: string;
  nodeId: string;
}

/** 当完全没有设置语言模型时，请求文本的错误代码。 */
export const NO_TEXT_MODEL = "no_text_model";

export interface AssetCanvasTextGenerationResponse {
  text: string;
  model: AgentModelRef;
}

/** 一个图像节点的大小和形状，然后模型自己的设置从默认的开始变化；模型不能给它们的 `resolution` 或 `aspectRatio` 命名。 */
export type ImageNodeParams = { resolution: ImageResolution; aspectRatio: ImageAspectRatio } & ImageModelParams;
/** 一个音频节点的设置用于它的模型。 */
export type AudioNodeParams = import("@/shared/media/audio.js").AudioSettings & { durationSeconds?: number; loop?: boolean; instrumental?: boolean };

export type AssetCanvasNode = (
  | { id: string; type: "group"; position: AssetCanvasPosition; data: { name: string } }
  | { id: string; type: "table"; position: AssetCanvasPosition; data: { tableId: string } }
  /** 按项目相对路径分列的任何其他项目文件或目录。 */
  | { id: string; type: "file"; position: AssetCanvasPosition; data: { path: string; directory?: true } }
  | { id: string; type: "document"; position: AssetCanvasPosition; data: { documentId: string; references?: AssetCanvasTextReference[] } }
  | { id: string; type: "asset"; position: AssetCanvasPosition; data: {
    assetId: string;
    mediaType: "image" | "video" | "audio" | "model";
  } }
  | { id: string; type: "text"; position: AssetCanvasPosition; data: {
    text: string;
    instruction: string;
    model?: AgentModelRef;
    params?: TextEffort;
    references?: AssetCanvasTextReference[];
  } }
  | { id: string; type: "image"; position: AssetCanvasPosition; data: {
    prompt: string;
    /** 专用处理：使用一个源和背景清除模型。 */
    backgroundRemoval?: true;
    /** 询问模型是否具有透明背景，如效果图示工作表所做的那样。 */
    transparentBackground?: true;
    // compat：自β.5.3起，从β.7和2026-12-04。中删除。仅由 normalizeLegacyCharacterModes 读取。
    /** 仅保存遗留草稿；新节点存储扩展的快件。 */
    generationMode?: "character-asset" | "continuous-actions" | "all-actions";
    promptSource?: AssetCanvasTextReference;
    model?: ImageModelRef;
    params: ImageNodeParams;
    images: AssetCanvasReference[];
    assetId?: string;
  } }
  | { id: string; type: "video"; position: AssetCanvasPosition; data: {
    prompt: string;
    promptSource?: AssetCanvasTextReference;
    model?: VideoModelRef;
    params: { resolution: VideoResolution; aspectRatio: VideoAspectRatio; duration: number };
    references: AssetCanvasReference[];
    referenceMode?: VideoReferenceMode;
    referenceMentions?: Record<string, AssetCanvasReference>;
    assetId?: string;
  } }
  | { id: string; type: "audio"; position: AssetCanvasPosition; data: {
    /** 可选目的；缺位时保持已有的自由式音频节点不变。 */
    kind?: import("@/shared/media/audio.js").AudioKind;
    /** 读取文本的模型会说话，或者对音频的描述；链接的文本或文档节点会添加到其中。 */
    prompt: string;
    promptSource?: AssetCanvasTextReference;
    model?: ModelRef;
    params?: AudioNodeParams;
    assetId?: string;
  } }
  | { id: string; type: "model-3d"; position: AssetCanvasPosition; data: {
    operation?: Exclude<Model3DOperation, "animate">;
    prompt?: string;
    promptSource?: AssetCanvasTextReference;
    source?: AssetCanvasReference;
    model?: Model3DModelRef;
    params: { targetPolycount: number; texture: boolean; pbr: boolean } & Model3DOptions;
    images: AssetCanvasReference[];
    assetId?: string;
  } }
  | { id: string; type: "animate-3d"; position: AssetCanvasPosition; data: {
    model?: Model3DModelRef;
    params: { heightMeters: number } & Model3DOptions;
    /** 源 GLB：一个3D输出节点，或一个模型素材节点。 */
    source?: AssetCanvasReference;
    /** 连接的动作库中的动作，按剪辑顺序排列。 */
    actionIds: Model3DActionId[];
    assetId?: string;
  } }
  /** 一个节点插件添加：它的代码使输入和设置输出。 */
  | { id: string; type: "plugin"; position: AssetCanvasPosition; data: {
    /** `publisher/name:node`. */
    node: string;
    params: Record<string, string | number | boolean>;
    /** 每个输入的来源，通过输入的ID。 */
    inputs: Record<string, AssetCanvasReference[]>;
    /** 输出，当节点使媒体。 */
    assetId?: string;
    /** 输出，当节点产生文本时。 */
    text?: string;
  } }
) & { parentId?: string; title?: string; description?: string; width?: number; height?: number };

export interface AssetCanvasEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string;
}

export interface AssetCanvasDocument {
  version: 2;
  /** 编辑器对节点的视图，从它们的位置上构建，以及这台计算机最后显示的视图。 */
  editorLayout: AssetCanvasEditorLayout;
  viewport: { width: number; height: number };
  nodes: AssetCanvasNode[];
  edges: AssetCanvasEdge[];
}

/** 逻辑像素大小的游戏屏幕。 */
export interface Viewport {
  width: number;
  height: number;
}

export interface ConversationSummary {
  id: string;
  projectId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
}

export interface ConversationAgentState {
  status: AgentStatus;
  error?: string;
}

export type ItemStatus = "preparing" | "inProgress" | "completed" | "cancelled" | "interrupted" | "failed";
export type TurnStatus = Extract<ItemStatus, "inProgress" | "completed" | "cancelled" | "interrupted" | "failed">;

export type ThreadItemErrorCode = "model_not_configured" | "authentication_failed" | "access_denied" |
  "quota_exceeded" | "rate_limited" | "invalid_request" | "model_unavailable" | "provider_unavailable" |
  "dns_error" | "connection_refused" | "connection_reset" | "timeout" | "tls_error" |
  "stream_error" | "network_error" | "runtime_incompatible" | "runtime_probe_failed";

export interface AgentErrorCause {
  name?: string;
  message?: string;
  code?: string;
}

export interface AgentErrorDiagnostics {
  provider?: string;
  model?: string;
  endpoint?: string;
  statusCode?: number;
  transport?: "sse" | "websocket";
  requestId?: string;
  errorCode?: string;
  causes?: AgentErrorCause[];
  network?: { source: "environment" | "system" | "manual" | "direct"; proxyUrl?: string };
  retryAttempts?: number;
}

export interface ThreadItemError {
  message: string;
  code?: ThreadItemErrorCode;
  diagnostics?: AgentErrorDiagnostics;
}

export interface PromptReference {
  type: "workspace-file";
  path: string;
}

/**
 * 编辑器上下文随即发送，如设计文档，画布板，游戏预览中选择的元素，插件面板，或保存技能的请求。智能体读取 `text`；对话只显示标签。
 */
export interface PromptContext {
  kind: "design-document" | "canvas-board" | "preview-element" | "plugin-panel" | "skill-request";
  label: string;
  text: string;
}

export type PromptContextLabel = Pick<PromptContext, "kind" | "label">;

export interface PluginMention {
  name: string;
  displayName: string;
  marketplaceId: string;
}

export type PromptImageMediaType = "image/png" | "image/jpeg" | "image/webp" | "image/gif";

export interface PromptImage {
  mediaType: PromptImageMediaType;
  data: string;
  name?: string;
  /** 只显示引用。 UI 预测值留下数据空；模型输入值保留。 */
  url?: string;
}

export type PromptAttachmentKind = "image" | "text" | "document" | "audio" | "video" | "model" | "archive" | "binary";

/** 本地存储的文件提供给智能体器用于当前提示。 */
export interface PromptAttachment {
  id: string;
  batchId: string;
  name: string;
  relativePath: string;
  size: number;
  kind: PromptAttachmentKind;
  mediaType?: string;
}

/** 元数据显示为用户消息；它从未暴露本地附件 ID。 */
export type ConversationAttachment = Omit<PromptAttachment, "id" | "batchId">;

export interface PendingPrompt {
  turnId: string;
  prompt: string;
  mentions: PluginMention[];
  references: PromptReference[];
  images: PromptImage[];
  attachments: ConversationAttachment[];
  /** 它所携带的编辑上下文，通过标签。 */
  contexts?: PromptContextLabel[];
  steering?: boolean;
}

/** 此人后来要求发来的一条信息 `missed` 持有它，让他们决定，因为当时它无法去。 */
export interface ScheduledMessage {
  id: string;
  prompt: string;
  at: number;
  missed?: boolean;
}

export type CommunityGame = PublishCommunityGame;

export interface PublishResult {
  deployment: PublishDeployment;
  game: Omit<CommunityGame, "author">;
}

export interface PublishProjectRequest {
  accessToken: string;
  title: string;
  description?: string;
  multiplayer?: MultiplayerManifestConfig;
}

export type AgentMessagePhase = "commentary" | "final_answer";

export type PlanStepStatus = "pending" | "in_progress" | "completed";

export interface PlanStep {
  step: string;
  status: PlanStepStatus;
}

export interface PlanState {
  explanation?: string;
  steps: PlanStep[];
}

/** 信任守护进程元数据，从未从消息文本中解析。 */
export interface PromptSource { plugin: string }

export type ThreadItem = (
  | { id: string; turnId: string; type: "userMessage"; text: string; source?: PromptSource; mentions?: PluginMention[]; images?: PromptImage[]; attachments?: ConversationAttachment[]; contexts?: PromptContextLabel[]; /** 信息之前的工作区，当它可以恢复时。 */ checkpointId?: string; /** 一旦轮次结束，这个消息的转折在工作区中会有什么变化。 */ changes?: TurnChanges }
  | { id: string; turnId: string; type: "imageRead"; count: number; status: "completed" }
  | { id: string; turnId: string; type: "modelChange"; model: AgentModelRef; name?: string }
  | {
      id: string;
      turnId: string;
      type: "agentMessage";
      /** 错误的消息，新的独立聊天可以分支。 */
      branchEntryId?: string;
      text: string;
      status: Extract<ItemStatus, "inProgress" | "completed" | "cancelled" | "interrupted" | "failed">;
      phase?: AgentMessagePhase;
      error?: ThreadItemError;
    }
  | {
      id: string;
      turnId: string;
      type: "reasoning";
      text: string;
      status: Extract<ItemStatus, "inProgress" | "completed">;
    }
  | {
      id: string;
      turnId: string;
      type: "plan";
      plan: PlanState;
    }
  | {
      id: string;
      turnId: string;
      /** 规划回合提出的计划，如智能体所写的，如 Claude 代码或 Codex 代码本身的计划。 */
      type: "proposedPlan";
      markdown: string;
    }
  | {
      id: string;
      turnId: string;
      type: "dynamicToolCall";
      toolCallId: string;
      tool: string;
      status: Extract<ItemStatus, "preparing" | "inProgress" | "completed" | "failed">;
      arguments?: unknown;
      output?: string;
      truncated?: boolean;
      artifact?: ToolArtifact;
      images?: PromptImage[];
      webSearch?: WebSearchToolMetadata;
      /** 实际文本行在可用时由此文件工具更改。 */
      lineChanges?: LineChanges;
      /** 这个工具的实际文件突变的设定预览，独立于轮次检查站。 */
      fileDiff?: { hunks: DiffHunk[]; truncated?: boolean };
      /** 运行时间记录到一个时处理退出状态。 */
      exitCode?: number;
    }
  | {
      id: string;
      turnId: string;
      type: "mcpToolCall";
      toolCallId: string;
      server?: string;
      tool: string;
      status: Extract<ItemStatus, "preparing" | "inProgress" | "completed" | "failed">;
      arguments?: unknown;
      output?: string;
      truncated?: boolean;
      artifact?: ToolArtifact;
      images?: PromptImage[];
    }
  | {
      id: string;
      turnId: string;
      type: "retry";
      status: Extract<ItemStatus, "inProgress" | "completed" | "failed">;
      attempt?: number;
      maxAttempts?: number;
      delayMs?: number;
      error: ThreadItemError;
    }
  | {
      id: string;
      turnId: string;
      type: "contextCompaction";
      status: Extract<ItemStatus, "inProgress" | "completed" | "cancelled" | "failed">;
      summary?: string;
      tokensBefore?: number;
      estimatedTokensAfter?: number;
      error?: ThreadItemError;
    }
  | {
      id: string;
      turnId: string;
      /** 编码智能体在其运行命令前询问，更改文件或调用工具。 */
      type: "approvalRequest";
      requestId: string;
      request: ApprovalRequestDetails;
      status: Extract<ItemStatus, "inProgress" | "completed" | "cancelled" | "failed">;
      decision?: StoredApprovalDecision;
    }
  | {
      id: string;
      turnId: string;
      type: "userInputRequest";
      requestId: string;
      questions: QuestionnaireQuestion[];
      blocking?: boolean;
      autoAnswerAt?: number;
      autoAnswered?: boolean;
      status: Extract<ItemStatus, "inProgress" | "completed" | "cancelled" | "failed">;
      answers?: QuestionnaireAnswer[];
      error?: ThreadItemError;
    }
) & { timestamp?: number };

export interface Turn {
  id: string;
  conversationId: string;
  status: TurnStatus;
  items: ThreadItem[];
  steering?: boolean;
}

export interface NativeTask {
  id: string;
  kind: "subagent" | "terminal";
  title?: string;
  description?: string;
  status: "running" | "completed" | "failed" | "cancelled" | "interrupted";
  output: string;
  canCancel: boolean;
  stopping: boolean;
}

export interface NativeActivity {
  tasks: NativeTask[];
  approvals: Array<{ requestId: string; taskId: string; title: string; request: ApprovalRequestDetails }>;
}

export interface ConversationDetail {
  nativeActivity?: NativeActivity;
  conversation: ConversationSummary;
  agent: ConversationAgentState;
  settings: ConversationAgentSettings;
  turns: Turn[];
  cursor: number;
  /** 拥有此事件光标的运行时间。 */
  eventEpoch?: string;
  pendingPrompts: PendingPrompt[];
  scheduledMessages: ScheduledMessage[];
}

/** 规划轮次只读懂项目，提出计划；由人正常轮次执行。 */
export type PromptMode = "normal" | "planning";

export interface QuestionnaireOption {
  value: string;
  label: string;
  description?: string;
  recommended?: boolean;
}

export interface QuestionnaireQuestion {
  id: string;
  prompt: string;
  options: QuestionnaireOption[];
  allowOther: boolean;
  multiSelect?: boolean;
}

export interface QuestionnaireInput {
  questions: Array<Omit<QuestionnaireQuestion, "allowOther"> & { allowOther?: boolean }>;
  blocking?: boolean;
}

export interface QuestionnaireResponse {
  questionId: string;
  value: string;
  /** 单个选择；显示字符串绝不能被分割以恢复选择。 */
  values?: string[];
}

export interface QuestionnaireAnswer {
  questionId: string;
  value: string;
  label: string;
  custom: boolean;
  values?: string[];
}

export interface QuestionnaireResult {
  answers: QuestionnaireAnswer[];
  cancelled: boolean;
  autoAnswered?: boolean;
}

export interface AnswerQuestionnaireRequest {
  requestId: string;
  answers?: QuestionnaireResponse[];
  cancelled?: boolean;
}

export interface CreateProjectRequest {
  /** 新建工作区的父目录，永远不要通过目录。 */
  parentDirectory?: string;
  wechatGame?: boolean;
  unreal?: import("./unreal.js").UnrealOptions;
  name?: string;
  type?: ProjectType;
  /** 启动工作区作为被包实例的副本（见 GET /例）。 */
  exampleId?: string;
  viewport?: Viewport;
  /** 绝对路径被桌面目录拾取器返回。 */
  workspacePath?: string;
  pluginId?: string;
  /** 一个插件项目类型， `publisher/name:type` (参见 GET / project-types)。 */
  projectType?: string;
}
/** `reasoningLevel` 是用于 Pi 型号， `nativeReasoningLevel` 是用于编码智能体的。 */
export interface CreateConversationRequest {
  model?: AgentModelRef;
  reasoningLevel?: AgentReasoningLevel;
  nativeReasoningLevel?: string;
}
/** `reasoningLevel` 是用于 Pi 型号， `nativeReasoningLevel` 是用于编码智能体的。 */
export interface UpdateAgentDefaultsRequest {
  model: AgentModelRef;
  reasoningLevel?: AgentReasoningLevel;
  nativeReasoningLevel?: string;
}
export interface RenameConversationRequest { title: string }
export type SetConversationModelRequest = AgentModelRef;
export interface SetConversationFastModeRequest { enabled: boolean }
/** 对照选定模式验证： Pi enum 或原生 effort/variant. */
export interface SetConversationReasoningRequest { level: string }
export interface ConversationAgentSettings {
  accountProfiles?: AccountProfileIds;
  model?: AgentModelRef;
  reasoningLevel?: AgentReasoningLevel;
  nativeReasoningLevel?: string;
  /** 对话的编码智能体模式的快速模式；只有设定时，该模式才会提供。 */
  fastMode?: boolean;
}
export interface PromptRequest {
  prompt: string;
  mentions?: PluginMention[];
  references?: PromptReference[];
  images?: PromptImage[];
  attachments?: Array<Pick<PromptAttachment, "id" | "batchId">>;
  contexts?: PromptContext[];
  mode?: PromptMode;
}

export interface ReviseLastPromptRequest { prompt: string; mode?: PromptMode }
export interface ScheduleMessageRequest { prompt: string; at: number }

export interface PromptResponse {
  turnId: string;
  queued: boolean;
}

export interface ConversationCapabilities {
  plugins: Array<{
    id: string;
    name: string;
    displayName: string;
    description: string;
    marketplaceId: string;
    marketplaceDisplayName: string;
    icon?: import("@/shared/plugins/plugins.js").PluginIcon;
    iconRevision?: string;
    projectTypes?: ProjectType[];
    /** 它在（`appliesTo`）中工作的项目类型；缺员意味着每一种类型。 */
    appliesTo?: string[];
    /** 仅家：不是每个项目都开，所以它开始开的项目，一个项目只列出里面的内容。 */
    off?: true;
    /** 打开它需要人先允许。 */
    asks?: string[];
    /** 是什么（`pluginRoles`）；@菜单提供引擎和工具，因为模型和智能体在别处被选中。 */
    roles?: import("@/shared/plugins/plugin-roles.js").PluginRole[];
  }>;
  skills: Array<{
    name: string;
    description: string;
    pluginDisplayName?: string;
    marketplaceDisplayName?: string;
    /** 选项 Skill 标签，当其显示名称与引用名称不同时。 */
    displayName?: string;
    /** 从项目自己的目录，对话的编码智能体读取。 */
    fromProject?: true;
  }>;
}

export interface WorkspaceFile {
  path: string;
  size: number;
  directory?: true;
  mediaType?: "image" | "video" | "audio" | "model";
  /** 当一个媒体文件最后一次更改时；设置在完整的列表中，而不是一个单一目录的。 */
  modifiedAt?: string;
  prompt?: string;
  previewPath?: string;
  origin?: LibraryAssetOrigin;
  purpose?: LibraryAssetPurpose;
}

export type LibraryAssetOrigin = "generated" | "uploaded" | "workspace" | "builtin" | "unknown";
export type LibraryAssetPurpose = "asset" | "reference";

/** 一个项目中的媒体文件，里面有已知的。 */
export interface MediaAsset {
  audio?: import("@/shared/media/audio.js").AudioAssetData;
  model3d?: Model3DMetadata;
  id: string;
  name: string;
  size: number;
  mediaType: NonNullable<WorkspaceFile["mediaType"]>;
  contentType: string;
  createdAt: string;
  duration?: number;
  /** 图像和视频内容的像素尺寸，从文件头读取。 */
  width?: number;
  height?: number;
  prompt?: string;
  origin?: LibraryAssetOrigin;
  purpose?: LibraryAssetPurpose;
  /** 插件源是从添加的，以及源对它的说法。 */
  sourcedFrom?: LibraryAssetSourcing;
}

export interface LibraryAssetSourcing {
  /** `publisher/name:source`. */
  source: string;
  /** 源头的自身身份证明。 */
  item: string;
  author?: string;
  license?: string;
  /** 其页面在源，仅 `https:`。 */
  url?: string;
}

/** 搜索并添加项目素材的地方，由插件贡献。 */
export interface LibrarySource {
  /** `publisher/name:source`. */
  id: string;
  plugin: string;
  pluginName: string;
  title: string;
  description?: string;
  media: MediaAsset["mediaType"][];
  /** 浏览（无搜索词）的时间多长，无需询问即可再次显示；缺席时为十分钟。 */
  cacheSeconds?: number;
  /** 其自阅之法，以取代媒体之类；初选之则。 */
  collections?: { id: string; title: string }[];
  /** 其结果的 `embed` 页可能来自：主机的插件要求连接到（API 2.3.5.0.）。 */
  embedHosts?: string[];
}

export interface LibrarySourceSearchRequest {
  source: string;
  query: string;
  media?: MediaAsset["mediaType"];
  /** 前页的 `next`。 */
  cursor?: string;
  /** 来源之一的 `collections`。 */
  collection?: string;
}

/** 源搜索的一个结果；在添加之前，任何内容都不得下载。 */
export interface LibrarySourceItem {
  id: string;
  name: string;
  mediaType: MediaAsset["mediaType"];
  /** 其 `https:` 或 `data:image/…` 图片。 */
  thumbnail?: string;
  /** 对于音频，一个 `https:` 或 `data:audio/…` URL 在添加前可以听（API 2.35.0。 */
  preview?: string;
  /**
   * 一个显示它的 `https:` 页，例如3D查看器，它的细节在请求时会加载；只从它的其中一个来源的 `embedHosts` ( API 2.35.0.)。
   */
  embed?: string;
  width?: number;
  height?: number;
  duration?: number;
  author?: string;
  license?: string;
  url?: string;
}

export interface LibrarySourceResults {
  items: LibrarySourceItem[];
  /** 返回为 `cursor`，以下一页；最后一个页没有。 */
  next?: string;
}

export type LibraryUploadMediaType = MediaContentType;

export interface LineChanges {
  added: number;
  removed: number;
}

/** 一个 Agent 轮次的文件更改。 */
export interface TurnChanges {
  /** 多少文件的轮次是添加、修改或删除的。 */
  files: number;
  /** 回合结束时保存的不可移动文件摘要。退出旧会话。 */
  items?: CheckpointChangeItem[];
  /** 更改被带回了Undo。 */
  undone?: boolean;
  /** 有多少文件是撤销的，因为轮次后它们又被更改了。 */
  kept?: number;
  /** 项目的文件历史来自此转折被清除之前，因此其文件无法再显示，撤消或重新应用。 */
  cleared?: boolean;
}

export interface CheckpointChangeItem {
  /** 工作区路径与前向斜线。 */
  path: string;
  kind: "added" | "modified" | "removed";
  /** 超过预览限制的二进制文件或文本可寄出。 */
  lines?: LineChanges;
  /**
   * 文件现在如何运作：轮次时左转，轮次前的轮次，或之后的轮次。当 Agent 工作时，离开。
   */
  state?: "applied" | "undone" | "changed";
}

/**
 * 一个项目的文件历史会带在磁盘上什么。 `removableBytes` 和 `turns` 来的时间是：它释放前的清除历史，之后有多少转折不能再被撤销。
 */
export interface CheckpointHistory {
  bytes: number;
  removableBytes?: number;
  turns?: number;
}

/** 一个检查站就拿着它。 */
export interface CheckpointFile {
  binary: boolean;
  content?: string;
  truncated?: boolean;
}

/** 轮次前后更改的文件。当文件不在那里时，侧面为 null。 */
export interface CheckpointFileView {
  path: string;
  before: CheckpointFile | null;
  after: CheckpointFile | null;
}

export interface CheckpointUndoRequest {
  /** 如何处理在轮次后再次更改的文件。如果没有它，则拒绝使用这些文件。 */
  conflicts?: "keep" | "overwrite";
  /**
   * 玩家在选择覆盖前显示的文件。需要“ 覆盖”：当其他文件现在已无法覆盖时，取消会再次被新列表拒绝，而不是覆盖未显示的内容。
   */
  expected?: string[];
}

export interface CheckpointUndoResponse {
  /** 剩余可逆的 Undo 状态，也由 Reapply 返回。 */
  undone?: boolean;
  kept?: number;
  /** 被放回的工作区路径。 */
  changed: string[];
  /** 工作区路径原样保留。 */
  conflicts: string[];
}

export interface WorkspaceFileContent {
  path: string;
  size: number;
  binary: boolean;
  content?: string;
  truncated?: boolean;
}

export const IMAGE_SIZES = ["1024x1024", "1536x1024", "1024x1536"] as const;
export type ImageSize = (typeof IMAGE_SIZES)[number];
export const IMAGE_MAX_REFERENCE_IMAGES = 16;
export const IMAGE_RESOLUTIONS = ["512", "1K", "2K", "4K"] as const;
export type ImageResolution = (typeof IMAGE_RESOLUTIONS)[number];
export const IMAGE_ASPECT_RATIOS = ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"] as const;
export type ImageAspectRatio = (typeof IMAGE_ASPECT_RATIOS)[number];
/** 每个遗留大小的侧面比，用于一个分辨率和反之的侧面比的模型，如Seedream。 */
export const IMAGE_SIZE_ASPECT_RATIOS: Record<ImageSize, ImageAspectRatio> = { "1024x1024": "1:1", "1536x1024": "3:2", "1024x1536": "2:3" };
export const IMAGE_OUTPUT_COUNTS = [1, 2, 3, 4] as const;
export type ImageOutputCount = (typeof IMAGE_OUTPUT_COUNTS)[number];

export interface ImageGenerationOption {
  resolution: ImageResolution;
  aspectRatio: ImageAspectRatio;
}

export const VIDEO_ASPECT_RATIOS = ["adaptive", "21:9", "16:9", "4:3", "3:2", "1:1", "2:3", "3:4", "9:16", "9:21"] as const;
export type VideoAspectRatio = (typeof VIDEO_ASPECT_RATIOS)[number];
export type VideoModelRef = ModelRef;
export const VIDEO_REFERENCE_MODES = ["frame", "reference"] as const;
export type VideoReferenceMode = (typeof VIDEO_REFERENCE_MODES)[number];
export interface VideoModel extends VideoModelRef {
  name: string;
  provider: string;
  providerName: string;
  resolutions: readonly VideoResolution[];
  aspectRatios: readonly VideoAspectRatio[];
  durations: readonly number[];
  maxImageReferences: number;
  imageReferenceMode?: "frame" | "reference";
  referenceModes?: readonly VideoReferenceMode[];
  /** 图像引用时使用的较窄比例集。 */
  imageAspectRatios?: readonly VideoAspectRatio[];
  frameAspectRatios?: readonly VideoAspectRatio[];
}
export const VIDEO_RESOLUTIONS = ["480p", "720p", "768p", "1080p", "1K", "2K", "4K"] as const;
export type VideoResolution = (typeof VIDEO_RESOLUTIONS)[number];

export interface Model3DGenerationConfig {
  model?: Model3DModelRef;
  targetPolycount: number;
  texture: boolean;
  pbr: boolean;
}

export const TOOL_IDS = ["generate-image", "remove-image-background", "image-to-3d", "generate-video", "animate-3d", "generate-audio"] as const;
export type ToolId = (typeof TOOL_IDS)[number];

interface RunSizedImageToolRequest {
  prompt: string;
  imageModel?: ImageModelRef;
  /** 模型自身设置的值；只有宣布它们取用的模型。 */
  params?: ImageModelParams;
  transparentBackground?: boolean;
  size?: ImageSize;
  resolution?: never;
  aspectRatio?: never;
  outputs?: never;
  image?: never;
  /** 由应用设定，由插件更改请求：请求的及时，以及谁更改了。 */
  requestedPrompt?: string;
  pluginChanges?: import("@/shared/plugins/plugin-hooks.js").ImageHookRecord[];
}

interface RunConfiguredImageToolRequest {
  prompt: string;
  imageModel?: ImageModelRef;
  /** 模型自身设置的值；只有宣布它们取用的模型。 */
  params?: ImageModelParams;
  transparentBackground?: boolean;
  size?: never;
  resolution: ImageResolution;
  aspectRatio: ImageAspectRatio;
  outputs?: ImageOutputCount;
  images?: PromptImage[];
  /** 由应用设定，由插件更改请求：请求的及时，以及谁更改了。 */
  requestedPrompt?: string;
  pluginChanges?: import("@/shared/plugins/plugin-hooks.js").ImageHookRecord[];
}

export type RunImageToolRequest = RunSizedImageToolRequest | RunConfiguredImageToolRequest;

export interface Run3DToolRequest {
  operation?: Exclude<Model3DOperation, "animate">;
  prompt?: string;
  /** 项目的 GLB 用于重排或重排。 */
  sourcePath?: string;
  options?: Model3DOptions;
  images: PromptImage[];
  model?: Model3DModelRef;
  targetPolycount?: number;
  texture?: boolean;
  pbr?: boolean;
}

export interface RunVideoToolRequest {
  prompt: string;
  referenceMode?: VideoReferenceMode;
  model?: VideoModelRef;
  references?: VideoGenerationReference[];
  duration?: number;
  aspectRatio?: VideoAspectRatio;
  resolution?: VideoResolution;
}

export interface VideoGenerationReference {
  type: "image" | "video" | "audio";
  /** 项目中的媒体文件。 */
  path: string;
}

/** 将其中的其中一个模型里加了Rigs，并烤制了被选中的提供者的预设动作。 */
export interface RunAnimate3DToolRequest {
  model?: Model3DModelRef;
  options?: Model3DOptions;
  /** 项目的 GLB 号机车。 */
  path: string;
  actionIds: Model3DActionId[];
  heightMeters?: number;
}

export interface RunBackgroundRemovalRequest {
  image: PromptImage;
  model: ImageModelRef;
}

export type RunToolRequest = RunBackgroundRemovalRequest | RunImageToolRequest | Run3DToolRequest | RunVideoToolRequest | RunAnimate3DToolRequest
  | import("@/shared/media/audio.js").AudioGenerationRequest;

export interface ToolRunFile {
  role?: "audio" | "subtitles" | "metadata";
  name: string;
  mediaType: string;
  /** 项目中曾经保存的文件名称：其提示的开始，如 `red-dragon-sprite.png`。 */
  title?: string;
  model3d?: Model3DMetadata;
  audio?: import("@/shared/media/audio.js").AudioAssetData;
  /** 画布一旦保存下来，它就成了画布素材。 */
  assetId?: string;
}

export interface ToolRun {
  model?: ModelRef;
  id: string;
  toolId: ToolId;
  createdAt: string;
  files: ToolRunFile[];
  /** 图像在插件更改后，生成时会迅速。 */
  prompt?: string;
  requestedPrompt?: string;
  pluginChanges?: import("@/shared/plugins/plugin-hooks.js").ImageHookRecord[];
}

export type ToolJobStatus = "running" | "succeeded" | "failed" | "cancelled";

export interface ToolJobContext {
  projectId: string;
  nodeId: string;
  boardId?: string;
}

export interface ToolJob {
  model?: ModelRef;
  id: string;
  /** 运行的工具，或插件的画布节点的 `plugin-node`。 */
  toolId: ToolId | "plugin-node";
  createdAt: string;
  status: ToolJobStatus;
  title: string;
  context?: ToolJobContext;
  run?: ToolRun;
  error?: string;
  /** 画布运行：每个源节点在开始时给出的，由节点id(参见 `canvas-chains.ts` )。 */
  upstream?: Record<string, string>;
  /** 是谁先发动的，当不是应用中的人：智能体，通过其工具，老工作不说。 */
  by?: "agent";
}

export type ToolArtifact =
  | { type: "image"; path: string; mediaType: "image/png" | "image/jpeg" | "image/webp" }
  | { type: "model"; path: string; mediaType: "model/gltf-binary" }
  | { type: "video"; path: string; mediaType: "video/mp4" | "video/webm" };

export interface RuntimeEventData {
  "conversation.renamed": { conversation: ConversationSummary };
  "conversation.settings.changed": { settings: ConversationAgentSettings };
  "conversation.model.changed": { item: Extract<ThreadItem, { type: "modelChange" }> };
  "project.renamed": { project: ProjectState };
  "project.updated": { project: ProjectState };
  /** 项目插件提供的内容可能已经改变：再次读取他们的面板和命令。 */
  "project.plugins.changed": Record<string, never>;
  /** 命令应用运行的插件需要个人打开一个https链接，例如一个登录的页面。 */
  "plugin.command.progress": { command: string; message: string; url?: string };
  /** 插件的钩子有话要告诉人。 */
  "plugin.notice": { plugin: string; message: string; tone: "default" | "danger" };
  /**
   * 一个插件构建器的工作区智能体要看到其草稿的面板；桌面应用答案中的工作区打开时带有抓取。 `revision` 是它的预览必须显示的草稿，一个请求在 `expires` (oc)毫秒后被 stale，就像一个后期重播的一样。
   */
  "plugin.draft.capture": { setupId: string; request: string; panel?: string; revision: string; expires: number };
  /**
   * 一个智能体想要看到项目的插件面板：一个桌面窗口声称它，显示面板，捕捉它，并在 `/projects/:id/plugin-panel-captures/:request` 中回答。Stale after `expires` (epoch millises)，就像一个后期重播的一样。
   */
  "plugin.panel.capture": { request: string; plugin: string; panel: string; expires: number };
  /** 智能体停止等待一个面板的截图；而取走的窗口则停止了。 */
  "plugin.panel.capture.cancel": { request: string };
  /**
   * 一个插件的面板页面答案：窗口显示面板，将调用和答题的页面按 `/projects/:id/plugin-page-tools/:request` 键。在 `expires` 键后（epoch 毫秒），就像一个后期重播的键一样。
   */
  "plugin.page.tool": { request: string; plugin: string; version: string; panel: string; tool: string; input: unknown; expires: number };
  /** 呼叫者放弃了一个页面工具呼叫；页面听到了。 */
  "plugin.page.tool.cancel": { request: string };
  /** 一个插件的本地代码显示其一个面板（`context.panels.open`），并注明其页面能听到。 */
  "plugin.panel.open": { plugin: string; panel: string; state?: unknown; expires: number };
  /** 项目中的文件有变化，从 OhMyGame 或外的；只看插件在它想知道时。 */
  "project.files.changed": { paths: string[]; truncated?: boolean };
  "preview.updated": { preview: PreviewRuntimeState };
  /** 没有选择，这个人取消了。 */
  "preview.picked": { client: string; pick?: PreviewPick };
  /** 这个项目的调值，或者谁听他们的，都改变了。 */
  "preview.tuning": GameTuningState;
  "agent.nativeActivity.changed": { activity?: NativeActivity };
  /** `initiator` 表示编码智能体开始旋转时自己，没有人物的留言。 */
  "agent.started": { prompt: string; source?: PromptSource; initiator?: "agent"; mentions?: PluginMention[]; images?: PromptImage[]; attachments?: ConversationAttachment[]; contexts?: PromptContextLabel[]; revision?: "last-turn" };
  "checkpoint.created": { checkpointId: string };
  "checkpoint.completed": { checkpointId: string } & Pick<TurnChanges, "files" | "items">;
  "workspace.restored": { version: string; changed: string[]; recovery?: boolean; checkpointId?: string };
  "workspace.undone": { checkpointId: string; kept: number; undone?: boolean };
  "workspace.reapplied": { checkpointId: string; undone: boolean; kept: number };
  /** 用户从此时之前清除了项目的文件历史，以毫秒计，自纪元以来。 */
  "history.cleared": { before: number };
  "item.started": { item: ThreadItem };
  "item.updated": { item: ThreadItem };
  "item.completed": { item: ThreadItem };
  "item.agentMessage.delta": { itemId: string; delta: string };
  "item.reasoning.textDelta": { itemId: string; delta: string };
  "agent.completed": Record<string, never>;
  "agent.cancelled": Record<string, never>;
  "agent.error": { error: string; code?: ThreadItemErrorCode; diagnostics?: AgentErrorDiagnostics };
  "prompt.queued": { prompt: string; mentions?: PluginMention[]; references: PromptReference[]; images?: PromptImage[]; attachments?: ConversationAttachment[] };
  "prompt.steered": { prompt: string; mentions?: PluginMention[]; references: PromptReference[]; images?: PromptImage[]; attachments?: ConversationAttachment[] };
  "prompt.removed": Record<string, never>;
  "scheduled.changed": { messages: ScheduledMessage[] };
  "publish.started": Record<string, never>;
  "publish.completed": { game: PublishResult["game"] };
  "publish.error": { error: string };
}

export type RuntimeEventType = keyof RuntimeEventData;

export const RUNTIME_EVENT_TYPES = [
  "conversation.renamed",
  "conversation.model.changed",
  "conversation.settings.changed",
  "project.renamed",
  "project.updated",
  "project.plugins.changed",
  "plugin.command.progress",
  "plugin.notice",
  "plugin.draft.capture",
  "plugin.panel.capture",
  "plugin.panel.capture.cancel",
  "plugin.page.tool",
  "plugin.page.tool.cancel",
  "plugin.panel.open",
  "project.files.changed",
  "preview.updated",
  "preview.picked",
  "preview.tuning",
  "agent.started",
  "agent.nativeActivity.changed",
  "checkpoint.created",
  "checkpoint.completed",
  "workspace.restored",
  "workspace.undone",
  "workspace.reapplied",
  "history.cleared",
  "item.started",
  "item.updated",
  "item.completed",
  "item.agentMessage.delta",
  "item.reasoning.textDelta",
  "agent.completed",
  "agent.cancelled",
  "agent.error",
  "prompt.queued",
  "prompt.steered",
  "prompt.removed",
  "scheduled.changed",
  "publish.started",
  "publish.completed",
  "publish.error",
] as const satisfies readonly RuntimeEventType[];
// 守护进程发送的每一次事件都是应用读的：列表中缺少的一次被丢弃（参见 parseRuntimeEvent）。
type UnlistedRuntimeEvent = Exclude<RuntimeEventType, (typeof RUNTIME_EVENT_TYPES)[number]>;
const everyRuntimeEventListed: [UnlistedRuntimeEvent] extends [never] ? true : UnlistedRuntimeEvent = true;
void everyRuntimeEventListed;

export type RuntimeEvent<T extends RuntimeEventType = RuntimeEventType> = T extends RuntimeEventType
  ? {
      id: number;
      projectId: string;
      conversationId?: string;
      turnId?: string;
      type: T;
      timestamp: string;
      data: RuntimeEventData[T];
    }
  : never;
