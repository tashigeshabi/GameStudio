import { Fragment, useRef, type ReactNode } from "react";
import type { PluginCategory } from "@/shared/plugins/plugin-manifest.js";
import type { ProviderCapability } from "@/shared/contracts/contracts.js";
import { PROVIDER_KINDS, type MarketPlugin } from "@/shared/plugins/plugins.js";
import { language, t } from "@/renderer/i18n.js";
import { isGatewayPlugin, pluginRoles, type PluginRole, type PluginRoleFacts } from "@/shared/plugins/plugin-roles.js";
import type { PluginsSection } from "@/renderer/app/routes.js";
import { isOfficialPlugin, MarketPluginCard, marketSearchText, pluginPublisherName } from "./plugin-catalog.js";
import { Button, Empty } from "@/renderer/ui/index.js";

// 发现：市场上的每一个插件，按其成份分组，在一组内按其成份分组。
// 一个组来自表上添加的（`plugin-roles.ts`）：引擎，智能体， AI 型号，或工具。
// 工具然后按其作者所选择的类别进行，这些类别是通用的（`PLUGIN_CATEGORIES`），所以列表不遵循市场今天拥有的插件；一个部分市场没有任何内容，没有显示。
// 一个插件可以分几个部分，因为制作图像和声音的模型服务同时存在于两个部分，或者一个为其模型配有技能的模型也是一个艺术工具。

type GroupId = "engine" | "agent" | "models" | "create" | "ship" | "connect" | "more";
type SectionId = Exclude<PluginsSection, GroupId | "featured">;

interface Section {
  id: SectionId;
  /** AI 型号：网关，或制作同类的服务。 */
  gateway?: true;
  kinds?: readonly ProviderCapability[];
  /** 工具：将一个放在此处的类别； `uncategorized` 取无类别的工具。 */
  category?: PluginCategory;
  uncategorized?: true;
  /** What search also finds it by, in both languages, so "配音" finds the plugins that say "speech". */
  words: readonly string[];
}

interface Group {
  id: GroupId;
  role: PluginRole;
  sections: readonly Section[];
  words: readonly string[];
}

/** 副列表排列顺序的组有它们，每个组有它的章节，按游戏制作顺序排列。 */
const GROUPS: readonly Group[] = [
  { id: "engine", role: "engines", sections: [], words: ["引擎", "平台", "小游戏", "engine", "platform", "minigame"] },
  { id: "agent", role: "agents", sections: [], words: ["智能体", "编程", "agent", "coding", "cli"] },
  { id: "models", role: "models", words: ["模型", "大模型", "model", "ai"], sections: [
    { id: "models-gateway", gateway: true, words: ["网关", "聚合", "多家", "gateway", "aggregator", "router"] },
    { id: "models-language", kinds: ["language"], words: ["语言", "对话", "llm", "chat", "text"] },
    { id: "models-image", kinds: ["image"], words: ["生图", "图片", "图像", "绘画", "image"] },
    { id: "models-video", kinds: ["video"], words: ["视频", "video"] },
    { id: "models-audio", kinds: ["audio"], words: ["声音", "音频", "配音", "语音", "音效", "音乐", "tts", "voice", "speech", "sound", "audio", "music", "sfx"] },
    { id: "models-3d", kinds: ["3d"], words: ["3d", "建模", "mesh", "glb"] },
  ] },
  { id: "create", role: "tools", words: ["创作", "素材", "资源", "create", "asset"], sections: [
    { id: "create-art", category: "art", words: ["美术", "像素", "贴图", "精灵", "立绘", "pixel", "art", "sprite", "texture", "drawing"] },
    { id: "create-3d", category: "3d", words: ["3d", "建模", "网格", "mesh"] },
    { id: "create-audio", category: "audio", words: ["声音", "音频", "音效", "音乐", "sound", "audio", "music"] },
    { id: "create-video", category: "video", words: ["视频", "过场", "video", "cutscene", "clip"] },
    { id: "create-design", category: "design", words: ["关卡", "玩法", "地图", "策划", "level", "map", "tilemap", "gameplay"] },
    { id: "create-story", category: "story", words: ["剧情", "文本", "对话", "翻译", "story", "dialogue", "narrative", "translation"] },
    { id: "create-templates", category: "templates", words: ["模板", "预设", "template", "preset", "starter"] },
  ] },
  { id: "ship", role: "tools", words: ["上线"], sections: [
    { id: "ship-testing", category: "testing", words: ["测试", "调试", "test", "debug", "qa"] },
    { id: "ship-publishing", category: "publishing", words: ["发布", "上架", "导出", "publish", "release", "export"] },
    { id: "ship-online", category: "online", words: ["联机", "排行", "存档", "运营", "广告", "multiplayer", "online", "leaderboard", "analytics"] },
  ] },
  { id: "connect", role: "tools", words: [], sections: [
    { id: "connect-workflow", category: "workflow", words: ["工作流", "流程", "workflow"] },
    { id: "connect-integration", category: "integration", words: ["连接", "集成", "消息", "机器人", "integration", "connect", "bot", "message"] },
  ] },
  { id: "more", role: "tools", words: [], sections: [
    { id: "more-theme", category: "theme", words: ["外观", "主题", "配色", "theme", "appearance"] },
    { id: "more-learning", category: "learning", words: ["教学", "教程", "课程", "learning", "tutorial", "course"] },
    { id: "other", uncategorized: true, words: [] },
  ] },
];

