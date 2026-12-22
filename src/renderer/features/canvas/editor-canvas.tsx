import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import {
  Background,
  BackgroundVariant,
  MarkerType,
  Panel,
  ReactFlow,
  ViewportPortal,
  useReactFlow,
  useNodesInitialized,
  useStore,
  useStoreApi,
  useViewport,
  type Edge,
  type Node,
  type ReactFlowInstance,
  type ReactFlowProps,
} from "@xyflow/react";
import {
  CANVAS_GRID_SIZE,
  findCanvasAlignmentGuides,
  snapCanvasPosition,
  type CanvasAlignmentGuides,
  type CanvasAlignmentNode,
} from "./canvas-alignment.js";
import { ChevronDown, Hand, Maximize, Minus, MousePointer2, Plus } from "@/renderer/icons.js";
import { DropdownMenu } from "@/renderer/ui/index.js";
// React Flow的自编版规则，加载两个编辑器使用的布局，因为任何一个编辑器都可能是第一个加载的。
import "@xyflow/react/dist/style.css";
import { t } from "@/renderer/i18n.js";

type CanvasPosition = { x: number; y: number };
type AlignmentFrame = NonNullable<CanvasAlignmentNode["alignmentFrame"]>;
type InteractionMode = "pointer" | "pan";

export interface CanvasContextMenuState {
  kind: "pane" | "node" | "add";
  nodeId?: string;
  screenPosition: CanvasPosition;
  flowPosition: CanvasPosition;
}

const EDGE_COLOR = "var(--canvas-edge-color)";
const EDGE_OPTIONS = {
  style: { stroke: EDGE_COLOR, strokeWidth: 1.5 },
  markerEnd: { type: MarkerType.ArrowClosed, width: 12, height: 12, color: EDGE_COLOR },
};
// 边缘选项设置了中风内线， React Flow的 `.selected` CSS 不能覆盖，因此选择会重新塑造边缘本身。
const SELECTED_EDGE_COLOR = "var(--color-ink)";
const SELECTED_EDGE_OPTIONS = {
  style: { stroke: SELECTED_EDGE_COLOR, strokeWidth: 2 },
  markerEnd: { ...EDGE_OPTIONS.markerEnd, color: SELECTED_EDGE_COLOR },
};
const SNAP_GRID: [number, number] = [CANVAS_GRID_SIZE, CANVAS_GRID_SIZE];

type EditorCanvasProps<N extends Node> = Omit<ReactFlowProps<N, Edge>, "onPaneContextMenu" | "onNodeDrag"> & {
  nodes: N[];
  /** 工具栏开头的添加控件。 */
  addControl: ReactNode;
  selectionAction?: ReactNode;
  onOpenMenu: (menu: CanvasContextMenuState) => void;
  /** 在指针模式下双击空画布时打开菜单为"添加"。 */
  addOnDoubleClick?: boolean;
  pickingReferences?: boolean;
  /** 空画布在中间会说什么，比如如何添加第一个节点。 */
  emptyHint?: { title: string; description: string };
  fitViewOnLoad?: boolean;
  onInitialFit?: (viewport: { x: number; y: number; zoom: number }) => void;
};

/**
 * 画布两个编辑器共享：泛和缩放，指针和泛模式，网格抓取，拖动时的对齐引导，缩放控制，以及工具栏。节点，边缘，以及它们属于每个编辑器的意涵。
 */
