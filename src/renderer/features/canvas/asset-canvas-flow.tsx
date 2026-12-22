import { mediaMigrationError } from "@/renderer/features/asset/media-migration-errors.js";
import type { CanvasNodeResizeRuntime } from "./canvas-node-resizer.js";
import type { CanvasNodeDetails } from "./canvas-node-label.js";
import type { TableNodeRuntime } from "./canvas-table-node.js";
import type { DocumentNodeRuntime } from "./canvas-document-node.js";
import type { AssetCanvasTextReference, AgentModelRef, AgentReasoningLevel, TextEffort, ImageModelRef, ImageModelParams, ModelRef, ImageResolution, ImageAspectRatio, VideoModelRef, VideoResolution, VideoAspectRatio, AssetCanvasReference, Model3DGenerationConfig, Model3DActionId, Model3DOperation, Model3DOptions, AssetCanvasNodeType, ImageModel, BackgroundRemovalModel, MediaProviderStatus, VideoModel, Model3DModel, VideoGenerationReference } from "@/shared/contracts/contracts.js";
import type { CanvasTextModels } from "./canvas-text-composer.js";
import type { Node } from "@xyflow/react";
import type { CanvasNodeReferencesRuntime } from "./canvas-node-references.js";
import type { ProjectMedia } from "@/renderer/features/asset/media-picker.js";
import type { AudioKind, AudioSettings, AudioModel, AudioProviderCatalogStatus } from "@/shared/media/audio.js";
import type { ProjectCanvasNode } from "@/shared/plugins/plugins.js";
import { t } from "@/renderer/i18n.js";
import { Maximize } from "@/renderer/icons.js";
import { resolveModel3DConnection, resolveModel3D, DEFAULT_MODEL_3D_CONFIG, normalizeModel3DConfig } from "@/shared/media/generation-config.js";
import { combineAssetCanvasPrompt } from "@/shared/canvas/asset-canvas.js";

export const OUTPUT_HANDLE = "out";

export const MEDIA_NODE_MAX_WIDTH = 440;

export const MEDIA_NODE_MIN_WIDTH = 300;

export const MEDIA_NODE_MAX_HEIGHT = 360;

export const MEDIA_NODE_MIN_HEIGHT = 200;

export type AssetCanvasFlowData = AudioSettings & Record<string, unknown> & {
  resizeRuntime?: CanvasNodeResizeRuntime;
  nodeDetails?: CanvasNodeDetails;
  panelOpen?: boolean;
  tableId?: string;
  tableRuntime?: TableNodeRuntime;
  /** 文件节点的项目相对路径。 */
  path?: string;
  directory?: true;
  fileRuntime?: { onReveal?: () => void };
  documentId?: string;
  documentRuntime?: DocumentNodeRuntime;
  backgroundRemoval?: true;
  transparentBackground?: true;
  prompt?: string;
  generationMode?: "character-asset" | "continuous-actions" | "all-actions";
  promptSource?: AssetCanvasTextReference;
  text?: string;
  instruction?: string;
  textModel?: AgentModelRef;
  reasoningLevel?: AgentReasoningLevel;
  /** 一个编码员自己努力，为其文本模型。 */
  nativeReasoningLevel?: string;
  model?: ImageModelRef;
  /** 一个图像模型自己的设置从默认的状态中改变。 */
  modelParams?: ImageModelParams;
  audioModel?: ModelRef;
  audioKind?: AudioKind;
  voiceId?: string;
  speed?: number;
  durationSeconds?: number;
  loop?: boolean;
  negativePrompt?: string;
  instrumental?: boolean;
  lyrics?: string;
  resolution?: ImageResolution;
  aspectRatio?: ImageAspectRatio;
  videoModel?: VideoModelRef;
  videoResolution?: VideoResolution;
  videoAspectRatio?: VideoAspectRatio;
  duration?: number;
  images?: AssetCanvasReference[];
  references?: AssetCanvasReference[];
  referenceMode?: "frame" | "reference";
  referenceMentions?: Record<string, AssetCanvasReference>;
  assetId?: string;
  mediaType?: "image" | "video" | "audio" | "model";
  model3DConfig?: Model3DGenerationConfig;
  heightMeters?: number;
  actionIds?: Model3DActionId[];
  animationModel?: ModelRef;
  model3DOperation?: Exclude<Model3DOperation, "animate">;
  model3DSource?: AssetCanvasReference;
  model3DOptions?: Model3DOptions;
  contentType?: string;
  assetDuration?: number;
  /** 输出介质的宽度 / 高度，在加载前已知。 */
  assetAspectRatio?: number;
  assetWidth?: number;
  assetHeight?: number;
  /** 字节，来自图书馆或项目的素材。 */
  assetSize?: number;
  name?: string;
  assetError?: string;
  imageRuntime?: ImageNodeRuntime;
  videoRuntime?: VideoNodeRuntime;
  audioRuntime?: AudioNodeRuntime;
  model3DRuntime?: Model3DNodeRuntime;
  animateRuntime?: Animate3DNodeRuntime;
  textRuntime?: TextNodeRuntime;
  /** 一个插件节点的 `publisher/name:node`，它的设置，以及每个输入的种子。 */
  node?: string;
  params?: Record<string, string | number | boolean>;
  inputs?: Record<string, AssetCanvasReference[]>;
  pluginRuntime?: PluginNodeRuntime;
};
export type AssetCanvasFlowNode = Node<AssetCanvasFlowData, AssetCanvasNodeType> & { title?: string; description?: string };

