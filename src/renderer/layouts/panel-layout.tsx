import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type DragEvent, type HTMLAttributes, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Box, ChevronDown, Maximize, Minimize, MoreHorizontal, Plus, X } from "@/renderer/icons.js";
import { PanelTools, toolScopeOf, type ToolScope } from "@/renderer/features/workspace/panel-tools.js";
import { Tooltip, ContextMenu, DropdownMenu, IconButton, type MenuEntry } from "@/renderer/ui/index.js";
import { t } from "@/renderer/i18n.js";
import "./panel-layout.css";

// 引擎风格的面板布局：围绕项目的四个区域（左，中，右，下），每个选项卡组。面板拖动在区域之间或空边，从标签中关闭，并从菜单中返回。版式是纯数据，因此预设和插件可以描述一个。

export type AreaId = "left" | "center" | "right" | "bottom";
const areaLabel = (area: AreaId): string => t(`panels.area.${area}`);
const SIDES = ["left", "right", "bottom"] as const;

export interface AreaState {
  panels: string[];
  active?: string;
  /** 左右宽，底高。在区域空闲时按住。 */
  size: number;
}
export type Layout = Record<AreaId, AreaState>;

export interface PanelDef {
  id: string;
  title: string;
  /** 上面写着，不是它的名字，是聊天。 */
  heading?: string;
  icon: ReactNode;
  content: ReactNode;
  /** 其不在布局时，何处开。 */
  home: AreaId;
  /** 工具面板会获得贴板和滚动；表面会填充其区域边缘到边缘。 */
  padded?: boolean;
  /** 标签上显示的计数。 */
  badge?: number;
  /** 添加它的插件。 */
  source?: string;
}

const MIN_SIZE = 200;
/** 一条拥挤的条纹边缘拖着的标签卷轴以及每次的距离。 */
const DRAG_EDGE = 32;
const DRAG_SCROLL = 12;
const SIDE_MIN = 160;
const CENTER_MIN = 320;
/** 区域卡之间的间隔，来自 panel-layout.css。 */
const GAP = 8;

function useWidth(element: RefObject<HTMLElement | null>): number | undefined {
  const [width, setWidth] = useState<number>();
  useLayoutEffect(() => {
    const target = element.current;
    if (!target) return;
    setWidth(target.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setWidth(target.clientWidth));
    observer.observe(target);
    return () => observer.disconnect();
  }, [element]);
  return width;
}

// 每个面板的工具栏都生活在其区域的标签条，所以一个面板有一行铬。一个面板将控制器放在 < PanelToolbar > 上。
const ToolbarSlot = createContext<HTMLElement | null>(null);

export function PanelToolbar({ children }: { children: ReactNode }) {
  const slot = useContext(ToolbarSlot);
  return slot ? createPortal(<PanelTools from={slot}>{children}</PanelTools>, slot) : null;
}

/**
 * 显示在布局外的视图。它会进入这两个节点，并且 < PanelMount > 把它们移动到显示它的面板中，因此将一个面板移动到另一个区域，或者关闭它，保持视图的状态。
 */
export interface PanelNodes {
  body: HTMLDivElement;
  toolbar: HTMLDivElement;
}

export function createPanelNodes(): PanelNodes {
  const body = document.createElement("div");
  body.className = "dock-view";
  const toolbar = document.createElement("div");
  toolbar.className = "dock-view-toolbar";
  return { body, toolbar };
}

type MovingParent = Element & { moveBefore?: (node: Node, child: Node | null) => void };

// 移动一个与 moveBefore 连接的节点保持其状态，运行中的游戏的iframe 包含，附加将重新加载其中。在它们的位置外显示的视图，如聊天的作曲者，也会随它移动。
export function place(parent: Element, node: Element): void {
  if (node.parentNode === parent) return;
  const { moveBefore } = parent as MovingParent;
  if (moveBefore && node.isConnected && parent.isConnected) {
    try {
      moveBefore.call(parent, node, null);
      return;
    } catch { /* 倒回到附件，如 moveBefore 缺少的地方。 */ }
  }
  parent.append(node);
}

// 一个封闭的面板的视图在这里等待，无法看见，但仍然在文档中，仍然渲染出来：一个留下显示的 Iframe：没有父重载。
let parking: HTMLDivElement | undefined;
function parkingLot(): HTMLDivElement {
  if (!parking?.isConnected) {
    parking = document.createElement("div");
    parking.className = "dock-parking";
    parking.setAttribute("aria-hidden", "true");
    parking.inert = true;
    document.body.append(parking);
  }
  return parking;
}

