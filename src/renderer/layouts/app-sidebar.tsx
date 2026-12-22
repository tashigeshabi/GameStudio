import { features } from "@/shared/config/index.js";
import { appName } from "@/shared/config/index.js";
import { cloneElement, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ButtonHTMLAttributes, type CSSProperties, type DragEvent, type KeyboardEvent, type ReactElement, type ReactNode } from "react";
import { useHeldOrder } from "@/renderer/utils/held-order.js";
import {
  ArrowDownToLine,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CirclePlus,
  DangerCircle,
  FolderWithFiles,
  FolderWithFilesBold,
  Gamepad2,
  House,
  HouseBold,
  InfoCircle,
  LogIn,
  MessageCircle,
  PanelToggle,
  Plug,
  PlugBold,
  RefreshCw,
  Search,
  Settings,
  Skill,
  SkillBold,
  SlidersHorizontal,
  Spinner,
  UserRound,
  UsersGroupRounded,
  UsersGroupRoundedBold,
  type IconComponent,
} from "@/renderer/icons.js";
import { listConversations, listProjects, waitForRuntime } from "@/renderer/api/api.js";
import { useAuth } from "@/renderer/features/auth/auth.js";
import { BrandLogo } from "@/renderer/components/brand-logo.js";
import { ProjectPlaceholder } from "@/renderer/features/project/project-placeholder.js";
import { openNewGame } from "@/renderer/features/project/new-game.js";
import { communityProfileHash, conversationHash, projectHash, settingsHash, type AppNavigationTarget, type SidebarPage } from "@/renderer/app/routes.js";
import { useReadyRuntimeGeneration } from "@/renderer/features/desktop/runtime-connection.js";
import { DropdownMenu, IconButton, Popover, Tooltip, useContextMenu, useToast, type MenuEntry } from "@/renderer/ui/index.js";
import { projectTime, useProjectActions, useProjectMenu, type ProjectCardActions } from "@/renderer/features/project/project-card.js";
import { installingText, useDesktopUpdate } from "@/renderer/hooks/use-desktop-update.js";
import { useProjectActivity } from "@/renderer/hooks/use-project-activity.js";
import { useProjectImagePreview } from "@/renderer/hooks/use-project-image-preview.js";
import { UserAvatar } from "@/renderer/features/auth/user-avatar.js";
import { attentionLabel, ProjectAttentionMark, useProjectAttention } from "@/renderer/features/project/project-attention.js";
import { moveSidebarProject, PROJECT_COUNTS, PROJECTS_CHANGED_EVENT, publishSidebarProjects, setVisibleProjects, shownProjects, useSidebarProjectList, type VisibleProjects } from "./sidebar-projects.js";
import type { ConversationSummary, ProjectState } from "@/shared/contracts/contracts.js";
import { t } from "@/renderer/i18n.js";
import { SKILLS_ENTRY_VISIBLE } from "@/renderer/pages/skills/skills-entry.js";
import { openCommandMenu, shortcut } from "@/renderer/app/command-menu.js";
import "./app-sidebar.css";

export type SidebarActive = SidebarPage | "settings";

const MIN_WIDTH = 200;
const MAX_WIDTH = 360;
const DEFAULT_WIDTH = 232;
const WIDTH_KEY = "ohmygame-sidebar-width";
const COLLAPSED_KEY = "ohmygame-sidebar-collapsed";
const RECENT_OPEN_KEY = "ohmygame-sidebar-recent-open";

// 每个页面都会让自己的帧，因此侧边栏的宽度，崩溃状态和折叠的项目列表在这里存在，并生存在页面之间移动。
interface SidebarPreferences {
  collapsed: boolean;
  width: number;
  quickAccessOpen: boolean;
}

// 在第一次使用时读取：节点测试在没有浏览器的情况下导入此模块。
let preferences: SidebarPreferences | undefined;
const preferenceListeners = new Set<() => void>();

function subscribePreferences(listener: () => void): () => void {
  preferenceListeners.add(listener);
  return () => preferenceListeners.delete(listener);
}

function readPreferences(): SidebarPreferences {
  preferences ??= {
    collapsed: localStorage.getItem(COLLAPSED_KEY) === "true",
    width: clampWidth(Number(localStorage.getItem(WIDTH_KEY)) || DEFAULT_WIDTH),
    quickAccessOpen: localStorage.getItem(RECENT_OPEN_KEY) !== "false",
  };
  return preferences;
}

function setPreferences(change: Partial<SidebarPreferences>, persist = true): void {
  preferences = { ...readPreferences(), ...change };
  if (persist) {
    localStorage.setItem(COLLAPSED_KEY, String(preferences.collapsed));
    localStorage.setItem(WIDTH_KEY, String(preferences.width));
    localStorage.setItem(RECENT_OPEN_KEY, String(preferences.quickAccessOpen));
  }
  for (const listener of preferenceListeners) listener();
}