export function EditorCanvas<N extends Node>({
  nodes,
  edges,
  deleteKeyCode = "Backspace",
  addControl,
  selectionAction,
  onOpenMenu,
  addOnDoubleClick = false,
  onInit,
  onNodeDragStart,
  onNodeDragStop,
  onNodeContextMenu,
  onNodeClick,
  onNodeDoubleClick,
  fitViewOnLoad = false,
  pickingReferences = false,
  emptyHint,
  onInitialFit,
  style,
  children,
  ...props
}: EditorCanvasProps<N>) {
  const [mode, setMode] = useState<InteractionMode>("pointer");
  const [guides, setGuides] = useState<CanvasAlignmentGuides>();
  const instance = useRef<ReactFlowInstance<N, Edge>>(null);
  // React Flow 应用 defaultViewport 效果。继续测量画布，但不要在保存的视图（或适合） 之前绘制其初始的100% 视图。
  const [viewportReady, setViewportReady] = useState(false);
  const needsInitialFit = fitViewOnLoad && nodes.some((node) => !node.hidden);
  const wrapper = useRef<HTMLDivElement>(null);
  const dragFrames = useRef<Map<string, AlignmentFrame>>(null);
  // 离开这页，它的树会随它而去而不是停留在页面的最后一张画布上。
  useLayoutEffect(() => {
    const element = wrapper.current;
    return () => { if (element) forgetCanvas(element); };
  }, []);
  const spacePanning = useSpacePan(wrapper);
  const panning = mode === "pan" || spacePanning;
  const selecting = !panning && !pickingReferences;

  function openMenu(event: { preventDefault: () => void; clientX: number; clientY: number }, kind: CanvasContextMenuState["kind"], nodeId?: string): void {
    event.preventDefault();
    const flowPosition = instance.current?.screenToFlowPosition({ x: event.clientX, y: event.clientY });
    if (!flowPosition) return;
    onOpenMenu({
      kind,
      nodeId,
      screenPosition: { x: event.clientX, y: event.clientY },
      flowPosition: snapCanvasPosition(flowPosition),
    });
  }

  return (
    <ReactFlow<N, Edge>
      ref={wrapper}
      className={`canvas-flow canvas-flow-${panning ? "pan" : "pointer"}`}
      nodes={nodes}
      edges={edges?.map((edge) => edge.selected ? { ...edge, ...SELECTED_EDGE_OPTIONS } : edge)}
      defaultEdgeOptions={EDGE_OPTIONS}
      connectionLineStyle={EDGE_OPTIONS.style}
      minZoom={0.1}
      maxZoom={2}
      snapToGrid
      snapGrid={SNAP_GRID}
      nodesDraggable={selecting}
      elementsSelectable={selecting}
      nodesConnectable={selecting}
      selectionOnDrag={selecting}
      selectionKeyCode={null}
      multiSelectionKeyCode={["Shift", "Meta", "Control"]}
      // 范围空间到此画布，并留下输入，控制自己的键。
      panActivationKeyCode={null}
      panOnDrag={panning ? [0, 1] : [1]}
      panOnScroll
      zoomOnScroll={false}
      zoomOnPinch
      zoomOnDoubleClick={false}
      proOptions={{ hideAttribution: true }}
      {...props}
      deleteKeyCode={null}
      style={{ ...style, ...(!viewportReady ? { opacity: 0, pointerEvents: "none" as const } : {}) }}
      onInit={(value) => {
        instance.current = value;
        if (!needsInitialFit) setViewportReady(true);
        onInit?.(value);
      }}
      onNodeDragStart={(event, node, dragged) => {
        dragFrames.current = measureAlignmentFrames(wrapper.current);
        setGuides(undefined);
        onNodeDragStart?.(event, node, dragged);
      }}
      onNodeDrag={(_event, node) => {
        const frames = dragFrames.current ?? measureAlignmentFrames(wrapper.current);
        const activeFrame = frames.get(node.id);
        if (!activeFrame) return;
        const positioned = (candidate: N, frame: AlignmentFrame) => ({
          id: candidate.id, alignmentFrame: { ...frame, x: candidate.position.x + frame.x, y: candidate.position.y + frame.y },
        });
        const candidates = nodes.flatMap((candidate) => {
          const frame = frames.get(candidate.id);
          return frame && !candidate.dragging ? [positioned(candidate, frame)] : [];
        });
        setGuides(findCanvasAlignmentGuides(positioned(node, activeFrame), candidates));
      }}
      onNodeDragStop={(event, node, dragged) => {
        dragFrames.current = null;
        setGuides(undefined);
        onNodeDragStop?.(event, node, dragged);
      }}
      // 将点击处理器保留在泛模式，这样 React Flow 仍然让节点控制接收指针事件。
      onNodeClick={(event, node) => { if (!panning) onNodeClick?.(event, node); }}
      onNodeDoubleClick={(event, node) => { if (!panning) onNodeDoubleClick?.(event, node); }}
      onPaneContextMenu={(event) => openMenu(event, "pane")}
      onDoubleClick={(event) => {
        if (addOnDoubleClick && !panning && (event.target as Element).classList.contains("react-flow__pane")) openMenu(event, "add");
      }}
      onNodeContextMenu={(event, node) => { onNodeContextMenu?.(event, node); openMenu(event, "node", node.id); }}
    >
      <Background variant={BackgroundVariant.Dots} gap={24} size={1} color="var(--canvas-grid)" />
      {emptyHint && !nodes.some((node) => !node.hidden) ? <div className="canvas-flow-empty" role="note">
        <strong>{emptyHint.title}</strong><span>{emptyHint.description}</span>
      </div> : null}
      <CanvasZoomVariable />
      <AlignmentGuides guides={guides} />
      <PinchZoomOverScrollingContent />
      {needsInitialFit ? <InitialCanvasView onReady={onInitialFit} onVisible={setViewportReady} /> : null}
      <Panel className="canvas-toolbar" position="bottom-center">
        {addControl}
        {selectionAction}
        <span className="canvas-toolbar-separator" aria-hidden="true" />
        <button className={mode === "pointer" ? "is-active" : undefined} type="button" data-tooltip={t("editorCanvas.select")} aria-label={t("editorCanvas.select")} aria-pressed={mode === "pointer"} onClick={() => setMode("pointer")}>
          <MousePointer2 size="md" />
        </button>
        <button className={mode === "pan" ? "is-active" : undefined} type="button" data-tooltip={t("editorCanvas.pan")} aria-label={t("editorCanvas.pan")} aria-pressed={mode === "pan"} onClick={() => setMode("pan")}>
          <Hand size="md" />
        </button>
        <span className="canvas-toolbar-separator" aria-hidden="true" />
        <ZoomMenu />
      </Panel>
      <DeleteKeys keys={deleteKeyCode} canvas={wrapper} />
      {children}
    </ReactFlow>
  );
}

