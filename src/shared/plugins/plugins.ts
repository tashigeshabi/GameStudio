import { Type } from "typebox";
import { Check } from "typebox/value";
import type { PluginMention, ProviderCapability } from "@/shared/contracts/contracts.js";
import type { PluginCategory } from "./plugin-manifest.js";
import type { PreviewColorFilter } from "@/shared/preview/preview-filter.js";
import type { GamepadKeyMap } from "@/shared/preview/preview-input.js";

/**
 * 插件的模型提供者可以制作什么，如Sets ~ 提供者命名：聊天（`language`），以及适配器制作的媒体类型。
 */
export const PROVIDER_KINDS = ["language", "image", "video", "audio", "3d"] as const satisfies readonly ProviderCapability[];

export type PluginOrigin =
  /**
   * `ref`：它从中添加的分支或标记；没有了一个，默认分支。 `release`：市场发布的标记，或带来的应用之一，从市场而不是分支更新。
   */
  | { type: "github"; repository: string; commit: string; ref?: string; release?: string }
  /** 不再添加或更新，而是在继续工作之前从 npm 中添加的内容。 */
  | { type: "npm"; package: string; version: string; registry: PluginNpmRegistry }
  /** 正在开发的这个计算机上的目录：当文件更改时，它会被再次添加。 */
  | { type: "development"; folder: string };

export const PLUGIN_NPM_REGISTRIES = ["npmjs", "npmmirror"] as const;
/** 应用的注册人知道名称，或者其地址为另一个 npm 注册人。 */
export type PluginNpmRegistry = (typeof PLUGIN_NPM_REGISTRIES)[number] | `https://${string}`;

/** OhMyGame 自己的插件的发布来源为 GitHub 的拥有者。 */
export const OHMYGAME_GITHUB_OWNER = "WhiteTowerAI";

/** OhMyGame 的自有寄存器（`owner/repo`），仅放出其中。 */
export const isOfficialRepository = (repository: string) => repository.toLowerCase().startsWith(`${OHMYGAME_GITHUB_OWNER.toLowerCase()}/`);

/**
 * 市场发行的版本，从此 GitHub 寄存器（`owner/repo`），是否加入一个安装在 `origin` 的插件：一个来自同一寄存器，还是 OhMyGame 属于它自己的 npm 范围，现在它发布在 GitHub 上。其设置和赠款从同一来源结转。
 */
export function releaseJoins(origin: PluginOrigin | undefined, repository: string): boolean {
  if (origin?.type === "github") return origin.repository.toLowerCase() === repository.toLowerCase();
  // compat：自β.5.11起，从β.7和2026-12-30。 OhMyGame 的插件安装在@ohmygame npm 包的插件移动到其 GitHub 的发行。
  return origin?.type === "npm" && origin.package.startsWith("@ohmygame/") && (PLUGIN_NPM_REGISTRIES as readonly string[]).includes(origin.registry)
    && isOfficialRepository(repository);
}

/** 添加插件对话框获得软件包的地方。 `.tgz` 文件被上传，所以它不是其中之一。 */
export type PluginAddSource =
  /** 一个版本的市场列表，它只在市场签字时安装。 */
  | { type: "market"; id: string; version: string }
  | { type: "github"; url: string; commit?: string }
  /** `development`：每当文件更改时，目录都会再次添加。 */
  | { type: "directory"; path: string; development?: true };

/** 市场列表在 GitHub 上发布的插件，在其最新版本。 */
export interface MarketPlugin {
  id: string;
  version: string;
  displayName: string;
  description: string;
  /** 其所求所许可。 */
  asks: string[];
  /** 每一个项目中有多少个列出其明确贡献，多少个列出技能。 */
  adds: Record<string, number>;
  /** 应用知道哪些类别，以及它所显示的名称。 */
  categories?: PluginCategory[];
  /** 找到它时的单词，它的页面显示。 */
  keywords?: string[];
  /** 其添加的模型提供者和智能体的标题也读作搜索。 */
  names?: string[];
  /** 其模式提供者的制作，顺序为 `PROVIDER_KINDS`。 */
  providerKinds?: ProviderCapability[];
  /** 项目类型：不存在，是指每一种类型。 */
  appliesTo?: string[];
  beta?: boolean;
  longDescription?: string;
  /** 它的图标，在它的路径市场指数，它的 `/plugin-market/images` 读。 */
  icon?: string;
  /** 以他们路径的屏幕拍摄，与索引，读取相同的方式。 */
  screenshots?: Array<{ path: string; caption?: string }>;
  /** GitHub 的ID代表出版商，其avatar `/plugin-market/avatars/<id>` 读；只有在来源被验证时才有。 */
  avatar?: string;
  /** 上市版本公布时。 */
  publishedAt?: string;
  /** 当包子首次出版时。 */
  createdAt?: string;
  /** 上市版本的存档，以字节表示。 */
  size?: number;
  /**
   * 最新版本，当需要比这个版本更新的 OhMyGame 时。 `version` 将是这个应用可以运行的最新版本，或者在没有人可以运行的时候，也是同样的版本。
   */
  needsApp?: string;
  /** 其 GitHub 寄存器的页面。 */
  repository?: string;
  /** 主索引检查了寄存器的主人是插件的出版商。 */
  sourceVerified: boolean;
  /** 唯当源经验。 */
  stars?: number;
  featured: boolean;
  /** 它的索引来自，当它不是主要索引的时候；它的图片是从那里读来的。 */
  source?: string;
}