const groupOf = (id: DiscoverShelf): Group | undefined =>
  GROUPS.find((group) => group.id === id || group.sections.some((section) => section.id === id));

/**
 * 功能等待市场选择完成：关闭时，索引的 `featured` 既不添加该部分，也不移动插件。打开它既可以带回。
 */
const SHOW_FEATURED = false;

/**
 * 组顺序，第一个插件在：安装后列出每个插件一次，在组发现下先列出它。
 */
export const DISCOVER_GROUPS: readonly GroupId[] = GROUPS.map((group) => group.id);
export function discoverGroupOf(facts: PluginRoleFacts): GroupId {
  const role = pluginRoles(facts)[0] ?? "tools";
  return GROUPS.find((group) => group.role === role
    && (role !== "tools" || group.sections.some((section) => section.category && facts.categories?.includes(section.category))))?.id ?? "more";
}

/**
 * 插件是否在组的区段：当一个和每个类型下，Gateways中的模型服务，它命名的每个类别下的一个工具。
 */
function inSection(plugin: MarketPlugin, group: Group, section: Section): boolean {
  // 其他的则把其他的无所作为，作为一个没有类别或模型服务的工具，市场不说这种服务。
  if (section.uncategorized) return !GROUPS.some((other) => other.sections.length
    ? other.sections.some((item) => !item.uncategorized && inSection(plugin, other, item))
    : pluginRoles(plugin).includes(other.role));
  if (!pluginRoles(plugin).includes(group.role)) return false;
  if (section.gateway) return isGatewayPlugin(plugin.categories);
  if (section.kinds) return section.kinds.some((kind) => plugin.providerKinds?.includes(kind));
  return Boolean(section.category && plugin.categories?.includes(section.category));
}

/** 搜索名称组合或区域按其单词，或一个开头。 */
const names = (query: string, words: readonly string[]) =>
  words.some((word) => query.includes(word) || (query.length >= 2 && word.startsWith(query)));

/** 先是特色，依市场顺序，然后是名；在一类的一节，门户最后。 */
function ordered(plugins: readonly MarketPlugin[], gatewaysLast = false): MarketPlugin[] {
  const featured = SHOW_FEATURED ? plugins.filter((plugin) => plugin.featured) : [];
  const last = (plugin: MarketPlugin) => gatewaysLast && isGatewayPlugin(plugin.categories) ? 1 : 0;
  return [...featured, ...plugins.filter((plugin) => !featured.includes(plugin))
    .sort((a, b) => last(a) - last(b) || a.displayName.localeCompare(b.displayName, language))];
}

type Shelf = { id: PluginsSection; plugins: MarketPlugin[] };

/**
 * 按组和区块划分的市场，每个区块都有里面的东西，还有什么搜索的叶子，空的包括了这些，这样边列表就可以在搜索时给它们灰色。
 */
export function discoverGroups(plugins: readonly MarketPlugin[], query: string): Array<Shelf & { id: GroupId; sections: Shelf[] }> {
  return GROUPS.map((group) => {
    const named = Boolean(query) && names(query, group.words);
    const matches = (plugin: MarketPlugin, section?: Section) =>
      !query || named || (section ? names(query, section.words) : false) || marketSearchText(plugin).includes(query);
    const sections = group.sections.map((section) => ({
      id: section.id,
      plugins: ordered(plugins.filter((plugin) => inSection(plugin, group, section) && matches(plugin, section)), Boolean(section.kinds)),
    }));
    const all = group.sections.length ? [...new Set(sections.flatMap((section) => section.plugins))]
      : plugins.filter((plugin) => pluginRoles(plugin).includes(group.role) && matches(plugin));
    return { id: group.id, plugins: ordered(all), sections };
  });
}

