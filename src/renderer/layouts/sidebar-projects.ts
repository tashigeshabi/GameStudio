import { useSyncExternalStore } from "react";
import type { ProjectState } from "@/shared/contracts/contracts.js";

const STORE_KEY = "ohmygame-sidebar-projects";
const STORE_VERSION = 1;

export const PROJECT_COUNTS = [5, 8, 12] as const;
export type VisibleProjects = (typeof PROJECT_COUNTS)[number] | "all";
const DEFAULT_VISIBLE: VisibleProjects = 8;

interface SidebarProjects {
  /** 每一个项目，按个人顺序。 */
  projects: readonly ProjectState[];
  order: readonly string[];
  visible: VisibleProjects;
  /** 当保存列表损坏或从更新版本中被保存到保存时，错误所在是原样。 */
  writable: boolean;
}

// 在第一次使用时读取：节点测试在没有浏览器的情况下导入此模块。
let state: SidebarProjects | undefined;
const listeners = new Set<() => void>();

function isVisible(value: unknown): value is VisibleProjects {
  return value === "all" || PROJECT_COUNTS.includes(value as (typeof PROJECT_COUNTS)[number]);
}

function load(): SidebarProjects {
  const empty = { projects: [], order: [], visible: DEFAULT_VISIBLE };
  const saved = localStorage.getItem(STORE_KEY);
  if (saved === null) return { ...empty, writable: true };
  try {
    const parsed = JSON.parse(saved) as { version?: unknown; order?: unknown; visible?: unknown } | null;
    if (parsed?.version === STORE_VERSION && Array.isArray(parsed.order) && parsed.order.every((id) => typeof id === "string")) {
      return { ...empty, order: parsed.order as string[], visible: isVisible(parsed.visible) ? parsed.visible : DEFAULT_VISIBLE, writable: true };
    }
  } catch {
    // 损坏：处理如下，如更新版本。
  }
  return { ...empty, writable: false };
}

function read(): SidebarProjects {
  state ??= load();
  return state;
}

function update(change: Partial<SidebarProjects>): void {
  state = { ...read(), ...change };
  if (state.writable) {
    localStorage.setItem(STORE_KEY, JSON.stringify({ version: STORE_VERSION, order: state.order, visible: state.visible }));
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSidebarProjectList(): SidebarProjects {
  return useSyncExternalStore(subscribe, read, read);
}

/** 列出 `projects` 的顺序为 `ids`，省去无项目的 ID。 */
function applyOrder(ids: Iterable<string>, projects: readonly ProjectState[]): void {
  const byId = new Map(projects.map((project) => [project.id, project]));
  const listed = [...ids].flatMap((id) => byId.get(id) ?? []);
  update({ projects: listed, order: listed.map((project) => project.id) });
}

/**
 * 全部取下项目列表。编辑一个项目时，从来不移动它；列表中未看到的项目先进行，最新的先进行，这也是第一个顺序的种子。
 */
export function publishSidebarProjects(projects: readonly ProjectState[]): void {
  const { order } = read();
  const seen = new Set(order);
  const fresh = projects.filter((project) => !seen.has(project.id)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  applyOrder([...fresh.map((project) => project.id), ...order], projects);
}

/** 在列表中显示项目的新名称或封面，无需再次询问。 */
export function refreshSidebarProject(project: ProjectState): void {
  const { projects } = read();
  if (!projects.some((item) => item.id === project.id)) return;
  update({ projects: projects.map((item) => (item.id === project.id ? project : item)) });
}

/** 说一个项目在显示列表的页面外被重新命名，复制或移除，之后被重新读取。 */
export const PROJECTS_CHANGED_EVENT = "ohmygame:projects-changed";

export function setVisibleProjects(visible: VisibleProjects): void {
  update({ visible });
}

export function shownProjects<T>(items: readonly T[], visible: VisibleProjects): readonly T[] {
  return visible === "all" ? items : items.slice(0, visible);
}

/**
 * 在显示的项目中，将 `id` 移动到 `before` 前面，或当 `before` 值为 null 时移动到它们之后。超过 count 显示的开放项目将保持其位置顺序，除非是被移动的。
 */
export function moveSidebarProject(shown: readonly string[], id: string, before: string | null): void {
  const { order, projects, visible } = read();
  const listed = new Set(shownProjects(order, visible));
  const rest = shown.filter((item) => item !== id);
  const at = before === null ? rest.length : rest.indexOf(before);
  const moved = [...rest.slice(0, at), id, ...rest.slice(at)].filter((item) => item === id || listed.has(item));
  applyOrder(new Set([...moved, ...order]), projects);
}