// 一个狭窄的窗口（浏览器，电话）总是得到崩溃的柱子。
const NARROW = "(max-width: 720px)";

function subscribeNarrow(listener: () => void): () => void {
  const query = window.matchMedia(NARROW);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}

function useSidebarPreferences(): SidebarPreferences & { narrow: boolean } {
  const current = useSyncExternalStore(subscribePreferences, readPreferences, readPreferences);
  const narrow = useSyncExternalStore(subscribeNarrow, () => window.matchMedia(NARROW).matches, () => false);
  return { ...current, collapsed: current.collapsed || narrow, narrow };
}

function clampWidth(width: number): number {
  return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(width)));
}

/** 框架的类和侧边栏宽；坍塌的列宽在 CSS。 */
export function useSidebarLayout(): { className: string; style?: CSSProperties } {
  const { collapsed, width } = useSidebarPreferences();
  return collapsed
    ? { className: " is-sidebar-collapsed" }
    : { className: "", style: { "--sidebar-width": `${width}px` } as CSSProperties };
}

// 加载项目列表的页面将它交接，因此此处显示重命名或删除，而无需其他请求；在其它的页边栏则要求它。
const PAGES_WITH_PROJECT_LIST = new Set<SidebarActive>(["home", "projects"]);

function useSidebarProjects(active?: SidebarActive) {
  const generation = useReadyRuntimeGeneration();
  const pageLoadsList = !!active && PAGES_WITH_PROJECT_LIST.has(active);
  useEffect(() => {
    if (pageLoadsList) return;
    let disposed = false;
    void waitForRuntime().then(listProjects).then((projects) => {
      if (!disposed) publishSidebarProjects(projects);
    }).catch(() => undefined);
    return () => {
      disposed = true;
    };
  }, [generation, pageLoadsList]);
  return useSidebarProjectList();
}

/**
 * 拖动列表中的项目，或用 Alt 和上下箭头移动。插入线条坐落在列表中，因此随其滚动。
 */
function useProjectReorder(shown: readonly ProjectState[]) {
  const [drag, setDrag] = useState<{ id: string; before?: string | null; line?: number }>();
  const refocus = useRef<HTMLButtonElement>(undefined);
  const ids = shown.map((project) => project.id);
  // 移动一行可以降低其焦点，键盘仍然在它上。
  useLayoutEffect(() => {
    refocus.current?.focus();
    refocus.current = undefined;
  });
  const over = (event: DragEvent<HTMLDivElement>) => {
    if (!drag) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    const others = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-project-id]")]
      .filter((row) => row.dataset.projectId !== drag.id)
      .map((row) => ({ id: row.dataset.projectId!, rect: row.getBoundingClientRect() }));
    const at = others.findIndex(({ rect }) => event.clientY < rect.top + rect.height / 2);
    const next = others[at];
    const previous = at < 0 ? others.at(-1) : others[at - 1];
    if (!next && !previous) return;
    const edge = next && previous ? (previous.rect.bottom + next.rect.top) / 2 : next?.rect.top ?? previous!.rect.bottom;
    const before = next?.id ?? null;
    const line = edge - event.currentTarget.getBoundingClientRect().top + event.currentTarget.scrollTop;
    if (before !== drag.before) setDrag({ id: drag.id, before, line });
  };
  return {
    listProps: {
      className: "sidebar-project-list",
      onDragOver: over,
      onDragLeave: (event: DragEvent<HTMLDivElement>) => {
        if (drag && !event.currentTarget.contains(event.relatedTarget as Node | null)) setDrag({ id: drag.id });
      },
      onDrop: (event: DragEvent<HTMLDivElement>) => {
        if (!drag) return;
        event.preventDefault();
        if (drag.before !== undefined) moveSidebarProject(ids, drag.id, drag.before);
        setDrag(undefined);
      },
      onDragEnd: () => setDrag(undefined),
    },
    line: drag?.before !== undefined ? <span className="sidebar-drop-line" style={{ top: drag.line }} /> : null,
    itemProps: (id: string) => ({
      draggable: true,
      "data-project-id": id,
      "data-dragged": drag?.id === id ? "" : undefined,
      onDragStart: (event: DragEvent<HTMLButtonElement>) => {
        event.dataTransfer.setData("text/plain", id);
        event.dataTransfer.effectAllowed = "move";
        setDrag({ id });
      },
      onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
        if (!event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
        event.preventDefault();
        const at = ids.indexOf(id);
        const up = event.key === "ArrowUp";
        if (up ? at === 0 : at === ids.length - 1) return;
        refocus.current = event.currentTarget;
        moveSidebarProject(ids, id, up ? ids[at - 1]! : ids[at + 2] ?? null);
      },
    }),
  };
}

