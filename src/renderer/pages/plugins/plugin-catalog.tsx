import { useEffect, useState, type ReactNode } from "react";
import { PROJECT_TYPE_IDS, type ProjectType } from "@/shared/contracts/contracts.js";
import { OHMYGAME_PUBLISHER, PLUGIN_CATEGORIES, type PluginCategory } from "@/shared/plugins/plugin-manifest.js";
import type { MarketPlugin } from "@/shared/plugins/plugins.js";
import { PLUGIN_PROJECT_KINDS } from "@/shared/project/project-runtime.js";
import { readPluginMarketAvatar, readPluginMarketImage } from "@/renderer/api/api.js";
import { language, t } from "@/renderer/i18n.js";
import { ExternalLink } from "@/renderer/icons.js";
import { PluginMonogram } from "@/renderer/features/plugin/plugin-icons.js";
import { formatBytes } from "@/renderer/utils/format-bytes.js";
import { PluginMarks } from "@/renderer/features/plugin/plugin-marks.js";
import { PluginCapabilityList } from "@/renderer/features/plugin/plugin-consent-dialog.js";
import { PluginAddsList, PluginHead, type PluginAddRow } from "@/renderer/features/plugin/plugin-summary.js";
import { projectTypeLabel } from "@/renderer/features/project/project-types.js";
import { useReadyRuntimeGeneration } from "@/renderer/features/desktop/runtime-connection.js";
import { Button, Chip, Dialog } from "@/renderer/ui/index.js";

// 插件页显示市场的内容：类别插件名称，以及市场的卡片和页。Discover 的章节在 plugin-discover.tsx 中。

/** 插件的分类，这个应用知道，而 `other` 则没有命名它们。 */
export type CatalogCategory = PluginCategory | "other";

const known = (categories: readonly string[] | undefined) =>
  (categories ?? []).filter((category): category is PluginCategory => (PLUGIN_CATEGORIES as readonly string[]).includes(category));

export const categoryLabel = (category: CatalogCategory) => t(`pluginCatalog.categories.${category}`);

/** 搜索内容是市场插件：它的名称，描述，ID，关键词以及它根据名称添加的内容。 */
export function marketSearchText(plugin: MarketPlugin): string {
  return [plugin.displayName, plugin.description, plugin.id, ...(plugin.keywords ?? []), ...(plugin.names ?? [])].join(" ").toLowerCase();
}

/** 插件的关键字；页面可以搜索时，每个搜索自己。 */
export function PluginKeywords({ keywords, onSearch }: { keywords: readonly string[]; onSearch?: ((keyword: string) => void) | undefined }): ReactNode {
  return <span className="plugin-keywords">
    {keywords.map((keyword) => onSearch
      ? <button key={keyword} type="button" className="ui-chip ui-chip-outline plugin-keyword" title={t("pluginCatalog.searchKeyword", { keyword })}
        onClick={() => onSearch(keyword)}><span className="ui-chip-label">{keyword}</span></button>
      : <Chip key={keyword} outline>{keyword}</Chip>)}
  </span>;
}

/** OhMyGame 发布：市场只从自己的 GitHub 发布中取出出版商。 */
export const isOfficialPlugin = (id: string) => id.startsWith(`${OHMYGAME_PUBLISHER}/`);

export function pluginPublisherName(id: string): string {
  return `@${id.split("/")[0]}`;
}

/**
 * 图像插件的市场列表（它的图标，它的截图），通过守护进程从索引旁边读取，因为地址 `img` 可以显示： undefined 在读时， null 表示一个无法读取。
 */
export function useMarketImages(role: "icon" | "screenshot", source: string | undefined, paths: readonly (string | undefined)[]): (string | null | undefined)[] {
  const generation = useReadyRuntimeGeneration();
  const [urls, setUrls] = useState<(string | null | undefined)[]>([]);
  const key = [role, source ?? "", ...paths].join("\n");
  useEffect(() => {
    setUrls([]);
    const controller = new AbortController();
    const made: string[] = [];
    void Promise.all(paths.map((path) => path
      ? readPluginMarketImage(path, role, source, controller.signal).then((blob) => {
        const url = URL.createObjectURL(blob);
        made.push(url);
        return url;
      }, () => null)
      : null))
      .then((next) => { if (!controller.signal.aborted) setUrls(next); });
    return () => {
      controller.abort();
      for (const url of made) URL.revokeObjectURL(url);
    };
  }, [key, generation]);
  return urls;
}