/**
 * React Flow将每个轮子事件都放在 `nowheel` 内容上，包括一个音轨盘剪辑， macOS 作为轮子事件随 ctrlKey 而发出。内容卷轴但从未缩放，所以在其中的剪辑会放大画布， React Flow将画布放大到其它地方。
 */
function PinchZoomOverScrollingContent() {
  const domNode = useStore((state) => state.domNode);
  const minZoom = useStore((state) => state.minZoom);
  const maxZoom = useStore((state) => state.maxZoom);
  const { getViewport, setViewport } = useReactFlow();
  useEffect(() => {
    if (!domNode) return;
    const pinch = (event: WheelEvent) => {
      if (!event.ctrlKey || !(event.target instanceof Element) || !event.target.closest(".nowheel")) return;
      event.preventDefault();
      const bounds = domNode.getBoundingClientRect();
      void setViewport(pinchedViewport(
        getViewport(),
        { x: event.clientX - bounds.left, y: event.clientY - bounds.top },
        event,
        { minZoom, maxZoom, mac: navigator.platform.startsWith("Mac") },
      ));
    };
    domNode.addEventListener("wheel", pinch, { passive: false });
    return () => domNode.removeEventListener("wheel", pinch);
  }, [domNode, minZoom, maxZoom, getViewport, setViewport]);
  return null;
}

