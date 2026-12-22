import { DOUBAO_SPEECH_PROVIDER_ID, type AudioKind } from "./audio.js";
import type { ModelRef } from "@/shared/contracts/contracts.js";

// compat：自β.5.6起，从β.7和2026-12-12中去除。
// 语音，音效，音乐和音频空间节点和生成-声波，生成-声效和生成-音乐工具，合并为音频节点和生成-音频。
// 从板文件，浏览器草稿，剪贴板，插件预设和生成历史中读取。compat：自β.5.0起，从β.7和2026-11-28.中删除。
// 自β.5.0以来没有代号的音频引用和字幕，在加载时从音频节点中被丢弃。
const DROPPED = ["subtitles", "audioReferences", "audioReferenceSerial"] as const;
// compat：自β.5.6起，从β.7和2026-12-12中删除。种子音频在成为杜宝演讲的模型之前，有自己的供应商 ID。
const SEED_AUDIO_PROVIDER_ID = "volcengine-seed-audio";

/** 提供商下保存的音频模型选择，。 */
export function currentAudioModel<T extends ModelRef | undefined>(model: T): T {
  return model?.provider === SEED_AUDIO_PROVIDER_ID ? { ...model, provider: DOUBAO_SPEECH_PROVIDER_ID } : model;
}
const oldModel = (model: unknown): model is ModelRef => Boolean(model && typeof model === "object" && (model as { provider?: unknown }).provider === SEED_AUDIO_PROVIDER_ID);

const NODE_KINDS: Readonly<Record<string, AudioKind | null>> = { speech: "speech", "sound-effect": "sound-effect", music: "music", "audio-scene": null };
const TOOL_KINDS: Readonly<Record<string, AudioKind>> = { "generate-speech": "speech", "generate-sound-effect": "sound-effect", "generate-music": "music" };

/** 种子音频曾经在提示之前得到这些；它们会移动到它，所以旧的作品听起来是一样的。 */
const SEED_AUDIO_INSTRUCTIONS: Readonly<Record<AudioKind, string>> = {
  speech: "Speak the following text exactly. ",
  "sound-effect": "Create a standalone game sound effect. Do not include speech, narration, singing, or background music. Description: ",
  music: "Create instrumental game background music. Do not include vocals, speech, narration, or lyrics. Description: ",
};

/** 在改变其提供者之前，保留预先统一种子音频选择的意图。 */
export function legacyAudioPrompt(model: { provider?: unknown } | undefined, kind: AudioKind | null, text: string): string {
  return kind && text && model?.provider === SEED_AUDIO_PROVIDER_ID ? `${SEED_AUDIO_INSTRUCTIONS[kind]}${text}` : text;
}

type Data = Record<string, unknown> & { model?: { provider?: unknown }; text?: unknown; prompt?: unknown; durationSeconds?: unknown };

function audioData(kind: AudioKind | null, data: Data): Record<string, unknown> {
  // 歌词和负面提示从未被提供者支持；现在的操作是模型的。
  const { text, lyrics: _lyrics, negativePrompt: _negative, operation: _operation, subtitles: _subtitles, audioReferences: _references, audioReferenceSerial: _serial, ...rest } = data;
  const own = typeof (kind === "speech" ? text : rest.prompt) === "string" ? String(kind === "speech" ? text : rest.prompt) : "";
  const prompt = legacyAudioPrompt(rest.model, kind, own);
  // 音频场景占用了任何正长；音频节点开始时间为0.1秒。
  const duration = typeof rest.durationSeconds === "number" && rest.durationSeconds < 0.1 ? { durationSeconds: 0.1 } : {};
  return { ...rest, prompt, ...duration, ...(oldModel(rest.model) ? { model: currentAudioModel(rest.model) } : {}) };
}

type NodeRecord = { id?: unknown; type: string; data?: Data };
const record = (node: unknown): node is NodeRecord => Boolean(node && typeof node === "object" && typeof (node as { type?: unknown }).type === "string");
const legacyType = (node: unknown): node is NodeRecord => record(node) && node.type in NODE_KINDS;
const droppedFields = (node: unknown): node is NodeRecord =>
  record(node) && node.type === "audio" && Boolean(node.data && typeof node.data === "object" && (DROPPED.some((key) => key in node.data!) || oldModel(node.data.model)));

/** 将每个语音，音效，音乐或音频空间节点读作音频节点，放下音频引用和字幕，并将种子音频移动到杜宝演讲下。 */
export function migrateLegacyAudioNodes<T>(value: T): { value: T; migrated: string[] } {
  const nodes = value && typeof value === "object" ? (value as { nodes?: unknown }).nodes : undefined;
  const changes = (node: unknown) => legacyType(node) || droppedFields(node);
  if (!Array.isArray(nodes) || !nodes.some(changes)) return { value, migrated: [] };
  const migrated: string[] = [];
  return {
    value: { ...value, nodes: nodes.map((node) => {
      if (legacyType(node)) {
        migrated.push(String(node.id));
        return { ...node, type: "audio", data: audioData(NODE_KINDS[node.type]!, node.data ?? {}) };
      }
      if (!droppedFields(node)) return node;
      migrated.push(String(node.id));
      const data = Object.fromEntries(Object.entries(node.data!).filter(([key]) => !(DROPPED as readonly string[]).includes(key)));
      return { ...node, data: oldModel(data.model) ? { ...data, model: currentAudioModel(data.model) } : data };
    }) },
    migrated,
  };
}

/** 读取 `generate-audio` 的工作或运行音频工具，保留该类型，所以重试选择一个合适的模型；种子音频选择在 Doubao Speech 下移动。 */
export function migrateLegacyAudioJob<T extends { toolId?: unknown; input?: unknown }>(record: T): T {
  const kind = typeof record.toolId === "string" ? TOOL_KINDS[record.toolId] : undefined;
  if (!kind) {
    const input = record.input as { model?: unknown } | undefined;
    return record.toolId === "generate-audio" && oldModel(input?.model) ? { ...record, input: { ...input, model: currentAudioModel(input.model) } } : record;
  }
  const input = record.input && typeof record.input === "object" ? { input: { ...audioData(kind, record.input as Data), kind } } : {};
  return { ...record, toolId: "generate-audio", ...input };
}
