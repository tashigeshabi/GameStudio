import { features } from "@/shared/config/index.js";
import { useEffect, useReducer, useRef, useState } from "react";
import { CirclePlus, FolderWithFiles, House, Palette, Plug, Skill, UsersGroupRounded } from "@/renderer/icons.js";
import { listProjects } from "@/renderer/api/api.js";
import { setAppearance } from "./appearance.js";
import { parseAppRoute, projectHash, settingsHash, sidebarHash, type SidebarPage } from "./routes.js";
import { SETTINGS_NAV } from "@/renderer/pages/settings/settings-sections.js";
import { CommandMenu, type Command } from "@/renderer/ui/index.js";
import { leave } from "./app-navigation.js";
import { openNewGame } from "@/renderer/features/project/new-game.js";
import { ProjectTypeIcon, projectTypeLabel } from "@/renderer/features/project/project-types.js";
import { t } from "@/renderer/i18n.js";
import { SKILLS_ENTRY_VISIBLE } from "@/renderer/pages/skills/skills-entry.js";
import type { ProjectState } from "@/shared/contracts/contracts.js";

// 命令菜单（QQ，Ctrl+K 其它部分）列出应用的页面，项目，设置和行动，以及视图中添加到 useCommands 的网页，例如项目面板。QQN 启动项目，QQ，打开设置。

const OPEN_EVENT = "ohmygame:command-menu";

/** 打开任意一个命令菜单，如侧边栏的搜索。 */
export function openCommandMenu(): void {
  window.dispatchEvent(new Event(OPEN_EVENT));
}

// 挂载的页面添加什么，当菜单生成时读；主机在页面出现或走时再次生成，所以打开的菜单会丢掉一个已留下的页面。
const sources = new Set<{ current: () => Command[] }>();
const sourceListeners = new Set<() => void>();
const sourcesChanged = () => sourceListeners.forEach((listener) => listener());

/** 在调用组件挂载时将命令添加到菜单中。 */
export function useCommands(commands: () => Command[]): void {
  const source = useRef(commands);
  source.current = commands;
  useEffect(() => {
    const entry = source;
    sources.add(entry);
    sourcesChanged();
    return () => {
      sources.delete(entry);
      sourcesChanged();
    };
  }, []);
}

// 菜单打开时要逃跑，菜单是单独打开的。这在抓取阶段的窗口上会听，在文档上会听到一个打开的弹出器的逃逸听器，甚至会听到一个也抓取的。
let closeOpenMenu: (() => void) | undefined;
if (typeof window !== "undefined") window.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || event.isComposing || !closeOpenMenu) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  closeOpenMenu();
}, true);

// 路边的对话框，如 Sign In 或重命名，保留其键：菜单和快捷键会等待它关闭而不是打开。
function otherModalOpen(): boolean {
  return !!document.querySelector('[aria-modal="true"]:not(.ui-command)')
    || [...document.querySelectorAll("dialog[open]")].some(isModalDialog);
}

// 以 showModal () 打开的本地“ dialog”，如社区确认。
function isModalDialog(dialog: Element): boolean {
  try {
    return dialog.matches(":modal");
  } catch {
    return true;
  }
}

/** 打字保留其键：快捷键不会从字段或编辑器中开火。 */
export function editableTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || target.closest("input, textarea, select, [contenteditable]") !== null);
}

export function isMac(): boolean {
  const platform = window.ohMyGameDesktop?.platform;
  return platform ? platform === "darwin" : /Mac/.test(navigator.platform);
}

/** 平台在键前的修饰符，因为菜单显示快捷键。 */
export function shortcut(key: string): string {
  return shortcutKeys(key).join(isMac() ? "" : "+");
}

/** 与其独立的键相同的快捷键，每个键都显示为键顶。 */
export function shortcutKeys(key: string): string[] {
  return [isMac() ? "⌘" : "Ctrl", key.toUpperCase()];
}

const PAGES: { page: SidebarPage; label: () => string; icon: typeof House }[] = [
  { page: "home", label: () => t("sidebar.home"), icon: House },
  { page: "projects", label: () => t("sidebar.projects"), icon: FolderWithFiles },
  ...(features.communityEntry ? [{ page: "community" as const, label: () => t("sidebar.community"), icon: UsersGroupRounded }] : []),
  ...(SKILLS_ENTRY_VISIBLE ? [{ page: "skills" as const, label: () => t("sidebar.skills"), icon: Skill }] : []),
  ...(features.pluginsEntry ? [{ page: "plugins" as const, label: () => t("sidebar.plugins"), icon: Plug }] : []),
];

