import { movePanel, type AreaId, type AreaState, type Layout } from "./panel-layout.js";
import type { ProjectState, ProjectType } from "@/shared/contracts/contracts.js";
import { supportsWebPreview } from "@/shared/project/project-runtime.js";
import { t } from "@/renderer/i18n.js";

// 每个项目都保持自己的布局。
// 一个项目类型只命名它提供的面板，按打开顺序（插件的 `projectTypes[].panels` 形状）；由主机决定它们去向。
// 没有任何自己的布局的项目，从最近的项目开始，任何项目都保留在它的板块上。
// 新游戏从自己的初始布局开始。

/** 最新布局；在项目保持自己的前，每个项目共享的布局。 */
const LATEST_KEY = "ohmygame-workspace-layout";
const projectKey = (projectId: string) => `${LATEST_KEY}:${projectId}`;
const VERSION = 3;
const AREAS = ["left", "center", "right", "bottom"] as const;

export type WorkspacePanel = "chat" | "game" | "design" | "code" | "assets" | "canvas" | "plugin" | "browser";
/** 内置面板被称作什么，贴在标签上，和无论它说什么自己。 */
export function panelTitle(panel: WorkspacePanel): string {
  return panel === "code" || panel === "assets" ? t(`workspace.tab.${panel}`) : t(`panels.${panel}`);
}
/** 内置面板，或插件为 `plugin:<publisher/name>:<panel>`。 */
export type PanelId = WorkspacePanel | `plugin:${string}`;
/** 插件面板打开的地方，从其运算表中；内置面板不需要任何。 */
export type PanelHomes = Readonly<Record<string, AreaId>>;
/** 插件板，其清单说只有在接到要求时才打开。 */
export type OnRequestPanels = ReadonlySet<PanelId>;
export type Preset = "default" | "art" | "code";

/**
 * 每个内置类型要约的面板。 Godot 插件会命名自己的。设计是游戏设计文件；Canvas 是旁边的素材布。素材布也有素材，用于其介质和素材来源。
 */
const TYPE_PANELS: Record<ProjectType, readonly WorkspacePanel[]> = {
  "web-game": ["chat", "game", "design", "canvas", "code", "assets"],
  general: ["chat", "game", "design", "canvas", "code", "assets"],
  "godot-game": ["chat", "game", "design", "canvas", "code", "assets"],
  "asset-canvas": ["chat", "canvas", "code", "assets"],
  // 一个插件工作区：它的概览，然后是文件。
  plugin: ["chat", "plugin", "code"],
};

/**
 * 面板项目提供：其类型，减去没有预览的游戏，除非 `withGame` 将其添加回一个可以拥有一个（`gamePanelAddable`）的普通项目。
 */
export function panelsOf(project: Pick<ProjectState, "type"> & Parameters<typeof supportsWebPreview>[0], withGame = false): WorkspacePanel[] {
  const panels = TYPE_PANELS[project.type].filter((panel) => panel !== "game" || supportsWebPreview(project) || (withGame && gamePanelAddable(project)));
  return browserAvailable() ? [...panels, "browser"] : panels;
}

/** 浏览器面板在本地视图中显示页面，只有桌面应用有这些页面。 */
function browserAvailable(): boolean {
  return typeof window !== "undefined" && !!window.ohMyGameDesktop?.browser;
}

/** 由 + 菜单或智能体器对每个项目进行分组，但直到该个人打开时，才打开。 */
const OPENED_ON_REQUEST: ReadonlySet<PanelId> = new Set<PanelId>(["browser"]);

/**
 * 游戏的其他面板也以同样的方式等待：它打开它演奏的和外观，一旦文件打开，代码就会出现。
 */
const TYPE_ON_REQUEST: Partial<Record<ProjectType, readonly WorkspacePanel[]>> = {
  "web-game": ["design", "code", "assets"],
  general: ["design", "code", "assets"],
  "godot-game": ["design", "code", "assets"],
};

/** 该类型应请求打开的面板，以加入插件在 `OnRequestPanels` 中的功能。 */
export const typeOnRequest = (project: Pick<ProjectState, "type">): readonly WorkspacePanel[] => TYPE_ON_REQUEST[project.type] ?? [];
const opensOnRequest = (panel: PanelId, onRequest?: OnRequestPanels) => OPENED_ON_REQUEST.has(panel) || !!onRequest?.has(panel);

