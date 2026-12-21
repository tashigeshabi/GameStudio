import type { CanvasBoard } from "../../../shared/canvas/canvas-workspace.js";
import {
  ELEVENLABS_RETIRED_RETRY,
  DOUBAO_RETIRED_RETRY,
  MINIMAX_RETIRED_RETRY,
  SEEDANCE_RETIRED_RETRY,
} from "../../../shared/media/media-migration-errors.js";
import type {
  AgentModelRef,
  Model3DOperation,
  RunToolRequest,
  ToolJob,
} from "../../../shared/contracts/contracts.js";
import { migratedMinimaxModel } from "../../providers/minimax/minimax-model-migration.js";
import { SEEDANCE_MIGRATION_REGIONS } from "../../providers/volcengine/seedance-migration-settings.js";
import { ELEVENLABS_MIGRATION_MAPPINGS } from "../../providers/elevenlabs/elevenlabs-migration-settings.js";
import { DOUBAO_MIGRATION_MAPPINGS } from "../../providers/doubao/doubao-migration-settings.js";
import { legacyAudioPrompt } from "../../../shared/media/audio-legacy.js";
import type { AudioKind } from "../../../shared/media/audio.js";
import type { Native3DProviderId } from "../../../shared/media/model3d-presets.js";

/** 审查了来自承诺环境的迁移身份，包括定制版本。 */
export interface Model3DReferenceMigration {
  source: Native3DProviderId;
  target: string;
  models: readonly { id: string; operations: readonly Model3DOperation[] }[];
  processing?: { id: string; operations: readonly Model3DOperation[] };
}

export interface MediaMigrationState {
  elevenlabs?: boolean;
  doubao?: boolean;
  minimax?: boolean;
  seedance?: boolean;
  model3D?: readonly Model3DReferenceMigration[];
}

/** 地图只审查了承诺简介中选定媒体类型的身份。 */
export function migratedMediaModel<T extends AgentModelRef>(
  model: T,
  kind: "image" | "video" | "3d" | "audio" | AudioKind,
  state: MediaMigrationState,
): T {
  if (kind === "3d") return migratedModel3DReference(model, state);
  if (kind === "audio" || kind === "speech" || kind === "sound-effect" || kind === "music") {
    const mapping = ELEVENLABS_MIGRATION_MAPPINGS[0];
    if (state.elevenlabs && model.provider === mapping.source && mapping.audioModels.some(
      (entry) => entry.id === model.id && (entry.kinds as readonly AudioKind[]).some((value) => kind === "audio" || value === kind),
    )) return { ...model, provider: mapping.target };
    return state.doubao && DOUBAO_MIGRATION_MAPPINGS.some(entry => entry.source === model.provider && entry.model === model.id && entry.kinds.some(value => kind === "audio" || value === kind))
      ? { ...model, provider: "plugin.ohmygame.doubao-voice.doubao-voice" } : model;
  }
  if (kind === "video" && state.minimax) {
    const mapped = migratedMinimaxModel(model);
    if (mapped !== model) return mapped;
  }
  if (!state.seedance) return model;
  const region = SEEDANCE_MIGRATION_REGIONS.find(
    ({ source }) => source === model.provider,
  );
  if (!region) return model;
  const models: readonly string[] =
    kind === "image" ? region.imageModels : region.videoModels;
  return models.includes(model.id)
    ? { ...model, provider: region.target }
    : model;
}

/** 保留无效的选中权限用于正常验证，并且永远不要选择新的默认。 */
export function migratedAudioSelection(
  model: AgentModelRef | undefined,
  kind: AudioKind | undefined,
  state: MediaMigrationState,
): AgentModelRef | undefined {
  if (!model || typeof model !== "object" || Array.isArray(model)
    || typeof model.provider !== "string" || typeof model.id !== "string") return model;
  if (kind !== undefined && kind !== "speech" && kind !== "sound-effect" && kind !== "music") return model;
  return migratedMediaModel(model, kind ?? "audio", state);
}

/** 未来选择，包括历史默认动画连接。永远不要在有偿工作输入中使用。 */
export function migratedModel3DSelection(
  model: AgentModelRef | undefined,
  operation: Model3DOperation,
  state: MediaMigrationState,
): AgentModelRef | undefined {
  if (model !== undefined) {
    // 选择映射后请求验证。请不要将错误的选择转换为默认或有效的处理连接。
    if (!model || typeof model !== "object" || Array.isArray(model)
      || typeof model.provider !== "string" || typeof model.id !== "string") return model;
    return migratedModel3DReference(model, state, operation);
  }
  if (operation !== "animate") return undefined;
  const mapping = state.model3D?.find(
    ({ source, processing }) => source === "meshy" && processing?.operations.includes("animate"),
  );
  return mapping ? { provider: mapping.target, id: mapping.processing!.id } : undefined;
}