/** `pointer` 的视点将它放在它的下面； React 的自己剪接步骤。 */
export function pinchedViewport(
  viewport: { x: number; y: number; zoom: number },
  pointer: CanvasPosition,
  wheel: Pick<WheelEvent, "deltaY" | "deltaMode">,
  { minZoom, maxZoom, mac }: { minZoom: number; maxZoom: number; mac: boolean },
): { x: number; y: number; zoom: number } {
  const delta = -wheel.deltaY * (wheel.deltaMode === 1 ? 0.05 : wheel.deltaMode ? 1 : 0.002) * (mac ? 10 : 1);
  const zoom = Math.min(maxZoom, Math.max(minZoom, viewport.zoom * 2 ** delta));
  const scale = zoom / viewport.zoom;
  return {
    x: pointer.x - (pointer.x - viewport.x) * scale,
    y: pointer.y - (pointer.y - viewport.y) * scale,
    zoom,
  };
}

/** 在保留第一个视图之前，节点大小必须保持多久。 */
const INITIAL_FIT_SETTLE_MS = 600;
/** 最早的视图持续跟踪仍在缩小的节点。 */
const INITIAL_FIT_LIMIT_MS = 5000;

/**
 * 安装一个棋盘，即此计算机首次显示它。图像和文档在加载时会显示它们的节点大小，所以每次节点大小变化时，视图都再次适合，直到大小稳定，人员移动视图，或者通过几秒钟；只有这样，才能保存移交的视图。
 */
function InitialCanvasView({ onReady, onVisible }: {
  onReady?: (viewport: { x: number; y: number; zoom: number }) => void;
  onVisible: (ready: boolean) => void;
}) {
  const initialized = useNodesInitialized();
  const width = useStore((state) => state.width);
  const height = useStore((state) => state.height);
  const sizes = useStore((state) => {
    let key = "";
    for (const node of state.nodeLookup.values()) key += `${node.id}:${node.measured.width ?? 0}x${node.measured.height ?? 0};`;
    return key;
  });
  const { fitView, getViewport } = useReactFlow();
  const fitted = useRef<{ x: number; y: number; zoom: number }>(undefined);
  const done = useRef(false);
  const settle = useRef<ReturnType<typeof setTimeout>>(undefined);
  const limit = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latest = useRef({ onReady, getViewport });
  latest.current = { onReady, getViewport };
  const finish = useCallback(() => {
    if (done.current) return;
    done.current = true;
    clearTimeout(settle.current);
    clearTimeout(limit.current);
    if (fitted.current) latest.current.onReady?.(latest.current.getViewport());
  }, []);
  useEffect(() => () => { clearTimeout(limit.current); clearTimeout(settle.current); }, []);
  useEffect(() => {
    if (done.current || !initialized || width <= 0 || height <= 0) return;
    const current = getViewport();
    if (fitted.current && !sameViewport(current, fitted.current)) { finish(); return; }
    let disposed = false;
    void fitView({ padding: 0.2, maxZoom: 1 }).then((ok) => {
      if (disposed || done.current) return;
      onVisible(true);
      if (!ok) return;
      // 从第一个合适的位置算起，所以一个显示在后面的棋盘，如在背景标签中，仍然适合。
      limit.current ??= setTimeout(finish, INITIAL_FIT_LIMIT_MS);
      fitted.current = getViewport();
      clearTimeout(settle.current);
      settle.current = setTimeout(finish, INITIAL_FIT_SETTLE_MS);
    });
    return () => { disposed = true; };
  }, [initialized, width, height, sizes, fitView, getViewport, onVisible, finish]);
  return null;
}

function sameViewport(a: { x: number; y: number; zoom: number }, b: { x: number; y: number; zoom: number }): boolean {
  return Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5 && Math.abs(a.zoom - b.zoom) < 0.001;
}

