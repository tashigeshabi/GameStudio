import { type AudioGenerationRequest, type AudioKind, type AudioModel, type AudioModelCatalog } from "@/shared/media/audio.js";
import type { ImageAspectRatio, ImageModel, ImageResolution, MediaModelUsage, Model3DAnimationAction, Model3DModel, Model3DOperation, Model3DOptions, ModelRef, ProjectState, VideoModel } from "@/shared/contracts/contracts.js";
import { remeshPolycountFor } from "@/shared/media/model3d-operations.js";
import { ignoredAudioOptions, selectAudioModel } from "@/daemon/modules/media/audio-generation.js";
import { ignoredImageOptions, imageDimensionSupport, sameModel, type MediaRequests } from "@/daemon/modules/media/media-requests.js";

type Models = {
  image: ImageModel;
  audio: AudioModel;
  video: VideoModel;
};
type MediaKind = keyof Models;
type ProjectDefaults = ProjectState["mediaModelDefaults"];

export const MEDIA_MODEL_QUERY = "inspect_media_models";

const OFF_NAMES: Record<MediaModelUsage, string> = { image: "images", video: "videos", "3d": "3D models", speech: "speech", "sound-effect": "sound effects", music: "music" };
/** 为什么智能体可能不会产生一种，以及该做什么。 */
export function generationOffMessage(usage: MediaModelUsage): string {
  return `Generating ${OFF_NAMES[usage]} is turned off in this project's settings, so nothing was generated. Don't retry or switch models: use files already in the project, asset_search when available, or placeholders made in code, and tell the user it is off.`;
}
const PAGE_SIZE = 12;
const ACTION_PAGE_SIZE = 60;

/** 3D模型作为世代选择它们：通过操作，和一个动画提供者的动作库。 */
export type Models3D = {
  /** 连接运行操作的模型。 */
  models(operation: Model3DOperation): Promise<Model3DModel[]>;
  /** 命名这个模型或没有这个模型的请求会怎样运行：它的选择和选择决定的连接模型。 */
  resolve(operation: Model3DOperation, model?: ModelRef): Promise<{ ref?: ModelRef; model?: Model3DModel }>;
  actions(model: ModelRef | undefined, options: Model3DOptions | undefined, signal?: AbortSignal): Promise<Model3DAnimationAction[]>;
};

function mediaModelRef(model: ModelRef): ModelRef {
  return { provider: model.provider, id: model.id };
}

function matchingModel<T extends ModelRef>(models: readonly T[], ref: ModelRef): T | undefined {
  return models.find((model) => sameModel(model, ref));
}

function imageOptions(model: ImageModel) {
  const dimensions = imageDimensionSupport(model);
  const options: Partial<Record<ImageResolution, ImageAspectRatio[]>> = {};
  for (const { resolution, aspectRatio } of model.generationOptions) {
    const ratios = options[resolution] ??= [];
    if (!ratios.includes(aspectRatio)) ratios.push(aspectRatio);
  }
  return {
    acceptsResolution: dimensions.resolution,
    acceptsAspectRatio: dimensions.aspectRatio,
    ...(dimensions.resolution && dimensions.aspectRatio ? { aspectRatiosByResolution: options }
      : dimensions.resolution ? { resolutions: Object.keys(options) }
      : dimensions.aspectRatio ? { aspectRatios: [...new Set(Object.values(options).flat())] } : {}),
  };
}

function describe3DModel(model: Model3DModel, operation: Model3DOperation) {
  const { min, max, default: fallback } = operation === "remesh" ? remeshPolycountFor(model) : model.polycount;
  return {
    ...mediaModelRef(model), name: model.name.slice(0, 100), operations: model.operations ?? ["image"],
    ...(operation === "image" ? { maxReferenceImages: model.maxReferenceImages, ...(model.referenceImageLabels ? { referenceImageLabels: model.referenceImageLabels } : {}) } : {}),
    // 折射保持了源的几何，所以只有生成和重刻才进行面值计数。
    ...(operation === "animate" ? {} : {
      ...(operation === "retexture" ? {} : { polycount: { min, max, default: fallback } }),
      supportsTexture: model.supportsTexture !== false, supportsPbr: model.supportsTexture !== false && model.supportsPbr !== false,
      ...(model.defaults ? { defaults: model.defaults } : {}),
    }),
  };
}

