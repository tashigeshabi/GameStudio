import type { AssetCanvasNode } from "@/shared/contracts/contracts.js";

// 画布节点如何互相供养：哪个节点读取一个节点，每个节点给出什么，哪些输出不再匹配一个运行读取的。

/** 节点读取，按其参考文献名称的顺序，每个节点读取一次。 */
export function canvasNodeSourceIds(node: Pick<AssetCanvasNode, "type" | "data">): string[] {
  const data = node.data as Record<string, unknown>;
  const references = [
    ...(Array.isArray(data.images) ? data.images : []),
    ...(Array.isArray(data.references) ? data.references : []),
    data.promptSource,
    data.source,
    ...(node.type === "plugin" && data.inputs && typeof data.inputs === "object" ? Object.values(data.inputs).flat() : []),
  ] as Array<{ type?: string; nodeId?: string } | undefined>;
  return [...new Set(references.flatMap((reference) => reference?.type === "node" && typeof reference.nodeId === "string" ? [reference.nodeId] : []))];
}

/** 短而稳定的名称用于文本，在app和守护进程上相同。 */
export function canvasTextKey(text: string): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `text:${(4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)}`;
}

/**
 * 节点给读取它的地方的节点：其文件，或文本。文件节点的文本是它的Markdown，调用者查看了它。
 */
export function canvasOutputKey(node: Pick<AssetCanvasNode, "type" | "data">, markdown?: (documentId: string) => string | undefined): string | undefined {
  const data = node.data as { assetId?: string; text?: string; documentId?: string };
  if (data.assetId) return `asset:${data.assetId}`;
  if (node.type === "document" && data.documentId) {
    const text = markdown?.(data.documentId);
    return text === undefined ? undefined : canvasTextKey(text);
  }
  return (node.type === "text" || node.type === "plugin") && typeof data.text === "string" ? canvasTextKey(data.text) : undefined;
}

/** 每个来源在运行开始时给出的，按源节点ID表示。 */
export function canvasUpstreamKeys(nodes: readonly AssetCanvasNode[], node: AssetCanvasNode, markdown?: (documentId: string) => string | undefined): Record<string, string> {
  const byId = new Map(nodes.map((candidate) => [candidate.id, candidate]));
  return Object.fromEntries(canvasNodeSourceIds(node).flatMap((id) => {
    const source = byId.get(id), key = source ? canvasOutputKey(source, markdown) : undefined;
    return key ? [[id, key]] : [];
  }));
}

/** 读取的节点 `id` 直接或通过他人，顺序是，在它读完之后，每一个都会出现。 */
export function canvasDownstream(nodes: readonly AssetCanvasNode[], id: string): AssetCanvasNode[] {
  const readers = new Map<string, AssetCanvasNode[]>();
  for (const node of nodes) for (const source of canvasNodeSourceIds(node)) readers.set(source, [...readers.get(source) ?? [], node]);
  const reached = new Set<string>(), stack = [id];
  while (stack.length) for (const reader of readers.get(stack.pop()!) ?? []) if (!reached.has(reader.id) && reader.id !== id) { reached.add(reader.id); stack.push(reader.id); }
  // 深度第一源头保留每个节点之后它读到的一切。
  const ordered: AssetCanvasNode[] = [], done = new Set<string>([id]), byId = new Map(nodes.map((node) => [node.id, node]));
  const visit = (node: AssetCanvasNode, path: Set<string>) => {
    if (done.has(node.id) || path.has(node.id)) return;
    path.add(node.id);
    for (const source of canvasNodeSourceIds(node)) if (reached.has(source)) visit(byId.get(source)!, path);
    path.delete(node.id); done.add(node.id); ordered.push(node);
  };
  for (const node of nodes) if (reached.has(node.id)) visit(node, new Set());
  return ordered;
}

/** 守护进程运行在链条中。 */
export function canvasNodeRuns(node: Pick<AssetCanvasNode, "type" | "data">): boolean {
  return ["video", "model-3d", "animate-3d", "audio", "plugin"].includes(node.type) || node.type === "image";
}

/** 从 `id` 中再生出多少代人可以运行：节点，如果它制造了什么，以及它之后的运行。 */
export function canvasChainRuns(nodes: readonly AssetCanvasNode[], id: string): number {
  const start = nodes.find((node) => node.id === id);
  return start ? [start, ...canvasDownstream(nodes, id)].filter(canvasNodeRuns).length : 0;
}

/**
 * `id` 之后的文本或文档节点，某个东西会读到它。链条不会写文字，因此它之后的节点会运行在它的旧词上。
 */
export function canvasChainTextStep(nodes: readonly AssetCanvasNode[], id: string): AssetCanvasNode | undefined {
  return canvasDownstream(nodes, id).find((node) => (node.type === "text" || node.type === "document") && canvasDownstream(nodes, node.id).some(canvasNodeRuns));
}

/** `id` 和它之后的节点是否在循环中互相读取，而不能运行命令。 */
export function canvasChainHasCycle(nodes: readonly AssetCanvasNode[], id: string): boolean {
  const members = new Set([id, ...canvasDownstream(nodes, id).map((node) => node.id)]);
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const state = new Map<string, "open" | "done">();
  const loops = (nodeId: string): boolean => {
    if (state.get(nodeId) === "done") return false;
    if (state.get(nodeId) === "open") return true;
    state.set(nodeId, "open");
    if (canvasNodeSourceIds(byId.get(nodeId)!).some((source) => members.has(source) && loops(source))) return true;
    state.set(nodeId, "done");
    return false;
  };
  return [...members].some(loops);
}

/**
 * 输出来自后来改变的输入的节点，以及它们之后的每个产生某种东西的节点。 `upstream` 是每个节点上次完成的运行读取的内容。
 */
export function staleCanvasNodes(nodes: readonly AssetCanvasNode[], upstream: Readonly<Record<string, Readonly<Record<string, string>> | undefined>>, markdown?: (documentId: string) => string | undefined): Set<string> {
  const stale = new Set<string>();
  for (const node of nodes) {
    const read = upstream[node.id];
    if (!read || !canvasOutputKey(node)) continue;
    // 源头在运行后改变、消失或被添加或交换。
    const now = canvasUpstreamKeys(nodes, node, markdown);
    if (Object.keys(now).length !== Object.keys(read).length || Object.entries(read).some(([id, key]) => now[id] !== key)) stale.add(node.id);
  }
  for (const id of [...stale]) for (const node of canvasDownstream(nodes, id)) if (upstream[node.id] && canvasOutputKey(node)) stale.add(node.id);
  return stale;
}