/** 保持布局外的视图，直到再次布置。 */
export function park(node: Element): void {
  place(parkingLot(), node);
}

/**
 * 将一个文档中的节点永远地取出，比如，将进入的项目关闭；一个停靠的节点从此永远不被移除。
 */
export function releasePanelNodes(nodes: PanelNodes): void {
  nodes.body.remove();
  nodes.toolbar.remove();
  if (parking && !parking.firstChild) {
    parking.remove();
    parking = undefined;
  }
}

/** 一个显示从布局外视图的面板内容。 */
export function PanelMount({ nodes }: { nodes: PanelNodes }) {
  const host = useRef<HTMLDivElement>(null);
  const toolbar = useContext(ToolbarSlot);
  useLayoutEffect(() => {
    if (host.current) place(host.current, nodes.body);
    return () => place(parkingLot(), nodes.body);
  }, [nodes]);
  useLayoutEffect(() => {
    if (!toolbar) return;
    place(toolbar, nodes.toolbar);
    return () => place(parkingLot(), nodes.toolbar);
  }, [toolbar, nodes]);
  return <div ref={host} className="dock-mount" />;
}

export function areaOf(layout: Layout, id: string): AreaId | undefined {
  return (Object.keys(layout) as AreaId[]).find((area) => layout[area].panels.includes(id));
}

/** 将 `id` 带出其区域；其旁边的标签会生效。 */
export function closePanel(layout: Layout, id: string): Layout {
  const from = areaOf(layout, id);
  if (!from) return layout;
  const { panels, active } = layout[from];
  const index = panels.indexOf(id);
  const rest = panels.filter((panel) => panel !== id);
  return { ...layout, [from]: { ...layout[from], panels: rest, active: active === id ? rest[Math.min(index, rest.length - 1)] : active } };
}

/** 将 `id` 移动到 `to`，在 `before` 之前或结尾，并使其成为活动标签。 */
export function movePanel(layout: Layout, id: string, to: AreaId, before?: string): Layout {
  if (before === id) return layout;
  const next = closePanel(layout, id);
  const panels = [...next[to].panels];
  const index = before ? panels.indexOf(before) : -1;
  panels.splice(index < 0 ? panels.length : index, 0, id);
  return { ...next, [to]: { ...next[to], panels, active: id } };
}

/** 将 `id` 向前移动，或在 `home` 中打开。 */
export function showPanel(layout: Layout, id: string, home: AreaId): Layout {
  const area = areaOf(layout, id);
  return area ? { ...layout, [area]: { ...layout[area], active: id } } : movePanel(layout, id, home);
}

/** 人物现在可以看到的面板：每个区域的活动标签。 */
export function visiblePanels(layout: Layout, known: ReadonlySet<string>): string[] {
  return Object.values(layout).flatMap((area) => {
    const active = area.active && known.has(area.active) ? area.active : area.panels.find((id) => known.has(id));
    return active ? [active] : [];
  });
}