function describeModel(model: Models[MediaKind], audioCatalog?: AudioModelCatalog) {
  const identity = { ...mediaModelRef(model), name: model.name.slice(0, 100) };
  if ("generationOptions" in model) return {
    ...identity, ...imageOptions(model),
    supportsReferenceImage: model.supportsReferenceImage,
    ...(model.minReferenceImages ? { minReferenceImages: model.minReferenceImages } : {}),
    ...(model.referenceImageLabels ? { referenceImageLabels: model.referenceImageLabels } : {}),
    // 自身的设置，以参数键通过；选择值是它发送的值。
    ...(model.params?.length ? { params: model.params.map(({ key, type, title, description, default: fallback, options, minimum, maximum }) => ({
      key, type, title, ...(description ? { description } : {}), ...(fallback !== undefined ? { default: fallback } : {}),
      ...(options ? { options: options.map((option) => option.value) } : {}), ...(minimum !== undefined ? { minimum } : {}), ...(maximum !== undefined ? { maximum } : {}),
    })) } : {}),
  };
  if ("durations" in model) return {
    ...identity,
    resolutions: model.resolutions, aspectRatios: model.aspectRatios, durationsSeconds: model.durations,
    maxImageReferences: model.maxImageReferences, imageReferenceMode: model.imageReferenceMode,
    imageAspectRatios: model.imageAspectRatios, frameAspectRatios: model.frameAspectRatios,
  };
  const caps = model.capabilities;
  const provider = audioCatalog?.providers.find((item) => item.provider === model.provider);
  return {
    ...identity,
    produces: caps.produces, readsText: !!caps.readsText,
    formats: caps.formats, sampleRates: caps.sampleRates, sampleRatesByFormat: caps.sampleRatesByFormat,
    requiresVoice: !!caps.requiresVoice, hasDefaultVoice: !!provider?.defaultVoiceId, listsVoices: !!provider?.listsVoices,
    speedPercentRange: caps.readsText ? caps.speedRange ?? [-50, 100] : undefined,
    supportsPitch: !!caps.supportsPitch, supportsVolume: !!caps.supportsVolume, supportsStyle: !!caps.supportsStyle,
    supportsSSML: !!caps.supportsSSML, supportsSpeechOptions: !!caps.supportsSpeechOptions,
    supportsLoop: !!caps.supportsLoop, supportsInstrumental: !!caps.supportsInstrumental,
    minDurationSeconds: caps.minDurationSeconds, maxDurationSeconds: caps.maxDurationSeconds, maxTextCharacters: caps.maxTextCharacters,
  };
}

type Selection<T extends ModelRef> = { models: T[]; effective?: T; unavailable?: ModelRef; audioCatalog?: AudioModelCatalog };
/** 报告生成会使用什么：图像和视频选择来自同 `MediaRequests` 生成解决。 */
export class AgentMediaModels {
  constructor(
    private readonly requests: MediaRequests,
    private readonly audio: (() => Promise<AudioModelCatalog>) | undefined,
    private readonly defaults: () => ProjectDefaults,
    private readonly models3D?: Models3D,
    private readonly off: (usage: MediaModelUsage) => boolean = () => false,
    /** 保存的参考，即为当前插件的供应商，因为它是生成地图。 */
    private readonly migrateAudio: (model: ModelRef | undefined, kind: AudioKind | undefined) => ModelRef | undefined = (model) => model,
  ) {}

  /** 这个人是否为智能体关了这种电话。 */
  generationOff(usage: MediaModelUsage): boolean { return this.off(usage); }

  /**
   * 拒绝给智能体一个被关闭的种类。声音会被检查在它运行的模型上：当该模型制造出来时需要的那种，否则模型制造的每一种。
   */
  async assertOn(usage: MediaModelUsage | { model?: ModelRef; kind?: AudioKind }): Promise<void> {
    if (typeof usage === "string") {
      if (this.off(usage)) throw new Error(generationOffMessage(usage));
      return;
    }
    const catalog = await this.audio?.();
    const model = catalog && selectAudioModel(catalog, this.migrateAudio(usage.model, usage.kind), usage.kind, this.defaults());
    const produces = model?.capabilities.produces ?? [usage.kind ?? "speech"];
    const kinds = usage.kind && produces.includes(usage.kind) ? [usage.kind] : produces;
    const blocked = kinds.find((kind) => this.off(kind));
    if (blocked) throw new Error(`${generationOffMessage(blocked)}${kinds.length > 1 ? " To make another kind this model makes, set kind." : ""}`);
  }