type ProjectItemProps = ReturnType<ReturnType<typeof useProjectReorder>["itemProps"]>;

/** 列表显示的项目数。 */
function ProjectListMenu({ visible, placement }: {
  visible: VisibleProjects;
  placement: "bottom-end" | "right-start";
}) {
  const items: MenuEntry[] = [
    { heading: t("sidebar.projectsShown") },
    ...PROJECT_COUNTS.map((count): MenuEntry => ({ label: t("sidebar.projectCount", { count }), checked: visible === count, onSelect: () => setVisibleProjects(count) })),
    { label: t("sidebar.projectCountAll"), checked: visible === "all", onSelect: () => setVisibleProjects("all") },
    "separator",
    { heading: t("sidebar.reorderHint") },
  ];
  return (
    <DropdownMenu placement={placement} items={items} trigger={(props) => (
      <IconButton {...props} size="sm" className="sidebar-project-menu" label={t("sidebar.projectListMenu")}>
        <SlidersHorizontal size="md" />
      </IconButton>
    )} />
  );
}

/**
 * 列出的项目标记：其上传的标志，它选择的默认图标，封面，或者默认模板，图标以给定大小为中心。
 */
function SidebarCover({ project, className, iconSize }: { project: ProjectState; className: string; iconSize: number }) {
  const appearance = project.appearance;
  const kind = appearance?.logo ? "logo" : appearance?.icon || appearance?.cover === "template" ? undefined : "cover";
  const [failedUrl, setFailedUrl] = useState<string>();
  const { url } = useProjectImagePreview(project, kind);
  return (
    <span className={className} aria-hidden="true">
      {url && url !== failedUrl ? <img src={url} alt="" draggable={false} onError={() => setFailedUrl(url)} /> : <ProjectPlaceholder projectId={project.id} appearance={appearance} size={iconSize} />}
    </span>
  );
}

/** 设置时应用的快捷键。 */

function SidebarItem({ icon, label, active = false, onClick, button, trailing }: {
  icon: ReactNode;
  label: string;
  active?: boolean;
  onClick: () => void;
  button?: ButtonHTMLAttributes<HTMLButtonElement>;
  trailing?: ReactNode;
}) {
  return (
    <SidebarTip label={label}>
      <button {...button} type="button" className={`sidebar-item${active ? " is-active" : ""}`}
        aria-current={active ? "page" : undefined} onClick={onClick}>
        <span className="sidebar-item-icon" aria-hidden="true">{icon}</span>
        <span className="sidebar-item-label">{label}</span>
        {trailing}
      </button>
    </SidebarTip>
  );
}

// 折叠后，一个项目只是它的图标，所以它的名字在悬浮时旁边显示；扩展后，一个长的名字被宽度显示完全一样的切除。
function SidebarTip({ label, children }: { label: string; children: ReactElement<Record<string, unknown>> }) {
  const { collapsed } = useSidebarPreferences();
  // 折叠，标签被隐藏，所以按钮本身带有其名称。
  return collapsed
    ? <Tooltip content={label} placement="right">{cloneElement(children, { "aria-label": label })}</Tooltip>
    : cloneElement(children, { title: label });
}

// 扩展侧边栏右边缘：拖动或使用箭头键来调整大小，双击后返回默认宽度。
function SidebarResizer({ width }: { width: number }) {
  const resize = (next: number, persist = true) => setPreferences({ width: clampWidth(next) }, persist);
  const stop = () => {
    if (!document.documentElement.classList.contains("is-resizing-sidebar")) return;
    document.documentElement.classList.remove("is-resizing-sidebar");
    setPreferences({});
  };
  return (
    <div className="sidebar-resizer" role="separator" aria-orientation="vertical" aria-label={t("sidebar.resize")} tabIndex={0}
      aria-valuenow={width} aria-valuemin={MIN_WIDTH} aria-valuemax={MAX_WIDTH} title={t("sidebar.resizeHint")}
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        document.documentElement.classList.add("is-resizing-sidebar");
      }}
      onPointerMove={(event) => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
        resize(event.clientX - event.currentTarget.parentElement!.getBoundingClientRect().left, false);
      }}
      onPointerUp={stop} onLostPointerCapture={stop} onDoubleClick={() => resize(DEFAULT_WIDTH)}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft") resize(width - 16);
        else if (event.key === "ArrowRight") resize(width + 16);
        else return;
        event.preventDefault();
      }} />
  );
}