export function PanelLayout({ chatOnly = false, onCollapse, floating = false, modelSettings, layout, panels, onChange, onActivate, onReset, overlay, empty, locked = false }: {
  chatOnly?: boolean;
  onCollapse?: () => void;
  floating?: boolean;
  modelSettings?: ReactNode;
  layout: Layout;
  /** 每个可以显示的面板；在布局中没有一个的ID会被跳过。 */
  panels: readonly PanelDef[];
  onChange: (layout: Layout) => void;
  /** 一组人向前或点击进入。 */
  onActivate?: (id: string) => void;
  /** 返回默认的布局，从标签右键菜单中选择。 */
  onReset?: () => void;
  /** 浮在中心区域上空，如命令栏。 */
  overlay?: ReactNode;
  /** 中心显示的没有面板。 */
  empty: ReactNode;
  /** 它的板块停留在原地：它们不能移动或关闭，只能调整尺寸。 */
  locked?: boolean;
}) {
  const root = useRef<HTMLDivElement>(null);
  const resizeDrag = useRef<{ area: (typeof SIDES)[number]; bounds: DOMRect; size: number }>(null);
  useEffect(() => () => {
    if (resizeDrag.current) document.documentElement.classList.remove("is-resizing-dock");
  }, []);
  const [tabsVisible, setTabsVisible] = useState(false);
  const [dragging, setDragging] = useState<string>();
  // 一个区域可能会填补整个布局一段时间；它没有保存。
  const [maximized, setMaximized] = useState<AreaId>();
  const [target, setTarget] = useState<{ area: AreaId; before?: string }>();
  const [slots, setSlots] = useState<Record<string, HTMLElement | null>>({});
  // 稳定的调试回调，所以一个渲染不会分解和重新接通每个插槽。
  const slotRefs = useRef(new Map<string, (element: HTMLElement | null) => void>());
  const slotRef = (id: string) => {
    let ref = slotRefs.current.get(id);
    if (!ref) {
      ref = (element) => setSlots((current) => current[id] === element ? current : { ...current, [id]: element });
      slotRefs.current.set(id, ref);
    }
    return ref;
  };
  const byId = new Map(panels.map((panel) => [panel.id, panel]));
  const known = new Set(byId.keys());
  const shown = (area: AreaId) => chatOnly && area === "left" ? ["chat"] : layout[area].panels.filter((id) => known.has(id) && (!chatOnly || id !== "chat"));
  const present = SIDES.filter((area) => shown(area).length);
  const exists = (area: AreaId) => area === "center" || present.includes(area as (typeof SIDES)[number]);
  const max = !chatOnly && maximized && exists(maximized) && present.length ? maximized : undefined;
  // 需要空间的：每个区域，或者只有最大一个区域。
  const has = (area: AreaId) => chatOnly ? area === "left" : max ? area === max : exists(area);

  // 中心旁边的侧面区域，区域堆叠和布局卷轴都太窄了。
  const width = useWidth(root);
  const sides = (has("left") ? 1 : 0) + (has("right") ? 1 : 0);
  // 宽度0表示尚未确定。
  const stacked = !chatOnly && !!width && width < CENTER_MIN + sides * (SIDE_MIN + GAP);
  const leftSize = Math.max(SIDE_MIN, layout.left.size), rightSize = Math.max(SIDE_MIN, layout.right.size);
  const sizeOf = (area: (typeof SIDES)[number]) => area === "left" ? leftSize : area === "right" ? rightSize : layout.bottom.size;
  const left = has("left") ? `minmax(${SIDE_MIN}px, var(--drag-left, ${leftSize}px))` : "", right = has("right") ? `minmax(${SIDE_MIN}px, var(--drag-right, ${rightSize}px))` : "";
  const row = (middle: string) => [has("left") ? "left" : "", middle, has("right") ? "right" : ""].filter(Boolean).join(" ");
  const order = (["left", "center", "right", "bottom"] as const).filter(has);
  // 最大区域是唯一的单元格；其他单元格则不保留柱或行。
  const style: CSSProperties = chatOnly ? {
    gridTemplateColumns: "minmax(0, 1fr)", gridTemplateRows: "minmax(0, 1fr)", gridTemplateAreas: '"left"',
  } : max ? {
    gridTemplateColumns: "minmax(0, 1fr)",
    gridTemplateRows: "minmax(0, 1fr)",
    gridTemplateAreas: `"${max}"`,
  } : stacked ? {
    gridTemplateColumns: "minmax(0, 1fr)",
    gridTemplateRows: order.map((area) => area === "center" ? "minmax(320px, 2fr)" : "minmax(240px, 1fr)").join(" "),
    gridTemplateAreas: order.map((area) => `"${area}"`).join(" "),
  } : {
    gridTemplateColumns: [left, `minmax(${CENTER_MIN}px, 1fr)`, right].filter(Boolean).join(" "),
    gridTemplateRows: has("bottom") ? `minmax(160px, 1fr) minmax(120px, var(--drag-bottom, ${layout.bottom.size}px))` : "minmax(0, 1fr)",
    gridTemplateAreas: has("bottom") ? `"${row("center")}" "${row("bottom")}"` : `"${row("center")}"`,
  };

  function drop(event: DragEvent, area: AreaId, before?: string) {
    event.preventDefault();
    event.stopPropagation();
    if (dragging) {
      onChange(movePanel(layout, dragging, area, before));
      onActivate?.(dragging);
    }
    setDragging(undefined);
    setTarget(undefined);
  }
  function over(event: DragEvent, area: AreaId, before?: string) {
    if (!dragging) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "move";
    if (target?.area !== area || target.before !== before) setTarget({ area, before });
  }
  const activate = (area: AreaId, id: string) => {
    onChange({ ...layout, [area]: { ...layout[area], active: id } });
    onActivate?.(id);
  };
  const close = (id: string) => {
    if (floating && onCollapse && areaOf(layout, id) === "center" && shown("center").length === 1 && id !== "chat") onCollapse();
    else onChange(closePanel(layout, id));
  };
  const toggleMax = (area: AreaId) => setMaximized(max ? undefined : area);
  // +菜单：布局不包含的面板，在此区域打开。
  const closed = panels.filter((panel) => !areaOf(layout, panel.id));
  const addMenu = (area: AreaId): MenuEntry[] => {
    const item = (panel: PanelDef): MenuEntry => ({
      label: panel.title, icon: panel.icon,
      onSelect: () => { onChange(movePanel(layout, panel.id, area)); onActivate?.(panel.id); },
    });
    const plugins = closed.filter((panel) => panel.source);
    return [...closed.filter((panel) => !panel.source).map(item), ...(plugins.length ? [{ heading: t("panels.fromPlugins") }, ...plugins.map(item)] : [])];
  };

  function resize(area: (typeof SIDES)[number], event: React.PointerEvent) {
    const drag = resizeDrag.current;
    if (!drag || drag.area !== area) return;
    const { bounds } = drag;
    const raw = area === "left" ? event.clientX - bounds.left : area === "right" ? bounds.right - event.clientX : bounds.bottom - event.clientY;
    const limit = (area === "bottom" ? bounds.height : bounds.width) * 0.6;
    drag.size = Math.round(Math.min(limit, Math.max(MIN_SIZE, raw)));
    root.current?.style.setProperty(`--drag-${area}`, `${drag.size}px`);
  }
  function finishResize() {
    const drag = resizeDrag.current;
    if (!drag) return;
    resizeDrag.current = null;
    root.current?.style.removeProperty(`--drag-${drag.area}`);
    document.documentElement.classList.remove("is-resizing-dock");
    if (layout[drag.area].size !== drag.size) onChange({ ...layout, [drag.area]: { ...layout[drag.area], size: drag.size } });
  }

  const rail = floating && !locked && has(chatOnly ? "left" : "center") && (!max || tabsVisible);
  const railIds = shown(chatOnly ? "left" : "center");
  const railActive = railIds.includes(layout.center.active ?? "") ? layout.center.active : railIds[0];

  return (
    <div ref={root} className={`dock${chatOnly ? " is-chat-only" : ""}${dragging ? " is-dragging" : ""}${stacked ? " is-stacked" : ""}`} style={style}
      onDragEnd={() => { setDragging(undefined); setTarget(undefined); }}>
      {rail && <WorkspaceRail panels={panels} layout={layout} active={chatOnly ? undefined : railActive}
        settings={modelSettings} tabsVisible={tabsVisible || railIds.includes("chat")}
        toggleTabs={railIds.includes("chat") ? undefined : () => setTabsVisible(!tabsVisible)}
        onSelect={(panel) => {
          if (!chatOnly && railActive === panel.id && onCollapse) { onCollapse(); return; }
          if (chatOnly) {
            const withChat = areaOf(layout, "chat") === "left" ? showPanel(layout, "chat", "left") : movePanel(layout, "chat", "left");
            const split = showPanel(withChat, panel.id, panel.home);
            onChange(areaOf(split,panel.id)==="left" ? movePanel(split,panel.id,"center") : split);
            onActivate?.(panel.id);
            return;
          }
          const destination = areaOf(layout, panel.id) ?? panel.home;
          if (max && destination !== max) setMaximized(undefined);
          onChange(showPanel(layout, panel.id, panel.home));
          onActivate?.(panel.id);
        }}
        onClose={onCollapse ?? close} onReset={onReset}
        onMaximize={!chatOnly && present.length ? () => toggleMax("center") : undefined} maximized={!!max}
      />}
      {(["left", "center", "right", "bottom"] as const).filter(exists).map((area) => {
        const ids = shown(area);
        const compact = rail && !chatOnly && area === "center" && !tabsVisible && !dragging && !ids.includes("chat");
        const active = ids.includes(layout[area].active ?? "") ? layout[area].active : ids[0];
        return (
          <section key={area} className={`dock-area dock-area-${area}${compact ? " has-floating-tools" : ""}${target?.area === area && !target.before ? " is-drop" : ""}${has(area) ? "" : " is-hidden"}`}
            style={{ gridArea: area }} aria-label={areaLabel(area)}
            onPointerDownCapture={(event) => {
              if (active && !(event.target as Element).closest(".dock-resizer")) onActivate?.(active);
            }}>
            <DockTabStrip single={ids.length === 1} resetKey={`${ids.join()}:${active}`}
              onDragOver={(event) => over(event, area)} onDrop={(event) => drop(event, area)}>
              {/* 拥挤时的标签滚动；旁边的工具栏没有，所以其菜单可以在下面打开。 */}
              <div className="dock-tab-list" role="tablist" aria-label={t("panels.areaPanels", { area: areaLabel(area) })}
                onKeyDown={(event) => {
                  // 箭头，家和尽头沿着标签移动打开他们降落的标签。
                  if (chatOnly) return;
                  const at = ids.indexOf(active ?? "");
                  const next = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: ids.length - 1 }[event.key];
                  if (next === undefined || !(event.target as Element).matches(".dock-tab-button")) return;
                  event.preventDefault();
                  const index = (next + ids.length) % ids.length;
                  activate(area, ids[index]!);
                  event.currentTarget.querySelectorAll<HTMLElement>(".dock-tab-button")[index]?.focus();
                }}
                onWheel={(event) => {
                  // 老鼠轮子卷着一条拥挤的条形路。
                  const list = event.currentTarget;
                  if (!event.deltaX && list.scrollWidth > list.clientWidth) list.scrollLeft += event.deltaY;
                }}
                onDragOverCapture={(event) => {
                  // 标签拖到边缘，是否拖过标签，滚动条子将其放置在标签中。Name。
                  const list = event.currentTarget, box = list.getBoundingClientRect();
                  if (event.clientX < box.left + DRAG_EDGE) list.scrollLeft -= DRAG_SCROLL;
                  else if (event.clientX > box.right - DRAG_EDGE) list.scrollLeft += DRAG_SCROLL;
                }}>
              {ids.map((id) => {
                const panel = byId.get(id)!;
                const moves = (["left", "center", "right", "bottom"] as const).filter((to) => to !== area)
                  .map((to) => ({ label: t("panels.moveTo", { area: areaLabel(to) }), onSelect: () => { onChange(movePanel(layout, id, to)); onActivate?.(id); } }));
                const others = ids.filter((other) => other !== id);
                const menu = [
                  moves,
                  [
                    ...(present.length ? [{ label: t(max ? "panels.restore" : "panels.maximize"), onSelect: () => toggleMax(area) }] : []),
                    ...(onReset ? [{ label: t("panels.reset"), onSelect: onReset }] : []),
                  ],
                  [
                    { label: t("common.close"), onSelect: () => close(id) },
                    ...(others.length ? [{ label: t("panels.closeOthers"), onSelect: () => onChange(others.reduce(closePanel, layout)) }] : []),
                  ],
                ].filter((group) => group.length).flatMap((group, index): MenuEntry[] => index ? ["separator", ...group] : group);
                const tab = (
                    <div key={id} className={`dock-tab${id === active ? " is-active" : ""}${dragging === id ? " is-dragged" : ""}${target?.area === area && target.before === id ? " is-drop-before" : ""}`}
                      draggable={!locked && !chatOnly} title={panel.source ? t("panels.fromPlugin", { title: panel.title, plugin: panel.source }) : panel.heading ?? panel.title}
                      // 中键点击关闭标签，如浏览器。
                      onMouseDown={(event) => { if (event.button === 1) event.preventDefault(); }}
                      onAuxClick={(event) => { if (event.button === 1 && !locked && !chatOnly) close(id); }}
                      onDragStart={(event) => {
                        event.dataTransfer.setData("text/plain", panel.title);
                        event.dataTransfer.effectAllowed = "move";
                        setMaximized(undefined);
                        setDragging(id);
                      }}
                      onDragOver={(event) => over(event, area, id)} onDrop={(event) => drop(event, area, id)}>
                      <button type="button" role="tab" aria-selected={id === active} tabIndex={id === active ? 0 : -1} className="dock-tab-button"
                        aria-label={panel.badge ? `${panel.title} (${panel.badge})` : panel.title} onClick={() => { if (!chatOnly) activate(area, id); }}
                        onDoubleClick={() => { if (!chatOnly && present.length) toggleMax(area); }}>
                        <span className="dock-tab-icon" aria-hidden="true">{panel.icon}</span>
                        <span className="dock-tab-label">{panel.heading ?? panel.title}</span>
                        {panel.badge ? <span className="dock-tab-badge">{panel.badge}</span> : null}
                      </button>
                      {locked || chatOnly ? null : <button type="button" className="dock-tab-close" aria-label={t("panels.close", { title: panel.title })} onClick={() => close(id)}>
                        <X size="xs" />
                      </button>}
                    </div>
                );
                return locked || chatOnly ? tab : (
                  <ContextMenu key={id} items={menu}>{tab}</ContextMenu>
                );
              })}
              </div>
              {ids.length > 1 ? (
                <DropdownMenu trigger={(props) => (
                  <IconButton {...props} size="sm" label={t("panels.all")} className="dock-all"><ChevronDown size="sm" /></IconButton>
                )} items={ids.map((id) => {
                  const panel = byId.get(id)!;
                  return { label: panel.title, icon: panel.icon, checked: id === active, onSelect: () => activate(area, id) };
                })} />
              ) : null}
              {!chatOnly && closed.length ? (
                <DropdownMenu trigger={(props) => (
                  <IconButton {...props} size="sm" label={t("panels.add")} className="dock-add"><Plus size="sm" /></IconButton>
                )} items={addMenu(area)} />
              ) : null}
              {ids.map((id) => <div key={id} ref={slotRef(id)} className="dock-toolbar" hidden={id !== active} />)}
              <DockToolsMenu />
              {!chatOnly && present.length ? (
                <IconButton size="sm" className="dock-maximize" label={t(max ? "panels.restore" : "panels.maximize")}
                  onClick={() => toggleMax(area)}>
                  {max ? <Minimize size="sm" /> : <Maximize size="sm" />}
                </IconButton>
              ) : null}
            </DockTabStrip>
            <div className={`dock-body${area === "center" && overlay ? " has-float" : ""}`}
              onDragOver={(event) => over(event, area)} onDrop={(event) => drop(event, area)}>
              {ids.map((id) => {
                const panel = byId.get(id)!;
                return (
                  <div key={id} role="tabpanel" aria-label={panel.title} hidden={id !== active}
                    className={`dock-panel${panel.padded ? " is-padded" : ""}`}>
                    <ToolbarSlot.Provider value={slots[id] ?? null}>{panel.content}</ToolbarSlot.Provider>
                  </div>
                );
              })}
              {ids.length ? null : empty}
              {area === "center" ? overlay : null}
            </div>
            {chatOnly || area === "center" || stacked || max ? null : (
              <div className={`dock-resizer dock-resizer-${area}`} role="separator" tabIndex={0}
                aria-orientation={area === "bottom" ? "horizontal" : "vertical"} aria-label={t("panels.resize", { area: areaLabel(area) })}
                aria-valuenow={sizeOf(area)}
                onPointerDown={(event) => {
                  if (!root.current || event.button !== 0) return;
                  resizeDrag.current = { area, bounds: root.current.getBoundingClientRect(), size: sizeOf(area) };
                  event.currentTarget.setPointerCapture(event.pointerId);
                  document.documentElement.classList.add("is-resizing-dock");
                }}
                onPointerMove={(event) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) resize(area, event); }}
                onPointerUp={finishResize} onPointerCancel={finishResize} onLostPointerCapture={finishResize}
                onKeyDown={(event) => {
                  const grow = area === "left" ? "ArrowRight" : area === "right" ? "ArrowLeft" : "ArrowUp";
                  const shrink = area === "left" ? "ArrowLeft" : area === "right" ? "ArrowRight" : "ArrowDown";
                  if (event.key !== grow && event.key !== shrink) return;
                  event.preventDefault();
                  const size = sizeOf(area) + (event.key === grow ? 16 : -16);
                  onChange({ ...layout, [area]: { ...layout[area], size: Math.max(MIN_SIZE, size) } });
                }} />
            )}
          </section>
        );
      })}
      {/* 当拖动标签时，每一个缺失的侧面都显示它会打开的地方。 */}
      {dragging ? SIDES.filter((area) => !has(area)).map((area) => (
        <div key={area} className={`dock-zone dock-zone-${area}${target?.area === area ? " is-drop" : ""}`}
          onDragOver={(event) => over(event, area)} onDrop={(event) => drop(event, area)}>
          {t("panels.moveTo", { area: areaLabel(area) })}
        </div>
      )) : null}
    </div>
  );
}

