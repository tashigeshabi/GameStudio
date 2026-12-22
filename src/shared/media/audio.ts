import type { ModelRef } from "@/shared/contracts/contracts.js";
import { VOLCENGINE_TTS_VOICES } from "@/shared/doubao-voices.js";

/** 模型的音频是干什么的。它描述模型，当一个请求命名为无；请求不带其它内容时，它选择一个。 */
export const AUDIO_KINDS = ["speech", "sound-effect", "music"] as const;
export type AudioKind = (typeof AUDIO_KINDS)[number];

export const AUDIO_OUTPUT_FORMATS = ["mp3", "wav", "ogg_opus"] as const;
export type AudioOutputFormat = (typeof AUDIO_OUTPUT_FORMATS)[number];

export const AUDIO_VOICE_ID_MAX_LENGTH = 256;
/** 一个音频节点或工具所占用的时间最长的提示；每个模型都会设置自己的，通常更低的， `maxTextCharacters`。 */
export const AUDIO_PROMPT_MAX_LENGTH = 40_000;
export const AUDIO_VOICE_ID_PATTERN = "^[A-Za-z0-9_-]+$";
/** 杜宝言是一供应商； ID 是其语音服务，从种子音频加入之前开始，所以保存的选择仍然匹配。 */
export const DOUBAO_SPEECH_PROVIDER_ID = "volcengine-tts";
export const DOUBAO_SPEECH_PROVIDER_NAME = "Doubao Speech";

export const AUDIO_SAMPLE_RATES = [
  8_000, 16_000, 22_050, 24_000, 32_000, 40_000, 44_100, 48_000,
] as const;
export type AudioSampleRate = (typeof AUDIO_SAMPLE_RATES)[number];

export interface AudioOutputSettings {
  format?: AudioOutputFormat;
  sampleRate?: AudioSampleRate;
  channels?: 1 | 2;
  bitRate?: number;
}

export interface AudioSettings {
  voiceId?: string;
  voiceKind?: "preset" | "cloned";
  voiceModel?: "standard" | "expressive";
  language?: string;
  autoLanguage?: boolean;
  dialect?: string;
  style?: string;
  speed?: number;
  pitch?: number;
  volume?: number;
  ssml?: string;
  pronunciation?: Array<{ word: string; replacement: string }>;
  silenceMs?: number;
  sectionId?: string;
  output?: AudioOutputSettings;
}

/** 每个音频模型都有一个请求；模型决定了即时手段和哪些选项适用。 */
export interface AudioGenerationRequest extends AudioSettings {
  model?: ModelRef;
  /** 读文的模型的词句准确，或者对其余的音频的描述。 */
  prompt: string;
  /** 选择一个模型，当 `model` 缺席时，可以制作这种音频。 */
  kind?: AudioKind;
  durationSeconds?: number;
  loop?: boolean;
  /** 音乐没有声响，为设置 `supportsInstrumental` 的模特。 */
  instrumental?: boolean;
}

export interface AudioModelCapabilities {
  /** 其制作的音效种类；对于一个只转录的模型来说是空的。 */
  produces: AudioKind[];
  /** 逐字说即时词，用声，而不是听从描述。 */
  readsText?: boolean;
  /** 将音频转换成文本。 */
  transcribes?: boolean;
  languages?: string[];
  formats: AudioOutputFormat[];
  sampleRates?: AudioSampleRate[];
  /** 明确通道数为接受的插件；缺席意味着提供者选择输出。 */
  channels?: (1 | 2)[];
  maxTextCharacters?: number;
  maxDurationSeconds?: number;
  supportsSSML?: boolean;
  supportsLoop?: boolean;
  supportsInstrumental?: boolean;
  supportsSpeaker?: boolean;
  supportsPitch?: boolean;
  supportsVolume?: boolean;
  supportsStyle?: boolean;
  sampleRatesByFormat?: Partial<Record<AudioOutputFormat, AudioSampleRate[]>>;
  /** 文字对语音请求选项：发音，语言检测，方言，沉默，段，位率和克隆语音模型。 */
  supportsSpeechOptions?: boolean;
  /** 此模型的语音率在共享- 50..。100 比例中被接受；尚未设置时的全比例。等值表示固定比例。 */
  speedRange?: readonly [number, number];
  /** 语音需要从提供者自己的列表中选择一个声音；不存在默认。 */
  requiresVoice?: boolean;
  /** 这个模型的音频最短最长，几秒钟。 */
  minDurationSeconds?: number;
}

