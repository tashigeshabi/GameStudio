import type { AssetCanvasNode, AssetCanvasNodeLayout, AssetCanvasNodeType } from "@/shared/contracts/contracts.js";

/** 用户控制大小的唯一节点类型的默认大小；其他节点大小到内容。 */
export const RESIZABLE_CANVAS_NODE_SIZES = {
  text: { width: 300, height: 190 },
  document: { width: 360, height: 330 },
  table: { width: 640, height: 360 },
  group: { width: 500, height: 400 },
} as const;

export function isResizableCanvasNodeType(type: AssetCanvasNodeType): type is keyof typeof RESIZABLE_CANVAS_NODE_SIZES {
  return Object.hasOwn(RESIZABLE_CANVAS_NODE_SIZES, type);
}

export function contentNodeSizeIssue(node: Pick<AssetCanvasNode, "id" | "type">): string {
  return `Node ${node.id}: ${node.type} nodes size to their content; remove its width/height (only ${Object.keys(RESIZABLE_CANVAS_NODE_SIZES).join(", ")} nodes are resizable)`;
}

/**
 * 将存储大小从大小的节点丢到内容。在验证前写的面板拒绝这些大小，仍然在加载；大小被忽略，而不是固定节点框架。
 */
export function withoutContentNodeSize<T extends Pick<AssetCanvasNode, "type" | "width" | "height">>(node: T): T {
  if (isResizableCanvasNodeType(node.type) || (node.width === undefined && node.height === undefined)) return node;
  const { width: _width, height: _height, ...rest } = node;
  return rest as T;
}

export function canvasNodeLayout(
  node: Pick<AssetCanvasNode, "position" | "width" | "height">,
): AssetCanvasNodeLayout {
  return {
    ...node.position,
    ...(node.width !== undefined ? { width: node.width } : {}),
    ...(node.height !== undefined ? { height: node.height } : {}),
  };
}

export function applyCanvasNodeLayout(
  node: AssetCanvasNode,
  layout: AssetCanvasNodeLayout,
): AssetCanvasNode {
  return {
    ...node,
    position: { x: layout.x, y: layout.y },
    ...(layout.width !== undefined ? { width: layout.width } : {}),
    ...(layout.height !== undefined ? { height: layout.height } : {}),
  };
}
