import { createContext, memo, useContext, type ComponentType } from "react";
import type { Node, NodeProps } from "@xyflow/react";
import type { AssetCanvasNode, AssetCanvasNodeType } from "@/shared/contracts/contracts.js";
import type { CanvasAssetCatalogEntry } from "@/shared/canvas/canvas-assets.js";
import { AssetNode, CanvasGroupNode, mediaAspectRatio } from "./asset-canvas-nodes.js";
import { MediaBody, PluginBody, TextBody } from "./canvas-generation-nodes.js";
import { DocumentBody, FileBody, TableBody } from "./canvas-content-nodes.js";
import type { CanvasNodeDetails } from "./canvas-node-label.js";
import type { CanvasNodeResizeRuntime } from "./canvas-node-resizer.js";
import { useCanvasAssetSources } from "@/renderer/hooks/use-workspace-asset-url.js";
import { t } from "@/renderer/i18n.js";

/** 节点的身体对板子可能有什么作用，由编辑者给出。 */
export interface CanvasNodeActions {
  /** 将节点的字段修改为 JSON 合并补丁；带有一个 `coalesce` 键的运行，如输入，撤销为一个。 */
  change(id: string, patch: Record<string, unknown>, coalesce?: string): void;
  /** 结束一跑的更改，如文本字段失去焦点。 */
  settle(): void;
  details(node: AssetCanvasNode): CanvasNodeDetails;
  resize(node: AssetCanvasNode): CanvasNodeResizeRuntime | undefined;
  assets: ReadonlyMap<string, CanvasAssetCatalogEntry>;
  /** 说为什么一个尸体失败了。 */
  report(message: string): void;
}
export const CanvasNodeActionsContext = createContext<CanvasNodeActions | undefined>(undefined);

/** 新编辑器的流节点： React Flow 将其放置； `data.node` 是棋盘的节点，在改变之前是同一个对象。 */
export type CanvasEditorFlowNode = Node<{ node: AssetCanvasNode }, AssetCanvasNodeType>;
/** 每个节点类型的身体都得到什么。 */
export type BodyProps = { node: AssetCanvasNode; selected: boolean; actions: CanvasNodeActions };

function GroupBody({ node, selected, actions }: BodyProps) {
  if (node.type !== "group") return null;
  return <CanvasGroupNode selected={selected} data={{ name: node.data.name, resizeRuntime: actions.resize(node), nodeDetails: actions.details(node) }} />;
}

function AssetBody({ node, selected, actions }: BodyProps) {
  const local = useCanvasAssetSources();
  if (node.type !== "asset") return null;
  const asset = actions.assets.get(node.data.assetId), source = local.get(node.data.assetId);
  return <AssetNode selected={selected} data={{
    ...node.data, nodeDetails: actions.details(node),
    name: asset?.name ?? source?.name ?? t("assetCanvas.missingAsset"), assetError: source?.error,
    contentType: asset?.contentType, assetDuration: asset?.duration, assetWidth: asset?.width, assetHeight: asset?.height,
    assetSize: asset?.size ?? source?.size, assetAspectRatio: mediaAspectRatio(asset),
  }} />;
}

/** 每个节点类型给新编辑器带来什么。 */
const BODIES: Record<AssetCanvasNodeType, ComponentType<BodyProps>> = {
  text: TextBody, group: GroupBody, asset: AssetBody, document: DocumentBody, table: TableBody, file: FileBody, plugin: PluginBody,
  image: MediaBody, video: MediaBody, audio: MediaBody, "model-3d": MediaBody, "animate-3d": MediaBody,
};

/** 节点的体，只有在它的节点，其选择或编辑器的动作改变时才再次绘制。 */
const CanvasEditorNode = memo(function CanvasEditorNode({ data, selected }: NodeProps<CanvasEditorFlowNode>) {
  const actions = useContext(CanvasNodeActionsContext), { node } = data;
  if (!actions) return null;
  const Body = BODIES[node.type];
  return <Body node={node} selected={selected} actions={actions} />;
}, (before, after) => before.data === after.data && before.selected === after.selected);

/** React Flow的节点类型：每类都通过 `CanvasEditorNode` 来画，它会选择它的体。 */
export const CANVAS_EDITOR_NODE_TYPES = Object.fromEntries(
  Object.keys(BODIES).map((type) => [type, CanvasEditorNode]),
);