// compat：自β.5.8起，从β.7和2026-12-18中删除。只有未来的选择会按设置进行后移动；本地付费的任务输入会保留其所有者。
function migratedModel3DReference<T extends AgentModelRef>(
  model: T,
  state: MediaMigrationState,
  operation?: Model3DOperation,
): T {
  const mapping = state.model3D?.find(
    ({ source }) => source === model.provider,
  );
  if (!mapping) return model;
  if (
    operation === "remesh" ||
    operation === "retexture" ||
    operation === "animate"
  ) {
    // 原生处理已经解决了旧的几何 IDs 与其连接。
    const processing = mapping.processing;
    return processing?.operations.includes(operation)
      ? { ...model, provider: mapping.target, id: processing.id }
      : model;
  }
  const supported = mapping.models.some(
    ({ id, operations }) =>
      id === model.id &&
      (operation
        ? operations.includes(operation)
        : operations.some((value) => value === "image" || value === "text")),
  );
  return supported ? { ...model, provider: mapping.target } : model;
}

/** 只有未来的选择会移动；保存输出，任务，引用和原始板元数据。 */
export function migratedMediaBoard(
  board: CanvasBoard,
  state: MediaMigrationState,
): CanvasBoard {
  let changed = false;
  const nodes = board.nodes.map((node) => {
    // 存储板仍可以使用前β.5.6音频节点类型。仅更改原始模型参考；现有阅读器拥有它们的正常化。
    const audioNode = node as { type: string; data?: { model?: AgentModelRef; text?: unknown; prompt?: unknown } };
    if (["audio", "speech", "sound-effect", "music", "audio-scene"].includes(audioNode.type)) {
      const kind = audioNode.type === "speech" || audioNode.type === "sound-effect" || audioNode.type === "music" ? audioNode.type : undefined;
      const model = migratedAudioSelection(audioNode.data?.model, kind, state);
      if (model === audioNode.data?.model) return node;
      changed = true;
      // 旧种子音频节点在自载移时获得特定类型指令。在替换旧的提供者 ID 之前，请保留该意图。
      const field = kind === "speech" ? "text" : "prompt";
      const original = audioNode.data?.[field];
      const prompt = kind && typeof original === "string" ? legacyAudioPrompt(audioNode.data?.model, kind, original) : original;
      return { ...node, data: { ...node.data, ...(prompt !== original ? { [field]: prompt } : {}), model } } as typeof node;
    }
    if (node.type === "model-3d" || node.type === "animate-3d") {
      const operation =
        node.type === "animate-3d"
          ? "animate"
          : (node.data.operation ?? "image");
      const model = migratedModel3DSelection(node.data.model, operation, state);
      if (model === node.data.model) return node;
      changed = true;
      return node.type === "model-3d"
        ? { ...node, data: { ...node.data, model } }
        : { ...node, data: { ...node.data, model } };
    }
    if ((node.type !== "image" && node.type !== "video") || !node.data.model)
      return node;
    const model = migratedMediaModel(node.data.model, node.type, state);
    if (model === node.data.model) return node;
    changed = true;
    return node.type === "image"
      ? { ...node, data: { ...node.data, model } }
      : { ...node, data: { ...node.data, model } };
  });
  return changed ? { ...board, nodes } : board;
}

// compat：自β.5.8起，从β.7和2026-12-18中删除。历史内置任务保留其所有者；重播可以提交另一个付费请求。
type HistoricalMediaJob = Pick<ToolJob, "toolId" | "model"> & {
  input?: RunToolRequest;
};
export function retiredMediaRetry(
  job: HistoricalMediaJob,
  state: MediaMigrationState,
): string | undefined {
  const model =
    job.toolId === "generate-image"
      ? job.input && "imageModel" in job.input
        ? job.input.imageModel
        : job.model
      : job.input && "model" in job.input
        ? job.input.model
        : job.model;
  if (state.doubao && job.toolId === "generate-audio" && (model?.provider === "volcengine-tts" || model?.provider === "volcengine-seed-audio"))
    return DOUBAO_RETIRED_RETRY;
  if (state.elevenlabs && job.toolId === "generate-audio" && model?.provider === "elevenlabs")
    return ELEVENLABS_RETIRED_RETRY;
  if (
    state.minimax &&
    job.toolId === "generate-video" &&
    (model?.provider === "minimax-video-cn" ||
      model?.provider === "minimax-video-global")
  )
    return MINIMAX_RETIRED_RETRY;
  if (
    state.seedance &&
    (job.toolId === "generate-image" || job.toolId === "generate-video") &&
    (model?.provider === "volcengine-ark" ||
      model?.provider === "byteplus-modelark")
  )
    return SEEDANCE_RETIRED_RETRY;
}

/** 仅读通知；保存存储历史中的原始错误和输入。 */
export function mediaJobNotice<
  T extends HistoricalMediaJob & Pick<ToolJob, "status">,
>(job: T, state: MediaMigrationState): T {
  const error = ["failed", "cancelled"].includes(job.status)
    ? retiredMediaRetry(job, state)
    : undefined;
  return error ? { ...job, error } : job;
}