/** 每页图标，以及页面打开时其填充版本。 */
const SECTIONS: { page: SidebarPage; label: () => string; icon: IconComponent; activeIcon: IconComponent }[] = [
  { page: "home", label: () => t("sidebar.home"), icon: House, activeIcon: HouseBold },
  { page: "projects", label: () => t("sidebar.projects"), icon: FolderWithFiles, activeIcon: FolderWithFilesBold },
  ...(features.communityEntry ? [{ page: "community" as const, label: () => t("sidebar.community"), icon: UsersGroupRounded, activeIcon: UsersGroupRoundedBold }] : []),
  ...(SKILLS_ENTRY_VISIBLE ? [{ page: "skills" as const, label: () => t("sidebar.skills"), icon: Skill, activeIcon: SkillBold }] : []),
  ...(features.pluginsEntry ? [{ page: "plugins" as const, label: () => t("sidebar.plugins"), icon: Plug, activeIcon: PlugBold }] : []),
];

// 页面的侧边栏，在应用背景上平坦：有搜索的品牌，各节，人物的项目按自己的顺序排列，然后更新和账户，其菜单持有设置，崩溃到图标，边缘拖动大小调整。
export function AppSidebar({ active, onNavigate }: { active?: SidebarActive; onNavigate: (page: AppNavigationTarget) => void }) {
  const { collapsed, width, quickAccessOpen, narrow } = useSidebarPreferences();
  const { projects, visible } = useSidebarProjects(active);
  const shown = shownProjects(projects, visible);
  const reorder = useProjectReorder(shown);
  // 一个项目的菜单在这里是有效的，它的卡。
  const projectActions = useProjectActions(reloadProjectLists);
  useErrorToast(projectActions.error);
  const mac = window.ohMyGameDesktop?.platform === "darwin";
  const toggle = () => setPreferences({ collapsed: !collapsed });
  const toggleButton = narrow ? null : (
    <IconButton size="sm" label={collapsed ? t("sidebar.expand") : t("sidebar.collapse")} onClick={toggle}>
      <PanelToggle size="md" />
    </IconButton>
  );
  const foldQuickAccess = () => setPreferences({ quickAccessOpen: !quickAccessOpen });

  return (
    <>
      <nav className="sidebar" aria-label={t("sidebar.mainNavigation")}>
        {/* macOS 上行是标题栏。它在右端保留窗口控件和侧边栏切换。它折叠后，它横跨窗口：控件，然后切换。 */}
        {mac ? <div className="sidebar-titlebar">{toggleButton}</div> : null}
        <div className="sidebar-head">
          <button type="button" className="sidebar-brand" aria-label={t("sidebar.brandHome")} onClick={() => onNavigate("home")}>
            {/* 折叠后，标志单独站在项目图标之上，其大小与项目栏杆一样。 */}
            <BrandLogo size={collapsed ? 32 : 22} /><span>{appName}</span>
          </button>
          {/* 扩展，搜索是品牌行端的图标；崩溃，它领导图标。 */}
          {collapsed ? null : <IconButton size="sm" label={t("sidebar.search")} title={`${t("sidebar.search")} ${shortcut("k")}`} onClick={openCommandMenu}>
            <Search size="md" />
          </IconButton>}
          {mac || collapsed ? null : toggleButton}
        </div>
        {collapsed ? <div className="sidebar-group">
          {!mac && !narrow ? <SidebarItem icon={<PanelToggle size="md" />} label={t("sidebar.expand")} onClick={toggle} /> : null}
          <SidebarItem icon={<Search size="md" />} label={t("sidebar.search")} onClick={openCommandMenu} />
        </div> : null}
        <div className="sidebar-group">
          {SECTIONS.map(({ page, label, icon: Icon, activeIcon: ActiveIcon }) => (
            <SidebarItem key={page} icon={active === page ? <ActiveIcon size="md" /> : <Icon size="md" />} label={label()} active={active === page}
              onClick={() => onNavigate(page)} />
          ))}
        </div>
        {projects.length ? (
          <div className={`sidebar-group sidebar-recent${quickAccessOpen ? "" : " is-folded"}`}>
            {/* 标题折叠列表。折叠后，一个赤色的切夫龙在图标上方做同样的事情。 */}
            {collapsed ? (
              <IconButton size="sm" className="sidebar-recent-fold" label={quickAccessOpen ? t("sidebar.hideQuickAccess") : t("sidebar.showQuickAccess")}
                aria-expanded={quickAccessOpen} onClick={foldQuickAccess}>
                {quickAccessOpen ? <ChevronUp size="sm" /> : <ChevronDown size="sm" />}
              </IconButton>
            ) : (
              <div className="sidebar-label-row">
                <button type="button" className="sidebar-label sidebar-label-fold" aria-expanded={quickAccessOpen} onClick={foldQuickAccess}>
                  {t("sidebar.quickAccess")}<ChevronRight size="xs" className="sidebar-label-caret" />
                </button>
                <ProjectListMenu visible={visible} placement="bottom-end" />
              </div>
            )}
            {quickAccessOpen ? (
              <div {...reorder.listProps}>
                {shown.map((project) => <QuickAccessProject key={project.id} project={project} collapsed={collapsed}
                  reorder={reorder.itemProps(project.id)} actions={projectActions.actionsFor(project)} />)}
                {reorder.line}
              </div>
            ) : null}
            {collapsed && quickAccessOpen ? <ProjectListMenu visible={visible} placement="right-start" /> : null}
          </div>
        ) : null}
        <span className="sidebar-spacer" />
        <div className="sidebar-group">
          <div className="sidebar-account-row">
            <AccountMenu active={active === "settings"} avatarSize={collapsed ? 28 : 24} onNavigate={onNavigate} />
            <UpdatePill />
          </div>
        </div>
      </nav>
      {collapsed ? null : <SidebarResizer width={width} />}
      {projectActions.dialogs}
    </>
  );
}