/**
 * 区块的标签条。
 * 它的标签保存着它们的标签，并取去了60%的条状物，滚动过它（参见 panel-layout.css），所以打开一个没有移动。
 * 活动面板的工具栏首先缩短标题；当它仍然不合适时，它的工具会折叠成菜单之一（参见 panel-tools.tsx），一旦它的工具栏有它缺少的房间，就回来。
 * 单页读取为区域的标题，而不包含选定的填充。
 */
function DockTabStrip({ single, resetKey, children, ...props }: { single: boolean; resetKey: string; children: ReactNode } & HTMLAttributes<HTMLDivElement>) {
  const strip = useRef<HTMLDivElement>(null);
  // 标签是否滚动，以及是否通过哪个边，作为 QQ 和淡化的类。
  const [scroll, setScroll] = useState("");
  // 活动面板的工具，和它们的版本，所以折叠一个检查。
  const [tools, setTools] = useState<ToolScope>();
  const [toolsVersion, setToolsVersion] = useState(0);
  useLayoutEffect(() => {
    const list = strip.current?.querySelector<HTMLElement>(".dock-tab-list");
    if (!list) return;
    const measure = () => {
      const { scrollLeft, scrollWidth, clientWidth } = list;
      setScroll(`${scrollWidth > clientWidth + 1 ? " is-crowded" : ""}${scrollLeft > 1 ? " is-scrolled-start" : ""}${scrollLeft + clientWidth < scrollWidth - 1 ? " is-scrolled-end" : ""}`);
    };
    measure();
    list.addEventListener("scroll", measure, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    observer?.observe(list);
    for (const tab of list.querySelectorAll(".dock-tab")) observer?.observe(tab);
    return () => {
      list.removeEventListener("scroll", measure);
      observer?.disconnect();
    };
  }, [resetKey]);
  // 打开的标签卷轴在拥挤的条形带中被观看，没有移动任何周围的东西。
  useLayoutEffect(() => {
    const list = strip.current?.querySelector(".dock-tab-list");
    const tab = list?.querySelector(".dock-tab.is-active");
    if (!list || !tab) return;
    const box = list.getBoundingClientRect(), at = tab.getBoundingClientRect();
    if (at.left < box.left) list.scrollLeft -= box.left - at.left;
    else if (at.right > box.right) list.scrollLeft += at.right - box.right;
  }, [resetKey]);
  useLayoutEffect(() => {
    const element = strip.current;
    const list = element?.querySelector(".dock-tab-list");
    if (!element || !list) return;
    const toolbar = element.querySelector<HTMLElement>(".dock-toolbar:not([hidden])");
    // 从布局外的视图会在槽出现后带来其工具栏节点。
    let scope: ToolScope | undefined;
    let unsubscribe: (() => void) | undefined;
    const follow = () => {
      const next = toolbar ? toolScopeOf(toolbar.querySelector(":scope > .dock-view-toolbar") ?? toolbar) : undefined;
      if (next === scope) return;
      unsubscribe?.();
      scope = next;
      unsubscribe = next?.subscribe(() => setToolsVersion(next.version));
      setTools(next);
    };
    // 一次折叠或展开：下一次检查等待工具显示。
    let waiting = false;
    const check = () => {
      follow();
      if (waiting) return;
      const over = Math.max(overflow(element), toolbar ? overflow(toolbar) : 0);
      if (over > 1) {
        if (scope?.canFold() && toolbar) {
          waiting = true;
          scope.fold(toolbar.clientWidth + over);
        }
        return;
      }
      if (scope?.folded && toolbar && toolbar.clientWidth >= scope.nextNeed()) {
        waiting = true;
        scope.unfold();
      }
    };
    check();
    const arrivals = new MutationObserver(check);
    if (toolbar) arrivals.observe(toolbar, { childList: true });
    // 折叠会改变所观测到的大小，因此它等待下一个帧，而不是在观察者报告时改变。
    let frame = 0;
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(check);
    };
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(later);
    observer?.observe(element);
    observer?.observe(list);
    if (toolbar) observer?.observe(toolbar);
    return () => {
      cancelAnimationFrame(frame);
      arrivals.disconnect();
      observer?.disconnect();
      unsubscribe?.();
    };
  }, [resetKey, toolsVersion]);
  return <div ref={strip} className={`dock-tabs${scroll}${single ? " is-single" : ""}`} {...props}>
    <StripTools.Provider value={{ scope: tools, version: toolsVersion }}>{children}</StripTools.Provider>
  </div>;
}

