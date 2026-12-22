import { combineAssetCanvasPrompt, effectLibraryPrompt } from "./asset-canvas.js";
import { migrateLegacyAudioNodes } from "@/shared/media/audio-legacy.js";
import { migrateNodeParams } from "./canvas-node-params.js";
import { resolveContinuousActionPrompt } from "./canvas-character-tools.js";
import { CANVAS_IMAGE_PRESETS, canvasImagePresetPrompt, type CanvasImagePreset, type CanvasMaterialStyle } from "./canvas-image-presets.js";

// compat：自β.5.13起，从β.7和2027-01-05中删除。图像节点以预设设置保存，生成扩展为即时。它们随即打开，因此节点会保留其模型所要的。

const PRESET_FIELDS = ["presetId", "promptExpanded", "materialStyle", "effectBasePrompt", "effectColor", "effectRhythm", "actionDescription"] as const;

type PresetData = {
  prompt?: string;
  promptSource?: { type: "node"; nodeId: string };
  images?: unknown[];
  presetId?: CanvasImagePreset;
  promptExpanded?: boolean;
  materialStyle?: CanvasMaterialStyle;
  effectBasePrompt?: string;
  effectColor?: Parameters<typeof effectLibraryPrompt>[1];
  effectRhythm?: Parameters<typeof effectLibraryPrompt>[2];
  actionDescription?: string;
};
type NodeRecord = { id?: unknown; type: string; data: Record<string, unknown> };
const oneOf = (value: unknown, options: readonly unknown[]) => value === undefined || options.includes(value);
const optionalString = (value: unknown) => value === undefined || typeof value === "string";
/** 预设设置的节点，这个版本可以扩展；任何不正确的内容都保留下来，所以仍然拒绝董事会。 */
const presetNode = (node: unknown): node is NodeRecord => {
  const { type, data } = (node ?? {}) as { type?: unknown; data?: Record<string, unknown> };
  return type === "image" && Boolean(data && typeof data === "object" && PRESET_FIELDS.some((field) => field in data))
    && typeof data!.prompt === "string" && optionalString(data!.effectBasePrompt) && optionalString(data!.actionDescription)
    && oneOf(data!.presetId, CANVAS_IMAGE_PRESETS) && oneOf(data!.materialStyle, ["pixel", "general"]) && oneOf(data!.promptExpanded, [true, false])
    && oneOf(data!.effectColor, ["original", "ice-blue", "electric-purple", "toxic-green", "gold"]) && oneOf(data!.effectRhythm, ["sample", "quick", "extended"]);
};
/** 预设是否包扎了链接的文本，所以没有预设，提示无法持有。 */
const wrapsLinkedText = (data: PresetData) => Boolean(data.presetId && data.presetId !== "free" && !data.promptExpanded && data.effectBasePrompt === undefined);

/** 其文本为一块棋盘预设节点包的节点，迁移会将其带入它们的提示中。 */
export function presetLinkedNodeIds(value: unknown): string[] {
  const nodes = (value as { nodes?: unknown })?.nodes;
  return Array.isArray(nodes) ? nodes.filter(presetNode).flatMap((node) => {
    const data = node.data as PresetData;
    return wrapsLinkedText(data) && data.promptSource ? [data.promptSource.nodeId] : [];
  }) : [];
}

/**
 * 扩展预设的设置图像节点，以作为其提示，因为它是世代构建的。
 * 将链接文本包起来的预设将其收录并放下链接； `linkedText` 给文本一个节点读取，或者说，当无法在这里读取时， `undefined`，它会将链接保留在扩展的提示前。
 * 返回已更改的节点的ID，以及链接成为当值提示的一部分的ID。
 */
