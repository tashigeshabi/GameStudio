import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import {
  BaseEdge,
  EdgeLabelRenderer,
  Handle,
  Position,
  getBezierPath,
  useNodeId,
  useStore,
  type EdgeProps,
  type ReactFlowState,
} from "@xyflow/react";
import { Maximize, MousePointer2, Plus, Scissors } from "@/renderer/icons.js";
import { t } from "@/renderer/i18n.js";
import { Button, Dialog, IconButton } from "@/renderer/ui/index.js";

export const CANVAS_CONNECTION_DRAG_THRESHOLD = 4;
export type CanvasPortType = "source" | "target";
export const CanvasInteractions = createContext<
  | {
      openPort(
        nodeId: string,
        type: CanvasPortType,
        position: { x: number; y: number },
        /** 端口自有的ID，用于每个输入一个端口的节点。 */
        handle?: string,
      ): void;
      pickReferences(nodeId: string): void;
      canPickReferences(nodeId: string): boolean;
      portsDisabled: boolean;
      hidden?: boolean;
      disconnect(edgeId: string): void;
      canDisconnect(targetId: string): boolean;
    }
  | undefined
>(undefined);

const selectZoom = (state: ReactFlowState) => state.transform[2];

/** 处理将锚边绑定到节点；图标和指针区域延伸到外部。 */
export function CanvasPort({
  type,
  id,
  className = "",
}: {
  type: CanvasPortType;
  id?: string;
  className?: string;
}) {
  const nodeId = useNodeId();
  const actions = useContext(CanvasInteractions);
  // 订阅仅放大，所以 Panning 不重新将每个端口都重排。
  const zoom = useStore(selectZoom);
  const pointer = useRef<
    { x: number; y: number; dragged: boolean } | undefined
  >(undefined);
  const disabled = actions?.portsDisabled ?? false;
  const open = (position: { x: number; y: number }) => {
    if (nodeId && !disabled) actions?.openPort(nodeId, type, position, id);
  };
  const label = t(
    type === "target"
      ? "canvasInteraction.addContext"
      : "canvasInteraction.continueFromNode",
  );
  return (
    <Handle
      id={id}
      type={type}
      position={type === "target" ? Position.Left : Position.Right}
      className={`canvas-port ${className}`}
      style={
        {
          "--canvas-port-size": `${Math.min(72, Math.max(28, 44 / zoom))}px`,
        } as CSSProperties
      }
      isConnectable={!disabled}
      isConnectableStart={!disabled}
      isConnectableEnd={!disabled}
      role="button"
      tabIndex={disabled ? -1 : 0}
      title={label}
      aria-label={label}
      aria-disabled={disabled}
      onPointerDown={(event) => {
        pointer.current = {
          x: event.clientX,
          y: event.clientY,
          dragged: false,
        };
      }}
      onPointerMove={(event) => {
        if (
          pointer.current &&
          event.buttons &&
          Math.hypot(
            event.clientX - pointer.current.x,
            event.clientY - pointer.current.y,
          ) > CANVAS_CONNECTION_DRAG_THRESHOLD
        )
          pointer.current.dragged = true;
      }}
      onClick={(event) => {
        event.stopPropagation();
        // 已取消的拖动可能恢复开始，所以保留移动和释放距离。
        if (
          pointer.current &&
          (pointer.current.dragged ||
            Math.hypot(
              event.clientX - pointer.current.x,
              event.clientY - pointer.current.y,
            ) > CANVAS_CONNECTION_DRAG_THRESHOLD)
        )
          return;
        open({ x: event.clientX, y: event.clientY });
      }}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        event.stopPropagation();
        const rect = event.currentTarget.getBoundingClientRect();
        open({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 });
      }}
    >
      <span className="canvas-port-icon">
        <Plus size="sm" />
      </span>
    </Handle>
  );
}