/**
 * `box` 的内容经过它有多远。内容与它的起始部分的结尾溢出一致， scrollWidth 不计算。
 */
function overflow(box: HTMLElement): number {
  const start = box.getBoundingClientRect().left + (parseFloat(getComputedStyle(box).paddingLeft) || 0);
  let first = start;
  for (const child of visibleChildren(box)) first = Math.min(first, child.getBoundingClientRect().left);
  return Math.max(box.scrollWidth - box.clientWidth, 0) + (start - first);
}

function visibleChildren(box: Element): Element[] {
  return [...box.children].flatMap((child) => getComputedStyle(child).display === "contents" ? visibleChildren(child)
    : child.getClientRects().length ? [child] : []);
}

const StripTools = createContext<{ scope?: ToolScope; version: number }>({ version: 0 });
const noSubscription = () => () => {};

/** 条是用来装叠的工具的当他们的面板没有自己的菜单可以带走它们时。 */
function DockToolsMenu() {
  const { scope } = useContext(StripTools);
  useSyncExternalStore(
    scope?.subscribeMenus ?? noSubscription,
    () => scope?.menuVersion ?? 0,
    () => 0,
  );
  const items = scope && !scope.menus ? scope.menu() : [];
  if (!items.length) return null;
  return <DropdownMenu placement="bottom-end" items={items} trigger={(props) => (
    <IconButton {...props} size="sm" label={t("panels.moreTools")} className="dock-tools-more"><MoreHorizontal size="sm" /></IconButton>
  )} />;
}