export interface MediaNodeRuntime {
  generating: boolean;
  busy: boolean;
  error?: string;
  onChange: (data: AssetCanvasFlowData, removedHandle?: string | string[]) => void;
  onGenerate: () => void;
  onCancel?: () => void;
  linkedPrompt?: string;
  onDisconnectPrompt?: () => void;
}

export interface TextNodeRuntime extends CanvasNodeReferencesRuntime, CanvasTextModels {
  generating: boolean;
  busy: boolean;
  error?: string;
  onChange: (data: AssetCanvasFlowData) => void;
  onGenerate: (model: AgentModelRef, effort: TextEffort) => void;
}

export interface ReferenceMediaNodeRuntime extends MediaNodeRuntime {
  references: MediaReferenceView[];
  maxReferences: number;
  uploading: boolean;
  accept: string;
  addLabel: string;
  /** 命名每个引用位置（e.g。3D 视图）；然后条将每个位置显示为标签槽。 */
  slotLabels?: readonly string[];
  showEmptySlots?: boolean;
  onRemoveReference: (index: number) => void;
  /** 引用仅可连接而非上传时不在此限。 */
  onUploadReferences?: (files: File[]) => void;
  /** +按钮在上传旁边提供图像的项目。 */
  pickImagesFrom?: string;
  onAddPickedReference?: (file: ProjectMedia) => void;
}

export type ReferenceStripRuntime = Omit<ReferenceMediaNodeRuntime, "generating" | "error" | "onChange" | "onGenerate" | "onCancel">;

export interface ImageNodeRuntime extends ReferenceMediaNodeRuntime {
  backgroundRemovalModels?: BackgroundRemovalModel[];
  models: ImageModel[];
  providers: MediaProviderStatus[];
}
export interface VideoNodeRuntime extends ReferenceMediaNodeRuntime {
  models: VideoModel[];
  providers: MediaProviderStatus[];
}

export interface AudioNodeRuntime extends MediaNodeRuntime {
  defaultModels?: Partial<Record<AudioKind, ModelRef>>;
  models: AudioModel[];
  providers: AudioProviderCatalogStatus[];
}

export interface Model3DNodeRuntime extends ReferenceMediaNodeRuntime {
  sourceRuntime?: ReferenceStripRuntime;
  models: Model3DModel[];
  providers: MediaProviderStatus[];
}

export interface Animate3DNodeRuntime extends ReferenceMediaNodeRuntime {
  models: Model3DModel[];
}

export interface PluginNodeRuntime {
  /** 节点插件关闭或消失时缺席。 */
  definition?: ProjectCanvasNode;
  /** 最后一个输出是，在插件关闭时从库中得知。 */
  output?: ProjectCanvasNode["output"];
  /** 与每个输入连接的是什么，通过输入id。 */
  sources: Record<string, Array<{ nodeId?: string; name: string }>>;
  generating: boolean;
  busy: boolean;
  error?: string;
  onChange: (params: Record<string, string | number | boolean>) => void;
  onRemoveInput: (input: string, index: number) => void;
  onGenerate: () => void;
  onCancel?: () => void;
}

export interface MediaReferenceView {
  assetId?: string;
  key: string;
  name: string;
  label: string;
  type: VideoGenerationReference["type"] | "model";
  duration?: number;
}

/** 工作区从 onNodeClick 打开了查看器，它已经知道节点。 */
export function MediaViewButton() {
  return (
    <button className="canvas-media-view-button nodrag" type="button" title={t("assetCanvas.viewAction")} aria-label={t("assetCanvas.viewAction")} onDoubleClick={(event) => event.stopPropagation()}>
      <Maximize size="sm" />
    </button>
  );
}

export function modelRef<T extends { provider: string; id: string }>(model: T): { provider: string; id: string } {
  return { provider: model.provider, id: model.id };
}

export function modelRefKey(model: ModelRef): string {
  return `${model.provider}:${model.id}`;
}

export function sameImageModel(left: ImageModelRef, right?: ImageModelRef): boolean {
  return Boolean(right && left.provider === right.provider && left.id === right.id);
}

export function modelKey(model: { provider: string; id: string }): string {
  return `${model.provider}:${model.id}`;
}

export function sameModel(model: ModelRef, ref?: ModelRef): boolean {
  return Boolean(ref && model.provider === ref.provider && model.id === ref.id);
}

export function nodeModel3D(node: Pick<AssetCanvasFlowNode, "type" | "data">, models: readonly Model3DModel[] = node.data.model3DRuntime?.models ?? []): Model3DModel | undefined {
  if (node.data.model3DOperation === "retexture" || node.data.model3DOperation === "remesh") return resolveModel3DConnection(node.data.model3DConfig?.model, models);
  return resolveModel3D(node.data.model3DConfig?.model, models);
}

export function nodeModel3DConfig(node: Pick<AssetCanvasFlowNode, "type" | "data">, models?: readonly Model3DModel[]): Model3DGenerationConfig {
  if (node.type !== "model-3d") return DEFAULT_MODEL_3D_CONFIG;
  const config = node.data.model3DConfig;
  return normalizeModel3DConfig(config, nodeModel3D(node, models), node.data.model3DOperation);
}

export function effectivePrompt(data: AssetCanvasFlowData, runtime?: MediaNodeRuntime): string {
  return combineAssetCanvasPrompt(runtime?.linkedPrompt, data.prompt ?? "");
}

export function titleCase(value: string): string {
  return value[0]?.toUpperCase() + value.slice(1);
}

export function errorMessage(error: unknown): string {
  return mediaMigrationError(error instanceof Error ? error.message : String(error));
}