/**
 * 如何告诉一张牌，除了邻居之外：它不是 OhMyGame 's的，是属于谁的，是门户，它是不止一种或门户的，是怎样制作的。
 */
export function marketFact(plugin: MarketPlugin): string | undefined {
  const kinds = PROVIDER_KINDS.filter((kind) => plugin.providerKinds?.includes(kind));
  const gateway = isGatewayPlugin(plugin.categories) && kinds.length > 0;
  return [
    ...(isOfficialPlugin(plugin.id) ? [] : [`${t("pluginCatalog.community")} · ${pluginPublisherName(plugin.id)}`]),
    ...(gateway ? [t("pluginCatalog.gateway")] : []),
    ...(gateway || kinds.length > 1 ? [kinds.map((kind) => t(`capability.${kind}`)).join(" · ")] : []),
  ].join(" · ") || undefined;
}

/** 发现显示的是：一个区域，一个组，或者全。 */
export type DiscoverShelf = PluginsSection | "all";

/**
 * 所有显示到每个组的这么多，还有一条进入其余部分的路：两行四分之一的宽页。一个更窄的网格显示的只有 SHELF_NARROW (两行三分三分），因此其各行保持整齐（plugins.css）。
 */
const SHELF = 8;
const SHELF_NARROW = 6;

/** 一节名称表示其组，如" AI 模型 ・ 图像"中，无论它处于哪个单独位置。 */
function shelfLabel(id: DiscoverShelf): string {
  const group = groupOf(id);
  if (!group || group.id === id) return t(`pluginCatalog.sections.${id}`);
  return `${t(`pluginCatalog.sections.${group.id}`)} · ${t(`pluginCatalog.sections.${id as SectionId}`)}`;
}

/**
 * 组或部分在段落中显示什么：组按其部分，每个插件一次，在第一个（Gateways下的一个网关），或一个部分。
 */
function shelfContent(groups: ReturnType<typeof discoverGroups>, shelf: DiscoverShelf): Shelf[] {
  const group = groups.find((item) => item.id === shelf);
  if (!group) return groups.flatMap((item) => item.sections).filter((section) => section.id === shelf);
  // 一个单节，有任何东西的，就当作自己显示。
  if (group.sections.filter((section) => section.plugins.length).length < 2) return [group];
  return onceEach(group.sections);
}

/** 每个插件一次，在第一个架子上。 */
function onceEach(shelves: readonly Shelf[]): Shelf[] {
  const seen = new Set<string>();
  return shelves.map((shelf) => ({ ...shelf, plugins: shelf.plugins.filter((plugin) => {
    if (seen.has(plugin.id)) return false;
    seen.add(plugin.id);
    return true;
  }) })).filter((shelf) => shelf.plugins.length);
}

/** 每个组中都少有：先是上面没有的，然后是前面的，所以没有一个组被排除在外。 */
function firstFew(shelves: readonly Shelf[]): Shelf[] {
  const seen = new Set<string>();
  return shelves.filter((shelf) => shelf.plugins.length).map((shelf) => {
    const fresh = shelf.plugins.filter((plugin) => !seen.has(plugin.id)).slice(0, SHELF);
    const again = shelf.plugins.filter((plugin) => seen.has(plugin.id)).slice(0, SHELF - fresh.length);
    const picked = new Set([...fresh, ...again]);
    for (const plugin of fresh) seen.add(plugin.id);
    return { ...shelf, plugins: shelf.plugins.filter((plugin) => picked.has(plugin)) };
  });
}

/**
 * 发现牌：一张All和组的侧面列表，一组打开其各部分，以及所选的。所有都显示每个组中有几个，并有一条进入其余部分的路；一组显示其各部分和部分的全部。搜索会缩小其中任何一个部分，并显示它留下的空白部分的灰色。
 */