export function migratePresetFields<T>(value: T, linkedText: (nodeId: string) => string | undefined): { value: T; migrated: string[]; baked: string[] } {
  const nodes = value && typeof value === "object" ? (value as { nodes?: unknown }).nodes : undefined;
  if (!Array.isArray(nodes) || !nodes.some(presetNode)) return { value, migrated: [], baked: [] };
  const migrated: string[] = [], baked: string[] = [];
  const next = nodes.map((node: unknown) => {
    if (!presetNode(node)) return node;
    const data = node.data as PresetData & Record<string, unknown>;
    const local = effectLibraryPrompt(data.effectBasePrompt, data.effectColor, data.effectRhythm, data.prompt!);
    // 模板旁输入的动作取代了它的占位符。
    const action = (text: string) => data.presetId === "continuous-sequence" && data.actionDescription?.trim() ? resolveContinuousActionPrompt(text, data.actionDescription) : text;
    let prompt: string, link = data.promptSource;
    if (!wrapsLinkedText(data)) prompt = action(local.trim());
    else {
      const text = link ? linkedText(link.nodeId) : undefined;
      const subject = action(combineAssetCanvasPrompt(text, local));
      prompt = subject ? canvasImagePresetPrompt(data.presetId, subject, data.materialStyle, data.images?.length ?? 0) : "";
      if (link && text !== undefined) { baked.push(String(node.id)); link = undefined; }
    }
    const rest = Object.fromEntries(Object.entries(data).filter(([key]) => key !== "promptSource" && !(PRESET_FIELDS as readonly string[]).includes(key)));
    migrated.push(String(node.id));
    // 一份效果单要求有一个透明的背景。
    return { ...node, data: { ...rest, prompt, ...(link ? { promptSource: link } : {}), ...(data.effectBasePrompt !== undefined ? { transparentBackground: true } : {}) } };
  });
  return { value: { ...value, nodes: next }, migrated, baked };
}

// compat：自β.5.13起，从β.7和2027-01-05中移除。
// 素材预设和早先的Home模板只保存了他们的编辑器读取：上传插槽并附有一个示例图片，一个reskin的两个插槽，像素密度，它显示的只读的导引注释，以及示例提示。
// 预设已消失；节点作为普通节点打开。

const TEMPLATE_FIELDS = ["sourceInput", "sourceInputLabel", "exampleImage", "quickReskinMode", "pixelStyle"] as const;
const PIXEL_LEVEL_TITLES: Record<string, string> = { coarse: "Coarse Pixels", classic: "Classic Pixels", detailed: "Fine Pixels" };
/** 使文本节点成为模板的只读指南的指令；其文本保存在它们旁边。 */
const templateGuide = (instruction: unknown) => typeof instruction === "string"
  && ["pixel-asset-template", "asset-canvas-template", "effect-library"].some((prefix) => instruction.startsWith(prefix));

/** 一个上传槽没有上传到任何位置，它只显示一个示例图片。 */
const emptySlot = (node: unknown) => {
  const { type, data } = (node ?? {}) as { type?: unknown; data?: Record<string, unknown> };
  return type === "image" && data?.sourceInput === true && typeof data.assetId !== "string";
};

/** 从节点的参考列表中去掉对 `removed` 的引用。 */
function withoutReferences(node: unknown, removed: ReadonlySet<unknown>): unknown {
  const record = node as NodeRecord;
  if (!record?.data || typeof record.data !== "object") return node;
  const kept = (list: unknown[]) => list.filter((reference) => !((reference as { type?: unknown })?.type === "node" && removed.has((reference as { nodeId?: unknown }).nodeId)));
  const lists = Object.fromEntries((["images", "references"] as const).flatMap((key) => {
    const list = record.data[key];
    return Array.isArray(list) && kept(list).length !== list.length ? [[key, kept(list)]] : [];
  }));
  const inputs = record.data.inputs && typeof record.data.inputs === "object" ? record.data.inputs as Record<string, unknown> : undefined;
  const changedInputs = inputs && Object.values(inputs).some((list) => Array.isArray(list) && kept(list).length !== list.length)
    ? { inputs: Object.fromEntries(Object.entries(inputs).map(([key, list]) => [key, Array.isArray(list) ? kept(list) : list])) } : {};
  return Object.keys(lists).length || "inputs" in changedInputs ? { ...record, data: { ...record.data, ...lists, ...changedInputs } } : node;
}

