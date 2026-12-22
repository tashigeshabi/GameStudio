import { useLayoutEffect, useRef, type ReactNode } from "react";
import { cachedScrollTop, keepScrollTop } from "./community-cache.js";
import { t } from "@/renderer/i18n.js";
import { ChevronLeft, TriangleAlert } from "@/renderer/icons.js";
import { PageFrame } from "@/renderer/layouts/page-frame.js";
import type { AppNavigationTarget } from "@/renderer/app/routes.js";
import { Button, Empty } from "@/renderer/ui/index.js";
import { WindowDragRegion } from "@/renderer/layouts/window-drag-region.js";
import "./community.css";

/**
 * 框中一个社区页面：一个滚动栏。
 * 列表下的页（游戏，创建者）从一行开始，抓着回路和他们的动作。
 * 它采用帧的页面布局，因此其宽度和边距与其他页面相匹配。
 * 每个 `scrollKey` 保持自己的滚动位置，因此返回列表返回原位，另一款游戏从顶部开始。
 */
export function CommunityPage({
  actions,
  onBack,
  backTo = "community",
  scrollKey,
  wide,
  children,
  onNavigate,
}: {
  actions?: ReactNode;
  onBack?: () => void;
  /** 页面返回，侧边栏显示为当前。 */
  backTo?: "community" | "home";
  scrollKey?: string;
  /** 宽度在大屏幕上，如Home and Projects做：用于游戏卡片，以及游戏游戏。 */
  wide?: boolean;
  children: ReactNode;
  onNavigate: (page: AppNavigationTarget) => void;
}) {
  const scroller = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const node = scroller.current;
    if (!node || !scrollKey) return;
    node.scrollTop = cachedScrollTop(scrollKey);
    const save = () => keepScrollTop(scrollKey, node.scrollTop);
    node.addEventListener("scroll", save, { passive: true });
    return () => node.removeEventListener("scroll", save);
  }, [scrollKey]);
  return (
    <PageFrame active={backTo} onNavigate={onNavigate}>
      <main ref={scroller} className="sidebar-page community-page">
        <WindowDragRegion />
        <div className={`sidebar-page-inner community-page-body${wide ? " page-wide" : ""}`}>
          {onBack ? (
            <header className="sidebar-page-header community-page-head">
              <Button
                variant="ghost"
                className="community-back"
                icon={<ChevronLeft size="sm" />}
                onClick={onBack}
              >
                {backTo === "home" ? t("sidebar.home") : t("community.title")}
              </Button>
              {actions}
            </header>
          ) : null}
          {children}
        </div>
      </main>
    </PageFrame>
  );
}

/** 空的和错误的状态，以网格为中心。 */
export function CommunityState({
  children,
  tone,
  art,
  icon,
  action,
}: {
  children: ReactNode;
  tone?: "error";
  /** 游戏图标，还没有。 */
  art?: ReactNode;
  /** 在中性平板上有一个平板图标，而非匹配。 */
  icon?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="community-state">
      <Empty
        fill
        tone={tone}
        art={art}
        icon={tone === "error" ? <TriangleAlert size="md" /> : icon}
        title={children}
        action={action}
      />
    </div>
  );
}
