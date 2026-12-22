import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { applyNodeChanges, type Connection, type Edge, type NodeChange, type ReactFlowInstance } from "@xyflow/react";
import type { AssetCanvasEdge, AssetCanvasNode, ProjectState } from "@/shared/contracts/contracts.js";
import { canvasNodeTitle, type CanvasAssetCatalogEntry } from "@/shared/canvas/canvas-assets.js";
import { canvasDiffOps, mergePatch, type CanvasBoardContent, type CanvasOp } from "@/shared/canvas-core/ops.js";
import { canvasReadsAs, withCanvasSource, withoutCanvasSource } from "@/shared/canvas-core/references.js";
import { canvasNodeSourceIds, staleCanvasNodes } from "@/shared/canvas/canvas-chains.js";
import { RESIZABLE_CANVAS_NODE_SIZES, isResizableCanvasNodeType } from "@/shared/canvas/canvas-node-layout.js";
import { MAX_ASSET_CANVAS_NODES } from "@/shared/canvas/asset-canvas-schema.js";
import { CanvasBoardStore, type CanvasBoardState } from "./canvas-board-store.js";
import { CanvasGenerationContext, useCanvasGeneration } from "./canvas-generation.js";
import { CanvasContent } from "./canvas-content.js";
import { ExpandedCanvasDocument, type CanvasDocuments } from "./canvas-document-node.js";
import type { CanvasTables } from "./canvas-table-node.js";
import { nodeReferences } from "./canvas-generation-nodes.js";
import { applyRememberedSettings, createFlowNode, toAssetCanvasNode } from "./canvas-node-flow.js";
import { CANVAS_EDITOR_NODE_TYPES, CanvasNodeActionsContext, type CanvasEditorFlowNode, type CanvasNodeActions } from "./canvas-node-registry.js";
import { CanvasContextMenu, EditorCanvas, isTextEntry, undoShortcut, type CanvasContextMenuState } from "./editor-canvas.js";
import { CanvasInteractions, CANVAS_CONNECTION_DRAG_THRESHOLD, CANVAS_REFERENCE_EDGE_TYPES, type CanvasPortType } from "./canvas-node-interactions.js";
import { placeInOpenSpace, snapCanvasPosition } from "./canvas-alignment.js";
import { canvasAbsolutePosition, canvasDescendantIds, canvasDropGroup, canvasSelectionRoots, expandCanvasGroups, orderedCanvasNodes, reparentCanvasNode } from "./canvas-groups.js";
import { getCanvasBoard, saveCanvasBoardView, sendCanvasOps } from "./canvas-api.js";
import { addCanvasMediaFromProject, getWorkspaceAsset } from "@/renderer/api/api.js";
import { AssetCanvasAddControl, AssetCanvasContextMenu, canvasCreationGroups, canvasNodeTarget, isCanvasNodeCreationLeaf, type CanvasNodeCreationLeaf } from "./canvas-menus.js";
import { importCanvasFiles, type DroppedFolder } from "./canvas-file-import.js";
import { clipboardFiles, hasTransferredFiles, pasteNativeFiles, transferredFiles, type TransferredFile } from "@/renderer/utils/file-transfer.js";
import { FolderImportDialog } from "./asset-canvas-nodes.js";
import { errorMessage } from "./asset-canvas-flow.js";
import type { ProjectMedia } from "@/renderer/features/asset/media-picker.js";
import { canvasClipboardOutside, createCanvasClipboard, duplicateCanvasSelection, lastCanvasClipboard, parseCanvasClipboard, readCanvasClipboard, rememberCanvasClipboard, writeCanvasClipboard, type CanvasClipboard } from "./asset-canvas-clipboard.js";
import { pngBlob } from "@/renderer/features/asset/image-viewer.js";
import { followCanvasChanges, followCanvasOps } from "./canvas-sync.js";
import { workspaceVersion } from "@/renderer/features/workspace/workspace-version.js";
import { NodeToolbar, Position } from "@xyflow/react";
import { Empty, Loading, Button, useToast } from "@/renderer/ui/index.js";
import { Layers3, MousePointer2, Spinner, TriangleAlert, Upload, X } from "@/renderer/icons.js";
import { t } from "@/renderer/i18n.js";

const EDGE_PREFIX = "reads:";
type CanvasNodeType = Extract<CanvasNodeCreationLeaf["action"], { kind: "node" }>["type"];
const readsEdgeId = (target: string, source: string) => `${EDGE_PREFIX}${target}:${source}`;

/**
 * 新的董事会编辑（Canvas计划， PR 8），在开关后面，直到它做所有的旧的。
 * 棋盘生活在一个 `CanvasBoardStore` 中：每次更改一次显示，并作为操作前往守护进程，智能体或另一窗口的更改会以同样的方式到达。
 * React Flow 放置节点；每个节点的正文只有在它自己的节点改变时才会再次绘制。
 */
