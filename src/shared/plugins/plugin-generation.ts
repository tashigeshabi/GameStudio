// 一个插件使用 OhMyGame ( `capabilities.media`， API 2.38.0)中设定的人的图像和音频模型，一个页面用 `host.media` 来询问； `src/daemon/modules/plugin/plugin-generation.ts` 运行每个请求，与应用自己生成的方式一样，用 `readPluginGenerationRequest` 来检查。

import { AUDIO_KINDS, AUDIO_PROMPT_MAX_LENGTH, AUDIO_VOICE_ID_MAX_LENGTH, type AudioKind } from "@/shared/media/audio.js";
import {
  IMAGE_ASPECT_RATIOS,
  IMAGE_MAX_REFERENCE_IMAGES,
  IMAGE_OUTPUT_COUNTS,
  IMAGE_RESOLUTIONS,
  type ImageAspectRatio,
  type ImageModelParams,
  type ImageOutputCount,
  type ImageResolution,
} from "@/shared/contracts/contracts.js";

export type PluginGenerationKind = "image" | "audio";

/** 工作图像来自：base64数据及其介质类型。 */
export interface PluginGenerationImage {
  data: string;
  type: "image/png" | "image/jpeg" | "image/webp";
}

export type PluginGenerationRequest =
  | {
    media: "image";
    prompt: string;
    /** `media.models("image")` 中的一个；被忽略时的默认模型。 */
    model?: { provider: string; id: string };
    /** 要么一个人就够了另一个是模特儿最近的。 */
    resolution?: ImageResolution;
    aspectRatio?: ImageAspectRatio;
    /** 多少图像，1到4。 */
    outputs?: ImageOutputCount;
    transparentBackground?: boolean;
    /** 图像可以工作，对于一个模型，他们带走了。 */
    images?: PluginGenerationImage[];
    /** 模式的自设，从它的 `params` 在 `media.models("image")` 中。 */
    params?: ImageModelParams;
  }
  | {
    media: "audio";
    /** 语音模型所讲的词，或对音效或音乐的描述。 */
    prompt: string;
    /** `media.models("audio")` 之一；被忽略时，为 `kind` 默认。 */
    model?: { provider: string; id: string };
    kind?: AudioKind;
    durationSeconds?: number;
    loop?: boolean;
    instrumental?: boolean;
    voiceId?: string;
  };

/** 一份请求文件，作为 Base64；该页以 Blob 的形式听到它。 */
export interface PluginGenerationFile {
  name: string;
  type: string;
  data: string;
}

export interface PluginGenerationResult {
  model?: { provider: string; id: string };
  files: PluginGenerationFile[];
}

export const PLUGIN_GENERATION_LIMITS = {
  /** 一个插件的多少请求一次运行，一次运行一次。 */
  concurrent: 2,
  perMinute: 10,
  /** 每个图像都从，作为基座64。 */
  imageChars: 7_000_000,
  imagePrompt: 32_000,
} as const;

/** 工作时最能工作的形象可能是在基底64之前，基底64能使其生长三分之一。 */
export const PLUGIN_GENERATION_IMAGE_MAX_BYTES = Math.floor(PLUGIN_GENERATION_LIMITS.imageChars / 4) * 3;

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
const NAME = /^[A-Za-z0-9._:/@+-]{1,200}$/;
const VOICE = /^[A-Za-z0-9_-]+$/;