/**
 * 是否该人物可以将游戏面板添加到不提供它的项目中：一个带有Web预览功能的通用项目，然后面板会说如何打开。一个插件的类型，其游戏运行在 OhMyGame 之外，不能有一个。
 */
export function gamePanelAddable(project: Pick<ProjectState, "type"> & Parameters<typeof supportsWebPreview>[0]): boolean {
  return project.type === "general" && project.pluginType?.preview !== "native" && !supportsWebPreview(project);
}

/** 画板不在布局时打开的地方。 */
export const homeOf = (panel: PanelId, homes?: PanelHomes): AreaId => homes?.[panel] ?? (panel === "chat" ? "left" : "center");

/** 这些面板的预设有道理：Art and Code将画布或代码放在首位。 */
export function presetsFor(offered: readonly PanelId[]): Preset[] {
  const code = offered.includes("code");
  return ["default", ...(code && offered.includes("canvas") ? ["art" as const] : []), ...(code ? ["code" as const] : [])];
}

const area = (panels: PanelId[], size: number): AreaState => ({ panels, active: panels[0], size });

/**
 * 左边和中间的聊天按类型顺序进行，前面是第一个。艺术和代码将画布或代码带往前，如果等待请求打开，则打开。插件面板在它们的插件名称区域打开，但根据请求打开的除外。
 */
export function presetLayout(preset: Preset, allOffered: readonly PanelId[], homes?: PanelHomes, onRequest?: OnRequestPanels): Layout {
  const first: PanelId | undefined = preset === "art" ? "canvas" : preset === "code" ? "code" : undefined;
  const offered = allOffered.filter((panel) => panel === first || !opensOnRequest(panel, onRequest));
  let middle = offered.filter((panel) => homeOf(panel, homes) === "center");
  if (first && middle.includes(first)) middle = [first, ...middle.filter((panel) => panel !== first)];
  return {
    left: area(offered.filter((panel) => homeOf(panel, homes) === "left"), 380),
    center: area(middle, 0),
    right: area(offered.filter((panel) => homeOf(panel, homes) === "right"), 280),
    bottom: area(offered.filter((panel) => homeOf(panel, homes) === "bottom"), 240),
  };
}

/** 而在项目加载时：打开时的聊天，中间还没有任何东西。 */
export function loadingLayout(): Layout {
  return presetLayout("default", ["chat"]);
}

/** 保存下来的安排，每个小组都知道，包括关闭的。 */
export interface SavedLayout {
  layout: Layout;
  known: readonly string[];
}

function readSaved(key: string): SavedLayout | undefined {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "{}") as { version?: number } & Partial<SavedLayout>;
    return saved.version === VERSION && saved.layout && validLayout(saved.layout) && Array.isArray(saved.known)
      ? { layout: saved.layout, known: saved.known }
      : undefined;
  } catch {
    return undefined;
  }
}

/** 保持项目布局，作为最新的，没有自始至终的项目。 */
export function saveLayout(projectId: string, saved: SavedLayout): void {
  writeLayout(projectId, saved, true);
}

/** 在默认情况下启动新游戏，而不是最新的布局。插件面板加载时会加入。 */
export function saveNewGameLayout(project: Pick<ProjectState, "id" | "type" | "webPreviewEnabled" | "pluginType">): void {
  const onRequest = typeOnRequest(project);
  // 素材画布或插件随最新布局或默认设置打开。
  if (!onRequest.length) return;
  const panels = panelsOf(project);
  const layout = presetLayout("default", panels, undefined, new Set(onRequest));
  // 创建时，Canvas 路线上将开启一般项目。
  if (project.type === "general") layout.center.active = "canvas";
  writeLayout(project.id, { layout, known: panels }, false);
}

function writeLayout(projectId: string, saved: SavedLayout, latest: boolean): void {
  try {
    const value = JSON.stringify({ version: VERSION, ...saved });
    localStorage.setItem(projectKey(projectId), value);
    if (latest) localStorage.setItem(LATEST_KEY, value);
  } catch { /* 版面仍然没有存储。 */ }
}

