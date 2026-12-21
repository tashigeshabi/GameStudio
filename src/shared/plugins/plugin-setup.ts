import type { PluginMcpResult, PluginIcon, StorePlugin } from "./plugins.js";
import type { PluginIconMediaType } from "./plugin-icons.js";
export type PluginIconChange =
  | { icon: PluginIcon | null }
  | { image: { mediaType: PluginIconMediaType; data: string } };
export type PluginIconUpdate = PluginIconChange & { revision: string };
export type PluginSetupMode = "create" | "edit";
/** 工作区的标题直到它的第一个消息命名它。 */
export const NEW_PLUGIN_TITLE = "New plugin";

/**
 * 插件 id 工作区的草稿在自己的工作区下运行，如 `_draft/<workspace id>`。任何安装的插件都无法拥有它，因为 IDs 没有 `_`，因此一个草稿从不与它可能更新的插件共享日志，页面存储或隔离。
 */
export const DRAFT_PLUGIN_PUBLISHER = "_draft";
/**
 * 草稿的页码所拍摄的工作区的目录作为他们的项目，所以他们从来不会修改草稿本身。
 */
export const DRAFT_PLAYGROUND = "playground";
const SETUP_ID = /^[0-9a-f-]{36}$/;

export function draftPlugin(setupId: string): string {
  return `${DRAFT_PLUGIN_PUBLISHER}/${setupId}`;
}

/** 草稿的插件 ID 名称，或 undefined 用于其它插件的工作区。 */
export function draftSetupId(plugin: string): string | undefined {
  const [publisher, id, ...rest] = plugin.split("/");
  return publisher === DRAFT_PLUGIN_PUBLISHER && id && !rest.length && SETUP_ID.test(id) ? id : undefined;
}

export interface PluginSetupSummary {
  id: string;
  /** 隐藏的项目，它能保持对话。 */
  projectId: string;
  mode?: PluginSetupMode;
  pluginId?: string;
  title: string;
  /** 其草稿的图标，在工作区列表中。 */
  icon?: PluginIcon;
  createdAt: number;
  updatedAt: number;
  status: "idle" | "working" | "ready" | "installed";
}

/** 装一个有效的草稿会怎么样？ */
export interface PluginDraftPlugin {
  id: string;
  version: string;
  displayName: string;
  description: string;
  icon?: PluginIcon;
  /** 以表率加以试验。 */
  examples: string[];
  /** 它只增加了技能，所以它本身适用于它所要执行的项目。 */
  appWide: boolean;
  /** 问其人所允许之事。 */
  asks: string[];
  skills: Array<{ id: string; name: string; description: string }>;
  mcpServers: Array<{ id: string; title: string }>;
  settings: boolean;
  adds: StorePlugin["adds"];
  /** 其本土代码可以在工作区运行；没有本土代码就不存在。 */
  native?: PluginDraftNative;
}

/** 草稿的原生代码，因为工作区可以在安装之前尝试它。 */
export interface PluginDraftNative {
  /** 草稿要求的随时改变，所以当事人允许再次改变。 */
  key: string;
  tools: Array<{ name: string; description?: string; input?: unknown }>;
  /** 直接或通过工具运行草稿代码的指令。 */
  commands: Array<{ id: string; title: string; input?: unknown }>;
  hooks: string[];
}

/** 草稿会返回什么：结果或错误，草稿同时记录什么。 */
export interface PluginDraftRun {
  ok: boolean;
  result?: unknown;
  error?: string;
  log: Array<{ at: string; level: string; source: string; text: string }>;
}

export interface PluginDraft {
  path?: string;
  revision?: string;
  installedRevision?: string;
  plugin?: PluginDraftPlugin;
  files: Array<{ path: string; size: number }>;
  errors: string[];
  checks?: Record<string, { revision: string; result: PluginMcpResult }>;
  /** 这个人允许草稿的本土密码跑到这里，正如它现在所问。 */
  runAllowed?: boolean;
  /** 安装草稿会改变已安装的插件；当没有安装或没有更改时，则不在此列。 */
  update?: PluginDraftUpdate;
}

/** 与其安装插件版本相比的草稿。 */
export interface PluginDraftUpdate {
  version: { from: string; to: string };
  /** 同意它要求安装的版本不，和它不再要求的。 */
  asks: { added: string[]; removed: string[] };
  /** 按路径包文件；安装的包文件无法读取时缺席。 */
  files?: { added: string[]; removed: string[]; changed: string[] };
}

/** 插件构建器所出版的 GitHub 账户。 */
export interface GitHubAccountView {
  /** 签入的账号。 */
  login?: string;
  /** 等待被检查者输入 GitHub 上的密码的登录。 */
  signIn?: { userCode: string; verificationUri: string; expiresAt: string };
  /** 上次签到的时候怎么还没完呢。 */
  error?: string;
}

/** 从插件构建器中发布到 GitHub 的插件。 */
export interface GitHubPublished {
  /** `<login>/<name>`，它有的ID在市场上。 */
  id: string;
  version: string;
  /** 寄存器和发行版的页面。 */
  repository: string;
  release: string;
}

/**
 * 需要一个智能体的 `panel_screenshot` 的窗口需要多长时间才能显示面板，让其页面加载并捕获，然后守护进程停止等待。
 */
export const PANEL_SCREENSHOT_CAPTURE_MS = 20_000;

/** 插件面板的截图，当打开窗口时，把它当作智能体。 */
export interface PanelCapture {
  panel: string;
  mediaType: "image/webp" | "image/png";
  /** 基地64号。 */
  data: string;
  width: number;
  height: number;
  theme: "light" | "dark";
}