/** 由 GitHub id 制作的Avatars，读一次运行：许多插件共用一个出版商。 */
const avatars = new Map<string, Promise<string | null>>();
/** 现在每个阿凡达显示多少张牌；屏幕上一张牌从不丢掉。 */
const avatarUsers = new Map<string, number>();
const AVATAR_CACHE_LIMIT = 200;

function useMarketAvatar(id: string | undefined): string | null | undefined {
  const generation = useReadyRuntimeGeneration();
  const [url, setUrl] = useState<string | null | undefined>(id ? undefined : null);
  useEffect(() => {
    if (!id) return setUrl(null);
    // 而不是最后的出版商的脸而这个家伙的负荷。
    setUrl(undefined);
    let read = avatars.get(id);
    if (!read) {
      read = readPluginMarketAvatar(id).then((blob) => URL.createObjectURL(blob), () => {
        // 下次卡片显示后又试了一次。
        avatars.delete(id);
        return null;
      });
      avatars.set(id, read);
      if (avatars.size > AVATAR_CACHE_LIMIT)
        for (const [oldest, old] of avatars) {
          if (oldest === id || avatarUsers.get(oldest)) continue;
          avatars.delete(oldest);
          void old.then((made) => { if (made) URL.revokeObjectURL(made); });
          break;
        }
    }
    avatarUsers.set(id, (avatarUsers.get(id) ?? 0) + 1);
    let live = true;
    void read.then((next) => { if (live) setUrl(next); });
    return () => {
      live = false;
      const users = (avatarUsers.get(id) ?? 1) - 1;
      if (users > 0) avatarUsers.set(id, users);
      else avatarUsers.delete(id);
    };
  }, [id, generation]);
  return url;
}

/** 市场插件自己的图标，作为安装的瓷砖显示，或第一个字母。 */
export function MarketTile({ plugin, large = false }: { plugin: MarketPlugin; large?: boolean }): ReactNode {
  const [icon] = useMarketImages("icon", plugin.source, [plugin.icon]);
  const size = large ? 40 : 24;
  return <span className={`plugin-tile${large ? " plugin-tile-large" : ""}`}>
    {icon ? <img className="plugin-icon-image" src={icon} width={size} height={size} alt="" aria-hidden="true" />
      // 当图标加载时，瓦片保持空格，而不是闪烁一个字母。
      : plugin.icon && icon === undefined ? null : <PluginMonogram id={plugin.id} name={plugin.displayName} size={size} />}
  </span>;
}

/** 发布市场插件的，在索引有其 GitHub avatar之后，可以读取。 */
function Publisher({ plugin }: { plugin: MarketPlugin }): ReactNode {
  const avatar = useMarketAvatar(plugin.avatar);
  return <span className="plugin-publisher">
    {avatar ? <img src={avatar} alt="" aria-hidden="true" /> : null}
    {pluginPublisherName(plugin.id)}
  </span>;
}

/** 官方和Beta在它的页面上；一张卡只表示安装了。 */
function MarketBadges({ plugin, installed = false, card = false }: { plugin: MarketPlugin; installed?: boolean; card?: boolean }): ReactNode {
  return <PluginMarks official={!card && isOfficialPlugin(plugin.id)} marks={[!card && plugin.beta && "beta", installed && "installed"]} />;
}

/**
 * 市面上的一个插件，作为打开其页面的整张卡片：它的图标，名称，当是时安装，它做什么的两行，以及当有事情的时候，它分明的一行。
 */
export function MarketPluginCard({ plugin, installed = false, fact, onOpen }: {
  plugin: MarketPlugin;
  installed?: boolean;
  fact?: string | undefined;
  onOpen: () => void;
}): ReactNode {
  return <article className="plugin-card">
    <button className="plugin-card-link" type="button" onClick={onOpen}>
      <MarketTile plugin={plugin} />
      <span className="plugin-card-text">
        <strong>
          <span className="plugin-card-name">{plugin.displayName}</span>
          <MarketBadges plugin={plugin} installed={installed} card />
        </strong>
        <small>{plugin.description}</small>
        {fact ? <span className="plugin-card-fact">{fact}</span> : null}
      </span>
    </button>
  </article>;
}