/**
 * 将模板字段节点转换为普通节点：它持有的图像是填充的上传槽，一个空的注释在其位置，密度组在其密度后标题，一个导线是一个文本注释。返回已更改的节点的ID。
 */
export function migrateTemplateFields<T>(value: T): { value: T; migrated: string[] } {
  const nodes = value && typeof value === "object" ? (value as { nodes?: unknown }).nodes : undefined;
  if (!Array.isArray(nodes)) return { value, migrated: [] };
  const migrated = new Set<string>();
  // 一个空位没有给读它时的节点，生成它们时会用它的例子。作为图像节点，它会从空的提示中生成，并且会失败读它，因此它们不会在它的位置上读到任何内容，并且会保留一个打开的引用槽，上传到它。
  const empty = new Set(nodes.filter(emptySlot).map((node) => (node as NodeRecord).id));
  const next = nodes.map((node: unknown) => {
    if (empty.size && !emptySlot(node)) {
      const kept = withoutReferences(node, empty);
      if (kept !== node) {
        migrated.add(String((node as NodeRecord).id));
        node = kept;
      }
    }
    const record = node as NodeRecord & { title?: unknown };
    const data = record?.data;
    if (!data || typeof data !== "object") return node;
    const rest = Object.fromEntries(Object.entries(data).filter(([key]) => !(TEMPLATE_FIELDS as readonly string[]).includes(key)));
    const changed = TEMPLATE_FIELDS.some((field) => field in data);
    if (record.type === "image" && data.sourceInput === true) {
      migrated.add(String(record.id));
      const label = typeof data.sourceInputLabel === "string" && data.sourceInputLabel.trim() && record.title === undefined ? { title: data.sourceInputLabel.trim() } : {};
      const { data: _data, ...shell } = record;
      if (typeof data.assetId === "string") return { ...shell, ...label, type: "asset", data: { assetId: data.assetId, mediaType: "image" } };
      return { ...shell, ...label, type: "text", data: { text: "", instruction: "" } };
    }
    if (record.type === "group" && "pixelStyle" in data) {
      migrated.add(String(record.id));
      const level = PIXEL_LEVEL_TITLES[String(data.pixelStyle)];
      return { ...record, ...(level && record.title === undefined ? { title: level } : {}), data: rest };
    }
    if (record.type === "text" && templateGuide(data.instruction)) {
      migrated.add(String(record.id));
      return { ...record, data: { ...data, instruction: "" } };
    }
    if (record.type === "asset" && "examplePrompt" in data) {
      migrated.add(String(record.id));
      const { examplePrompt: _prompt, ...kept } = data;
      return { ...record, data: kept };
    }
    if (!changed) return node;
    migrated.add(String(record.id));
    return { ...record, data: rest };
  });
  return migrated.size ? { value: { ...value, nodes: next }, migrated: [...migrated] } : { value, migrated: [] };
}

/** 链接到一个载荷的节点的文本：一个文本节点的文本；其他种类在此不为人知。 */
export const textNodeText = (value: unknown) => (nodeId: string): string | undefined => {
  const nodes = (value as { nodes?: unknown })?.nodes;
  const node = Array.isArray(nodes) ? nodes.find((candidate) => candidate?.id === nodeId) : undefined;
  return node?.type === "text" && typeof node.data?.text === "string" ? node.data.text : undefined;
};

/**
 * 节点保存了较早的版本，当前形状：旧音频节点、 设置为参数、 预设为提示、 模板字段为普通节点。预设会读取旁边文本节点的链接文本。
 */
export function migrateSavedNodes<T>(value: T): T {
  const nodes = migrateNodeParams(migrateLegacyAudioNodes(value).value).value;
  return migrateTemplateFields(migratePresetFields(nodes, textNodeText(nodes)).value).value;
}