function CanvasReferenceEdge(props: EdgeProps) {
  const actions = useContext(CanvasInteractions);
  const [hover, setHover] = useState<"idle" | "waiting" | "ready">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const enter = () => {
    clearTimeout(timer.current);
    if (hover === "ready") return;
    setHover("waiting");
    timer.current = setTimeout(() => setHover("ready"), 300);
  };
  const exit = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setHover("idle"), 250);
  };
  const hovered = hover !== "idle";
  const [path, x, y] = getBezierPath(props);
  const active = hovered || props.selected;
  return (
    <>
      <g onMouseEnter={enter} onMouseLeave={exit}>
        <BaseEdge
          id={props.id}
          path={path}
          markerEnd={props.markerEnd}
          interactionWidth={24}
          style={{
            ...props.style,
            ...(active ? { stroke: "var(--color-ink)", strokeWidth: 2 } : {}),
          }}
        />
      </g>
      {(hover === "ready" || props.selected) &&
      actions?.canDisconnect(props.target) ? (
        <EdgeLabelRenderer>
          <button
            type="button"
            className="canvas-edge-disconnect nodrag nopan"
            style={{
              transform: `translate(-50%, -50%) translate(${x}px, ${y}px)`,
            }}
            title={t("canvasInteraction.disconnect")}
            aria-label={t("canvasInteraction.disconnect")}
            onMouseEnter={enter}
            onMouseLeave={exit}
            onFocus={enter}
            onClick={(event) => {
              event.stopPropagation();
              actions.disconnect(props.id);
            }}
          >
            <Scissors size="md" />
          </button>
        </EdgeLabelRenderer>
      ) : null}
    </>
  );
}
export const CANVAS_REFERENCE_EDGE_TYPES = { reference: CanvasReferenceEdge };

/** 对话框中打开的 Pickers 被传送出去，通过它的焦点陷阱，所以 Tab 将它包在其中。 */
function keepTabInPicker(
  event: ReactKeyboardEvent,
  dialogContent: Element | null,
) {
  let picker = event.target as Element | null;
  while (picker?.parentElement && picker.parentElement !== document.body)
    picker = picker.parentElement;
  if (!picker || picker.contains(dialogContent)) return;
  const controls = [
    ...picker.querySelectorAll<HTMLElement>(
      "button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])",
    ),
  ].filter((control) => !control.hasAttribute("disabled"));
  const at = controls.indexOf(document.activeElement as HTMLElement);
  if (event.shiftKey ? at > 0 : at !== controls.length - 1) return;
  event.preventDefault();
  (event.shiftKey ? controls.at(-1) : controls[0])?.focus();
}

/** 保留任一视图中的所有引用，模型设置和生成控制。 */
export function CanvasComposer({
  children,
  className,
  expandable = true,
}: {
  children: ReactNode;
  className: string;
  expandable?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const actions = useContext(CanvasInteractions);
  const nodeId = useNodeId();
  const editor = useRef<HTMLDivElement>(null);
  const expandButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(true);
  const close = () => setExpanded(false);
  useEffect(() => {
    if (actions?.hidden) close();
  }, [actions?.hidden]);
  useEffect(() => {
    if (!expanded) return;
    // 对话框将焦点放在其第一个控制上；提示是打开的。
    editor.current?.querySelector<HTMLTextAreaElement>("textarea")?.focus();
    return () => {
      if (restoreFocus.current) expandButton.current?.focus();
    };
  }, [expanded]);
  // 对话框是门户，但其键仍然通过 React 到达节点和画布。Tab 保留在对话框的焦点陷阱中。
  const keyboard = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Tab") {
      keepTabInPicker(event, editor.current);
      return;
    }
    event.stopPropagation();
    if (
      event.key === "Escape" &&
      !event.defaultPrevented &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      close();
    }
  };
  const pickLabel = t("canvasInteraction.canvasReference");
  const pick =
    nodeId && actions?.canPickReferences(nodeId)
      ? () => {
          restoreFocus.current = false;
          close();
          actions.pickReferences(nodeId);
        }
      : undefined;
  return (
    <div
      className="canvas-composer-anchor"
      onKeyDown={expanded ? keyboard : undefined}
    >
      {expanded ? (
        <Dialog
          open
          size="lg"
          title={t("canvasInteraction.promptEditor")}
          onClose={close}
        >
          <div
            ref={editor}
            className={`${className} canvas-composer is-expanded nokey`}
          >
            {pick ? (
              <div className="canvas-composer-toolbar">
                <Button size="sm" variant="ghost" onClick={pick}>
                  <MousePointer2 size="sm" />
                  {pickLabel}
                </Button>
              </div>
            ) : null}
            {children}
          </div>
        </Dialog>
      ) : (
        <div className={`${className} canvas-composer`}>
          {pick || expandable ? <div className="canvas-composer-toolbar">
            {pick ? (
              <IconButton size="sm" label={pickLabel} onClick={pick}>
                <MousePointer2 size="sm" />
              </IconButton>
            ) : null}
            {expandable ? <IconButton
              ref={expandButton}
              size="sm"
              label={t("canvasInteraction.expandPrompt")}
              onClick={() => {
                restoreFocus.current = true;
                setExpanded(true);
              }}
            >
              <Maximize size="sm" />
            </IconButton> : null}
          </div> : null}
          {children}
        </div>
      )}
    </div>
  );
}
