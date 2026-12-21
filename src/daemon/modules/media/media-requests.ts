import { preferredImageOption } from "../../../shared/canvas/asset-canvas.js";
import type { ImageAspectRatio, ImageModel, ImageResolution, MediaModelCatalog, ModelRef, RunImageToolRequest, RunVideoToolRequest, VideoModel } from "../../../shared/contracts/contracts.js";
import { videoReferenceAspectRatios } from "../../../shared/media/video-references.js";
import { DEFAULT_IMAGE_NODE_CONFIG } from "../../../shared/media/generation-config.js";
import { defaultSeedanceReferenceMode, isSeedanceProviderId } from "../../providers/volcengine/seedance-models.js";
import { ToolRunError } from "../../services/tools.js";

type Models = { image: ImageModel; video: VideoModel };
export type GenerationMedia = keyof Models;
export type MediaCatalogReaders = { [K in GenerationMedia]?: (signal?: AbortSignal) => Promise<MediaModelCatalog<Models[K]>> };

export function sameModel(left: ModelRef, right: ModelRef): boolean {
  return left.provider === right.provider && left.id === right.id;
}

/** 仅仅模型的名字，为一个请求或节点；一个被选为倒计时器的目录条目，包含其整个描述。 */
const modelRef = ({ provider, id }: ModelRef): ModelRef => ({ provider, id });

/** 一个请求的自有模式，否则项目默认，否则就是全局默认，呼叫者随后又回到第一个连接的模型。 */
export function preferredModel(explicit?: ModelRef, projectDefault?: ModelRef, globalDefault?: ModelRef): ModelRef | undefined {
  return explicit ?? projectDefault ?? globalDefault;
}

/** Codex 和一些插件工作流程选择自己的维度；提供者会放弃他们不采的。 */
export function imageDimensionSupport(model: ImageModel): { resolution: boolean; aspectRatio: boolean } {
  return {
    resolution: model.protocol !== "codex-cli" && model.supportsResolution !== false,
    aspectRatio: model.protocol !== "codex-cli" && model.supportsAspectRatio !== false,
  };
}

/** 大小请求由模型自行选择；提供者不将其包括在内。 */
export function ignoredImageOptions(model: ImageModel, request: { size?: unknown; resolution?: unknown; aspectRatio?: unknown }): string[] {
  const support = imageDimensionSupport(model);
  return [
    ...(request.size !== undefined && !support.resolution && !support.aspectRatio ? ["size"] : []),
    ...(request.resolution !== undefined && !support.resolution ? ["resolution"] : []),
    ...(request.aspectRatio !== undefined && !support.aspectRatio ? ["aspectRatio"] : []),
  ];
}

/** `1K (1:1, 3:2); 2K (9:16)` 等可读列表，用于错误的人物和智能体都读取。 */
export function supportedImageDimensions(model: ImageModel): string {
  const byResolution = new Map<ImageResolution, ImageAspectRatio[]>();
  for (const { resolution, aspectRatio } of model.generationOptions) {
    const ratios = byResolution.get(resolution) ?? [];
    if (!ratios.includes(aspectRatio)) ratios.push(aspectRatio);
    byResolution.set(resolution, ratios);
  }
  return [...byResolution].map(([resolution, ratios]) => `${resolution} (${ratios.join(", ")})`).join("; ") || "none";
}

/**
 * 选择一个请求所遗漏的尺寸，因此仅一个宽比或一个分辨率就足够了。在提交任何文件之前，模型要使用一个值，但不能与任何选项对齐。
 */
export function completeImageDimensions(model: ImageModel, input: { resolution?: ImageResolution; aspectRatio?: ImageAspectRatio }) {
  const support = imageDimensionSupport(model);
  const { resolution, aspectRatio } = input;
  const options = model.generationOptions.filter((option) =>
    (!resolution || !support.resolution || option.resolution === resolution) && (!aspectRatio || !support.aspectRatio || option.aspectRatio === aspectRatio));
  const chosen = options.length ? preferredImageOption({ ...model, generationOptions: options }, aspectRatio) : undefined;
  if (!chosen) throw new ToolRunError(`The selected image model cannot use those dimensions. Supported dimensions: ${supportedImageDimensions(model)}.`, 400);
  return { resolution: resolution ?? chosen.resolution, aspectRatio: aspectRatio ?? chosen.aspectRatio };
}