/** 屏幕截图在滚动的行中；一个打开更大的。 */
export function PluginScreenshots({ shots }: { shots: readonly { src: string; caption?: string }[] }): ReactNode {
  const [open, setOpen] = useState<number>();
  const shown = open === undefined ? undefined : shots[open];
  if (!shots.length) return null;
  return <section className="plugin-shots" aria-label={t("pluginCatalog.screenshots")}>
    <div className="plugin-shots-row">
      {shots.map((shot, index) => <figure key={`${index}:${shot.src}`} className="plugin-shot">
        <button type="button" onClick={() => setOpen(index)} aria-label={shot.caption ?? t("pluginCatalog.screenshotNumber", { number: index + 1 })}>
          <img src={shot.src} alt="" loading="lazy" />
        </button>
        {shot.caption ? <figcaption>{shot.caption}</figcaption> : null}
      </figure>)}
    </div>
    <Dialog open={Boolean(shown)} size="lg" onClose={() => setOpen(undefined)}
      title={shown?.caption ?? t("pluginCatalog.screenshotNumber", { number: (open ?? 0) + 1 })}>
      {shown ? <img className="plugin-shot-large" src={shown.src} alt="" /> : null}
    </Dialog>
  </section>;
}

/**
 * 项目在此按其名称分别输入一个插件名称。应用拥有的插件类型（Godot） 使用该名称；插件的代号之后，另一插件的代号。
 */
export function appliesToLabels(appliesTo: readonly string[] | undefined): string[] {
  const kinds: Record<string, string> = PLUGIN_PROJECT_KINDS;
  // 类型由id分辨，所以两个插件的 `level` 类型保留两个；一个应用的自名出现过一次。
  const types = new Set((appliesTo ?? []).map((type) => Object.keys(kinds).find((kind) => kinds[kind] === type) ?? type));
  return [...types].map((app) => (PROJECT_TYPE_IDS as readonly string[]).includes(app) ? projectTypeLabel(app as ProjectType) : app.slice(app.indexOf(":") + 1));
}

/** 市场插件添加的是什么，每个插件有多少个；这种应用不知道的种类被忽略了。 */
function marketAddRows(adds: Record<string, number>): PluginAddRow[] {
  const labels: Record<string, string> = {
    projectTypes: t("pluginStore.addsType"),
    panels: t("pluginStore.addsPanel"),
    commands: t("pluginStore.addsCommand"),
    mcpServers: t("pluginStore.addsMcpServer"),
    providers: t("pluginStore.addsModelProvider"),
    agents: t("pluginStore.addsAgent"),
    tools: t("pluginStore.tools"),
    skills: t("plugins.skills"),
    themes: t("pluginCatalog.adds.themes"),
    canvasNodes: t("pluginCatalog.adds.canvasNodes"),
    previewDevices: t("pluginCatalog.adds.previewDevices"),
    previewFilters: t("pluginCatalog.adds.previewFilters"),
    inputMaps: t("pluginCatalog.adds.inputMaps"),
  };
  return Object.entries(labels).flatMap(([key, kind]) => (adds[key] ? [{ id: key, kind, title: String(adds[key]) }] : []));
}

/**
 * 一个没有安装的市场插件，在同一页上，一个安装的插件有：它的名称，是什么，它首先得到的，然后它的截图和描述，它添加和要求的，在旁边是相同的信息卡，有它的版本，大小和日期。
 */