/** 一个版本发布维护者被封锁。 */
export interface MarketBlock {
  /** 其 GitHub 存储器， `owner/repo`。 */
  repository: string;
  /** 当索引上写时，版本所持有的插件；一个寄存器可以持有若干个。 */
  id?: string;
  version: string;
  reason: string;
}

export interface PluginMarketListing {
  /** `off`：没有设置索引。 `unavailable`：没有读不出来。 `stale`：最后一个，作为一个新的，是无法读的。 */
  status: "off" | "unavailable" | "ready" | "stale";
  plugins: MarketPlugin[];
  blocked: MarketBlock[];
  /** 每个指数读，主要指标第一，是否可以读。 */
  sources?: Array<{ url: string; status: "unavailable" | "ready" | "stale" }>;
}

/**
 * 其中市场插件下载的版本是。 `auto`： OhMyGame 的镜像先在中国大陆或中国大陆， GitHub 先在其他地方，然后是另一个。 `proxy`：人物的前缀在 GitHub 地址之前。
 */
export const PLUGIN_DOWNLOAD_SOURCES = ["auto", "github", "mirror", "proxy"] as const;
export type PluginDownloadSource = (typeof PLUGIN_DOWNLOAD_SOURCES)[number];

/** 市场从哪里读到，以及它的插件下载，正如发现的设置显示它。 */
export interface PluginMarketSettings {
  /** 主索引地址；没有市场时为空。 */
  index: string;
  /** 应用的地址默认读取。 */
  defaultIndex: string;
  /** 更多指数，在主索引之后。 */
  extra: string[];
  download: PluginDownloadSource;
  /** `proxy` 的前缀，当选择另一个源时保留；无源空。 */
  proxy: string;
}

/** 人先审查什么，然后再加一个包。 */
export interface PluginAddPreview {
  /** 同一个来源，被钉在读物上：市场版本或承诺。 */
  source?: PluginAddSource;
  /** 加上检查包仍然是这个。 */
  digest: string;
  id: string;
  version: string;
  displayName: string;
  description: string;
  appWide: boolean;
  asks: string[];
  /** 它添加的内容，如它的插件页所列出的。 */
  adds: StorePlugin["adds"];
  settings: boolean;
  /** 已经安装了版本，因此对话框可以说明添加这些版本会有什么作用。 */
  installedVersions: string[];
  /** 安装了版本：它要求的人还没有允许，唯一一个部分再次要求。 */
  newAsks?: string[];
  origin?: PluginOrigin;
}

export const PLUGIN_MANIFEST_PATH = ".ohmygame-plugin/plugin.json";
export const PLUGIN_ARCHIVE_MAX_ENTRIES = 5_000;
export const PLUGIN_ARCHIVE_MAX_BYTES = 50 * 1024 * 1024;
export const PLUGIN_SKILL_CONTENT_MAX_BYTES = 512 * 1024;
// 提及结束于白空或关闭的圆点， ASCII 或全宽。
const MENTION_END = "(?=$|[\\s.,!?;:)}\\]，。！？；：、）】》」』”’…])";
const PLUGIN_MENTION_PATTERN = /\[(@[^\]]+)\]\(plugin:\/\/([^@\s)]+)@([^\s)]+)\)/g;

export function pluginMentionToken(mention: Pick<PluginMention, "displayName">): string {
  return `@${mention.displayName.replace(/^@/, "")}`;
}