export function CanvasBoardEditorV2({ project, boardId, documents, tables, assets, expandedDocument, overlay, onSaveReady, onAssetsAdded, onSelectionChange }: {
  project: ProjectState;
  boardId: string;
  /** 工作区的文档和表格，用于文档和表格节点显示和编辑。 */
  documents: CanvasDocuments;
  tables: CanvasTables;
  assets: readonly CanvasAssetCatalogEntry[];
  /** 工作区从这个板的节点中打开了完整的大小的文件。 */
  expandedDocument?: { id: string; nodeId?: string; busy: boolean; onClose(): void };
  onAssetsAdded?: (entries: CanvasAssetCatalogEntry[]) => void;
  overlay?: ReactNode;
  onSaveReady?: (save: (() => Promise<void>) | undefined) => void;
  /** 选定的节点，聊天会告诉智能体。 */
  onSelectionChange?: (nodes: AssetCanvasNode[]) => void;
}) {
  const toast = useToast();
  const report = useCallback((message: string) => toast({ title: t("canvas.actionFailed"), description: message, tone: "danger" }), [toast]);
  const [opened, setOpened] = useState<{ store: CanvasBoardStore; view?: { x: number; y: number; zoom: number } } | { error: string }>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true, store: CanvasBoardStore | undefined;
    const version = workspaceVersion(project.id);
    let view: { x: number; y: number; zoom: number } | undefined;
    const transport = {
      load: async (knownRevision?: string) => {
        const detail = knownRevision ? await getCanvasBoard(project.id, boardId, knownRevision) : await getCanvasBoard(project.id, boardId);
        if (!detail) return undefined;
        const { editorLayout, ...board } = detail.board;
        if (!editorLayout.fitView) view = editorLayout.viewport;
        return { board: board as CanvasBoardContent, revision: detail.revision };
      },
      send: (ops: Parameters<typeof sendCanvasOps>[2], batch: string) => sendCanvasOps(project.id, boardId, ops, batch, version),
    };
    CanvasBoardStore.open(transport, report).then((opened) => {
      if (!active) { opened.close(); return; }
      store = opened;
      setOpened({ store: opened, view });
    }, (cause: unknown) => { if (active) setOpened({ error: cause instanceof Error ? cause.message : String(cause) }); });
    return () => { active = false; store?.close(); setOpened(undefined); };
  }, [project.id, boardId, attempt, report]);
  const store = opened && "store" in opened ? opened.store : undefined;
  useEffect(() => {
    if (!store) return;
    const stopOps = followCanvasOps(project.id, (event) => store.receive(event));
    const stopFile = followCanvasChanges(project.id, "board", () => store.refresh());
    return () => { stopOps(); stopFile(); };
  }, [project.id, store]);
  if (!opened) return <section className="viewer-pane canvas-pane"><div className="canvas-state"><Loading label={t("assetCanvas.loading")} /></div></section>;
  if ("error" in opened) return <section className="viewer-pane canvas-pane"><div className="canvas-state"><Empty fill tone="error" icon={<TriangleAlert size="md" />} title={t("assetCanvas.loadFailed", { error: opened.error })}
    action={<Button variant="primary" onClick={() => setAttempt((value) => value + 1)}>{t("assetCanvas.reload")}</Button>} /></div></section>;
  return <BoardCanvas key={opened.store.boardId} project={project} store={opened.store} view={opened.view} documents={documents} tables={tables} assets={assets} expandedDocument={expandedDocument} overlay={overlay} report={report} onSaveReady={onSaveReady} onAssetsAdded={onAssetsAdded} onSelectionChange={onSelectionChange} />;
}