/** 在一个项目在列出项目的页面外更改后：侧栏和该页再读一遍。 */
export async function reloadProjectLists(): Promise<void> {
  window.dispatchEvent(new Event(PROJECTS_CHANGED_EVENT));
  publishSidebarProjects(await listProjects());
}

/** 显示失败动作作为敬酒的理由，每次失败一次。 */
function useErrorToast(error: string | undefined) {
  const toast = useToast();
  useEffect(() => { if (error) toast({ title: error, tone: "danger" }); }, [error]);
}

function QuickAccessProject({ project, collapsed, reorder, actions }: { project: ProjectState; collapsed: boolean; reorder: ProjectItemProps; actions: ProjectCardActions }) {
  const attention = useProjectAttention(project.id);
  const open = () => { window.location.hash = projectHash(project.id); };
  const { menu, error } = useProjectMenu(project, open, actions);
  useErrorToast(error);
  const context = useContextMenu(menu ?? [], { disabled: !menu });
  const button = { ...reorder, "aria-description": attentionLabel(attention), onContextMenu: context.onContextMenu };
  const mark = <ProjectAttentionMark attention={attention} />;
  if (!collapsed) return <><SidebarItem icon={<SidebarCover project={project} className="sidebar-cover" iconSize={12} />}
    label={project.name} onClick={open} button={button} trailing={mark} />{context.menu}</>;
  return <><SidebarTip label={project.name}>
    <button {...button} type="button" className="sidebar-app" aria-label={project.name} onClick={open}>
      <SidebarCover project={project} className="sidebar-app-cover" iconSize={18} />
      {mark}
    </button>
  </SidebarTip>{context.menu}</>;
}

const HOVER_OPEN = 220;
const HOVER_CLOSE = 160;

/** 开放式项目的对话，为其在铁路上的图标。 */
export interface RailConversations {
  items: readonly ConversationSummary[];
  current?: string;
  onOpen: (conversationId: string) => void;
  onNew: () => void;
}

/**
 * "3小时前"，从一个项目或谈话最后改变时开始：与项目卡的用词相同，所以菜单和卡从来没有异议。
 */
export function editedAgo(value: string, now = Date.now()): string {
  return projectTime(value, new Date(now));
}

// 铁路上的一个项目。右键点击，另一个项目提供其卡片菜单；打开的则提供其标题栏。
function RailProject({ project, current, open, conversations, running, reorder, actions, currentMenu }: {
  project: ProjectState;
  current: boolean;
  open: (hash: string) => void;
  conversations?: RailConversations;
  running: boolean;
  reorder: ProjectItemProps;
  actions: ProjectCardActions;
  currentMenu?: readonly MenuEntry[];
}) {
  const card = useProjectMenu(project, () => open(projectHash(project.id)), actions);
  useErrorToast(card.error);
  return <RailConversationsItem projectId={project.id} name={project.name} updatedAt={project.updatedAt}
    cover={<SidebarCover project={project} className="sidebar-app-cover" iconSize={18} />}
    hash={projectHash(project.id)} conversationHash={(id) => conversationHash(project.id, id)}
    open={open} conversations={conversations} running={running} reorder={reorder} menu={current ? currentMenu : card.menu} />;
}