  async #selection<K extends MediaKind>(media: K, kind?: AudioKind, signal?: AbortSignal): Promise<Selection<Models[K]>>;
  async #selection(media: MediaKind, kind?: AudioKind, signal?: AbortSignal): Promise<Selection<Models[MediaKind]>> {
    const defaults = this.defaults();
    if (media === "audio") {
      const audioCatalog = await this.audio?.();
      if (!audioCatalog) return { models: [] };
      return {
        audioCatalog,
        models: audioCatalog.models.filter((model) => kind ? model.capabilities.produces.includes(kind) : model.capabilities.produces.length > 0),
        effective: selectAudioModel(audioCatalog, undefined, kind, defaults),
      };
    }
    const { models, ref, model } = await this.requests.effective(media, defaults?.[media], signal);
    return { models, effective: model, unavailable: model ? undefined : ref };
  }

  async inspect(media: MediaKind, options: { kind?: AudioKind; search?: string; model?: ModelRef; alternatives?: boolean; offset?: number }, signal?: AbortSignal) {
    const usage = media === "audio" ? options.kind ?? "speech" : media;
    if (this.off(usage)) return { effective: null, generationOff: true, note: generationOffMessage(usage) };
    const { models, effective, unavailable, audioCatalog } = await this.#selection(media, options.kind, signal);
    const model = options.model && matchingModel(models, options.model);
    const search = options.search?.trim().toLowerCase();
    const list = options.alternatives || Boolean(search) || options.offset !== undefined;
    const offset = options.offset ?? 0;
    const matches = list ? models.filter((candidate) =>
      !search || [candidate.name, candidate.id, candidate.provider, candidate.providerName].some((value) => value.toLowerCase().includes(search))) : [];
    return {
      effective: effective ? describeModel(effective, audioCatalog) : unavailable ? { ...mediaModelRef(unavailable), unavailable: true } : null,
      ...(options.model ? { model: model ? describeModel(model, audioCatalog) : null } : {}),
      ...(list ? {
        models: matches.slice(offset, offset + PAGE_SIZE).map((candidate) => describeModel(candidate, audioCatalog)),
        ...(matches.length > offset + PAGE_SIZE ? { nextOffset: offset + PAGE_SIZE } : {}),
      } : {}),
    };
  }

  /** 3D模型是运行使用及其限制；对于动画，它的库为钻机提供的移动也使用。 */
  async inspect3D(operation: Model3DOperation, options: { model?: ModelRef; alternatives?: boolean; rig?: Model3DOptions; search?: string; offset?: number }, signal?: AbortSignal) {
    if (this.off("3d")) return { effective: null, generationOff: true, note: generationOffMessage("3d") };
    if (!this.models3D) throw new Error("3D models can't be inspected here");
    const describe = ({ ref, model }: { ref?: ModelRef; model?: Model3DModel }) =>
      model ? describe3DModel(model, operation) : ref ? { ...mediaModelRef(ref), unavailable: true } : null;
    const [models, effective, named] = await Promise.all([
      this.models3D.models(operation), this.models3D.resolve(operation), options.model && this.models3D.resolve(operation, options.model),
    ]);
    // 对于动画，搜索找到动作；对于3D，模型。
    const search = options.search?.trim().toLowerCase(), offset = options.offset ?? 0;
    const matches = operation !== "animate" && (options.alternatives || search || options.offset !== undefined)
      ? models.filter((model) => !search || [model.name, model.id, model.provider, model.providerName].some((value) => value.toLowerCase().includes(search)))
      : undefined;
    const result = {
      effective: describe(effective),
      ...(named ? { model: describe(named) } : {}),
      ...(matches ? {
        models: matches.slice(offset, offset + PAGE_SIZE).map((model) => describe3DModel(model, operation)),
        ...(matches.length > offset + PAGE_SIZE ? { nextOffset: offset + PAGE_SIZE } : {}),
      } : operation === "animate" && options.alternatives ? { models: models.slice(0, PAGE_SIZE).map((model) => describe3DModel(model, operation)) } : {}),
    };
    // 移动属于供应商和钻机版本，所以一旦一个连接起来，它们就被列出来呼号的用户名。
    if (operation !== "animate" || !(named ?? effective).model) return result;
    const library = await this.models3D.actions(options.model, options.rig, signal);
    const moves = search ? library.filter((action) => [action.name, action.category, action.subCategory].some((value) => value?.toLowerCase().includes(search))) : library;
    return {
      ...result, actionCount: moves.length,
      actions: moves.slice(offset, offset + ACTION_PAGE_SIZE).map(({ id, name, category }) => ({ id, name, ...(category ? { category } : {}) })),
      ...(moves.length > offset + ACTION_PAGE_SIZE ? { nextOffset: offset + ACTION_PAGE_SIZE } : {}),
    };
  }

  /** 一种被描述为 `inspect` 的每一个连接模型，一个没有模型的要求都会使用。 */
  async list(media: "image" | "audio", kind?: AudioKind, signal?: AbortSignal) {
    const { models, effective, audioCatalog } = await this.#selection(media, kind, signal);
    return {
      ...(effective ? { default: mediaModelRef(effective) } : {}),
      models: models.map((model) => describeModel(model, audioCatalog)),
    };
  }

  /** 选择请求所决定的不会应用的模型，找到生成方式。当无法分辨时空。 */
  async ignored(media: "image", request: { imageModel?: ModelRef; size?: unknown; resolution?: unknown; aspectRatio?: unknown }, signal?: AbortSignal): Promise<string[]>;
  async ignored(media: "audio", request: AudioGenerationRequest, signal?: AbortSignal): Promise<string[]>;
  async ignored(media: "image" | "audio", request: object, signal?: AbortSignal): Promise<string[]> {
    if (media === "audio") {
      const catalog = await this.audio?.();
      const audio = request as AudioGenerationRequest;
      const model = catalog && selectAudioModel(catalog, audio.model, audio.kind, this.defaults());
      return model ? ignoredAudioOptions(model, audio) : [];
    }
    const image = request as { imageModel?: ModelRef; size?: unknown; resolution?: unknown; aspectRatio?: unknown };
    if (image.size === undefined && image.resolution === undefined && image.aspectRatio === undefined) return [];
    const { models, model: effective } = await this.requests.effective("image", this.defaults()?.image, signal);
    const model = image.imageModel ? matchingModel(models, image.imageModel) : effective;
    return model ? ignoredImageOptions(model, image) : [];
  }
}