function BoardCanvas({ project, store, view, documents, tables, assets, expandedDocument, overlay, report, onSaveReady, onAssetsAdded, onSelectionChange }: {
  project: ProjectState;
  store: CanvasBoardStore;
  view?: { x: number; y: number; zoom: number };
  documents: CanvasDocuments;
  tables: CanvasTables;
  assets: readonly CanvasAssetCatalogEntry[];
  expandedDocument?: { id: string; nodeId?: string; busy: boolean; onClose(): void };
  overlay?: ReactNode;
  report: (message: string) => void;
  onSaveReady?: (save: (() => Promise<void>) | undefined) => void;
  onAssetsAdded?: (entries: CanvasAssetCatalogEntry[]) => void;
  onSelectionChange?: (nodes: AssetCanvasNode[]) => void;
}) {
  const projectId = project.id, toast = useToast();
  const state: CanvasBoardState = useSyncExternalStore(store.subscribe, store.state);
  const board = state.board;
  const [flow, setFlow] = useState<CanvasEditorFlowNode[]>([]);
  const flowRef = useRef(flow); flowRef.current = flow;
  const dragging = useRef(new Set<string>());
  const instance = useRef<ReactFlowInstance<CanvasEditorFlowNode, Edge>>(null);
  const [renaming, setRenaming] = useState<string>();
  const [menu, setMenu] = useState<CanvasContextMenuState>();
  /** 此窗口刚刚添加了节点，一旦显示，即成为选择。 */
  const selectNext = useRef<ReadonlySet<string>>(undefined);
  // 棋盘的节点作为 React Flow's：一个节点保留它的对象，而没有任何关于它的变化，所以它不再被绘制。
  useEffect(() => setFlow((current) => {
    const next = toFlowNodes(board.nodes, current, dragging.current), select = selectNext.current;
    if (!select || !next.some((node) => select.has(node.id))) return next;
    selectNext.current = undefined;
    return next.map((node) => select.has(node.id) === Boolean(node.selected) ? node : { ...node, selected: select.has(node.id) });
  }), [board.nodes]);
  /** 显示并发送更改，或说为什么不能应用。 */
  const apply = useCallback((ops: Parameters<CanvasBoardStore["apply"]>[0], options?: Parameters<CanvasBoardStore["apply"]>[1]) => {
    try { store.apply(ops, options); } catch (cause) { report(cause instanceof Error ? cause.message : String(cause)); }
  }, [store, report]);
  /** 将棋盘更改为 `next`，使用与旧编辑器相同的规则制作，发送的只是不同的东西。 */
  const commit = useCallback((next: Pick<CanvasBoardContent, "nodes" | "edges">) => apply(canvasDiffOps(store.state().board, next)), [store, apply]);
  /** 每一个节点的板子放在 React 流现在的位置上。 */
  const placed = useCallback((nodes: readonly CanvasEditorFlowNode[]): AssetCanvasNode[] => {
    const byId = new Map(nodes.map((node) => [node.id, node]));
    return store.state().board.nodes.map((node) => {
      const shown = byId.get(node.id);
      if (!shown) return node;
      const { parentId: _parentId, width: _width, height: _height, ...rest } = node;
      return {
        ...rest, position: shown.position, ...(shown.parentId ? { parentId: shown.parentId } : {}),
        ...(isResizableCanvasNodeType(node.type) && shown.width !== undefined && shown.height !== undefined ? { width: Math.round(shown.width), height: Math.round(shown.height) } : {}),
      } as AssetCanvasNode;
    });
  }, [store]);
  const remove = useCallback((ids: ReadonlySet<string>) => {
    const current = store.state().board, gone = new Set([...ids, ...canvasDescendantIds(current.nodes, ids)]);
    const nodes = current.nodes.filter((node) => !gone.has(node.id)).map((node) => {
      let data = node.data as Record<string, unknown>;
      for (const id of gone) { const patch = withoutCanvasSource({ ...node, data } as AssetCanvasNode, id); if (patch) data = mergePatch(data, patch)[0]; }
      return data === node.data ? node : { ...node, data } as AssetCanvasNode;
    });
    commit({ nodes, edges: current.edges.filter((edge) => !gone.has(edge.source) && !gone.has(edge.target)) });
  }, [store, commit]);
  const [content] = useState(() => new CanvasContent(documents, tables));
  useLayoutEffect(() => content.set(documents, tables), [content, documents, tables]);
  const generation = useCanvasGeneration({ project, store, content, assets, apply, onAssetsAdded });
  // 过时的节点作为一个键，因此节点机构只有在设置更改时才会再次绘制。
  const upstream = useSyncExternalStore(generation.jobs.subscribe, generation.jobs.upstream);
  const staleKey = useMemo(() => [...staleCanvasNodes(board.nodes, upstream)].join("\n"), [board.nodes, upstream]);
  const actions = useMemo<CanvasNodeActions>(() => {
    const stale = new Set(staleKey.split("\n"));
    const byId = new Map(assets.map((asset) => [asset.id, asset]));
    return {
      assets: byId,
      change: (id, patch, coalesce) => apply([{ op: "update-node", id, patch }], coalesce ? { coalesce } : {}),
      settle: () => store.settle(),
      report,
      details: (node) => ({
        title: node.title?.trim(), description: node.description, edit: () => setRenaming(node.id),
        // 运行它再次从这里 8d。
        ...(stale.has(node.id) ? { stale: {} } : {}),
        ...(renaming === node.id ? { rename: (name?: string) => {
          setRenaming(undefined);
          if (name === undefined) return;
          const title = name.trim();
          if (title !== (node.title ?? "")) actions.change(node.id, { title: title || null });
        } } : {}),
      }),
      resize: (node) => {
        if (!isResizableCanvasNodeType(node.type)) return undefined;
        const size = RESIZABLE_CANVAS_NODE_SIZES[node.type];
        return { end: () => commit({ nodes: placed(flowRef.current), edges: store.state().board.edges }), reset: () => actions.change(node.id, { ...size }) };
      },
    };
  }, [assets, store, apply, report, renaming, commit, placed, staleKey]);
  const edges = useMemo(() => readsEdges(board), [board]);
  const selected = flow.filter((node) => node.selected);
  const canGroup = canvasSelectionRoots(flow, new Set(selected.map((node) => node.id))).length > 1;
  const canUngroup = selected.some((node) => node.type === "group");
  // 仅在所选内容或所选节点更改时再次显示。
  const selection = JSON.stringify(selected.map((node) => node.data.node));
  useEffect(() => { onSelectionChange?.(JSON.parse(selection) as AssetCanvasNode[]); }, [selection, onSelectionChange]);

  /** 添加节点，成为选择， `changes` 在同一批中会加入其他节点。 */
  function addNodes(nodes: readonly AssetCanvasNode[], edges: readonly AssetCanvasEdge[] = [], changes: readonly CanvasOp[] = []): void {
    selectNext.current = new Set(nodes.filter((node) => !node.parentId).map((node) => node.id));
    apply([...nodes.map((node) => ({ op: "add-node" as const, node })), ...edges.map((edge) => ({ op: "add-edge" as const, edge })), ...changes]);
  }
  const [importing, setImporting] = useState(false);
  const [folderPrompt, setFolderPrompt] = useState<{ folders: DroppedFolder[]; answer: (choice: "folder" | "files" | undefined) => void }>();
  const importRun = useRef<Promise<void>>(undefined);
  // 保存等待导入，所以它的节点在开关关闭前到达板上。
  useEffect(() => {
    onSaveReady?.(async () => { await importRun.current; await store.flush(); });
    return () => onSaveReady?.(undefined);
  }, [store, onSaveReady]);
  /** 复制文件到项目中，并为每个 `position` 附近添加一个节点；一次导入一次。 */
  function importFiles(source: TransferredFile[] | Promise<TransferredFile[]>, position: { x: number; y: number }): void {
    if (importRun.current) { void Promise.resolve(source).catch(() => {}); report(t("assetCanvas.importRunning")); return; }
    setImporting(true);
    importRun.current = importCanvasFiles(source, position, {
      projectId, documents: content.documents, tables: content.tables, nodes: () => flowRef.current,
      onAssetsAdded: (entries) => onAssetsAdded?.(entries),
      askFolders: (folders) => {
        // 对话框询问的是旋转器。
        setImporting(false);
        return new Promise<"folder" | "files" | undefined>((answer) => setFolderPrompt({ folders, answer }))
          .finally(() => { setFolderPrompt(undefined); setImporting(true); });
      },
    }).then(({ nodes, failures }) => {
      if (nodes.length) addNodes(nodes);
      if (failures.length) toast({ title: t("assetCanvas.transferFailed"), description: failures.join("\n"), tone: "danger" });
    }).finally(() => { importRun.current = undefined; setImporting(false); });
  }
  /** 将一个项目的媒体文件放到板上，当是另一个项目时复制进去。 */
  function addMedia(file: ProjectMedia, position: { x: number; y: number }): void {
    void addCanvasMediaFromProject(projectId, { projectId: file.projectId, path: file.path }).then((entry) => {
      onAssetsAdded?.([entry]);
      addNodes([{ id: crypto.randomUUID(), type: "asset", position, data: { assetId: entry.id, mediaType: entry.mediaType } }]);
    }, (cause: unknown) => report(errorMessage(cause)));
  }
  const [dropActive, setDropActive] = useState(false);
  const dragDepth = useRef(0);
  /** 副本留在 Option 拖动节点开始的地方，拖动时显示，如果移动则添加。 */
  const dragCopies = useRef<AssetCanvasNode[]>(undefined);
  function startDrag(event: { altKey: boolean }, dragged: readonly CanvasEditorFlowNode[]): void {
    for (const node of dragged) dragging.current.add(node.id);
    setMenu(undefined);
    if (!event.altKey) return;
    const { nodes } = store.state().board, value = copied(new Set(dragged.map((node) => node.id)));
    // 无法制作的副本留下了拖动物作为无物的副本，而不是动作。
    if (nodes.length + value.nodes.length > MAX_ASSET_CANVAS_NODES) { dragCopies.current = []; report(t("assetCanvas.nodeLimit")); return; }
    const roots = value.nodes.filter((node) => !node.parentId);
    const made = duplicateCanvasSelection(value.nodes, [], { x: Math.min(...roots.map((node) => node.position.x)), y: Math.min(...roots.map((node) => node.position.y)) }).nodes;
    // 每本都保留原版，属于本组。
    const copies = made.map((copy, index) => {
      const original = nodes.find((node) => node.id === value.nodes[index]!.id)!;
      return copy.parentId || !original.parentId ? copy : { ...copy, parentId: original.parentId, position: original.position };
    });
    dragCopies.current = copies;
    setFlow((current) => [...current, ...toFlowNodes(copies, [], new Set())]);
  }
  function finishDrag(dragged: readonly CanvasEditorFlowNode[]): void {
    const copies = dragCopies.current ?? [], copyIds = new Set(copies.map((node) => node.id));
    dragCopies.current = undefined;
    const ids = new Set(dragged.map((node) => node.id));
    let next = flowRef.current.filter((node) => !copyIds.has(node.id));
    for (const node of canvasSelectionRoots(next, ids)) {
      const target = canvasDropGroup(node, next, ids);
      if (target !== node.parentId) next = next.map((candidate) => candidate.id === node.id ? reparentCanvasNode(candidate, target, next) : candidate);
    }
    dragging.current.clear();
    const { nodes, edges } = store.state().board, before = new Map(nodes.map((node) => [node.id, node.position]));
    if (copyIds.size && dragged.every((node) => node.position.x === before.get(node.id)?.x && node.position.y === before.get(node.id)?.y)) { setFlow(next); return; }
    commit({ nodes: [...placed(expandCanvasGroups(orderedCanvasNodes(next))), ...copies], edges });
  }
  function group(): void {
    const nodes = flowRef.current, roots = canvasSelectionRoots(nodes, new Set(nodes.filter((node) => node.selected).map((node) => node.id)));
    if (roots.length < 2) return;
    if (nodes.length >= MAX_ASSET_CANVAS_NODES) { report(t("assetCanvas.nodeLimit")); return; }
    const parentId = roots.every((node) => node.parentId === roots[0]?.parentId) ? roots[0]?.parentId : undefined;
    const parent = nodes.find((node) => node.id === parentId), origin = parent ? canvasAbsolutePosition(parent, nodes) : { x: 0, y: 0 };
    const at = roots.map((node) => ({ node, at: canvasAbsolutePosition(node, nodes) }));
    const left = Math.min(...at.map(({ at }) => at.x)) - 28, top = Math.min(...at.map(({ at }) => at.y)) - 54;
    const right = Math.max(...at.map(({ node, at }) => at.x + (node.width ?? node.measured?.width ?? 440))) + 28;
    const bottom = Math.max(...at.map(({ node, at }) => at.y + (node.height ?? node.measured?.height ?? 320))) + 28;
    if (right - left > 4096 || bottom - top > 4096) { report(t("assetCanvas.groupTooLarge")); return; }
    const id = crypto.randomUUID(), members = new Set(roots.map((node) => node.id));
    const frame = { id, type: "group" as const, position: { x: left - origin.x, y: top - origin.y }, width: Math.min(4096, Math.max(500, right - left)), height: Math.min(4096, Math.max(400, bottom - top)), data: { name: t("assetCanvas.groupName") }, ...(parentId ? { parentId } : {}) };
    const moved = nodes.map((node) => members.has(node.id) ? { ...node, parentId: id, position: { x: canvasAbsolutePosition(node, nodes).x - left, y: canvasAbsolutePosition(node, nodes).y - top } } : node);
    const current = store.state().board;
    commit({ nodes: [frame, ...placed(moved)], edges: current.edges });
  }
  function ungroup(): void {
    const nodes = flowRef.current, groups = new Set(nodes.filter((node) => node.selected && node.type === "group").map((node) => node.id));
    if (!groups.size) return;
    const kept = nodes.filter((node) => !groups.has(node.id)).map((node) => {
      if (!node.parentId || !groups.has(node.parentId)) return node;
      let destination = nodes.find((candidate) => candidate.id === node.parentId)?.parentId;
      while (destination && groups.has(destination)) destination = nodes.find((candidate) => candidate.id === destination)?.parentId;
      return reparentCanvasNode(node, destination, nodes);
    });
    const current = store.state().board;
    commit({ nodes: placed(kept).filter((node) => !groups.has(node.id)), edges: current.edges.filter((edge) => !groups.has(edge.source) && !groups.has(edge.target)) });
  }
  /** 菜单项目的新节点，文档或表格中的新文件先使用； undefined 失败时使用。 */
  async function newNode(action: CanvasNodeCreationLeaf["action"], position: { x: number; y: number }): Promise<AssetCanvasNode | undefined> {
    const id = crypto.randomUUID();
    if (action.kind === "plugin") return { id, type: "plugin", position, data: { node: action.node, params: {}, inputs: {} } };
    const { type } = action, size = isResizableCanvasNodeType(type) ? RESIZABLE_CANVAS_NODE_SIZES[type] : undefined;
    if (type === "document") { const file = await content.documents.add(); return file ? { id, type, position, ...size, data: { documentId: file } } : undefined; }
    if (type === "table") { const file = await content.tables.add(); return file ? { id, type, position, ...size, data: { tableId: file } } : undefined; }
    // 一个新的节点开始于为其类型选择的最后设置，或者项目默认模式。
    const { catalogs, text } = generation;
    const flow = applyRememberedSettings(createFlowNode(type, position, catalogs.image.models, catalogs.video.models, text.defaultModel), generation.remembered()[type], {
      imageModels: catalogs.image.models, videoModels: catalogs.video.models, audioModels: catalogs.audio.models, model3DModels: catalogs.model3D.models, textModels: text.models,
      ...(catalogs.image.defaultModel ? { defaultImageModel: catalogs.image.defaultModel } : {}), ...(catalogs.video.defaultModel ? { defaultVideoModel: catalogs.video.defaultModel } : {}),
      defaultAudioModels: catalogs.audio.defaultModels, ...(catalogs.model3D.defaultModel ? { defaultModel3D: catalogs.model3D.defaultModel } : {}),
    });
    return { ...toAssetCanvasNode(flow, catalogs.model3D.models), ...size };
  }
  function add({ action }: CanvasNodeCreationLeaf, position: { x: number; y: number }): void {
    if (store.state().board.nodes.length >= MAX_ASSET_CANVAS_NODES) { report(t("assetCanvas.nodeLimit")); return; }
    void newNode(action, position).then((node) => { if (node) addNodes([node]); }, (cause: unknown) => report(errorMessage(cause)));
  }
  const [port, setPort] = useState<{ nodeId: string; type: CanvasPortType; position: { x: number; y: number }; handle?: string }>();
  /** 在端口节点旁添加一个 `type` 的节点：从输出端口读取，从输入端口读取。 */
  function addConnected(type: CanvasNodeType, from: NonNullable<typeof port>): void {
    setPort(undefined);
    if (store.state().board.nodes.length >= MAX_ASSET_CANVAS_NODES) { report(t("assetCanvas.nodeLimit")); return; }
    const shown = flowRef.current, anchor = shown.find((node) => node.id === from.nodeId);
    if (!anchor) return;
    const at = canvasAbsolutePosition(anchor, shown), width = isResizableCanvasNodeType(type) ? RESIZABLE_CANVAS_NODE_SIZES[type].width : 440;
    // 靠近港口的节点，没有覆盖其他节点或下面的表格。
    const position = placeInOpenSpace(
      snapCanvasPosition({ x: from.type === "source" ? at.x + (anchor.measured?.width ?? 440) + 120 : at.x - width - 120, y: at.y }), { width, height: 460 },
      shown.map((node) => ({ ...canvasAbsolutePosition(node, shown), width: node.measured?.width ?? 440, height: (node.measured?.height ?? 400) + 160 })),
    );
    void newNode({ kind: "node", type }, position).then((node) => {
      const current = store.state().board.nodes.find((candidate) => candidate.id === from.nodeId);
      if (!node || !current) return;
      if (from.type === "source") {
        const patch = withCanvasSource(node, current);
        addNodes([patch ? { ...node, data: mergePatch(node.data as Record<string, unknown>, patch)[0] } as AssetCanvasNode : node]);
      } else {
        const patch = withCanvasSource(current, node, from.handle);
        addNodes([node], [], patch ? [{ op: "update-node", id: current.id, patch: { data: patch } }] : []);
      }
    }, (cause: unknown) => report(errorMessage(cause)));
  }
  /** 点击其他节点选择引用的节点，以及它们在一个插件节点上所要输入的。 */
  const [picking, setPicking] = useState<{ nodeId: string; handle?: string }>();
  const canPick = (id: string) => { const node = store.state().board.nodes.find((candidate) => candidate.id === id); return Boolean(node && !["asset", "file", "table", "group"].includes(node.type)); };
  function startPicking(nodeId: string, handle?: string): void {
    if (!canPick(nodeId)) return;
    setPort(undefined); setMenu(undefined);
    setPicking({ nodeId, ...(handle ? { handle } : {}) });
    setFlow((current) => current.map((node) => (node.id === nodeId) === Boolean(node.selected) ? node : { ...node, selected: node.id === nodeId }));
    surface.current?.focus();
  }
  /** 将选中的节点链接到点击的节点，或者在读取时解锁它。 */
  function pick(sourceId: string): void {
    const nodes = store.state().board.nodes, target = nodes.find((node) => node.id === picking?.nodeId), source = nodes.find((node) => node.id === sourceId);
    if (!picking || !target || !source || source.id === target.id) return;
    const patch = withoutCanvasSource(target, source.id, picking.handle) ?? withCanvasSource(target, source, picking.handle);
    if (patch) actions.change(target.id, { data: patch });
  }
  const pickTarget = picking ? board.nodes.find((node) => node.id === picking.nodeId) : undefined;
  useEffect(() => {
    if (!picking) return;
    if (!pickTarget) { setPicking(undefined); return; }
    const finish = (event: KeyboardEvent) => { if (event.key === "Escape" && !event.isComposing) { event.preventDefault(); setPicking(undefined); } };
    window.addEventListener("keydown", finish);
    return () => window.removeEventListener("keydown", finish);
  }, [picking, pickTarget]);
  /** 这些节点和他们的团体持有的东西，每一个在他们的团体不在它们中间的时候，都放在了板子上。 */
  function copied(ids: ReadonlySet<string>): CanvasClipboard {
    const { nodes, edges } = store.state().board, all = canvasDescendantIds(nodes, ids);
    const picked = orderedCanvasNodes(nodes.filter((node) => all.has(node.id))).map((node) => {
      if (!node.parentId || all.has(node.parentId)) return node;
      const { parentId: _parentId, ...rest } = node;
      return { ...rest, position: canvasAbsolutePosition(node, nodes) } as AssetCanvasNode;
    });
    return createCanvasClipboard(projectId, picked, edges);
  }
  /** 复制此面板的节点，以及其它应用的图像或单词。 */
  function copy(ids: ReadonlySet<string>): void {
    const value = copied(ids);
    if (!value.nodes.length) return;
    rememberCanvasClipboard(value);
    const { imageAssetId, text } = canvasClipboardOutside(value.nodes), image = imageAssetId ? actions.assets.get(imageAssetId) : undefined;
    void writeCanvasClipboard(value, { text, png: image ? getWorkspaceAsset(projectId, image.path).then(pngBlob) : undefined })
      .then((withImage) => { if (!withImage) report(t("assetCanvas.copyImageFailed")); }, (cause: unknown) => report(t("assetCanvas.copyFailed", { error: cause instanceof Error ? cause.message : String(cause) })));
  }
  /** 将复制的节点放在 `position`，作为新的节点，成为选择。 */
  function paste(value: CanvasClipboard, position: { x: number; y: number }): void {
    if (store.state().board.nodes.length + value.nodes.length > MAX_ASSET_CANVAS_NODES) { report(t("assetCanvas.nodeLimit")); return; }
    // 文件，表格和文件是这个项目的文件。
    if (value.projectId !== projectId && value.nodes.some((node) => node.type === "document" || node.type === "table" || node.type === "file")) { report(t("assetCanvas.pasteProject")); return; }
    const copies = duplicateCanvasSelection(value.nodes, value.edges, position);
    addNodes(copies.nodes, copies.edges);
  }
  const selectedIds = () => new Set(flowRef.current.filter((node) => node.selected).map((node) => node.id));
  /** 选集副本略下及右。 */
  function duplicate(ids: ReadonlySet<string>): void {
    const value = copied(ids), roots = value.nodes.filter((node) => !node.parentId);
    if (roots.length) paste(value, { x: Math.min(...roots.map((node) => node.position.x)) + 40, y: Math.min(...roots.map((node) => node.position.y)) + 40 });
  }
  const pointer = useRef<{ x: number; y: number }>(undefined), pasteRun = useRef({ text: "", count: 0 });
  /** 贴点的地方：指针下方，或指板中间。 */
  const pastePosition = () => pointer.current && instance.current ? instance.current.screenToFlowPosition(pointer.current) : center();
  function connect(connection: Connection): void {
    const current = store.state().board, source = current.nodes.find((node) => node.id === connection.source), target = current.nodes.find((node) => node.id === connection.target);
    const patch = source && target ? withCanvasSource(target, source, connection.targetHandle ?? undefined) : undefined;
    if (patch && target) actions.change(target.id, { data: patch });
  }
  function disconnect(edgeId: string): void {
    if (!edgeId.startsWith(EDGE_PREFIX)) {
      apply([{ op: "remove-edge", id: edgeId }]);
      return;
    }
    const [targetId, sourceId, ...input] = edgeId.slice(EDGE_PREFIX.length).split(":");
    const target = store.state().board.nodes.find((node) => node.id === targetId), patch = target && sourceId ? withoutCanvasSource(target, sourceId, input.length ? input.join(":") : undefined) : undefined;
    if (patch && target) actions.change(target.id, { data: patch });
  }
  const pluginCanvas = useMemo(() => ({ nodes: [...generation.plugins] }), [generation.plugins]);
  const portNode = port ? board.nodes.find((node) => node.id === port.nodeId) : undefined;
  // 能够读取端口节点的节点类型，或者它能够读取通过这个端口的节点类型。
  const portOptions = port && portNode ? canvasCreationGroups(pluginCanvas).flatMap((group) => group.items.filter(isCanvasNodeCreationLeaf)).flatMap(({ action, label, icon }) => {
    if (action.kind !== "node" || action.type === "table") return [];
    const candidate = { id: "", type: action.type, position: { x: 0, y: 0 }, data: {} } as AssetCanvasNode;
    const reads = port.type === "source" ? canvasReadsAs(portNode, candidate) : canvasReadsAs(candidate, portNode, port.handle);
    return reads ? [{ type: action.type, label, icon }] : [];
  }) : [];
  // 在选择时，每个节点都说是点击链接，解链接，还是不能。
  const pickedCount = pickTarget ? board.nodes.filter((node) => withoutCanvasSource(pickTarget, node.id, picking?.handle)).length : 0;
  const shownFlow = useMemo(() => {
    if (!pickTarget) return flow;
    const byId = new Map(board.nodes.map((node) => [node.id, node]));
    return flow.map((shown) => {
      const node = byId.get(shown.id);
      if (!node) return shown;
      const name = canvasNodeTitle(node, content.documents.documents, actions.assets);
      if (node.id === pickTarget.id) return { ...shown, className: "canvas-reference-target", ariaLabel: name };
      const linked = Boolean(withoutCanvasSource(pickTarget, node.id, picking?.handle)), eligible = !linked && Boolean(canvasReadsAs(node, pickTarget, picking?.handle));
      return { ...shown, className: linked ? "canvas-reference-selected" : eligible ? "canvas-reference-candidate" : "canvas-reference-unavailable",
        ariaLabel: t(linked ? "canvasInteraction.removeReference" : eligible ? "canvasInteraction.selectReference" : "canvasInteraction.unavailableReference", { name }) };
    });
  }, [flow, board.nodes, pickTarget, picking?.handle, content, actions.assets]);
  const menuNode = menu?.kind === "node" ? board.nodes.find((node) => node.id === menu.nodeId) : undefined;
  const expanded = expandedDocument ? content.document(expandedDocument.id) : undefined;
  const expandedNode = expandedDocument?.nodeId ? board.nodes.find((node) => node.id === expandedDocument.nodeId && node.type === "document") : undefined;
  const surface = useRef<HTMLDivElement>(null);
  const center = () => {
    const bounds = surface.current?.getBoundingClientRect();
    return instance.current && bounds ? instance.current.screenToFlowPosition({ x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 }) : { x: 96, y: 96 };
  };
  // 选定节点下面的窗体打开视图：板板的平板板板只够它没有在边缘或工具栏下被剪断。
  const formNode = selected.length === 1 ? selected[0]!.id : undefined;
  useEffect(() => {
    if (!formNode) return;
    const frame = requestAnimationFrame(() => {
      const host = surface.current, flowInstance = instance.current;
      const form = host?.querySelector(`.react-flow__node[data-id="${CSS.escape(formNode)}"] .canvas-node-auxiliary`);
      if (!host || !form || !flowInstance) return;
      const offset = formOffset(form.getBoundingClientRect(), host.getBoundingClientRect(), host.querySelector(".canvas-toolbar")?.getBoundingClientRect());
      if (!offset.x && !offset.y) return;
      const viewport = flowInstance.getViewport();
      void flowInstance.setViewport({ ...viewport, x: viewport.x + offset.x, y: viewport.y + offset.y }, { duration: 200 });
    });
    return () => cancelAnimationFrame(frame);
  }, [formNode]);
  const viewTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const saveView = (viewport: { x: number; y: number; zoom: number }) => {
    clearTimeout(viewTimer.current);
    viewTimer.current = setTimeout(() => { void saveCanvasBoardView(projectId, store.boardId, viewport).catch(() => {}); }, 500);
  };
  useEffect(() => () => clearTimeout(viewTimer.current), []);

  return <CanvasInteractions.Provider value={{
    portsDisabled: Boolean(picking),
    openPort: (nodeId, type, position, handle) => {
      setMenu(undefined);
      setFlow((current) => current.map((node) => (node.id === nodeId) === Boolean(node.selected) ? node : { ...node, selected: node.id === nodeId }));
      setPort({ nodeId, type, position, ...(handle ? { handle } : {}) });
    },
    pickReferences: startPicking, canPickReferences: canPick,
    disconnect, canDisconnect: () => true,
  }}>
    <CanvasGenerationContext.Provider value={generation}><CanvasNodeActionsContext.Provider value={actions}>
      <section className="viewer-pane canvas-pane" aria-label={t("canvas.assetCanvasWorkspace")}>
        <div className="canvas-pane-body">
          <div ref={surface} className="canvas-surface" tabIndex={0}
            onPointerMoveCapture={(event) => { pointer.current = { x: event.clientX, y: event.clientY }; }}
            onKeyDown={(event) => {
              if (isTextEntry(event.target) || within(event.target, ".nokey")) return;
              const undo = undoShortcut(event.nativeEvent);
              if (undo) { event.preventDefault(); if (undo === "undo") store.undo(); else store.redo(); return; }
              pasteNativeFiles(event, (files) => importFiles(files, pastePosition()), (cause) => report(errorMessage(cause)));
              if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
              const key = event.key.toLowerCase();
              if (key === "g") { event.preventDefault(); if (event.shiftKey) ungroup(); else group(); }
              if (key === "d") { event.preventDefault(); duplicate(selectedIds()); }
            }}
            onCopy={(event) => {
              if (isTextEntry(event.target) || within(event.target, ".nokey") || !selectedIds().size) return;
              event.preventDefault(); copy(selectedIds());
            }}
            onCut={(event) => {
              if (isTextEntry(event.target) || within(event.target, ".nokey") || !selectedIds().size) return;
              event.preventDefault(); copy(selectedIds()); remove(selectedIds());
            }}
            onPaste={(event) => {
              if (isTextEntry(event.target) || within(event.target, ".nokey")) return;
              // compat：自β.5.8起，从β.7和2026-12-13中删除。节点在拥有自己的剪贴板格式之前作为文本复制。
              const legacy = parseCanvasClipboard(event.clipboardData.getData("text/plain")), at = pastePosition();
              // 事件的数据一旦返回就消失了。
              const files = clipboardFiles(event.clipboardData);
              event.preventDefault();
              // 复制节点先来：文本节点的词可能是遗留的 JSON。
              void readCanvasClipboard().then((value = legacy) => {
                if (!value) { if (files.length) importFiles(files.map((file) => ({ file })), at); return; }
                const text = JSON.stringify(value), count = pasteRun.current.text === text ? pasteRun.current.count + 1 : 0;
                pasteRun.current = { text, count };
                paste(value, { x: at.x + count * 40, y: at.y + count * 40 });
              });
            }}
            onDragEnter={(event) => { if (!hasTransferredFiles(event.dataTransfer)) return; event.preventDefault(); dragDepth.current++; setDropActive(true); }}
            onDragOver={(event) => { if (!hasTransferredFiles(event.dataTransfer)) return; event.preventDefault(); event.dataTransfer.dropEffect = "copy"; }}
            onDragLeave={(event) => { event.preventDefault(); dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDropActive(false); }}
            onDrop={(event) => {
              if (!hasTransferredFiles(event.dataTransfer)) return;
              event.preventDefault(); dragDepth.current = 0; setDropActive(false);
              importFiles(transferredFiles(event.dataTransfer), instance.current?.screenToFlowPosition({ x: event.clientX, y: event.clientY }) ?? center());
            }}>
            {overlay}
            {dropActive ? <div className="canvas-file-drop-overlay"><Upload size="md" /><span>{t("assetCanvas.dropFiles")}</span></div>
              : importing ? <div className="canvas-file-import-status" role="status"><Spinner size="sm" /><span>{t("assetCanvas.importing")}</span></div> : null}
            {picking && pickTarget ? <div className="canvas-reference-mode nodrag nowheel" role="region" aria-label={t("canvasInteraction.referenceMode")}>
              <MousePointer2 size="sm" />
              <div><strong role="status">{t("canvasInteraction.referenceMode")}</strong><span>{t("canvasInteraction.referenceModeHint", { count: pickedCount })}</span></div>
              <Button size="sm" variant="ghost" onClick={() => void instance.current?.fitView({ nodes: [{ id: pickTarget.id }], maxZoom: 1, duration: 200, padding: 0.5 })}>{t("canvasInteraction.returnToNode")}</Button>
              <Button size="sm" variant="primary" onClick={() => setPicking(undefined)}>{t("common.done")}</Button>
            </div> : null}
            <EditorCanvas<CanvasEditorFlowNode>
              nodes={shownFlow}
              edges={edges}
              nodeTypes={CANVAS_EDITOR_NODE_TYPES}
              edgeTypes={CANVAS_REFERENCE_EDGE_TYPES}
              connectOnClick={false}
              connectionRadius={28}
              connectionDragThreshold={CANVAS_CONNECTION_DRAG_THRESHOLD}
              onInit={(flowInstance) => { instance.current = flowInstance; }}
              addControl={<AssetCanvasAddControl project={project} pluginCanvas={pluginCanvas} boardId={store.boardId} importing={importing}
                onAdd={add} onAddAsset={addMedia} onUpload={(files, position) => importFiles(files.map((file) => ({ file })), position)} />}
              onOpenMenu={(opened) => { if (!picking) setMenu(opened); }}
              addOnDoubleClick={!picking}
              emptyHint={{ title: t("assetCanvas.emptyTitle"), description: t("assetCanvas.emptyHint") }}
              deleteKeyCode={picking ? null : ["Backspace", "Delete"]}
              // 在选择引用时，单击会链接一个节点而不是选择它。
              onNodesChange={(changes: NodeChange<CanvasEditorFlowNode>[]) => setFlow((current) => applyNodeChanges(changes.filter((change) => change.type !== "remove" && !(picking && change.type === "select")), current))}
              onNodeClick={(_event, node) => { if (picking) pick(node.id); }}
              onPaneClick={() => setPort(undefined)}
              onDelete={({ nodes, edges: lines }) => {
                // 删除一个节点，则取读它的内容及其与之相关的线条；其他线条则自行剪切。
                const gone = new Set(nodes.map((node) => node.id));
                if (gone.size) remove(gone);
                for (const line of lines) if (!gone.has(line.source) && !gone.has(line.target)) disconnect(line.id);
              }}
              onNodeDragStart={(event, _node, dragged) => startDrag(event, dragged)}
              onNodeDragStop={(_event, _node, dragged) => finishDrag(dragged)}
              onNodeDoubleClick={(_event, node) => { if (!picking && node.type === "group") setRenaming(node.id); }}
              onConnect={connect}
              isValidConnection={(connection) => {
                const nodes = store.state().board.nodes, source = nodes.find((node) => node.id === connection.source), target = nodes.find((node) => node.id === connection.target);
                return Boolean(source && target && source.id !== target.id && canvasReadsAs(source, target, connection.targetHandle ?? undefined));
              }}
              onMoveStart={() => { setMenu(undefined); setPort(undefined); }}
              onMoveEnd={(_event, viewport) => saveView(viewport)}
              onInitialFit={saveView}
              {...(view ? { defaultViewport: view } : { fitViewOnLoad: true })}
            >
              {selected.length > 1 && (canGroup || canUngroup) ? <NodeToolbar nodeId={selected.map((node) => node.id)} isVisible position={Position.Top} offset={10} className="asset-media-toolbar-panel nodrag nopan nowheel">
                <div className="asset-media-toolbar">
                  {canGroup ? <button className="asset-media-toolbar-button" type="button" onClick={group}><Layers3 size="md" /><span>{t("assetCanvas.createGroup")}</span></button> : null}
                  {canUngroup ? <button className="asset-media-toolbar-button" type="button" onClick={ungroup}><Layers3 size="md" /><span>{t("assetCanvas.ungroup")}</span></button> : null}
                </div>
              </NodeToolbar> : null}
            </EditorCanvas>
          </div>
        </div>
        {port && portNode ? <CanvasContextMenu screenPosition={port.position} label={t(port.type === "target" ? "canvasInteraction.addContext" : "canvasInteraction.continueFromNode")} onClose={() => setPort(undefined)}>
          <div className="canvas-context-menu-label">{t(port.type === "target" ? "canvasInteraction.addContext" : "canvasInteraction.continueFromNode")}</div>
          {port.type === "target" && canPick(port.nodeId) ? <button type="button" role="menuitem" onClick={() => startPicking(port.nodeId, port.handle)}><MousePointer2 size="sm" /><span>{t("canvasInteraction.canvasReference")}</span></button> : null}
          {portOptions.map(({ type, label, icon: Icon }) => <button key={type} type="button" role="menuitem" onClick={() => addConnected(type, port)}><Icon size={14} /><span>{label}</span></button>)}
          {!portOptions.length ? <span>{t("canvasInteraction.noCompatibleNodes")}</span> : null}
        </CanvasContextMenu> : null}
        {menu ? <AssetCanvasContextMenu
          pluginCanvas={pluginCanvas}
          menu={menu}
          canUndo={state.canUndo} canRedo={state.canRedo} canPaste={Boolean(lastCanvasClipboard())}
          canDuplicate={Boolean(menuNode)} canUngroup={canUngroup}
          // 8d-3中，查看、下载和添加一个节点的文件。
          canView={false} canDownload={false} canSendToProject={false} onView={() => {}} onDownload={() => {}} onSendToProject={() => {}}
          nodeActionsDisabled={false} importing={importing}
          onUpload={(files) => importFiles(files.map((file) => ({ file })), menu.flowPosition)}
          onClose={() => setMenu(undefined)}
          onUseInDocument={menuNode?.type === "text" && menuNode.data.text ? () => content.documents.appendText(menuNode.data.text)
            : menuNode && "assetId" in menuNode.data && menuNode.data.assetId && actions.assets.get(menuNode.data.assetId)?.mediaType === "image" ? () => content.documents.appendImage((menuNode.data as { assetId: string }).assetId) : undefined}
          onRename={menuNode ? () => setRenaming(menuNode.id) : undefined}
          onCopyId={menuNode ? () => void navigator.clipboard.writeText(menuNode.id).then(() => toast({ title: t("common.copied"), tone: "success" }), () => toast({ title: t("common.copyFailed"), tone: "danger" })) : undefined}
          onUngroup={ungroup} onUndo={() => store.undo()} onRedo={() => store.redo()}
          onPaste={() => { const value = lastCanvasClipboard(); if (value) paste(value, menu.flowPosition); }}
          onAdd={(item) => add(item, menu.flowPosition)}
          onCopy={() => { if (menuNode) copy(new Set([menuNode.id])); }}
          onDuplicate={() => { if (menuNode) duplicate(new Set([menuNode.id])); }}
          onDelete={() => { if (menuNode) remove(new Set([menuNode.id])); }}
          pluginTarget={menuNode ? canvasNodeTarget(store.boardId, menuNode) : undefined}
        /> : null}
        {folderPrompt ? createPortal(<FolderImportDialog folders={folderPrompt.folders} onAnswer={folderPrompt.answer} />, window.document.body) : null}
        {expanded && expandedDocument ? <div className="design-expanded-document" role="dialog" aria-modal="true" aria-label={expanded.title}>
          <ExpandedCanvasDocument design={documents} document={expanded}
            references={expandedNode ? nodeReferences(expandedNode, { sources: expandedSources(board.nodes, expandedNode), documents: documents.documents }, actions) : undefined}
            referenceSource={expandedNode ? { boardId: store.boardId, nodeId: expandedNode.id } : undefined} />
          <button className="design-expanded-close" type="button" title={t("canvas.backToCanvas")} aria-label={t("canvas.backToCanvas")} disabled={expandedDocument.busy} onClick={expandedDocument.onClose}><X size="md" /></button>
        </div> : null}
      </section>
    </CanvasNodeActionsContext.Provider></CanvasGenerationContext.Provider>
  </CanvasInteractions.Provider>;
}