export function serializePluginMentions(prompt: string, mentions: readonly PluginMention[]): string {
  const tokens = pluginMentionTokens(mentions);
  if (!tokens) return prompt;
  return prompt.replace(tokens.pattern, (token) => {
    const mention = tokens.byToken.get(token)!;
    return `[${token}](plugin://${encodeURIComponent(mention.name)}@${encodeURIComponent(mention.marketplaceId)})`;
  });
}

/** 每个插件在提示中提及的位置， `end` 独占。 */
export function pluginMentionRanges(prompt: string, mentions: readonly PluginMention[]): Array<{ start: number; end: number; mention: PluginMention }> {
  const tokens = pluginMentionTokens(mentions);
  if (!tokens) return [];
  return [...prompt.matchAll(tokens.pattern)].map((match) => ({
    start: match.index,
    end: match.index + match[0].length,
    mention: tokens.byToken.get(match[0])!,
  }));
}

/** 插件上的快速剪切会提到，以显示每个。 */
export function splitPluginMentions(prompt: string, mentions: readonly PluginMention[]): Array<string | PluginMention> {
  const parts: Array<string | PluginMention> = [];
  let end = 0;
  for (const range of pluginMentionRanges(prompt, mentions)) {
    if (range.start > end) parts.push(prompt.slice(end, range.start));
    parts.push(range.mention);
    end = range.end;
  }
  if (end < prompt.length) parts.push(prompt.slice(end));
  return parts;
}

/** 较长的名字首先匹配，所以 `@Foo Bar` 不读作 `@Foo`。 */
function pluginMentionTokens(mentions: readonly PluginMention[]): { pattern: RegExp; byToken: Map<string, PluginMention> } | undefined {
  const ordered = uniquePluginMentions(mentions)
    .sort((left, right) => pluginMentionToken(right).length - pluginMentionToken(left).length);
  if (ordered.length === 0) return undefined;
  const byToken = new Map(ordered.map((mention) => [pluginMentionToken(mention), mention]));
  return { pattern: new RegExp(`(?:${[...byToken.keys()].map(escapeRegExp).join("|")})${MENTION_END}`, "g"), byToken };
}

export function hasPluginMentionToken(prompt: string, mention: Pick<PluginMention, "displayName">): boolean {
  return pluginTokenPattern(pluginMentionToken(mention)).test(prompt);
}

export function parsePluginMentions(prompt: string): { text: string; mentions: PluginMention[] } {
  const mentions: PluginMention[] = [];
  const text = prompt.replace(PLUGIN_MENTION_PATTERN, (match, label: string, encodedName: string, encodedMarketplaceId: string) => {
    try {
      const name = decodeURIComponent(encodedName);
      const marketplaceId = decodeURIComponent(encodedMarketplaceId);
      mentions.push({ name, marketplaceId, displayName: label.replace(/^@/, "") });
      return label;
    } catch {
      return match;
    }
  });
  return { text, mentions: uniquePluginMentions(mentions) };
}

function uniquePluginMentions(mentions: readonly PluginMention[]): PluginMention[] {
  return [...new Map(mentions.map((mention) => [`${mention.marketplaceId}:${mention.name}`, mention])).values()];
}

