import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { ProjectState } from "@/shared/contracts/contracts.js";
import { editableTarget, isMac } from "@/renderer/app/command-menu.js";
import { ChevronDown, PanelToggle } from "@/renderer/icons.js";
import { place } from "@/renderer/layouts/panel-layout.js";
import { DropdownMenu, IconButton, type MenuEntry } from "@/renderer/ui/index.js";
import { t } from "@/renderer/i18n.js";
import "./project-frame.css";

const RAIL_HIDDEN_KEY = "ohmygame-project-rail-hidden";

/** 在 < ProjectTop > 上标出项目名称及其行动的地方。 */
const TopSlots = createContext<{ name: HTMLElement; actions: HTMLElement } | null>(null);

function titleNode(className: string): HTMLDivElement {
  const node = document.createElement("div");
  node.className = className;
  return node;
}

/**
 * 项目工作区：项目栏杆，标题栏杆带有项目名称和行动，下方的车体，板板坐在那里作为牌。铁路是倒塌的侧栏杆，因此取侧栏倒塌的样式；标题栏杆的切换，或QQB / Ctrl+B，隐藏它。
 */
export function ProjectFrame({ rail, top, children }: { rail: ReactNode; top: ReactNode; children: ReactNode }) {
  const [railHidden, setRailHidden] = useState(() => localStorage.getItem(RAIL_HIDDEN_KEY) === "true");
  const startHolder = useRef<HTMLDivElement>(null);
  const endHolder = useRef<HTMLDivElement>(null);
  const [nodes] = useState(() => {
    const start = titleNode("project-title-start");
    const toggle = titleNode("project-title-toggle");
    const name = titleNode("project-title-name");
    start.append(toggle, name);
    return { start, toggle, name, end: titleNode("project-title-end") };
  });
  const slots = useMemo(() => ({ name: nodes.name, actions: nodes.end }), [nodes]);
  useLayoutEffect(() => {
    if (startHolder.current) place(startHolder.current, nodes.start);
    if (endHolder.current) place(endHolder.current, nodes.end);
  }, [nodes]);

  const toggleRail = () => setRailHidden((hidden) => {
    localStorage.setItem(RAIL_HIDDEN_KEY, String(!hidden));
    return !hidden;
  });
  useEffect(() => {
    const mac = isMac();
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey || event.key.toLowerCase() !== "b") return;
      if (!(mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) || editableTarget(event.target)) return;
      event.preventDefault();
      toggleRail();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const toggleLabel = railHidden ? t("sidebar.showRail") : t("sidebar.hideRail");
  return (
    <div className={`project-frame is-sidebar-collapsed${railHidden ? " is-rail-hidden" : ""}`}>
      {rail}
      <header className="project-top">
        <div ref={startHolder} className="project-top-start" />
        <div ref={endHolder} className="project-top-end" />
      </header>
      <div className="project-body">
        <TopSlots.Provider value={slots}>
          {top}
          {children}
        </TopSlots.Provider>
      </div>
      {createPortal(<IconButton size="sm" label={toggleLabel} aria-expanded={!railHidden} onClick={toggleRail}>
        <PanelToggle size="md" />
      </IconButton>, nodes.toggle)}
    </div>
  );
}

/**
 * 项目名称作为菜单（铁路只显示其封面），只有当需要注意时才显示状态，以及项目的动作。在框架里，标题栏开始和结束；在其它任何地方，都能够实现。
 */
export function ProjectTop({ name, icon, menu, status, children }: { name: string; icon?: ReactNode; menu: readonly MenuEntry[]; status?: ReactNode; children?: ReactNode }) {
  const slots = useContext(TopSlots);
  const title = <>
    <DropdownMenu placement="bottom-start" items={menu} trigger={(props) => (
      <button type="button" {...props} className="project-name" title={name}>
        {icon}<span>{name}</span><ChevronDown size="xs" />
      </button>
    )} />
    {status ? <span className="project-status" role="status">{status}</span> : null}
  </>;
  if (!slots) return <>{title}<span className="project-top-spacer" />{children}</>;
  return <>{createPortal(title, slots.name)}{createPortal(children ?? null, slots.actions)}</>;
}

/**
 * 顶端栏的 Publishing 按钮。应用发布游戏，游戏作为网页（`builtIn`）；插件添加自己的方式（`plugins`）。没有任何可以发布的素材画布，并且 Godot 和插件项目还没有可以发布。它在智能体工作时等待。
 */
export function publishAction(project: Pick<ProjectState, "type" | "pluginType">, { publishing, agentBusy, plugins = 0 }: { publishing: boolean; agentBusy: boolean; plugins?: number }): { disabled: boolean; label: string; builtIn: boolean } | undefined {
  const builtIn = project.type !== "asset-canvas" && project.type !== "godot-game" && project.pluginType?.preview !== "native";
  if (project.type === "asset-canvas" && !plugins) return undefined;
  return {
    disabled: (!builtIn && !plugins) || publishing || agentBusy,
    label: project.type === "godot-game" && !plugins ? t("workspace.godotPublishing") : publishing ? t("workspace.publishing") : t("workspace.publish"),
    builtIn,
  };
}