/** 工具栏中添加节点的地方：可见画布的中心。 */
export function useCanvasCenter(): () => CanvasPosition | undefined {
  const { screenToFlowPosition } = useReactFlow();
  const domNode = useStore((state) => state.domNode);
  return () => {
    const bounds = domNode?.getBoundingClientRect();
    if (!bounds) return undefined;
    return screenToFlowPosition({ x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 });
  };
}
/**
 * 指针处的上下文菜单，保存在窗口内。它关闭在点击的外部，Escape，或窗口大小的调整上；这些项目是编辑器的。
 */
export function CanvasContextMenu({ screenPosition, label, onClose, children }: {
  screenPosition: CanvasPosition;
  label: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState(screenPosition);
  const opensLeft = screenPosition.x > window.innerWidth - 600;
  const opensUp = screenPosition.y > window.innerHeight / 2;

  useLayoutEffect(() => {
    const bounds = root.current?.getBoundingClientRect();
    if (!bounds) return;
    setPosition({
      x: Math.max(6, Math.min(screenPosition.x, window.innerWidth - bounds.width - 6)),
      y: Math.max(6, Math.min(screenPosition.y, window.innerHeight - bounds.height - 6)),
    });
    root.current?.focus();
  }, [screenPosition.x, screenPosition.y]);

  useEffect(() => {
    const closeOutside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as globalThis.Node)) onClose();
    };
    const closeOnKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    document.addEventListener("pointerdown", closeOutside);
    window.addEventListener("keydown", closeOnKey);
    window.addEventListener("resize", onClose);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      window.removeEventListener("keydown", closeOnKey);
      window.removeEventListener("resize", onClose);
    };
  }, [onClose]);

  return createPortal(
    <div
      ref={root}
      className={`canvas-context-menu${opensLeft ? " opens-left" : ""}${opensUp ? " opens-up" : ""}`}
      role="menu"
      aria-label={label}
      tabIndex={-1}
      style={{ left: position.x, top: position.y }}
      onContextMenu={(event) => event.preventDefault()}
    >
      {children}
    </div>,
    document.body,
  );
}

/** 历史的步调是关键媒体要求的，如果有的话。 */
export function undoShortcut(event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">): "undo" | "redo" | undefined {
  if (event.altKey || !(event.metaKey || event.ctrlKey)) return undefined;
  const key = event.key.toLowerCase();
  if (key === "z") return event.shiftKey ? "redo" : "undo";
  if (key === "y" && !event.metaKey) return "redo";
  return undefined;
}

/** 处理自己打字的字段，所以画布快捷键就让它一个人去。 */
// React Flow 将页面上任意位置的键删除，所以在面板上，每个面板并排的画布都会删除其选择。编辑器自己将它删除，作为一张画布：在它出现时最后使用的画布，或者在它不出现时的任何画布。
let lastCanvas: Element | undefined;
if (typeof document !== "undefined") {
  const track = (event: Event) => {
    if (!(event.target instanceof Element)) return;
    // 在画布内，或者在画布内，两位编辑都围着它，这是素材画布所关注的。
    const canvas = event.target.closest(".react-flow") ?? event.target.closest(".canvas-surface")?.querySelector(".react-flow");
    if (canvas) lastCanvas = canvas;
  };
  document.addEventListener("pointerdown", track, true);
  document.addEventListener("focusin", track, true);
}
const inSight = (element: Element) => element.isConnected && !element.closest("[hidden], .dock-parking");
/** 忘记了 `within` 的画布，因为它离开，所以它不是被页保存的。 */
function forgetCanvas(within: Element): void {
  if (lastCanvas && within.contains(lastCanvas)) lastCanvas = undefined;
}

/** 所按的画布键是否属于 `within` 中的画布。 */
export function ownsCanvasKeys(within: Element | null | undefined): boolean {
  if (!within || !inSight(within)) return false;
  return !lastCanvas || !inSight(lastCanvas) || within.contains(lastCanvas);
}

const SPACE_CONTROL_SELECTOR = 'input, textarea, select, [contenteditable], button, a, summary, video, audio, [role="button"], [role="slider"], [role="textbox"], .nokey';