function pluginTokenPattern(token: string): RegExp {
  return new RegExp(`${escapeRegExp(token)}${MENTION_END}`, "g");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 插件添加的，用于其卡片的标记和浏览页的分类过滤器。 */
export type PluginContribution = "projectType" | "skills" | "mcp" | "service";

export interface PluginSkillContent {
  id: string;
  content: string;
}

const SemVerSchema = Type.String({
  pattern: "^(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)(?:-(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)(?:\\.(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$",
  maxLength: 256,
});

export const PluginIconSchema = Type.Object({
  type: Type.Literal("asset"),
  path: Type.String({ pattern: "^\\./(?!\\.\\.(?:/|$))(?!.*\\/\\.\\.(?:/|$))[^\\\\]+\\.(?:png|webp|svg)$", maxLength: 1000 }),
}, { additionalProperties: false });
export type PluginIcon = { type: "asset"; path: string };

export function isPluginIcon(value: unknown): value is PluginIcon {
  return Check(PluginIconSchema, value);
}

export interface PluginConfigurationField {
  type: "text" | "secret" | "path" | "boolean" | "select";
  label: string;
  description?: string;
  required?: boolean;
  default?: string | boolean;
  options?: string[];
}
export type PluginConfigurationValues = Record<string, string | boolean | null>;
export interface PluginConfigurationView {
  fields: Record<string, PluginConfigurationField>;
  values: Record<string, string | boolean>;
  configuredSecrets: string[];
  missing: string[];
}
export type McpServerDefinition = Record<string, unknown> & { command?: string; url?: string; disabled?: boolean };
export interface PluginMcpResult {
  status: "connected" | "failed" | "needs-auth";
  toolCount: number;
  message?: string;
  /** 在服务器启动前，需要填写的设置，由它们的标题。 */
  missingSettings?: string[];
  authorizationUrl?: string;
}

/** `@publisher/name` 插件的 npm 名称：抓取范围和名称。 */
export const NPM_PLUGIN_PACKAGE = /^@([a-z0-9-]+)\/([a-z0-9][a-z0-9._-]*)$/;

/**
 * 插件 ids 一种 npm 包可能持有：它的范围是 npm 担保的，所以是出版商， `ohmygame-plugin-` 可能领导名称，最后一个是要建议的名称，对于不能是插件的名称，未定义。
 */
export function npmPackagePluginIds(packageName: string): string[] | undefined {
  const match = NPM_PLUGIN_PACKAGE.exec(packageName);
  if (!match) return undefined;
  const [, scope, name] = match as unknown as [string, string, string];
  return [`${scope}/${name}`, `${scope}/${name.replace(/^ohmygame-plugin-/, "")}`];
}

export function isPluginVersion(value: unknown): value is string {
  return Check(SemVerSchema, value);
}

export function isNewerPluginVersion(candidate: string, current: string): boolean {
  const left = parsedVersion(candidate);
  const right = parsedVersion(current);
  if (!left || !right) return false;
  for (let index = 0; index < 3; index += 1) {
    if (left.core[index] !== right.core[index]) return left.core[index]! > right.core[index]!;
  }
  if (!left.prerelease || !right.prerelease) return !left.prerelease && Boolean(right.prerelease);
  const length = Math.max(left.prerelease.length, right.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const a = left.prerelease[index];
    const b = right.prerelease[index];
    if (a === b) continue;
    if (a === undefined || b === undefined) return b === undefined;
    const aNumber = /^\d+$/.test(a) ? Number(a) : undefined;
    const bNumber = /^\d+$/.test(b) ? Number(b) : undefined;
    if (aNumber !== undefined && bNumber !== undefined) return aNumber > bNumber;
    if (aNumber !== undefined || bNumber !== undefined) return bNumber !== undefined;
    return a > b;
  }
  return false;
}

function parsedVersion(value: string): { core: number[]; prerelease?: string[] } | undefined {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(value);
  return match ? {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    ...(match[4] ? { prerelease: match[4].split(".") } : {}),
  } : undefined;
}

/** 设置插件要求，如其设置页面显示。 */
export interface StorePluginSetting {
  name: string;
  type: "text" | "secret" | "path" | "boolean" | "select" | "json";
  title: string;
  description?: string;
  required?: boolean;
  options?: string[];
}

/** 一个已安装的插件版本（GET / plugin-store/plugins）。 */
export interface StorePlugin {
  /** `publisher/name`. */
  id: string;
  version: string;
  /** 随安装的软件包而变化，甚至在同一个版本。 */
  revision: string;
  displayName: string;
  description: string;
  /** 要求允许的，如 `network:api.example.com`。 */
  capabilities: string[];
  /** 人物的决定； `null` 之前的任何决定。 `enabled` false 停止它到处。 */
  grants: { enabled: boolean; allowed: string[]; everyProject?: boolean } | null;
  /** 船与应用，所以不能不安装。 */
  bundled: boolean;
  /** 从另一个寄存器安装的应用；可以解开它。 */
  preinstalled?: boolean;
  origin?: PluginOrigin;
  /** 为什么它的目录在开发中，在它最后一次改变时无法再次被添加。 */
  developmentError?: string;
  /** 在每个项目上，它都适合，除非一个项目关闭它。 */
  everyProject: boolean;
  /** 它太频繁地停止了它的扩展主机，所以它被关闭直到再次打开或 OhMyGame 重启。 */
  quarantined?: true;
  categories?: PluginCategory[];
  /** 找到它时的单词，它的页面显示。 */
  keywords?: string[];
  /** 还在检查真正的项目。 */
  beta?: boolean;
  icon?: PluginIcon;
  iconRevision?: string;
  /** 现于下。 */
  longDescription?: string;
  /** 提示它的页面报价来尝试它。 */
  examples: string[];
  /** 它的截图按顺序排列；每个截图都读自 `/plugins/:id/screenshots/:index`。 */
  screenshots?: Array<{ caption?: string }>;
  /** 项目类型：不存在，是指每一种类型。 */
  appliesTo?: string[];
  homepage?: string;
  settings: StorePluginSetting[];
  settingsView?: import("./plugin-settings.js").PluginSettingsView;
  /** 其检查现在可能进行，项目之外：进行，并允许它要求的（`PluginServices.settingsPlugin`）。 */
  runnable?: true;
  /** 它的 MCP 服务器，从它的设置测试：一个 HTTP 服务器的 URL 带有保存的设置，以及如何让每个服务器运行。 */
  mcpServers?: Array<{ id: string; title: string; url?: string; setup?: string; docs?: string }>;
  /** 其技能；每个 `id` 从 `/plugins/:id/skill-content` 读取其内容。 */
  skills: Array<{ id: string; name: string; description: string }>;
  /** 它只增加了模型提供者和智能体，无论项目启动，他们都加入应用本身。 */
  appOnly?: true;
  /** 其补充内容按标题分列；工具和技能被计算在内。 */
  adds: { projectTypes: string[]; panels: string[]; commands: string[]; mcpServers: string[]; modelProviders: string[]; agents: string[]; tools: number; skills: number; hooks?: string[]; instructions?: string };
}

/** 插件的设置页面显示什么；秘密只表示是否设置了。 */
export type StorePluginConfiguration = Record<
  string,
  | { type: Exclude<StorePluginSetting["type"], "secret">; value: string | boolean | null }
  | { type: "secret"; configured: boolean }
>;

/** 一个插件命令项目要约（GET / project /： id/plugin-commands）。 */
/** 插件添加的主题：主题符号的值，在暗，淡或两者兼有。 */
export interface PluginTheme {
  /** `publisher/name:theme`. */
  id: string;
  plugin: string;
  title: string;
  dark?: Record<string, string>;
  light?: Record<string, string>;
}

export interface ProjectPluginCommand {
  /** `publisher/name:command`. */
  id: string;
  plugin: string;
  title: string;
  slash?: string;
  slots: Array<{ slot: string; when?: string }>;
  run:
    | { prompt: string; skill?: string; insert?: boolean }
    | { tool: string; input?: unknown }
    | { openPanel: string; state?: unknown }
    | { openSettings: true }
    | { url: string }
    /** `build: "web"`：应用先为命令构建游戏。 `input`：其需要的 JSON Schema。 */
    | { native: string; input?: string; build?: "web" };
}

/** 画布节点项目插件添加（GET / project /： id/plugin-canvas）。 */
export interface ProjectCanvasNode {
  /** `publisher/name:node`. */
  id: string;
  plugin: string;
  /** 插件的名称，以被请求的语言。 */
  pluginName: string;
  title: string;
  description?: string;
  inputs: Array<{ id: string; title: string; accepts: CanvasNodeMedia; multiple?: boolean; optional?: boolean }>;
  params: PluginParamView[];
  output: CanvasNodeMedia;
}

/** 设置插件的画布节点或媒体模型，使用被请求的语言。 */
export interface PluginParamView {
  key: string;
  type: "text" | "number" | "boolean" | "select";
  title: string;
  description?: string;
  default?: string | number | boolean;
  /** 选择：发送的值，并显示标题。 */
  options?: Array<{ value: string; title: string }>;
  minimum?: number;
  maximum?: number;
}
export type CanvasNodeMedia = "image" | "text" | "audio" | "video" | "model";

/** 一个项目的插件会给"素材狂欢"添加什么？。 */
export interface ProjectPluginCanvas {
  nodes: ProjectCanvasNode[];
}

/** 项目插件添加的预览设备（GET / project /： id/plugin-preview）。 */
export interface ProjectPreviewDevice {
  /** `publisher/name:device`，作为项目 `previewViewport` 的名称。 */
  id: `${string}/${string}:${string}`;
  plugin: string;
  title: string;
  width: number;
  height: number;
}

/** 预览过滤器添加了项目插件。 */
export interface ProjectPreviewFilter extends PreviewColorFilter {
  /** `publisher/name:filter`. */
  id: string;
  plugin: string;
  title: string;
  /** 其系数从何而来。 */
  source: string;
}

/** 游戏板输入图项目插件添加，准备预览桥。 */
export interface ProjectInputMap {
  /** `publisher/name:map`. */
  id: string;
  plugin: string;
  title: string;
  map: GamepadKeyMap;
}

/** 项目的插件会给它的预览添加什么。 */
export interface ProjectPluginPreview {
  devices: ProjectPreviewDevice[];
  filters: ProjectPreviewFilter[];
  inputMaps: ProjectInputMap[];
}

/** 转动外的项目中某个插件有所改变（GET / project/： id/plugin-changes）。 */
export interface ProjectPluginChange {
  id: string;
  plugin: string;
  action: string;
  title: string;
  changed: string[];
  at: string;
  undone?: boolean;
  failed?: string;
  /** 记录在事实之后，因此可能进行其他修改。 */
  late?: boolean;
  /** 小兰，但还没有记录，所以还不能撤销。 */
  unrecorded?: boolean;
  /** 在用户清除项目文件历史之前完成，因此无法再被撤销。 */
  cleared?: boolean;
}

/** 一个安装插件来自的更新软件包：市场最新版本，或者在其 GitHub 分支或标签上新承诺。 */
export interface PluginSourceUpdate {
  id: string;
  /** 市场版本，或者说 GitHub 的承诺，它会读。 */
  version?: string;
  commit?: string;
  /** 读取并审查“ 添加” 插件对话框，如任何软件包。 */
  source: PluginAddSource;
}

/** 插件日志的一行：它的原生代码打印的，或者它的一些失败的东西。 */
export interface PluginLogEntry {
  /** ISO 时间。 */
  at: string;
  level: "info" | "warn" | "error";
  /** `native`：它的代码打印出来； `call`：一个工具，命令或钩子失败； `host`：它的扩展主机停止； `mcp`：一个 MCP 服务失败； `panel`：一个页面击中一个未被捕获的错误。 */
  source: "native" | "call" | "host" | "mcp" | "panel";
  text: string;
}

/** 插件的日志，证书被编辑，是否被隔离。 */
export interface PluginLogView {
  entries: PluginLogEntry[];
  /** 它经常停止其扩展主机；它一直关闭，直到再次打开或 OhMyGame 重新启动。 */
  quarantined: boolean;
}

/** 什么样的软件会取消一个版本的设置，或者插件的每个版本，都会删除和离开。 */
export interface PluginUninstallPreview {
  /** 之后没有版本，所以它的许可也随之取消。 */
  last: boolean;
  /** 保存的设置和签名与上一个版本一起删除，除非保留。 */
  settings: number;
  /** 其数据目录的大小，除非保留，随上一个版本一起删除。 */
  dataBytes: number;
  /** 记录显示它留在项目中；无法完全完成不会触摸它们。 */
  projectFiles: string[];
  /** 使用已删除的版本，停止运行的项目。 */
  projects: string[];
}

/** 用于项目插件工作表的插件，仅一个项目可看到它。 */
export interface ProjectPluginItem {
  id: string;
  displayName: string;
  description: string;
  /** 如果有的话，已安装的版本。 */
  version: string;
  /** 此项目使用的版本；关闭时不在此列。 */
  used?: string;
  /** 提供项目的类型，所以它保持。 */
  providesType: boolean;
  /** 在每个项目中，它都符合插件页面上设定的设置。 */
  everyProject: boolean;
  /** 单在这里，因为目录有文件它的 `activation` 名称，例如一个 Unity 项目'。 */
  detected?: true;
  /** 拥有游戏面板的 `game.start` 槽的命令，就像引擎插件一样。 */
  startsGame?: true;
  icon?: PluginIcon;
  iconRevision?: string;
  /** 项目携带了自己的 `.ohmygame/plugins/` 副本，此处用代替安装的副本。 */
  copy?: true;
  /** 安装的版本可以复制到项目中，或者复制到其副本上。 */
  canCopy?: true;
  /** 这里的插件为何没有运行。 `invalid` 是应用不能使用的副本；见 `issues`。 */
  status?: "active" | "not-installed" | "incompatible" | "disabled" | "not-applicable" | "needs-consent" | "invalid";
  /** `invalid` 副本有什么问题？ */
  issues?: string[];
  /** 要求允许的，如 `network:api.example.com`。 */
  capabilities: string[];
  /** 此人允许安装时要求的。 */
  consented: boolean;
  /** 它给项目智能体的技巧名称，而它运行在这里：它的复制品，如果项目有。 */
  skills?: string[];
}

export interface ProjectPluginsView {
  /** 每个适合项目的插件，以及它的任何文件要求；该类型先是插件。 */
  plugins: ProjectPluginItem[];
}