/**
 * 项目的开局是：自己的布局，最新的布局，或者是默认的。最新的可能是另一个类型，所以每个区域的前标签都留给了此项目的默认。
 */
export function openingLayout(projectId: string, offered: readonly PanelId[], homes?: PanelHomes, onRequest?: OnRequestPanels): SavedLayout {
  const own = readSaved(projectKey(projectId));
  if (own) return own;
  const latest = readSaved(LATEST_KEY);
  if (latest) return { layout: Object.fromEntries(AREAS.map((id) => [id, { ...latest.layout[id], active: undefined }])) as Layout, known: latest.known };
  const layout = presetLayout("default", offered, homes, onRequest);
  // compat：自 beta.5.1，从 beta.7 和 2026- 12-03 中删除。ohmygame：chat-layout 设置。聊天端设置仍然要决定聊天的开始位置。
  if (!legacyChatRight() || !layout.left.panels.includes("chat")) return { layout, known: [] };
  const moved = movePanel(layout, "chat", "right");
  return { layout: { ...moved, right: { ...moved.right, size: layout.left.size } }, known: [] };
}

function legacyChatRight(): boolean {
  try {
    return localStorage.getItem("ohmygame:chat-layout") === "right";
  } catch {
    return false;
  }
}

function validLayout(layout: Layout): boolean {
  return AREAS.every((id) => {
    const value = layout[id] as AreaState | undefined;
    return !!value && Array.isArray(value.panels) && typeof value.size === "number";
  });
}

/**
 * 此项目提供的与面板一起保存的布局。
 * 其不提供的面板被忽略，一个区域中的标签是其中之一，显示默认的标签。
 * 保存的布局从未知道（一种类型，或者一旦打开预览的游戏）默认设置的地方打开的面板，除非它根据请求打开；面板关闭的人会关闭。
 */
export function fitLayout(saved: SavedLayout, offered: readonly PanelId[], fallback: Layout, onRequest?: OnRequestPanels): Layout {
  const placed = new Set<string>();
  const next = { ...saved.layout };
  for (const id of AREAS) {
    const panels = saved.layout[id].panels.filter((panel) => offered.includes(panel as PanelId) && !placed.has(panel));
    panels.forEach((panel) => placed.add(panel));
    const active = [saved.layout[id].active, fallback[id].active].find((panel) => panel && panels.includes(panel));
    next[id] = { ...saved.layout[id], panels, active };
  }
  // 新的面板遵循默认顺序。
  const order = new Set([...AREAS.flatMap((id) => fallback[id].panels as PanelId[]), ...offered]);
  for (const panel of order) {
    if (!offered.includes(panel) || placed.has(panel) || saved.known.includes(panel) || opensOnRequest(panel, onRequest)) continue;
    const home = AREAS.find((id) => fallback[id].panels.includes(panel)) ?? homeOf(panel);
    next[home] = { ...next[home], panels: [...next[home].panels, panel] };
  }
  // 保存的布局不表示的地方，默认的首页标签会引出。
  for (const id of AREAS) {
    const { panels, active } = next[id];
    const front = fallback[id].active && panels.includes(fallback[id].active) ? fallback[id].active : panels[0];
    next[id] = { ...next[id], active: active ?? front };
  }
  return next;
}

/** 保留临时无法使用的打开插件面板的新布局和槽。 */
export function keepLayout(saved: SavedLayout | undefined, next: Layout, offered: readonly PanelId[]): SavedLayout {
  const accountedFor = new Set<string>([...offered, ...AREAS.flatMap((id) => next[id].panels)]);
  const layout = { ...next };
  for (const id of AREAS) {
    const panels = [...next[id].panels];
    for (const [index, panel] of saved?.layout[id].panels.entries() ?? []) {
      if (typeof panel !== "string" || !panel.startsWith("plugin:") || accountedFor.has(panel)) continue;
      panels.splice(index, 0, panel);
      accountedFor.add(panel);
    }
    layout[id] = { ...next[id], panels };
  }
  return { layout, known: [...new Set([...(saved?.known ?? []), ...offered])] };
}