/** 暂时使用手工具，而不消耗节点控制下的空间。 */
function useSpacePan(canvas: RefObject<HTMLDivElement | null>): boolean {
  const [pressed, setPressed] = useState(false);
  useEffect(() => {
    const reset = () => setPressed(false);
    const keydown = (event: KeyboardEvent) => {
      if ((event.code !== "Space" && event.key !== " ") || event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.composedPath()[0];
      const within = canvas.current;
      if (!ownsCanvasKeys(within) || !(target instanceof Element) || (target === document.body && !lastCanvas)) return;
      if (target.closest(SPACE_CONTROL_SELECTOR)) return;
      if (target !== document.body && !within?.contains(target) && target !== within?.closest(".canvas-surface")) return;
      if ([...document.querySelectorAll('[aria-modal="true"]')].some((modal) => inSight(modal) && !within?.contains(modal))) return;
      // 在 React Flow的空间对选择和编辑器节点激活前抓取。
      event.preventDefault();
      event.stopPropagation();
      setPressed(true);
    };
    const keyup = (event: KeyboardEvent) => {
      if (event.code === "Space" || event.key === " ") reset();
    };
    const focus = () => {
      const target = document.activeElement;
      if (target?.closest(SPACE_CONTROL_SELECTOR)
        || (!canvas.current?.contains(target) && target !== canvas.current?.closest(".canvas-surface"))) reset();
    };
    window.addEventListener("keydown", keydown, true);
    window.addEventListener("keyup", keyup, true);
    window.addEventListener("blur", reset);
    window.addEventListener("contextmenu", reset);
    document.addEventListener("focusin", focus);
    return () => {
      window.removeEventListener("keydown", keydown, true);
      window.removeEventListener("keyup", keyup, true);
      window.removeEventListener("blur", reset);
      window.removeEventListener("contextmenu", reset);
      document.removeEventListener("focusin", focus);
    };
  }, [canvas]);
  return pressed;
}

/** 删除删除键上的选中内容，如 React 流程所显示的，当键是此画布时。 */
function DeleteKeys({ keys, canvas }: { keys: ReactFlowProps["deleteKeyCode"]; canvas: RefObject<HTMLDivElement | null> }) {
  const store = useStoreApi();
  const { deleteElements } = useReactFlow();
  const list = keys == null ? [] : Array.isArray(keys) ? keys : [keys];
  const listKey = list.join("\n");
  useEffect(() => {
    if (!list.length) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!list.includes(event.key) || event.repeat || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
      // React Flow 自己对键类型输入的字段的测试。
      const target = event.composedPath?.()[0] ?? event.target;
      if (target instanceof Element && (["INPUT", "SELECT", "TEXTAREA"].includes(target.nodeName) || target.hasAttribute("contenteditable") || target.closest(".nokey"))) return;
      if (!ownsCanvasKeys(canvas.current)) return;
      // 画布上的一个模式有钥匙，不管它内在的焦点。
      if ([...document.querySelectorAll('[aria-modal="true"]')].some((modal) => inSight(modal) && !canvas.current?.contains(modal))) return;
      const { nodes, edges } = store.getState();
      void deleteElements({ nodes: nodes.filter((node) => node.selected), edges: edges.filter((edge) => edge.selected) });
      store.setState({ nodesSelectionActive: false });
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [listKey, store, deleteElements]);
  return null;
}

export function isTextEntry(target: EventTarget | null): boolean {
  return target instanceof HTMLElement
    && (target.isContentEditable || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement || (target instanceof HTMLInputElement && target.type !== "checkbox" && target.type !== "radio"));
}

function AlignmentGuides({ guides }: { guides?: CanvasAlignmentGuides }) {
  const { zoom } = useViewport();
  if (!guides) return null;
  const lineWidth = 1 / zoom;
  return <ViewportPortal>
    {guides.vertical.map((guide) => <div
      key={`vertical:${guide.x}`}
      className="canvas-alignment-guide is-vertical"
      data-axis="vertical"
      style={{ left: guide.x - lineWidth / 2, top: guide.from, width: lineWidth, height: guide.to - guide.from }}
    />)}
    {guides.horizontal.map((guide) => <div
      key={`horizontal:${guide.y}`}
      className="canvas-alignment-guide is-horizontal"
      data-axis="horizontal"
      style={{ left: guide.from, top: guide.y - lineWidth / 2, width: guide.to - guide.from, height: lineWidth }}
    />)}
  </ViewportPortal>;
}

function measureAlignmentFrames(canvas: HTMLElement | null) {
  const zoom = canvasViewportZoom(canvas);
  const frames = new Map<string, AlignmentFrame>();
  for (const root of canvas?.querySelectorAll<HTMLElement>(".react-flow__node[data-id]") ?? []) {
    const frame = root.querySelector<HTMLElement>("[data-alignment-frame]");
    if (!frame) continue;
    const outer = root.getBoundingClientRect(), inner = frame.getBoundingClientRect();
    frames.set(root.dataset.id!, {
      x: (inner.left - outer.left) / zoom, y: (inner.top - outer.top) / zoom,
      width: inner.width / zoom, height: inner.height / zoom,
    });
  }
  return frames;
}

function canvasViewportZoom(canvas: HTMLElement | null): number {
  const viewport = canvas?.querySelector<HTMLElement>(".react-flow__viewport");
  const transform = viewport ? getComputedStyle(viewport).transform : "none";
  if (transform === "none") return 1;
  try {
    const zoom = new DOMMatrixReadOnly(transform).a;
    return Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  } catch {
    return 1;
  }
}

/** 放大，打开放大进出，回溯到100% 并安装了视线的节点。 */
function ZoomMenu() {
  const { zoomIn, zoomOut, zoomTo, fitView, getNodes, setViewport } = useReactFlow();
  const { zoom } = useViewport();
  async function fitCanvas(): Promise<void> {
    if (getNodes().length === 0) {
      await setViewport({ x: 0, y: 0, zoom: 1 }, { duration: 200 });
      return;
    }
    await fitView({ padding: 0.2, duration: 200 });
  }
  return (
    <DropdownMenu
      placement="top"
      items={[
        { label: t("editorCanvas.zoomIn"), icon: <Plus size="sm" />, onSelect: () => void zoomIn() },
        { label: t("editorCanvas.zoomOut"), icon: <Minus size="sm" />, onSelect: () => void zoomOut() },
        "separator",
        { label: t("editorCanvas.resetZoom"), onSelect: () => void zoomTo(1) },
        { label: t("editorCanvas.fit"), icon: <Maximize size="sm" />, onSelect: () => void fitCanvas() },
      ]}
      trigger={(props) => (
        <button {...props} className="canvas-zoom-value" type="button" aria-label={t("editorCanvas.zoom")}>
          {Math.round(zoom * 100)}%<ChevronDown size="sm" />
        </button>
      )}
    />
  );
}

/** 在这个缩放下，节点标签会挤满并覆盖对方，所以只有选定的部分显示。 */
const ZOOMED_OUT = 0.3;

/**
 * 节点标签、框线、角、选择和处理在屏幕上每个缩放都保持相同的大小；只有节点显示的显示尺度。画布会像 `--canvas-zoom` 一样一次告诉它的 CSS 缩放，所以节点不会为它渲染。
 */
function CanvasZoomVariable() {
  const domNode = useStore((state) => state.domNode);
  const zoom = useStore((state) => state.transform[2]);
  useLayoutEffect(() => {
    domNode?.style.setProperty("--canvas-zoom", String(zoom));
    // 一个数据属性，因为 React 拥有类名，并在泛音开始时重写它们。
    domNode?.toggleAttribute("data-zoomed-out", zoom < ZOOMED_OUT);
  }, [domNode, zoom]);
  return null;
}