/** 提供商提供的声音，从其账户中列出，而不是从中建立。 */
export interface AudioVoice {
  id: string;
  name: string;
  /** 寄存样本；播放时不会花掉世代配额。 */
  previewUrl?: string;
  labels?: Record<string, string>;
}

export interface AudioVoicePage {
  voices: AudioVoice[];
  /** 递回读下一页；上一页缺席。 */
  nextPageToken?: string;
}

export interface AudioTranscriptionRequest {
  bytes: Uint8Array;
  mediaType: string;
  name: string;
  /** ISO 639-1或639-3；提供者缺席时检测。 */
  language?: string;
  model?: ModelRef;
}

export interface AudioTranscription {
  text: string;
  language?: string;
  model: ModelRef;
}

export interface AudioModel extends ModelRef {
  name: string;
  providerName: string;
  protocol: string;
  capabilities: AudioModelCapabilities;
}

export interface AudioProviderCatalogStatus {
  provider: string;
  name: string;
  configured: boolean;
  state: "ready" | "not_configured" | "disabled" | "error";
  message?: string;
  defaultVoiceId?: string;
  /** 它的声音从账户中列出，通过 `/audio-providers/:provider/voices`。 */
  listsVoices?: boolean;
}

export interface AudioModelCatalog {
  models: AudioModel[];
  providers: AudioProviderCatalogStatus[];
  /** 每个类型的全局默认；智能体和新的音频节点在没有命名模型时使用。 */
  defaultModels?: Partial<Record<AudioKind, ModelRef>>;
}

export interface AudioMetadata {
  durationMs?: number;
  originalDurationMs?: number;
  sampleRate?: number;
  channels?: number;
  codec?: string;
  providerRequestId?: string;
  usageCharacters?: number;
}

/** 在β.5.0之前形成的素材也可能持有 `subtitles`，但无任何内容。 */
export interface AudioAssetData {
  metadata?: AudioMetadata;
  /** 在β.5.6之前制造的素材具有较旧的操作形状，有 `operation`，而用 `text` 来表达。 */
  request?: AudioGenerationRequest;
}

export interface GeneratedAudio {
  bytes: Uint8Array;
  mediaType: "audio/mpeg" | "audio/wav" | "audio/ogg";
  model: ModelRef;
  metadata?: AudioMetadata;
}

export interface VolcengineTtsVoice {
  id: string;
  name: string;
  gender: "female" | "male";
  /** 主语作为 explicit_language 代码。 */
  language: string;
  /** 接受 explicit_dialect 选项。 */
  dialects?: true;
  /** 忽略 context_texts 语音指令。 */
  noInstructions?: true;
  /** ListSpeakers 的官方样本；播放它不花费合成配额。 */
  trialUrl?: string;
}

export { VOLCENGINE_TTS_VOICES };
export function findVolcengineTtsVoice(id: string | undefined): VolcengineTtsVoice | undefined {
  return id ? VOLCENGINE_TTS_VOICES.find((voice) => voice.id === id) : undefined;
}

/** `dialects` 标记的声音的 explicit_dialect 值。 */
export const DOUBAO_TTS_DIALECTS = ["beijing", "dongbei", "henan", "shaanxi", "shanghai", "sichuan", "tianjin", "yue"] as const;

export function audioExtension(mediaType: string): "mp3" | "wav" | "ogg" {
  return mediaType === "audio/wav" ? "wav" : mediaType === "audio/ogg" ? "ogg" : "mp3";
}

export const AUDIO_SETTING_KEYS = ["voiceId", "voiceKind", "voiceModel", "language", "autoLanguage", "dialect", "style", "speed", "pitch", "volume", "ssml", "pronunciation", "silenceMs", "sectionId", "output"] as const;
export function audioSettings(data: AudioSettings): AudioSettings {
  return Object.fromEntries(AUDIO_SETTING_KEYS.flatMap((key) => data[key] !== undefined ? [[key, data[key]]] : [])) as AudioSettings;
}
export function audioCompanionFiles(name: string, data: AudioAssetData): Array<{ name: string; mediaType: string; role: "metadata"; text: string }> {
  const metadata = {
    ...(data.metadata ? { metadata: data.metadata } : {}),
    ...(data.request ? { request: data.request } : {}),
  };
  return [{ name: `${name}.audio.json`, mediaType: "application/json", role: "metadata", text: `${JSON.stringify(metadata, null, 2)}\n` }];
}
