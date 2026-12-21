import {
  type AudioGenerationRequest,
  type AudioKind,
  type AudioModel,
  type AudioModelCatalog,
  type AudioOutputFormat,
  type AudioTranscription,
  type AudioTranscriptionRequest,
  type AudioVoicePage,
  type GeneratedAudio,
} from "../../../shared/media/audio.js";
import { currentAudioModel } from "../../../shared/media/audio-legacy.js";
import type { ModelRef } from "../../../shared/contracts/contracts.js";
import type { MediaTaskJournal } from "./media-task-journal.js";

export class AudioGenerationError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
  }
}

export function validateAudioOutputFormat(model: AudioModel, format: AudioOutputFormat): void {
  const formats = model.capabilities.formats;
  if (!formats.includes(format)) {
    throw new AudioGenerationError(`The selected audio model does not support ${format}. Supported formats: ${formats.join(", ") || "none"}.`, 400);
  }
}

export interface AudioProviderAdapter {
  readonly id: string;
  readonly name: string;
  defaultVoiceId?(): string | undefined;
  configured(): boolean;
  enabled(): boolean;
  models(): AudioModel[];
  /** `journal` 保留了插件提供者的任务或结果，因此重试不再支付。 */
  generate(
    input: AudioGenerationRequest,
    signal?: AbortSignal,
    journal?: MediaTaskJournal,
  ): Promise<GeneratedAudio>;
  /** 列出账户中的声音，用于没有内置列表的提供者。 */
  voices?(query: { search?: string; pageToken?: string }, signal?: AbortSignal): Promise<AudioVoicePage>;
  /** 将音频转换成文本，并使用设置 `transcribes` 的模型。 */
  transcribe?(input: AudioTranscriptionRequest, signal?: AbortSignal): Promise<AudioTranscription>;
}

export interface AudioGenerator {
  catalog(): Promise<AudioModelCatalog> | AudioModelCatalog;
  generate(
    input: AudioGenerationRequest,
    signal?: AbortSignal,
    journal?: MediaTaskJournal,
  ): Promise<GeneratedAudio>;
  voices?(provider: string, query: { search?: string; pageToken?: string }, signal?: AbortSignal): Promise<AudioVoicePage>;
  transcribe?(input: AudioTranscriptionRequest, signal?: AbortSignal): Promise<AudioTranscription>;
}

export class ProviderAudio implements AudioGenerator {
  constructor(
    /** 内置供应商和插件都加了，它们来去不来。 */
    private readonly adapters: readonly AudioProviderAdapter[] | (() => Promise<readonly AudioProviderAdapter[]>),
    /** 每种类型的全球默认模型。 */
    private readonly defaults: () => Partial<Record<AudioKind, ModelRef>> = () => ({}),
  ) {}

