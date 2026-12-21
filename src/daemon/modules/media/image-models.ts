import { IMAGE_ASPECT_RATIOS, type ImageAspectRatio, type ImageModel, type ImageOutputCount, type ImageProtocol, type ImageResolution } from "../../../shared/contracts/contracts.js";
import { knownImageReferenceLimit } from "../../../shared/media/image-reference-limits.js";

type ImageModelDefinition = Omit<ImageModel, "provider" | "providerName" | "protocol"> & { protocol: ImageProtocol };

/**
 * 模式 IDs 提供商的 `/models` 列表可能包含 OhMyGame 可以驱动，通过家族。 `/models` 只给出 IDs，因此家族决定协议和安全默认，公共 OpenRouter 目录（`vendor/<id>`）在知道该模型时对其进行精细化。
 */
interface ImageModelFamily {
  pattern: RegExp;
  protocol: ImageProtocol;
  /** OpenRouter 的供应商此家族目录条目的前缀。 */
  vendor: "openai" | "google";
  resolutions: readonly ImageResolution[];
  aspectRatios: readonly ImageAspectRatio[];
}

const FAMILIES: readonly ImageModelFamily[] = [
  // GPT 图像 1 只使三个固定大小。
  { pattern: /^gpt-image-1(?:-|$)/, protocol: "openai-images", vendor: "openai", resolutions: ["1K"], aspectRatios: ["1:1", "3:2", "2:3"] },
  { pattern: /^gpt-image-/, protocol: "openai-images", vendor: "openai", resolutions: ["1K", "2K", "4K"], aspectRatios: ["1:1", "3:2", "2:3", "4:3", "3:4", "16:9", "9:16", "21:9"] },
  // OpenAI - 兼容继电器，也服务双子座图像模型。
  { pattern: /^gemini-[\w.-]*-image(?:-|$)/, protocol: "gemini-generate-content", vendor: "google", resolutions: ["1K"], aspectRatios: ["1:1", "3:2", "2:3", "4:3", "3:4", "16:9", "9:16"] },
];

/** 最早列出，不需要模型时使用。 */
const PREFERRED_IDS = ["gpt-image-2.5-flare", "gemini-3.1-flash-image"];

/** 图像模型是提供商提供的，从其 `/models` IDs 和公共目录的能力中得出。 */
export function imageModelsForProvider(
  provider: string,
  providerName: string,
  ids: readonly string[],
  catalog: readonly ImageModel[] = [],
): ImageModel[] {
  const definitions = ids.flatMap((id) => {
    const definition = imageModelDefinition(id, catalog);
    return definition ? [{ ...definition, provider, providerName }] : [];
  });
  return definitions.sort((left, right) => rank(left.id) - rank(right.id) || left.id.localeCompare(right.id));
}

export function imageModelDefinition(id: string, catalog: readonly ImageModel[] = []): ImageModelDefinition | undefined {
  const family = FAMILIES.find((candidate) => candidate.pattern.test(id));
  if (!family) return undefined;
  const known = catalog.find((model) => model.id === `${family.vendor}/${id}`);
  const knownRatios = unique(known?.generationOptions.map((option) => option.aspectRatio) ?? []);
  const knownResolutions = known?.supportsResolution ? unique(known.generationOptions.map((option) => option.resolution)) : [];
  // OpenAI 需要像素大小， OhMyGame 为自身分辨率而生成，因此目录只缩小比值。
  const resolutions = family.protocol === "gemini-generate-content" && knownResolutions.length ? knownResolutions : family.resolutions;
  const aspectRatios = knownRatios.length ? IMAGE_ASPECT_RATIOS.filter((ratio) => knownRatios.includes(ratio) && (family.protocol !== "openai-images" || family.aspectRatios.includes(ratio))) : family.aspectRatios;
  return {
    id,
    name: known ? known.name.replace(/^[^:]{1,40}:\s+/, "") : displayName(id),
    sizes: ["1024x1024", "1536x1024", "1024x1536"],
    generationOptions: resolutions.flatMap((resolution) => aspectRatios.map((aspectRatio) => ({ resolution, aspectRatio }))),
    supportsReferenceImage: known ? known.supportsReferenceImage : true,
    maxReferenceImages: known?.supportsReferenceImage === false ? 0 : known?.maxReferenceImages ?? knownImageReferenceLimit(id) ?? 1,
    maxOutputs: known?.maxOutputs ?? (1 satisfies ImageOutputCount),
    protocol: family.protocol,
  };
}

export function preferredImageModelId(ids: readonly string[]): string | undefined {
  return [...ids].filter((id) => FAMILIES.some((family) => family.pattern.test(id))).sort((left, right) => rank(left) - rank(right))[0];
}

function rank(id: string): number {
  const index = PREFERRED_IDS.indexOf(id);
  return index === -1 ? PREFERRED_IDS.length : index;
}

/** "gpt-image-2.5-flare" → " GPT Image 2.5 Flare" 当目录没有命名时。 */
function displayName(id: string): string {
  return id.split("-").map((part) => part === "gpt" ? "GPT" : /^\d/.test(part) ? part : part.charAt(0).toUpperCase() + part.slice(1)).join(" ");
}

function unique<Value>(values: readonly Value[]): Value[] {
  return [...new Set(values)];
}
