import { Errors } from "typebox/value";
import type { AssetCanvasEdge, AssetCanvasNode } from "@/shared/contracts/contracts.js";
import { ASSET_CANVAS_SCHEMA } from "@/shared/canvas/asset-canvas-schema.js";
import { validateAssetCanvasDocument } from "@/shared/canvas/asset-canvas.js";
import { boardContentValidator } from "@/shared/canvas/canvas-validators.js";
import { canvasNodeLayout } from "@/shared/canvas/canvas-node-layout.js";
import { sameJson } from "@/shared/utils/same-json.js";

/** 一块板子作为文件存储它：每个节点都有它的所在，没有这个计算机的视图。 */
export interface CanvasBoardContent {
  id: string;
  version: 2;
  viewport: { width: number; height: number };
  nodes: AssetCanvasNode[];
  edges: AssetCanvasEdge[];
}

/**
 * 一个更改为一个棋盘。移动、 调整大小、 分组和选择一个节点的当前版本是更新（`position` 、 `width` / `height` 、 `parentId` 、 `data.assetId`）；连接正在添加边。
 * `patch` 是节点的 JSON 合并补丁（RFC 7396），没有它的 `id` 和 `type`：对象按键合并， `null` 去除一个键，任何其它东西都会取代它。
 */
export type CanvasOp =
  | { op: "add-node"; node: AssetCanvasNode; index?: number }
  | { op: "update-node"; id: string; patch: Record<string, unknown> }
  | { op: "remove-node"; id: string }
  | { op: "add-edge"; edge: AssetCanvasEdge; index?: number }
  | { op: "remove-edge"; id: string };

export const MAX_CANVAS_OPS = 500;

const id = { type: "string", minLength: 1, maxLength: 120 } as const;
const index = { type: "integer", minimum: 0 } as const;
const object = { type: "object", required: ["id"], properties: { id } } as const;
const op = (name: string, properties: object, required: string[]) =>
  ({ type: "object", additionalProperties: false, required: ["op", ...required], properties: { op: { const: name }, ...properties } });
/** 操作清单的形状；在应用时，会对照董事会检查它们添加的内容。 */
export const CANVAS_OPS_SCHEMA = {
  type: "array", minItems: 1, maxItems: MAX_CANVAS_OPS,
  items: {
    oneOf: [
      op("add-node", { node: object, index }, ["node"]),
      op("update-node", { id, patch: { type: "object" } }, ["id", "patch"]),
      op("remove-node", { id }, ["id"]),
      op("add-edge", { edge: object, index }, ["edge"]),
      op("remove-edge", { id }, ["id"]),
    ],
  },
} as const;

/** `conflict`：操作名称为一个节点或边缘，棋盘没有，或已经有。 */
export class CanvasOpError extends Error {
  constructor(message: string, readonly conflict = false) { super(message); }
}

/**
 * 应用操作来复制一个棋盘并检查一次结果，所以列表可能会通过无效的状态，比如在引用它之前删除一个节点。 `inverse` 撤销了它们。没有 `check`，就像在建立列表时，结果会不受到控制。
 */
export function applyCanvasOps(board: CanvasBoardContent, ops: readonly CanvasOp[], { check = true } = {}): { board: CanvasBoardContent; inverse: CanvasOp[] } {
  const nodes = [...board.nodes], edges = [...board.edges], inverse: CanvasOp[] = [];
  const find = <T extends { id: string }>(items: T[], kind: string, itemId: string) => {
    const at = items.findIndex((item) => item.id === itemId);
    if (at < 0) throw new CanvasOpError(`The board has no ${kind} ${itemId}`, true);
    return at;
  };
  const add = <T extends { id: string }>(items: T[], kind: string, item: T, at = items.length) => {
    if (items.some((existing) => existing.id === item.id)) throw new CanvasOpError(`The board already has ${kind} ${item.id}`, true);
    items.splice(Math.min(at, items.length), 0, item);
  };
  for (const change of ops) {
    if (change.op === "add-node") { add(nodes, "node", change.node, change.index); inverse.push({ op: "remove-node", id: change.node.id }); }
    else if (change.op === "remove-node") { const at = find(nodes, "node", change.id); inverse.push({ op: "add-node", node: nodes.splice(at, 1)[0]!, index: at }); }
    else if (change.op === "add-edge") { add(edges, "edge", change.edge, change.index); inverse.push({ op: "remove-edge", id: change.edge.id }); }
    else if (change.op === "remove-edge") { const at = find(edges, "edge", change.id); inverse.push({ op: "add-edge", edge: edges.splice(at, 1)[0]!, index: at }); }
    else {
      const at = find(nodes, "node", change.id);
      if (!isObject(change.patch) || "id" in change.patch || "type" in change.patch) throw new CanvasOpError(`Node ${change.id}: a patch is an object that doesn't change id or type`);
      const [node, undo] = mergePatch(nodes[at] as unknown as Record<string, unknown>, change.patch);
      nodes[at] = node as unknown as AssetCanvasNode;
      inverse.push({ op: "update-node", id: change.id, patch: undo });
    }
  }
  const next = { ...board, nodes, edges }, issue = check ? canvasBoardIssue(next) : undefined;
  if (issue) throw new CanvasOpError(issue);
  return { board: next, inverse: inverse.reverse() };
}