function within(target: EventTarget | null, selector: string): boolean {
  return target instanceof Element && Boolean(target.closest(selector));
}

/** `node` 节点读取。 */
function expandedSources(nodes: readonly AssetCanvasNode[], node: AssetCanvasNode): AssetCanvasNode[] {
  const ids = new Set(canvasNodeSourceIds(node));
  return nodes.filter((candidate) => ids.has(candidate.id));
}

/** React Flow的节点为棋盘，父母先用，每节点和位置没有改变的节点重新使用。 */
function toFlowNodes(nodes: readonly AssetCanvasNode[], current: readonly CanvasEditorFlowNode[], dragging: ReadonlySet<string>): CanvasEditorFlowNode[] {
  const previous = new Map(current.map((node) => [node.id, node]));
  return orderedCanvasNodes(nodes).map((node) => {
    const shown = previous.get(node.id);
    if (shown && shown.data.node === node && !dragging.has(node.id)) return shown;
    const sized = isResizableCanvasNodeType(node.type) && node.width !== undefined && node.height !== undefined;
    return {
      id: node.id, type: node.type, data: { node },
      // 被拖动的节点会留在指针下直到被丢掉。
      position: shown && dragging.has(node.id) ? shown.position : node.position,
      ...(node.parentId ? { parentId: node.parentId } : {}),
      ...(sized ? { width: node.width, height: node.height } : {}),
      ...(shown?.selected ? { selected: true } : {}),
      ...(shown?.measured ? { measured: shown.measured } : {}),
      deletable: true,
    };
  });
}