// 满窗铁轨中一个项目持有项目：游戏，或插件的 AI 工作区。
// 隐藏它列出项目的对话，所以在它们之间切换，或者换到另一个项目，是一个动作。
// 从键盘中，右箭头打开列表，箭头通过它移动；左箭头或逃逸回图标。
export function RailConversationsItem({ projectId, name, updatedAt, cover, hash, conversationHash: hashOf, open: openProject, conversations, running = false, reorder, menu, className = "" }: {
  projectId: string;
  name: string;
  /** 当它最后一次改变，作为一个 ISO 日期。 */
  updatedAt: string;
  cover: ReactNode;
  /** 圣像引领之处。 */
  hash: string;
  conversationHash: (conversationId: string) => string;
  open: (hash: string) => void;
  /** 给打开的物品，其他人在悬浮中装上他们的行李。 */
  conversations?: RailConversations;
  /** 智能体正在工作；在不需要注意时显示。 */
  running?: boolean;
  /** 拖着重排，铁路那里有它。 */
  reorder?: ProjectItemProps;
  /** 右键点击菜单。 */
  menu?: readonly MenuEntry[];
  className?: string;
}) {
  const attention = useProjectAttention(projectId) ?? (running ? "running" : undefined);
  const anchor = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const timer = useRef<number>(undefined);
  const focusFirst = useRef(false);
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState<readonly ConversationSummary[]>();
  const active = !!conversations;
  const items = conversations?.items ?? loaded ?? [];
  // 最新一档，名单开放时仍保留。
  const listed = useHeldOrder([...items].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), open);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  // 名单可能比铁路长。
  useEffect(() => {
    if (active) anchor.current?.scrollIntoView({ block: "nearest" });
  }, [active]);
  useEffect(() => {
    if (!open || active) return;
    let disposed = false;
    void listConversations(projectId).then((next) => {
      if (!disposed) setLoaded(next);
    }).catch(() => undefined);
    return () => {
      disposed = true;
    };
  }, [open, active, projectId]);
  const focusInside = () => !!body.current?.contains(document.activeElement);
  const menuItems = () => [...(body.current?.querySelectorAll<HTMLButtonElement>(".rail-popover-item") ?? [])];
  useEffect(() => {
    if (!open || !focusFirst.current) return;
    const first = menuItems()[0];
    if (!first) return;
    focusFirst.current = false;
    first.focus();
  }, [open, items.length]);
  const hover = (next: boolean) => {
    window.clearTimeout(timer.current);
    // 指针离开时不会关闭键盘所在的列表。
    if (!next && focusInside()) return;
    timer.current = window.setTimeout(() => setOpen(next), next ? HOVER_OPEN : HOVER_CLOSE);
  };
  // 关闭时也会丢掉一个待定的悬浮，它将再次打开它。列表中的焦点会回到图标上。
  const close = () => {
    window.clearTimeout(timer.current);
    focusFirst.current = false;
    if (focusInside()) anchor.current?.focus();
    setOpen(false);
  };
  const context = useContextMenu(menu ?? [], { disabled: !menu?.length });
  const pick = (conversationId: string) => {
    close();
    if (conversations) conversations.onOpen(conversationId);
    else openProject(hashOf(conversationId));
  };
  return (
    <>
      <button {...reorder} ref={anchor} type="button" className={`sidebar-app${active ? " is-active" : ""}${className ? ` ${className}` : ""}`} aria-label={name}
        aria-description={attentionLabel(attention)} aria-current={active ? "page" : undefined} aria-haspopup="dialog" aria-expanded={open}
        onClick={() => {
          close();
          if (!active) openProject(hash);
        }}
        onDragStart={(event) => {
          close();
          reorder?.onDragStart(event);
        }}
        onMouseEnter={() => hover(true)} onMouseLeave={() => hover(false)}
        onContextMenu={(event) => {
          // 菜单是对话的原位。
          close();
          context.onContextMenu(event);
        }}
        onKeyDown={(event) => {
          reorder?.onKeyDown(event);
          if (event.key !== "ArrowRight") return;
          event.preventDefault();
          window.clearTimeout(timer.current);
          focusFirst.current = true;
          setOpen(true);
          menuItems()[0]?.focus();
        }}
        onBlur={(event) => {
          // 在列表加载前离开取消移动到它。
          if (!focusFirst.current || body.current?.contains(event.relatedTarget as Node | null)) return;
          close();
        }}>
        {cover}
        <ProjectAttentionMark attention={attention} />
      </button>
      {context.menu}
      <Popover open={open} onClose={close} anchor={anchor} placement="right-start" className="rail-popover"
        label={t("sidebar.projectConversations", { name })}>
        <div ref={body} onMouseEnter={() => hover(true)} onMouseLeave={() => hover(false)}
          onKeyDown={(event) => {
            const list = menuItems();
            const at = list.indexOf(document.activeElement as HTMLButtonElement);
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              const step = event.key === "ArrowDown" ? 1 : -1;
              list[(at + step + list.length) % list.length]?.focus();
            } else if (event.key === "ArrowLeft") close();
            else return;
            event.preventDefault();
          }}
          onBlur={(event) => {
            const next = event.relatedTarget as Node | null;
            if (next && (body.current?.contains(next) || anchor.current?.contains(next))) return;
            close();
          }}>
          <div className="rail-popover-head">
            <strong>{name}</strong>
            <small>{editedAgo(updatedAt)}</small>
          </div>
          {listed.map((item) => (
            <RailConversationButton key={item.id} projectId={projectId} item={item} current={item.id === conversations?.current}
              onClick={() => pick(item.id)} />
          ))}
          {conversations ? (
            <button type="button" className="rail-popover-item rail-popover-new" onClick={() => {
              close();
              conversations.onNew();
            }}>
              <CirclePlus size="sm" /><span>{t("projectShell.newConversation")}</span>
            </button>
          ) : null}
        </div>
      </Popover>
    </>
  );
}

