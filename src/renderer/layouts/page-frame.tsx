import { AppToolbar } from "./toolbar/app-toolbar.js";
import type { ReactNode } from "react";
import {
  AppSidebar,
  useSidebarLayout,
  type SidebarActive,
} from "./app-sidebar.js";
import type { AppNavigationTarget } from "@/renderer/app/routes.js";

/**
 * 项目以外的每个页面：侧边栏，然后是一张页。页面会带自己的滚动区域； `aside` 添加一个固定的侧列（设置区段）。没有 `onNavigate`，则没有侧边栏，工作表会像设置一样占用窗口。
 */
export function PageFrame({
  active,
  aside,
  inert,
  children,
  onNavigate,
}: {
  active?: SidebarActive;
  aside?: ReactNode;
  inert?: boolean;
  children: ReactNode;
  onNavigate?: (page: AppNavigationTarget) => void;
}) {
  const sidebar = useSidebarLayout();
  return (
    <div
      className={onNavigate ? `page-frame${sidebar.className}` : "page-frame is-bare"}
      style={onNavigate ? sidebar.style : undefined}
      inert={inert}
    >
      {onNavigate && <AppToolbar sidebar={sidebar} onHome={() => onNavigate("home")} />}
      {onNavigate && !sidebar.hidden ? <AppSidebar active={active} onNavigate={onNavigate} /> : null}
      <div className={`page-sheet${aside ? " page-sheet-with-aside" : ""}`}>
        {aside ? <aside className="page-aside">{aside}</aside> : null}
        {children}
      </div>
    </div>
  );
}