/** 在QQK或被问到时打开命令菜单，并处理QQN和QQ，。 */
export function CommandMenuHost({ navigate }: { navigate: (hash: string) => void }) {
  const [open, setOpen] = useState(false);
  const [projects, setProjects] = useState<ProjectState[]>([]);
  const latestNavigate = useRef(navigate);
  latestNavigate.current = navigate;
  const [, refresh] = useReducer((count: number) => count + 1, 0);

  useEffect(() => {
    sourceListeners.add(refresh);
    return () => { sourceListeners.delete(refresh); };
  }, []);

  useEffect(() => {
    const show = () => { if (!otherModalOpen()) setOpen(true); };
    const onKey = (event: KeyboardEvent) => {
      // 只有平台的修改器：Ctrl+K 和 Ctrl+N 编辑 macOS 上的文本。一个已处理过的编辑器或一个中段组合键被留下。
      if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey) return;
      const mac = isMac();
      if (!(mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)) return;
      if (otherModalOpen()) return;
      const key = event.key.toLowerCase();
      if (key === "k") {
        event.preventDefault();
        setOpen((value) => !value);
      } else if (key === "n") {
        event.preventDefault();
        setOpen(false);
        openNewGame();
      } else if ((key === "[" || key === "]") && !editableTarget(event.target)) {
        // 前后，如浏览器；标题栏没有为它们设置按钮。
        event.preventDefault();
        setOpen(false);
        leave(() => (key === "[" ? window.history.back() : window.history.forward()));
      } else if (key === ",") {
        event.preventDefault();
        setOpen(false);
        if (parseAppRoute(window.location.hash).page !== "settings") leave(() => go(settingsHash("general")));
      }
    };
    window.addEventListener(OPEN_EVENT, show);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener(OPEN_EVENT, show);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    closeOpenMenu = close;
    return () => { if (closeOpenMenu === close) closeOpenMenu = undefined; };
  }, [open]);

  // 菜单每次打开都会读取这些项目，最近先编辑。
  useEffect(() => {
    if (!open) return;
    let current = true;
    void listProjects().then((list) => {
      if (current) setProjects([...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
    }, () => {});
    return () => { current = false; };
  }, [open]);

  function go(hash: string): void {
    if (window.location.hash !== hash) latestNavigate.current(hash);
  }

  const commands: Command[] = open ? [
    ...[...sources].flatMap((source) => source.current()),
    ...PAGES.map(({ page, label, icon: Icon }): Command => ({
      id: `page-${page}`, group: t("commandMenu.goTo"), label: label(), keywords: page, icon: <Icon size={16} />,
      run: () => leave(() => go(sidebarHash(page))),
    })),
    {
      id: "new-project", group: t("commandMenu.goTo"), label: t("sidebar.newProject"), keywords: "new create", icon: <CirclePlus size="md" />,
      shortcut: shortcut("n"), run: () => openNewGame(),
    },
    ...projects.map((project): Command => ({
      id: `project-${project.id}`, group: t("commandMenu.projects"), label: project.name, keywords: `${project.type} ${projectTypeLabel(project.type)}`, icon: <ProjectTypeIcon type={project.type} size={16} />,
      run: () => leave(() => go(projectHash(project.id))),
    })),
    ...SETTINGS_NAV.flatMap((group) => group.items).map(({ section, label, icon: Icon }): Command => ({
      id: `settings-${section}`, group: t("commandMenu.settings"), label, keywords: section, icon: <Icon size={16} />,
      ...(section === "general" ? { shortcut: shortcut(",") } : {}),
      run: () => leave(() => go(settingsHash(section))),
    })),
    {
      id: "toggle-appearance", group: t("commandMenu.actions"), label: t("commandMenu.toggleAppearance"), keywords: "theme dark light", icon: <Palette size="md" />,
      run: () => setAppearance(document.documentElement.dataset.appearance === "light" ? "dark" : "light"),
    },
  ] : [];

  return <CommandMenu open={open} onClose={() => setOpen(false)} commands={commands} />;
}