/** 为什么一个棋盘无法保存，或者在可以保存时的 undefined；一个节点名称中的问题。 */
export function canvasBoardIssue({ id: _id, ...content }: CanvasBoardContent): string | undefined {
  const where = (pointer: string) => pointer.replace(/^\/nodes\/(\d+)(\/|$)/, (_match, at: string, rest: string) => `Node ${content.nodes[Number(at)]?.id ?? at}${rest ? ` ${rest}` : ""}`) || "/";
  if (!boardContentValidator.Check(content)) {
    // 每个节点类型的计数器是"else"分支，它增加了一条线，只说节点不匹配。
    const issues = [...Errors(ASSET_CANVAS_SCHEMA, content)], specific = issues.filter((issue) => !issue.message.includes('"else"'));
    return (specific.length ? specific : issues).slice(0, 3).map((issue) => `${where(issue.instancePath)}: ${issue.message}`).join("; ");
  }
  const layout = Object.fromEntries(content.nodes.map((node) => [node.id, canvasNodeLayout(node)]));
  try { validateAssetCanvasDocument({ ...content, editorLayout: { version: 1, nodes: layout, viewport: { x: 0, y: 0, zoom: 1 }, view: "canvas" } }); }
  catch (cause) { return cause instanceof Error ? cause.message : String(cause); }
  return undefined;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * 将一个板变为另一个板的操作，所以编辑器可以使用它一贯使用的规则进行修改，只发送所改变的东西。节点添加到 `after` 拥有它们的地方；边缘或一个改变类型节点被移除并再次添加。
 */
export function canvasDiffOps(before: Pick<CanvasBoardContent, "nodes" | "edges">, after: Pick<CanvasBoardContent, "nodes" | "edges">): CanvasOp[] {
  const ops: CanvasOp[] = [], updates: CanvasOp[] = [], added: CanvasOp[] = [];
  const old = new Map(before.nodes.map((node) => [node.id, node])), next = new Map(after.nodes.map((node) => [node.id, node]));
  const oldEdges = new Map(before.edges.map((edge) => [edge.id, edge])), nextEdges = new Map(after.edges.map((edge) => [edge.id, edge]));
  const changedEdge = (id: string) => !sameJson(oldEdges.get(id), nextEdges.get(id));
  for (const edge of before.edges) if (changedEdge(edge.id)) ops.push({ op: "remove-edge", id: edge.id });
  for (const node of before.nodes) if (next.get(node.id)?.type !== node.type) ops.push({ op: "remove-node", id: node.id });
  for (const [index, node] of after.nodes.entries()) {
    const previous = old.get(node.id);
    if (previous?.type !== node.type) { added.push({ op: "add-node", node, index }); continue; }
    const { id: _id, type: _type, ...from } = previous, { id: _nextId, type: _nextType, ...to } = node;
    const patch = mergePatchBetween(from, to);
    if (patch) updates.push({ op: "update-node", id: node.id, patch });
  }
  ops.push(...added, ...updates);
  for (const edge of after.edges) if (changedEdge(edge.id)) ops.push({ op: "add-edge", edge });
  return ops;
}

/** JSON 合并补丁，将 `from` 变为 `to`；或者在相同时变为 undefined；列表被替换为整体。 */
function mergePatchBetween(from: Record<string, unknown>, to: Record<string, unknown>): Record<string, unknown> | undefined {
  const patch: Record<string, unknown> = {};
  for (const key of Object.keys(from)) if (!Object.hasOwn(to, key) || to[key] === undefined) { if (from[key] !== undefined) patch[key] = null; }
  for (const [key, value] of Object.entries(to)) {
    if (value === undefined) continue;
    const previous = from[key];
    if (isObject(previous) && isObject(value)) { const inner = mergePatchBetween(previous, value); if (inner) patch[key] = inner; }
    else if (!sameJson(previous, value)) patch[key] = value;
  }
  return Object.keys(patch).length ? patch : undefined;
}


/** 补丁值，和折回的补丁。 */
export function mergePatch(target: Record<string, unknown> | undefined, patch: Record<string, unknown>): [Record<string, unknown>, Record<string, unknown>] {
  const value: Record<string, unknown> = { ...target }, undo: Record<string, unknown> = {};
  for (const [key, change] of Object.entries(patch)) {
    if (key === "__proto__") throw new CanvasOpError("A patch can't set __proto__");
    const before = target && Object.hasOwn(target, key) ? target[key] : undefined;
    if (change === null) {
      if (before === undefined) continue;
      delete value[key];
      undo[key] = before;
    } else if (isObject(change)) {
      const [next, back] = mergePatch(isObject(before) ? before : undefined, change);
      value[key] = next;
      undo[key] = isObject(before) ? back : before ?? null;
    } else {
      value[key] = change;
      undo[key] = before ?? null;
    }
  }
  return [value, undo];
}