function RailConversationButton({ projectId, item, current, onClick }: {
  projectId: string;
  item: ConversationSummary;
  current: boolean;
  onClick: () => void;
}) {
  const attention = useProjectAttention(projectId, item.id);
  return <button type="button" className={`rail-popover-item${current ? " is-current" : ""}`}
    aria-current={current ? "true" : undefined} aria-description={attentionLabel(attention)} onClick={onClick}>
    <MessageCircle size="sm" />
    <span>{item.title}</span>
    <ProjectAttentionMark attention={attention} />
    <small>{editedAgo(item.updatedAt)}</small>
  </button>;
}

// 在一个项目中，应用的路段站到一边：铁路保持回家的路，个人的项目（在悬浮时与他们交谈），一个新项目，搜索和账户。
// 页面的侧边栏在出道时会回来。 `onLeave` 在任何离开项目之前运行，因此项目可以先保存。
export function ProjectRail({ projectId, project, conversations, menu, onNavigate, onLeave }: {
  projectId: string;
  /** 开放式项目；在超过选定数时，以其他项目列出。 */
  project?: ProjectState;
  conversations?: RailConversations;
  /** 开放式项目菜单，从标题栏。 */
  menu?: readonly MenuEntry[];
  onNavigate: (page: AppNavigationTarget) => void;
  onLeave: (go: () => void) => void;
}) {
  const { projects, visible } = useSidebarProjects();
  const listed = shownProjects(projects, visible);
  const current = project ?? projects.find((item) => item.id === projectId);
  const shown = !current || listed.some((item) => item.id === current.id) ? listed : [...listed, current];
  const reorder = useProjectReorder(shown);
  const activity = useProjectActivity(true);
  const openHash = (hash: string) => onLeave(() => { window.location.hash = hash; });
  const projectActions = useProjectActions(reloadProjectLists);
  useErrorToast(projectActions.error);
  return (
    <AppRail label={t("sidebar.projectNavigation")} onNavigate={onNavigate} onLeave={onLeave}>
      <div {...reorder.listProps}>
        {shown.map((item) => (
          <RailProject key={item.id} project={item} open={openHash} running={activity.has(item.id)} reorder={reorder.itemProps(item.id)}
            current={item.id === projectId} actions={projectActions.actionsFor(item)} currentMenu={menu}
            conversations={item.id === projectId ? conversations : undefined} />
        ))}
        {reorder.line}
      </div>
      {projects.length ? <ProjectListMenu visible={visible} placement="right-start" /> : null}
      <Tooltip content={t("sidebar.newProject")} placement="right-start">
        <button type="button" className="sidebar-app sidebar-app-new" aria-label={t("sidebar.newProject")} onClick={(event) => openNewGame({ from: event.currentTarget })}>
          <CirclePlus size="md" />
        </button>
      </Tooltip>
      {projectActions.dialogs}
    </AppRail>
  );
}

/**
 * 全窗工作区的窄轨：回家的路，工作区自己的物品，然后搜索和账户。
 */
export function AppRail({ label, onNavigate, onLeave = (go) => go(), children }: {
  label: string;
  onNavigate: (page: AppNavigationTarget) => void;
  onLeave?: (go: () => void) => void;
  children: ReactNode;
}) {
  const leaveTo = (page: AppNavigationTarget) => onLeave(() => onNavigate(page));
  return (
    <nav className="sidebar project-rail" aria-label={label}>
      {/* 铁轨的拐角标题栏，在 macOS 窗口控制下；在其他地方，下面的标志也取它。 */}
      {window.ohMyGameDesktop?.platform === "darwin" ? <div className="sidebar-titlebar" /> : null}
      <div className="sidebar-head">
        <Tooltip content={t("sidebar.home")} placement="right-start">
          <button type="button" className="sidebar-brand" aria-label={t("sidebar.brandHome")} onClick={() => leaveTo("home")}>
            {/* 其下方的项目图标大小 */}
            <BrandLogo size={32} />
          </button>
        </Tooltip>
      </div>
      <div className="sidebar-group sidebar-recent">{children}</div>
      <span className="sidebar-spacer" />
      <div className="sidebar-group">
        <SidebarItem icon={<Search size="md" />} label={t("sidebar.search")} onClick={openCommandMenu} />
        <div className="sidebar-account-row">
          <AccountMenu active={false} avatarSize={28} onNavigate={leaveTo} />
          <UpdatePill />
        </div>
      </div>
    </nav>
  );
}