/** 以视频请求的长度、分辨率和方格比来填充其模型和参考模式所接受的。 */
export function completeVideoOptions(model: VideoModel, input: RunVideoToolRequest): RunVideoToolRequest {
  // 在画布节点可以存储一个模式之前，没有使用 first/last 帧模式的请求。
  const referenceMode = input.referenceMode ?? (isSeedanceProviderId(model.provider) ? defaultSeedanceReferenceMode(model) : model.imageReferenceMode);
  const aspectRatios = videoReferenceAspectRatios(model, input.references?.length ?? 0, referenceMode);
  return {
    ...input,
    duration: input.duration ?? model.durations[0],
    resolution: input.resolution ?? model.resolutions[0],
    aspectRatio: input.aspectRatio ?? aspectRatios[0],
  };
}

/**
 * 决定一代人使用和填补其留下的选项的图像或视频模型的一个地方。生成、画布节点、 HTTP 路线和 `inspect_media_models` 都经过它。
 */
export class MediaRequests {
  /** `globalDefault` 不加载目录就读取设置；没有它，则目录报告的默认值适用。 */
  constructor(private readonly catalogs: MediaCatalogReaders, private readonly globalDefault?: (media: GenerationMedia) => ModelRef | undefined) {}

  /** 模型中有一个名字没有的请求，与每一个连接的模型。 */
  async effective<K extends GenerationMedia>(media: K, projectDefault?: ModelRef, signal?: AbortSignal): Promise<{ models: Models[K][]; ref?: ModelRef; model?: Models[K] }> {
    const catalog = await this.catalogs[media]?.(signal);
    const models = [...catalog?.models ?? []] as Models[K][];
    const ref = preferredModel(undefined, projectDefault, this.globalDefault?.(media) ?? catalog?.defaultModel) ?? models[0];
    return { models, ref, model: ref && models.find((model) => sameModel(model, ref)) };
  }

  /** 当没有选择图像模型或连接时未定义。 */
  async image(input: RunImageToolRequest, projectDefault?: ModelRef, signal?: AbortSignal): Promise<RunImageToolRequest | undefined> {
    // 一个没有大小的请求会得到两个维度，因为画布节点会发送它们：参考图像需要它们。
    const references = "images" in input && input.images !== undefined;
    const partial = input.size === undefined && (input.resolution === undefined || input.aspectRatio === undefined);
    let ref = preferredModel(input.imageModel, projectDefault, this.globalDefault?.("image"));
    let models: readonly ImageModel[] | undefined;
    if (!ref || partial) {
      const catalog = await this.catalogs.image?.(signal);
      models = catalog?.models ?? [];
      ref ??= catalog?.defaultModel ?? models[0];
    }
    if (!ref) return undefined;
    const request: RunImageToolRequest = { ...input, imageModel: modelRef(ref) };
    const model = partial ? models?.find((candidate) => sameModel(candidate, ref)) : undefined;
    if (!model) return request;
    const support = imageDimensionSupport(model);
    if (!support.resolution && !support.aspectRatio) {
      // 模型设定了自己的大小；在引用时，它会发送一个节点的默认对，而它忽略了这个对。
      if (references) return { ...request, ...DEFAULT_IMAGE_NODE_CONFIG } as RunImageToolRequest;
      const { resolution: _resolution, aspectRatio: _aspectRatio, ...rest } = request;
      return rest as RunImageToolRequest;
    }
    // 仅列出大小的模型在不需要时会保留默认大小。
    if (input.resolution === undefined && input.aspectRatio === undefined && !references && !model.generationOptions.length) return request;
    return { ...request, ...completeImageDimensions(model, input) } as RunImageToolRequest;
  }

  /** 未选择视频模型或连接时未定义。 */
  async video(input: RunVideoToolRequest, projectDefault?: ModelRef, signal?: AbortSignal): Promise<RunVideoToolRequest | undefined> {
    const catalog = await this.catalogs.video?.(signal);
    const ref = preferredModel(input.model, projectDefault, this.globalDefault?.("video") ?? catalog?.defaultModel) ?? catalog?.models[0];
    if (!ref) return undefined;
    const model = catalog?.models.find((candidate) => sameModel(candidate, ref));
    return model ? completeVideoOptions(model, { ...input, model: modelRef(ref) }) : { ...input, model: modelRef(ref) };
  }
}