export function MarketPluginPage({ plugin, getDisabled, onGet, onSearch }: {
  plugin: MarketPlugin;
  getDisabled?: boolean;
  onGet: () => void;
  /** 搜索市场中一个关键词。 */
  onSearch?: (keyword: string) => void;
}): ReactNode {
  const compact = new Intl.NumberFormat(language, { notation: "compact" });
  const rows = marketAddRows(plugin.adds);
  const categories = known(plugin.categories);
  const worksWith = appliesToLabels(plugin.appliesTo);
  const date = (value: string | undefined) => {
    const time = value ? new Date(value) : undefined;
    return time && !Number.isNaN(time.getTime()) ? time.toLocaleDateString(language, { year: "numeric", month: "short", day: "numeric" }) : undefined;
  };
  const updated = date(plugin.publishedAt);
  const created = date(plugin.createdAt);
  const shots = useMarketImages("screenshot", plugin.source, (plugin.screenshots ?? []).map((shot) => shot.path));
  return <div className="plugin-page">
    <PluginHead tile={<MarketTile plugin={plugin} large />} title={plugin.displayName} description={plugin.description}
      badges={<MarketBadges plugin={plugin} />}>
      <div className="plugin-head-actions">
        {/* 其版本都没有在这个应用上运行，所以添加后会被拒绝。 */}
        <Button variant="primary" disabled={getDisabled || plugin.needsApp === plugin.version} onClick={onGet}>{t("pluginCatalog.get")}</Button>
      </div>
    </PluginHead>
    <PluginScreenshots shots={(plugin.screenshots ?? []).flatMap((shot, index) => {
      const src = shots[index];
      return src ? [{ src, ...(shot.caption ? { caption: shot.caption } : {}) }] : [];
    })} />
    <div className="plugin-layout">
      <div className="plugin-main">
        {plugin.longDescription ? <p className="plugin-long">{plugin.longDescription}</p> : null}
        {rows.length ? <section className="plugins-section" aria-label={t("pluginStore.adds")}>
          <h2>{t("pluginStore.adds")}</h2>
          <PluginAddsList rows={rows} />
        </section> : null}
        <section className="plugins-section" aria-label={t("pluginStore.asksFor")}>
          <h2>{t("pluginStore.asksFor")}</h2>
          {plugin.asks.length ? <PluginCapabilityList capabilities={plugin.asks} /> : <p className="plugins-note">{t("pluginCatalog.asksNothing")}</p>}
        </section>
      </div>
      <aside className="plugin-side" aria-label={t("pluginCatalog.information")}>
        <h2>{t("pluginCatalog.information")}</h2>
        <dl className="plugin-props">
          <dt>{t("pluginCatalog.publisher")}</dt>
          <dd><Publisher plugin={plugin} /></dd>
          <dt>{t("pluginCatalog.categoriesLabel")}</dt>
          <dd>{categories.length ? categories.map(categoryLabel).join(" · ") : categoryLabel("other")}</dd>
          {plugin.keywords?.length ? <><dt>{t("pluginCatalog.keywords")}</dt><dd><PluginKeywords keywords={plugin.keywords} onSearch={onSearch} /></dd></> : null}
          <dt>{t("pluginCatalog.worksWith")}</dt>
          <dd>{worksWith.length ? worksWith.join(" · ") : t("pluginCatalog.everyType")}</dd>
          <dt>{t("plugins.version")}</dt>
          <dd><span className="plugins-mono">v{plugin.version}</span>
            {plugin.needsApp ? <span className="plugins-note plugin-version-note">{plugin.needsApp === plugin.version
              ? t("pluginCatalog.needsNewerApp") : t("pluginCatalog.needsApp", { version: plugin.needsApp })}</span> : null}
          </dd>
          {plugin.size !== undefined ? <><dt>{t("pluginCatalog.size")}</dt><dd>{formatBytes(plugin.size)}</dd></> : null}
          {updated ? <><dt>{t("pluginCatalog.updated")}</dt><dd>{updated}</dd></> : null}
          {created ? <><dt>{t("pluginCatalog.firstPublished")}</dt><dd>{created}</dd></> : null}
          {/* 市场只计算一个插件的已核实寄存器的恒星，所以从不计算 OhMyGame 的自有。 */}
          {plugin.stars !== undefined ? <><dt>{t("pluginCatalog.starsShort")}</dt><dd>{compact.format(plugin.stars)}</dd></> : null}
          {plugin.source ? <><dt>{t("pluginMarketSettings.listedBy")}</dt><dd>{new URL(plugin.source).host}</dd></> : null}
          {plugin.repository ? <><dt>{t("plugins.repository")}</dt><dd>
            <a href={plugin.repository} target="_blank" rel="noreferrer">{repositoryLabel(plugin.repository.replace(/^https:\/\/github\.com\//, ""))}<ExternalLink size="xs" /></a>
            <span className="plugins-note">{t(plugin.sourceVerified ? "plugins.sourceVerified" : "plugins.sourceUnverified")}</span>
          </dd></> : null}
        </dl>
      </aside>
    </div>
  </div>;
}

/** 以 `owner/name` 的形式保存，将它包在斜线之后而不是在名称内。 */
export function repositoryLabel(repository: string): ReactNode {
  const slash = repository.indexOf("/");
  return slash < 0 ? repository : <>{repository.slice(0, slash + 1)}<wbr />{repository.slice(slash + 1)}</>;
}