function openSettings(section: "account" | "about"): void {
  window.location.hash = settingsHash(section);
}

// 侧边栏脚下的账户：您的假名和名称，或者签名后签名。它的菜单会设置任意一种。
function AccountMenu({ active, avatarSize, onNavigate }: { active: boolean; avatarSize: number; onNavigate: (page: AppNavigationTarget) => void }) {
  const auth = useAuth();
  const signedIn = auth.state.status === "signed-in" ? auth.state.user : undefined;
  const loading = auth.state.status === "loading";
  const name = signedIn?.name ?? (loading ? t("sidebar.loadingAccount") : t("common.signIn"));
  const settings: MenuEntry = { label: t("common.settings"), icon: <Settings size="md" />, shortcut: shortcut(","), onSelect: () => onNavigate("settings") };
  const about: MenuEntry = { label: t("sidebar.about"), icon: <InfoCircle size="md" />, onSelect: () => openSettings("about") };
  const items: MenuEntry[] = signedIn ? [
    settings,
    { label: t("sidebar.account"), icon: <UserRound size="md" />, onSelect: () => openSettings("account") },
    // 你所出版的游戏，用于编辑或解禁。
    { label: t("community.myGames"), icon: <Gamepad2 size="md" />, onSelect: () => { window.location.hash = communityProfileHash(signedIn.id); } },
    "separator",
    about,
  ] : [
    // 签名后，菜单会带签名；设置离一步远一点。
    { label: t("sidebar.signIn"), icon: <LogIn size="md" />, disabled: loading, onSelect: auth.openSignIn },
    settings,
    "separator",
    about,
  ];
  return (
    <DropdownMenu placement="top-start" items={items} trigger={(props) => (
      <button type="button" {...props} className={`sidebar-account${active ? " is-active" : ""}`} title={signedIn?.email ?? name}>
        {signedIn ? (
          <span className="sidebar-avatar" style={{ width: avatarSize, height: avatarSize }}>
            <UserAvatar className="sidebar-avatar-image" name={signedIn.name} avatarUrl={signedIn.avatarUrl} />
          </span>
        ) : (
          <span className="sidebar-guest" style={{ width: avatarSize, height: avatarSize }} aria-hidden="true"><UserRound size="md" /></span>
        )}
        <span className="sidebar-item-label"><strong>{name}</strong></span>
      </button>
    )} />
  );
}

// 桌面更新只需要两次，才能启动并重新启动，所以它是一个小药丸，位于账户的旁边：它的名字在悬浮时打开，它会在下载时填充，其它情况下就消失了。失败导致 About，上面写着原因。
function UpdatePill() {
  const status = useDesktopUpdate()?.status;
  const updates = window.ohMyGameDesktop?.updates;
  if (!status || !updates) return null;
  if (status.type === "downloading") {
    return (
      <div className="sidebar-update-progress" role="progressbar" aria-label={t("sidebar.downloadingUpdate")}
        title={t("sidebar.downloadProgress", { percent: status.percent })}
        aria-valuenow={status.percent} aria-valuemin={0} aria-valuemax={100}>
        <span className="sidebar-update-fill" style={{ width: `${status.percent}%` }} />
        <span className="sidebar-update-percent">{status.percent}%</span>
      </div>
    );
  }
  const action = status.type === "available"
    ? { icon: <ArrowDownToLine size="sm" />, name: t("sidebar.update"), label: t("sidebar.updateTo", { version: status.version }), run: () => void updates.download() }
    : status.type === "ready"
      ? { icon: <RefreshCw size="sm" />, name: t("sidebar.restart"), label: t("sidebar.restartToUpdate"), run: () => void updates.install() }
      : status.type === "error"
        ? { icon: <DangerCircle size="sm" />, name: t("sidebar.updateIssue"), label: t("sidebar.updateFailed"), run: () => openSettings("about") }
        : undefined;
  if (status.type === "installing") {
    // 无点击：应用即将关闭以启动更新。
    return (
      <SidebarTip label={installingText()}>
        <span className="sidebar-update is-busy" role="status" aria-label={t("sidebar.installingUpdate")}>
          <Spinner size="sm" /><span>{t("sidebar.installingUpdate")}</span>
        </span>
      </SidebarTip>
    );
  }
  if (!action) return null;
  return (
    <SidebarTip label={action.label}>
      <button type="button" className={`sidebar-update${status.type === "error" ? " is-warning" : ""}`}
        aria-label={action.label} onClick={action.run}>
        {action.icon}<span>{action.name}</span>
      </button>
    </SidebarTip>
  );
}