const FORM_MARGIN = 16;
/** 如此 `form` 的泛度有多远是 `surface` 内部，并且没有工具栏；当不能全部合身时，它保持其顶部的视线。 */
export function formOffset(form: DOMRect, surface: DOMRect, toolbar?: DOMRect): { x: number; y: number } {
  const overToolbar = toolbar && form.right > toolbar.left && form.left < toolbar.right;
  const bottom = (overToolbar ? toolbar.top : surface.bottom) - FORM_MARGIN, top = surface.top + FORM_MARGIN;
  const y = form.bottom > bottom ? Math.max(bottom - form.bottom, top - form.top) : 0;
  const left = surface.left + FORM_MARGIN, right = surface.right - FORM_MARGIN;
  const x = form.right > right ? Math.max(right - form.right, left - form.left) : form.left < left ? left - form.left : 0;
  return { x: Math.round(x), y: Math.round(Math.min(0, y)) };
}

/** 板块显示的线条：每个节点读的，和板块自己的边缘。 */
function readsEdges(board: CanvasBoardContent): Edge[] {
  const ids = new Set(board.nodes.map((node) => node.id));
  const reads = board.nodes.flatMap((node): Edge[] => {
    // 一个插件节点的行会到读取节点的输入。
    if (node.type === "plugin") return Object.entries(node.data.inputs ?? {}).flatMap(([input, list]) => canvasNodeSourceIds({ type: "plugin", data: { inputs: { [input]: list } } } as Pick<AssetCanvasNode, "type" | "data">)
      .filter((source) => ids.has(source)).map((source) => ({ id: `${readsEdgeId(node.id, source)}:${input}`, source, target: node.id, targetHandle: input, type: "reference" })));
    return canvasNodeSourceIds(node).filter((source) => ids.has(source)).map((source) => ({ id: readsEdgeId(node.id, source), source, target: node.id, type: "reference" }));
  });
  return [...reads, ...board.edges.map((edge) => ({ ...edge, type: "reference" }))];
}
