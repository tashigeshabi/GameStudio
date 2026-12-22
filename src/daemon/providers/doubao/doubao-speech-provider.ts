import {
  DOUBAO_SPEECH_PROVIDER_ID,
  DOUBAO_SPEECH_PROVIDER_NAME,
  type AudioGenerationRequest,
  type AudioModel,
  type GeneratedAudio,
} from "@/shared/media/audio.js";
import type { AudioProviderAdapter } from "@/daemon/modules/media/audio-generation.js";
import type { DoubaoService } from "./doubao-voice-settings.js";
import { SEED_AUDIO_MODEL_ID, VolcengineSeedAudioProvider } from "@/daemon/providers/volcengine/volcengine-seed-audio-provider.js";
import { VolcengineTtsProvider } from "@/daemon/providers/volcengine/volcengine-tts-provider.js";

export interface DoubaoSpeechOptions {
  /** 一个服务的键；两者读取相同的键，除非旧的每个服务的键仍然保存。 */
  key(service: DoubaoService): string | undefined;
  defaultVoiceId(): string | undefined;
  enabled(): boolean;
  request?: typeof fetch;
}

/**
 * Doubao Speech：一个提供商，有一个钥匙和一个开关，提供语音综合（TTS 和种子音频。它们是独立的。 APIs 所以每个型号都叫它自己的。
 */
export class DoubaoSpeechProvider implements AudioProviderAdapter {
  readonly id = DOUBAO_SPEECH_PROVIDER_ID;
  readonly name = DOUBAO_SPEECH_PROVIDER_NAME;
  readonly #speech: VolcengineTtsProvider;
  readonly #seed: VolcengineSeedAudioProvider;

  constructor(private readonly options: DoubaoSpeechOptions) {
    this.#speech = new VolcengineTtsProvider(() => options.key("volcengine-tts"), options.request, undefined, undefined, options.defaultVoiceId);
    this.#seed = new VolcengineSeedAudioProvider(() => options.key("volcengine-seed-audio"), options.request);
  }

  defaultVoiceId(): string | undefined {
    return this.options.defaultVoiceId();
  }
  configured(): boolean {
    return this.#speech.configured() || this.#seed.configured();
  }
  enabled(): boolean {
    return this.options.enabled();
  }
  /** 具有关键功能的服务模式。 */
  models(): AudioModel[] {
    return [this.#speech, this.#seed].filter((service) => service.configured()).flatMap((service) => service.models());
  }
  generate(input: AudioGenerationRequest, signal?: AbortSignal): Promise<GeneratedAudio> {
    return input.model?.id === SEED_AUDIO_MODEL_ID ? this.#seed.generate(input, signal) : this.#speech.generate(input, signal);
  }
}