/** 检查插件的请求，返回它或拒绝的原因。 */
export function readPluginGenerationRequest(value: unknown): { ok: true; request: PluginGenerationRequest } | { ok: false; error: string } {
  const fail = (error: string) => ({ ok: false as const, error });
  if (!value || typeof value !== "object" || Array.isArray(value)) return fail("A media request is an object");
  const { media, prompt, model, ...rest } = value as Record<string, unknown>;
  if (media !== "image" && media !== "audio") return fail("media is image or audio");
  const longest = media === "image" ? PLUGIN_GENERATION_LIMITS.imagePrompt : AUDIO_PROMPT_MAX_LENGTH;
  if (typeof prompt !== "string" || !prompt.trim() || prompt.length > longest)
    return fail(`prompt is text of 1 to ${longest.toLocaleString("en")} characters`);
  let chosen: { provider: string; id: string } | undefined;
  if (model !== undefined) {
    const { provider, id } = (model ?? {}) as Record<string, unknown>;
    if (typeof provider !== "string" || !NAME.test(provider) || typeof id !== "string" || !NAME.test(id))
      return fail(`model is { provider, id }, one of media.models("${media}")`);
    chosen = { provider, id };
  }
  const allowed = media === "image"
    ? ["resolution", "aspectRatio", "outputs", "transparentBackground", "images", "params"]
    : ["kind", "durationSeconds", "loop", "instrumental", "voiceId"];
  const other = Object.keys(rest).find((key) => !allowed.includes(key));
  if (other) return fail(`An ${media} request has no ${other}`);
  const base = { prompt, ...(chosen ? { model: chosen } : {}) };
  if (media === "audio") {
    const { kind, durationSeconds, loop, instrumental, voiceId } = rest;
    if (kind !== undefined && !(AUDIO_KINDS as readonly unknown[]).includes(kind)) return fail(`kind is ${AUDIO_KINDS.join(", ")}`);
    if (durationSeconds !== undefined && (typeof durationSeconds !== "number" || !(durationSeconds >= 0.1 && durationSeconds <= 600)))
      return fail("durationSeconds is a number from 0.1 to 600");
    if (loop !== undefined && typeof loop !== "boolean") return fail("loop is true or false");
    if (instrumental !== undefined && typeof instrumental !== "boolean") return fail("instrumental is true or false");
    if (voiceId !== undefined && (typeof voiceId !== "string" || !voiceId || voiceId.length > AUDIO_VOICE_ID_MAX_LENGTH || !VOICE.test(voiceId)))
      return fail("voiceId is letters, digits, dashes or underscores");
    return {
      ok: true,
      request: {
        media, ...base,
        ...(kind !== undefined ? { kind: kind as AudioKind } : {}),
        ...(durationSeconds !== undefined ? { durationSeconds } : {}),
        ...(loop !== undefined ? { loop } : {}),
        ...(instrumental !== undefined ? { instrumental } : {}),
        ...(voiceId !== undefined ? { voiceId } : {}),
      },
    };
  }
  const { resolution, aspectRatio, outputs, transparentBackground, images, params } = rest;
  // 模型在请求运行时会检查值本身。
  if (params !== undefined && (!params || typeof params !== "object" || Array.isArray(params)
    || Object.keys(params).length > 16 || Object.values(params).some((item) => !["string", "number", "boolean"].includes(typeof item))))
    return fail("params is an object of at most 16 text, number or true/false values");
  if (resolution !== undefined && !(IMAGE_RESOLUTIONS as readonly unknown[]).includes(resolution)) return fail(`resolution is ${IMAGE_RESOLUTIONS.join(", ")}`);
  if (aspectRatio !== undefined && !(IMAGE_ASPECT_RATIOS as readonly unknown[]).includes(aspectRatio)) return fail(`aspectRatio is ${IMAGE_ASPECT_RATIOS.join(", ")}`);
  if (outputs !== undefined && !(IMAGE_OUTPUT_COUNTS as readonly unknown[]).includes(outputs)) return fail(`outputs is ${IMAGE_OUTPUT_COUNTS.join(", ")}`);
  if (transparentBackground !== undefined && typeof transparentBackground !== "boolean") return fail("transparentBackground is true or false");
  let read: PluginGenerationImage[] | undefined;
  if (images !== undefined) {
    if (!Array.isArray(images) || images.length > IMAGE_MAX_REFERENCE_IMAGES) return fail(`images is a list of at most ${IMAGE_MAX_REFERENCE_IMAGES}`);
    read = [];
    for (const image of images as unknown[]) {
      const { data, type } = (image ?? {}) as Record<string, unknown>;
      if (typeof type !== "string" || !IMAGE_TYPES.has(type)) return fail("an image's type is image/png, image/jpeg or image/webp");
      if (typeof data !== "string" || !data.length || data.length > PLUGIN_GENERATION_LIMITS.imageChars || !/^[A-Za-z0-9+/]+={0,2}$/.test(data))
        return fail(`an image's data is base64 of at most ${PLUGIN_GENERATION_LIMITS.imageChars.toLocaleString("en")} characters`);
      read.push({ data, type: type as PluginGenerationImage["type"] });
    }
  }
  // 世代只能以模型提供的规模获取图像和若干输出，从其中之一中可以找到。
  if ((read?.length || outputs !== undefined) && resolution === undefined && aspectRatio === undefined)
    return fail("With images or outputs, give an aspectRatio or a resolution, one the model offers in media.models(\"image\")");
  return {
    ok: true,
    request: {
      media, ...base,
      ...(resolution !== undefined ? { resolution: resolution as ImageResolution } : {}),
      ...(aspectRatio !== undefined ? { aspectRatio: aspectRatio as ImageAspectRatio } : {}),
      ...(outputs !== undefined ? { outputs: outputs as ImageOutputCount } : {}),
      ...(transparentBackground ? { transparentBackground: true } : {}),
      ...(read?.length ? { images: read } : {}),
      ...(params !== undefined && Object.keys(params).length ? { params: params as ImageModelParams } : {}),
    },
  };
}
