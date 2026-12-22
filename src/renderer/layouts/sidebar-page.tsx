import type { ReactNode } from "react";
import { PageFrame } from "./page-frame.js";
import type { AppNavigationTarget, SidebarPage } from "@/renderer/app/routes.js";
import { WindowDragRegion } from "./window-drag-region.js";

/** 框中的一页，滚动为标题下的一个列。 */
export function SidebarPageLayout({ active, children, onNavigate }: {
  active: SidebarPage;
  children: ReactNode;
  onNavigate: (page: AppNavigationTarget) => void;
}) {
  return (
    <PageFrame active={active} onNavigate={onNavigate}>
      <main className="sidebar-page">
        <WindowDragRegion />
        <div className="sidebar-page-inner">{children}</div>
      </main>
    </PageFrame>
  );
}

/**
 * 一页的一行控件：页在左侧显示的（tabs，filters，search），在右侧显示的，页的侧边栏已经给页命名，所以其标题只用于屏幕阅读器。
 */
export function SidebarPageHeader({ actions, lead, title }: {
  actions?: ReactNode;
  lead?: ReactNode;
  title: string;
}) {
  return (
    <header className="sidebar-page-header">
      <h1 className="visually-hidden">{title}</h1>
      {lead}
      {actions}
    </header>
  );
}