export function DiscoverView({ plugins, installed, query, shelf, onShelf, onOpen }: {
  plugins: readonly MarketPlugin[];
  installed: ReadonlySet<string>;
  /** 页面搜索小写。 */
  query: string;
  shelf: DiscoverShelf;
  onShelf: (shelf: DiscoverShelf) => void;
  onOpen: (id: string) => void;
}): ReactNode {
  const main = useRef<HTMLDivElement>(null);
  const groups = discoverGroups(plugins, query);
  // 所选的一组打开它的片段；其他部分各保留一行。
  const openGroup = groupOf(shelf)?.id;
  // 搜索列表每对比赛一次；否则每组中有几个，其余的则由该组负责。
  const shown = shelf === "all" ? (query ? onceEach(groups) : firstFew(groups)) : shelfContent(groups, shelf);
  if (!groups.some((group) => group.plugins.length)) return <Empty title={t("plugins.noMatch")} />;
  const pick = (next: DiscoverShelf) => {
    onShelf(next);
    // 架子从顶部开始，不论它被卷到哪里。
    main.current?.closest<HTMLElement>(".sidebar-page")?.scrollTo({ top: 0 });
  };
  const cards = (list: readonly MarketPlugin[]) => <div className={`plugins-grid${shelf === "all" && !query ? " is-preview" : ""}`}>
    {list.map((plugin) => <MarketPluginCard key={plugin.id} plugin={plugin} installed={installed.has(plugin.id)} fact={marketFact(plugin)} onOpen={() => onOpen(plugin.id)} />)}
  </div>;
  const everything = groups.flatMap((group) => [group, ...group.sections]);
  const count = (id: DiscoverShelf) => id === "all" ? new Set(groups.flatMap((group) => group.plugins.map((plugin) => plugin.id))).size
    : everything.find((item) => item.id === id)?.plugins.length ?? 0;
  // 副列表中不包含市场里什么也没有；搜索灰烬中留下的空洞。
  const present = new Set(discoverGroups(plugins, "").flatMap((group) => [group, ...group.sections]).filter((item) => item.plugins.length).map((item) => item.id));
  const item = (id: DiscoverShelf, nested = false, within = false) =>
    <button key={id} type="button" className="plugins-rail-item" data-nested={nested ? "true" : undefined}
      data-within={within ? "true" : undefined} disabled={!count(id)}
      aria-current={id === shelf ? "true" : undefined} onClick={() => { if (shelf !== id) pick(id); }}>
      <span className="plugins-rail-label">{nested ? t(`pluginCatalog.sections.${id as SectionId}`) : shelfLabel(id)}</span>
      {id === "featured" ? null : <span className="plugins-rail-count">{count(id)}</span>}
    </button>;
  return <div className="plugins-browse">
    <nav className="plugins-rail" aria-label={t("pluginCatalog.categoriesLabel")}>
      {item("all")}
      {GROUPS.filter((group) => present.has(group.id)).map((group) => {
        const sections = group.sections.filter((section) => present.has(section.id));
        const open = sections.length > 1 && openGroup === group.id;
        return <Fragment key={group.id}>
          {item(group.id, false, open && shelf !== group.id)}
          {open ? <div className="plugins-rail-sections" role="group" aria-label={t(`pluginCatalog.sections.${group.id}`)}>
            {sections.map((section) => item(section.id, true))}
          </div> : null}
        </Fragment>;
      })}
    </nav>
    <div ref={main} className="plugins-browse-main">
      {shown.length ? shown.map((section) => <section key={section.id} className="plugins-section" aria-label={shelfLabel(section.id)}>
        <div className="plugins-section-head">
          <h2>{shelf === section.id || shelf === "all" ? shelfLabel(section.id) : t(`pluginCatalog.sections.${section.id as SectionId}`)}</h2>
          {/* 狭长的网格隐藏了过去 SHELF_NARROW 的东西，所以从那里进入剩下的路。 */}
          {shelf === "all" && count(section.id) > Math.min(section.plugins.length, SHELF_NARROW) ? <Button variant="ghost" size="sm" onClick={() => pick(section.id)}>
            {t("pluginCatalog.showAllInSection", { count: count(section.id) })}
          </Button> : null}
        </div>
        {section.plugins.length ? cards(section.plugins) : <Empty title={t("plugins.noMatch")} />}
      </section>) : <Empty title={t("plugins.noMatch")} />}
    </div>
  </div>;
}

/**
 * 发现插件的顺序是打开一个插件，通过它们：显示的区段，或每个组一次。
 */
export function discoverSequence(plugins: readonly MarketPlugin[], query: string, shelf: DiscoverShelf): string[] {
  const groups = discoverGroups(plugins, query);
  return (shelf === "all" ? onceEach(groups) : shelfContent(groups, shelf)).flatMap((section) => section.plugins.map((plugin) => plugin.id));
}
