import { AUDIO_SETTING_KEYS, audioSettings } from "@/shared/media/audio.js";
import type { AudioNodeParams, ImageModelParams, ImageNodeParams, Model3DOptions } from "@/shared/contracts/contracts.js";

// 一个世代或文本节点保留它要求它的模型在 `data.params` 中需要的：每个模型都有的设置，一个图像模型有自己的设置。

/** 图像节点的设置对每个模型都有，而图像模型不能作为自己的名字。 */
export const IMAGE_NODE_PARAM_NAMES: readonly string[] = ["resolution", "aspectRatio"];
/** 3D选项一个3D节点保留在其参数中，提供方作为 `options` 获得。 */
const MODEL_3D_OPTION_KEYS: readonly string[] = ["pose", "textureModel", "textureQuality", "rigModel", "rigType", "animateInPlace"];

/** 一个图像节点的设置仅用于它的模型。 */
export function imageModelParams(params: ImageNodeParams): ImageModelParams {
  return Object.fromEntries(Object.entries(params).filter(([key]) => !IMAGE_NODE_PARAM_NAMES.includes(key)));
}

/** 音频节点的设置，从编辑器保存的字段中。 */
export function audioNodeParams(data: AudioNodeParams): AudioNodeParams {
  return {
    ...audioSettings(data),
    ...(data.durationSeconds !== undefined ? { durationSeconds: data.durationSeconds } : {}),
    ...(data.loop !== undefined ? { loop: data.loop } : {}),
    ...(data.instrumental !== undefined ? { instrumental: data.instrumental } : {}),
  };
}

/** 一个3D节点的选择，按照它保存的顺序，或者没有时无。 */
export function model3DOptions(params: Model3DOptions): Model3DOptions | undefined {
  const entries = Object.entries(params).filter(([key]) => MODEL_3D_OPTION_KEYS.includes(key));
  return entries.length ? Object.fromEntries(entries) as Model3DOptions : undefined;
}

// compat：自β.5.13起，从β.7和2027-01-05中删除。设置在移动到 `params` 前保存在节点数据顶端。每个列表都按其移动顺序排列，因此一个节点会为相同的请求询问其模型。
const LEGACY_PARAMS: Readonly<Record<string, readonly string[]>> = {
  text: ["reasoningLevel", "nativeReasoningLevel"],
  image: ["resolution", "aspectRatio", "modelParams"],
  video: ["resolution", "aspectRatio", "duration"],
  audio: [...AUDIO_SETTING_KEYS, "durationSeconds", "loop", "instrumental"],
  "model-3d": ["targetPolycount", "texture", "pbr", "options"],
  "animate-3d": ["heightMeters", "options"],
};
/** 对象值会扩散成参数而不是保留其名称的键。 */
const SPREAD = new Set(["modelParams", "options"]);

type NodeRecord = { id?: unknown; type: string; data: Record<string, unknown> };
const legacy = (node: unknown): node is NodeRecord => {
  const { type, data } = (node ?? {}) as { type?: unknown; data?: unknown };
  return typeof type === "string" && Boolean(data && typeof data === "object" && LEGACY_PARAMS[type]?.some((key) => key in data));
};

/** 将保留在其数据顶端的节点设置移动到 `params`；它移动它们所要移动的节点的ID。 */
export function migrateNodeParams<T>(value: T): { value: T; migrated: string[] } {
  const nodes = value && typeof value === "object" ? (value as { nodes?: unknown }).nodes : undefined;
  if (!Array.isArray(nodes) || !nodes.some(legacy)) return { value, migrated: [] };
  const migrated: string[] = [];
  return {
    value: { ...value, nodes: nodes.map((node: unknown) => {
      if (!legacy(node)) return node;
      migrated.push(String(node.id));
      const data = { ...node.data }, moved: Record<string, unknown> = {};
      for (const key of LEGACY_PARAMS[node.type]!) {
        if (!(key in data)) continue;
        const setting = data[key];
        if (!SPREAD.has(key)) moved[key] = setting;
        // 节点的种类的设置保持了它的值；一个模型的同名的自身不能取代它。
        else if (setting && typeof setting === "object" && !Array.isArray(setting)) for (const [name, value] of Object.entries(setting)) { if (!(name in moved)) moved[name] = value; }
        // 畸形的值会一直停留在原处，所以董事会仍然被拒绝，而不是失去它。
        else continue;
        delete data[key];
      }
      const current = data.params && typeof data.params === "object" ? data.params : {};
      return { ...node, data: { ...data, params: { ...moved, ...current } } };
    }) },
    migrated,
  };
}