  async #adapters(): Promise<readonly AudioProviderAdapter[]> {
    return typeof this.adapters === "function" ? this.adapters() : this.adapters;
  }

  async catalog(): Promise<AudioModelCatalog> {
    const defaultModels = this.defaults();
    const adapters = await this.#adapters();
    const providers = adapters.map((adapter) => {
      const configured = adapter.configured();
      const enabled = adapter.enabled();
      return {
        provider: adapter.id,
        name: adapter.name,
        ...(adapter.defaultVoiceId?.() ? { defaultVoiceId: adapter.defaultVoiceId() } : {}),
        ...(adapter.voices ? { listsVoices: true } : {}),
        configured,
        state: !enabled
          ? ("disabled" as const)
          : configured
            ? ("ready" as const)
            : ("not_configured" as const),
        ...(!configured
          ? { message: `Connect ${adapter.name} before generating audio.` }
          : {}),
      };
    });
    return {
      models: adapters
        .filter((adapter) => adapter.configured() && adapter.enabled())
        .flatMap((adapter) => adapter.models()),
      providers,
      ...(Object.keys(defaultModels).length ? { defaultModels } : {}),
    };
  }

  /**
   * 请求的模型；或者项目默认的一类，然后是全球的，跳过一个尚未准备好的默认；或者第一个准备好的模型，使该类型的模型更喜欢读出文字的模型。没有一种，语音默认就适用，就像它们适用于一个新的音频节点一样。
   */
  async resolveModel(requested?: ModelRef, kind?: AudioKind, projectDefaults?: Partial<Record<AudioKind, ModelRef>>): Promise<AudioModel | undefined> {
    return selectAudioModel(await this.catalog(), requested, kind, projectDefaults);
  }

  async generate(
    input: AudioGenerationRequest,
    signal?: AbortSignal,
    journal?: MediaTaskJournal,
  ): Promise<GeneratedAudio> {
    const model = await this.resolveModel(input.model, input.kind);
    if (!model) {
      if (input.model)
        throw new AudioGenerationError("The selected audio model is unavailable", 400);
      throw new AudioGenerationError(
        `No ${input.kind ? `${input.kind.replace("-", " ")} ` : ""}audio model is available. Connect an audio provider first.`,
        503,
      );
    }
    const adapter = (await this.#adapters()).find(
      (candidate) => candidate.id === model.provider,
    );
    if (!adapter)
      throw new AudioGenerationError(
        "The selected audio provider is unavailable",
        503,
      );
    return adapter.generate({ ...forModel(input, model), model: { provider: model.provider, id: model.id } }, signal, journal);
  }

  /** 提供商的账户声音的一页。 */
  async voices(provider: string, query: { search?: string; pageToken?: string }, signal?: AbortSignal): Promise<AudioVoicePage> {
    const adapter = (await this.#adapters()).find((candidate) => candidate.id === provider);
    if (!adapter?.voices) throw new AudioGenerationError("This audio provider has no voice list", 404);
    if (!adapter.enabled()) throw new AudioGenerationError(`${adapter.name} is disabled`, 503);
    if (!adapter.configured()) throw new AudioGenerationError(`Connect ${adapter.name} before listing its voices`, 503);
    return adapter.voices(query, signal);
  }

  /** 与请求的模型进行转录，或者第一个可以完成的。 */
  async transcribe(input: AudioTranscriptionRequest, signal?: AbortSignal): Promise<AudioTranscription> {
    const model = (await this.catalog()).models.find((candidate) => candidate.capabilities.transcribes && (!input.model || sameModel(candidate, input.model)));
    if (!model) {
      throw input.model
        ? new AudioGenerationError("The selected transcription model is unavailable", 400)
        : new AudioGenerationError("No transcription model is available. Connect an audio provider that transcribes speech first.", 503);
    }
    const adapter = (await this.#adapters()).find((candidate) => candidate.id === model.provider);
    if (!adapter?.transcribe) throw new AudioGenerationError("The selected audio provider cannot transcribe", 503);
    return adapter.transcribe({ ...input, model: { provider: model.provider, id: model.id } }, signal);
  }
}

const SPEECH_OPTION_KEYS = ["voiceKind", "voiceModel", "autoLanguage", "dialect", "pronunciation", "silenceMs", "sectionId"] as const;

/** 选项是请求设置，模型所声明的能力不取，所以它的提供者不使用它们。 */
export function ignoredAudioOptions(model: AudioModel, request: AudioGenerationRequest): string[] {
  const caps = model.capabilities;
  return [
    ...(request.loop && !caps.supportsLoop ? ["loop"] : []),
    ...(request.instrumental && !caps.supportsInstrumental ? ["instrumental"] : []),
    ...(request.pitch !== undefined && !caps.supportsPitch ? ["pitch"] : []),
    ...(request.volume !== undefined && !caps.supportsVolume ? ["volume"] : []),
    ...(request.style !== undefined && !caps.supportsStyle ? ["style"] : []),
    ...(request.ssml !== undefined && !caps.supportsSSML ? ["ssml"] : []),
    ...(request.speed !== undefined && !caps.readsText && !caps.speedRange ? ["speed"] : []),
    ...(caps.supportsSpeechOptions ? [] : SPEECH_OPTION_KEYS.filter((key) => request[key] !== undefined)),
    ...(request.output?.bitRate !== undefined && !caps.supportsSpeechOptions ? ["output.bitRate"] : []),
  ];
}

export function selectAudioModel(
  catalog: AudioModelCatalog,
  requested?: ModelRef,
  kind?: AudioKind,
  projectDefaults?: Partial<Record<AudioKind, ModelRef>>,
): AudioModel | undefined {
  const models = catalog.models.filter((model) => model.capabilities.produces.length);
  if (requested) return models.find((model) => sameModel(model, currentAudioModel(requested)));
  const fitting = kind ? models.filter((model) => model.capabilities.produces.includes(kind)) : models;
  const defaultKind = kind ?? "speech";
  const preferred = [projectDefaults?.[defaultKind], catalog.defaultModels?.[defaultKind]];
  for (const model of preferred) {
    const ready = model && fitting.find((candidate) => sameModel(candidate, model));
    if (ready) return ready;
  }
  return (kind === "speech" ? fitting.find((model) => model.capabilities.readsText) : undefined) ?? fitting[0];
}

function sameModel(left: ModelRef, right: ModelRef): boolean {
  return left.provider === right.provider && left.id === right.id;
}

/**
 * 一个请求为每个模型服务，所以它可能带有所选模型不使用的选项，比如一个节点的早期模型所保留的长度。这些被丢弃；适配器检查了其余的。
 */
function forModel(input: AudioGenerationRequest, model: AudioModel): AudioGenerationRequest {
  const caps = model.capabilities;
  const { kind, durationSeconds, loop, instrumental, voiceId, speed, ...rest } = input;
  const fixedSpeed = caps.speedRange && caps.speedRange[0] === caps.speedRange[1] ? caps.speedRange[0] : undefined;
  return {
    ...rest,
    // 保留节点上保存的交付设置；一个固定速度模型使用其宣布的速率。
    ...(fixedSpeed !== undefined ? { speed: fixedSpeed } : speed !== undefined ? { speed } : {}),
    // 什么样的是通缉犯，一个制造一个以上模型的模型。
    ...(kind && caps.produces.length > 1 && caps.produces.includes(kind) ? { kind } : {}),
    ...(durationSeconds !== undefined && (caps.maxDurationSeconds !== undefined || caps.minDurationSeconds !== undefined) ? { durationSeconds } : {}),
    ...(loop !== undefined && caps.supportsLoop ? { loop } : {}),
    ...(instrumental !== undefined && caps.supportsInstrumental ? { instrumental } : {}),
    ...(voiceId !== undefined && caps.supportsSpeaker ? { voiceId } : {}),
  };
}