const railGroups = [["game","canvas","design"],["code","assets","browser"]];
function WorkspaceRail({panels,layout,active,settings,tabsVisible,toggleTabs,onSelect,onClose,onReset,onMaximize,maximized}:{
  panels:readonly PanelDef[];layout:Layout;active?:string;settings:ReactNode;tabsVisible:boolean;
  toggleTabs? :()=>void;onSelect:(panel:PanelDef)=>void;onClose:(id:string)=>void;
  onReset?:()=>void;onMaximize?:()=>void;maximized:boolean;
}) {
  const groups=railGroups.map(ids=>ids.flatMap(id=>panels.filter(p=>p.id===id))).filter(group=>group.length);
  const extra=panels.filter(p=>!groups.some(group=>group.includes(p)) && (p.id!=="chat"||!!active&&!areaOf(layout,p.id)));
  const current=panels.find(p=>p.id===active);
  const commands:MenuEntry[]=[];
  if(toggleTabs) commands.push({label:t(tabsVisible?"panels.hideTabs":"panels.showTabs"),onSelect:toggleTabs});
  if(onMaximize)commands.push({label:t(maximized?"panels.restore":"panels.maximize"),onSelect:onMaximize});
  if(current)commands.push({label:t("panels.close",{title:current.title}),onSelect:()=>onClose(current.id)});
  if(onReset)commands.push({label:t("panels.reset"),onSelect:onReset});
  if(extra.length)commands.push("separator",...extra.map(p=>({label:p.title,icon:p.icon,onSelect:()=>onSelect(p)})));
  return <nav className="workspace-rail" aria-label={t("panels.workspaceTools")}>
    {groups.map(group=><div key={group[0]!.id} className="workspace-rail-group">
      {group.map(panel=><Tooltip key={panel.id} placement="left" content={panel.title}>
        <button type="button" aria-label={panel.title} aria-pressed={active===panel.id}
          onClick={()=>onSelect(panel)}>{panel.icon??<Box size="md"/>}</button>
      </Tooltip>)}
    </div>)}
    <div className="workspace-rail-group">
      {settings}
      <DropdownMenu placement="left" items={commands} trigger={props=><IconButton {...props} label={t("panels.moreTools")}><MoreHorizontal size="md"/></IconButton>}/>
    </div>
  </nav>
}
