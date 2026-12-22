import type { AssetCanvasNode } from "@/shared/contracts/contracts.js";

/** 在节点 `to` 读取节点 `from` 时，按两个节点的类型：一个数据字段，或者插件节点的 `inputs.<id>`；不能读取时的 undefined。 */
export function canvasReadsAs(from: AssetCanvasNode, to: AssetCanvasNode, input?: string): string | undefined {
  const media = from.type === "asset" ? from.data.mediaType : from.type;
  const text = from.type === "text" || from.type === "document", image = media === "image", model = media === "model" || media === "model-3d" || media === "animate-3d";
  if (to.type === "plugin") return input && `inputs.${input}`;
  if (to.type === "text" || to.type === "document") return text || image ? "references" : undefined;
  if (text && (to.type === "image" || to.type === "video" || to.type === "audio" || to.type === "model-3d")) return "promptSource";
  if (to.type === "image") return image ? "images" : undefined;
  if (to.type === "model-3d") return image ? "images" : model ? "source" : undefined;
  if (to.type === "animate-3d") return model ? "source" : undefined;
  if (to.type === "video") return image || media === "video" ? "references" : undefined;
  return undefined;
}

const sameNode = (reference: unknown, nodeId: string) => (reference as { type?: string; nodeId?: string } | undefined)?.type === "node" && (reference as { nodeId: string }).nodeId === nodeId;

/** 使 `to` 节点读取 `from` 的数据补丁；不能读取时的 undefined，或已经读取。 */
export function withCanvasSource(to: AssetCanvasNode, from: AssetCanvasNode, input?: string): Record<string, unknown> | undefined {
  const field = canvasReadsAs(from, to, input);
  if (!field) return undefined;
  const reference = { type: "node", nodeId: from.id }, data = to.data as Record<string, unknown>;
  if (field === "promptSource" || field === "source") return sameNode(data[field], from.id) ? undefined : { [field]: reference };
  const key = field.startsWith("inputs.") ? field.slice(7) : undefined;
  const list = (key ? (data.inputs as Record<string, unknown[]> | undefined)?.[key] : data[field] as unknown[] | undefined) ?? [];
  if (list.some((item) => sameNode(item, from.id))) return undefined;
  return key ? { inputs: { [key]: [...list, reference] } } : { [field]: [...list, reference] };
}

/**
 * 将节点从 `nodeId` 读取的内容降为“ ” 的数据补丁，或当它从中读取到任何内容时的 undefined。仅用 `input` 输入插件节点。
 */
export function withoutCanvasSource(node: AssetCanvasNode, nodeId: string, input?: string): Record<string, unknown> | undefined {
  const data = node.data as Record<string, unknown>, patch: Record<string, unknown> = {};
  if (input !== undefined) {
    const list = (data.inputs as Record<string, unknown> | undefined)?.[input];
    return Array.isArray(list) && list.some((reference) => sameNode(reference, nodeId)) ? { inputs: { [input]: list.filter((reference) => !sameNode(reference, nodeId)) } } : undefined;
  }
  for (const key of ["promptSource", "source"]) if (sameNode(data[key], nodeId)) patch[key] = null;
  for (const key of ["images", "references"]) {
    const list = data[key];
    if (Array.isArray(list) && list.some((reference) => sameNode(reference, nodeId))) patch[key] = list.filter((reference) => !sameNode(reference, nodeId));
  }
  for (const key of ["inputs", "referenceMentions"] as const) {
    const entries = data[key] as Record<string, unknown> | undefined, changed: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(entries ?? {})) {
      if (Array.isArray(value) && value.some((reference) => sameNode(reference, nodeId))) changed[name] = value.filter((reference) => !sameNode(reference, nodeId));
      else if (sameNode(value, nodeId)) changed[name] = null;
    }
    if (Object.keys(changed).length) patch[key] = changed;
  }
  return Object.keys(patch).length ? patch : undefined;
}
