import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { Type, type Static } from "typebox";
import { Check } from "typebox/value";
import { isNewerPluginVersion, isOfficialRepository, isPluginVersion, PROVIDER_KINDS, type MarketPlugin, type PluginDownloadSource, type PluginMarketListing, type PluginOrigin } from "../../../shared/plugins/plugins.js";
import { OHMYGAME_PUBLISHER, PLUGIN_CATEGORIES, PLUGIN_HOST_API_VERSION, PLUGIN_KEYWORDS_MAX, PLUGIN_SCREENSHOT_MAX_BYTES, pluginApiIssue, RESERVED_PUBLISHERS, satisfiesVersionRange, type PluginCategory } from "../../../shared/plugins/plugin-manifest.js";
import { PLUGIN_ICON_MAX_BYTES, PLUGIN_ICON_MEDIA_TYPES } from "../../../shared/plugins/plugin-icons.js";
import { sniffImageType } from "../media/image-format.js";
import { validatePluginIconImage } from "./plugin-icons.js";
import { MARKET_RELEASE_KEYS, PluginReleaseError, Release, verifyReleaseSignature, type PluginRelease, type PluginReleaseKeys } from "./plugin-releases.js";

// 市场：由 WhiteTowerAI/ohmygame-plugins 构建的索引，其中列出了在 GitHub 上发布的插件。
// 单凭索引列出和屏蔽。
// 包的内容不：每个版本都携带市场所签名的存档摘要记录，用这个应用携带的键检查，因此一个索引，一个镜像或一个关于包的代理不能得到安装（PluginSources 对照该摘要检查下载）。
//
// 人物可以从其他地方读取主索引（一个镜像），并加入更多的索引。
// 主要决定者首先：它列出它所显示的插件，它列出的版本被允许或拒绝。
// 另一指数只添加主目录中未列出的内容，没有它的标记（featured，一个可验证的来源，一个avatar），只有主目录可以给出。

/** ohmygame-plugins工作发布的索引； `OHMYGAME_PLUGIN_INDEX_URL` 取代它，空的则关闭市场。 */
export const PLUGIN_INDEX_URL = "https://plugins.ohmygame.ai/plugins/v2/index.json";

const POINTER_MAX_BYTES = 4 * 1024;
const INDEX_MAX_BYTES = 32 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 15_000;
/** 指数工作每30分钟运行一次。 */
const REFRESH_MS = 30 * 60_000;
/** GitHub 在几千字节的96像素中服务着一个阿凡达。 */
const AVATAR_MAX_BYTES = 256 * 1024;
const AVATAR = /^https:\/\/avatars\.githubusercontent\.com\/u\/([0-9]{1,12})(?:\?v=[0-9]{1,4})?$/;
const DAY_MS = 24 * 60 * 60_000;
/** 大约一页的牌的图标，以及几个插件的截图。 */
const IMAGE_CACHE_LIMIT = 128;
const RETRY_MS = 2 * 60_000;
/** 近期的读本必须更新，没有评论者依赖它。 */
const FRESH_MS = 60_000;

/** 中国大陆时区， GitHub 的到发速度较慢，因此 `auto` 的下载首先从镜面上进行。 */
const MAINLAND_TIME_ZONES = new Set(["Asia/Shanghai", "Asia/Chongqing", "Asia/Chungking", "Asia/Harbin", "Asia/Urumqi", "Asia/Kashgar", "PRC"]);

const Localized = Type.Record(Type.String(), Type.String());
const REPOSITORY = "^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$";
const IndexedVersion = Type.Object({
  /** `owner/repo`，如 GitHub 拼写它。 */
  repository: Type.String({ pattern: REPOSITORY, maxLength: 200 }),
  tag: Type.String({ maxLength: 256 }),
  commit: Type.String({ maxLength: 64 }),
  version: Type.String({ maxLength: 256 }),
  publishedAt: Type.Optional(Type.String({ maxLength: 64 })),
  rejected: Type.Optional(Type.Array(Type.String({ maxLength: 4096 }))),
  /** 市场签了名的唱片，为可以安装的版本；一个后加的字段被转录。 */
  release: Type.Optional(Type.Object(Release.properties)),
  /** GitHub 上相同的存档，用于附加它的发布；一个标记的来源就只放在镜像上。 */
  github: Type.Optional(Type.String({ pattern: "^https://", maxLength: 2048 })),
  plugin: Type.Optional(Type.Object({
    id: Type.String({ maxLength: 256 }),
    displayName: Localized,
    description: Localized,
    grants: Type.Array(Type.String({ maxLength: 1024 })),
    adds: Type.Record(Type.String(), Type.Number()),
    // 自指数计划1获得这些指数以来；一个更古老的指数没有。
    categories: Type.Optional(Type.Array(Type.String({ maxLength: 64 }), { maxItems: 10 })),
    // 由于指数工作读取了这些内容（插值 API 2.5.0）。
    keywords: Type.Optional(Type.Array(Localized, { maxItems: 10 })),
    /** 它增加了模式提供者和智能体的头衔。 */
    names: Type.Optional(Type.Array(Localized, { maxItems: 100 })),
    /** 其模型提供者所做的，从它的表；这种应用不知道的被跳过。 */
    providerKinds: Type.Optional(Type.Array(Type.String({ maxLength: 32 }), { maxItems: 10 })),
    appliesTo: Type.Optional(Type.Array(Type.String({ maxLength: 200 }), { maxItems: 20 })),
    beta: Type.Optional(Type.Boolean()),
    /** 它需要的插件 API，它的表单是 `engines["ohmygame-api"]`；一个更古老的索引没有。 */
    api: Type.Optional(Type.String({ maxLength: 64 })),
    longDescription: Type.Optional(Localized),
    /**
     * 运算表的图标和截图，从包中将工作复制到索引自己的存储，按其路径在索引目录下方（`assets/<sha256>.<ext>`：根据内容命名，所以它们永远不会改变）。
     */
    icon: Type.Optional(Type.String({ maxLength: 500 })),
    screenshots: Type.Optional(Type.Array(Type.Object({ path: Type.String({ maxLength: 500 }), caption: Type.Optional(Localized) }), { maxItems: 10 })),
  })),
});
const RepositoryFacts = Type.Object({
  stars: Type.Optional(Type.Integer({ minimum: 0 })),
  /** 寄存器所有者的 GitHub avatar， `avatar_url` 从 GitHub 的 API；只从主索引显示。 */
  // 任何其他地址都是转接的，而不是整个索引。
  avatar: Type.Optional(Type.String({ maxLength: 500 })),
  /** 仓库创建时间。 */
  createdAt: Type.Optional(Type.String({ maxLength: 64 })),
});
const MarketIndex = Type.Object({
  schemaVersion: Type.Literal(2),
  versions: Type.Array(IndexedVersion),
  /** 由 `owner/repo` 编著。 */
  repositories: Type.Record(Type.String(), RepositoryFacts),
  featured: Type.Array(Type.String()),
});
type MarketIndex = Static<typeof MarketIndex>;
type IndexedVersion = Static<typeof IndexedVersion>;

export interface MarketImage { bytes: Buffer; mediaType: string; revision: string }

/**
 * 插件的操作情况如何，从0到1，用于市场推荐的订单。星数最多，但并不单独：插件不断更新，并有经过验证的源头和一页描述它所做的，排在只主播过一次的上方。该索引没有下载数。
 * - 040 GitHub 星，以对市面最高的对数尺度；
 * - 最新更新的0.30份：一个月之内完成，一年之后没有完成；
 * - 0.30其页面：经核实的源，长描述，截图和分类，各四分之一。
 * Aβ保持85%的得分。
 */
export function marketScore(plugin: MarketPlugin, most: { stars: number }, now: number): number {
  const scale = (value: number | undefined, max: number) => (max > 0 ? Math.log1p(value ?? 0) / Math.log1p(max) : 0);
  const updated = plugin.publishedAt ? Date.parse(plugin.publishedAt) : Number.NaN;
  const age = Number.isNaN(updated) ? Infinity : (now - updated) / DAY_MS;
  const fresh = Math.min(1, Math.max(0, (365 - age) / (365 - 30)));
  const page = [plugin.sourceVerified, plugin.longDescription, plugin.screenshots?.length, plugin.categories?.length].filter(Boolean).length / 4;
  const score = 0.4 * scale(plugin.stars, most.stars) + 0.3 * fresh + 0.3 * page;
  return plugin.beta ? score * 0.85 : score;
}

export class PluginMarketError extends Error {
  readonly statusCode = 400;
}

/** 索引的版本允许某人安装，一旦其签名检查。 */
export interface MarketRelease {
  /** 市场签了名的记录，下载必须匹配。 */
  release: PluginRelease;
  /** 何处下载，以试为序。 */
  urls: string[];
  /** GitHub 发布它，它成为了插件的起源。 */
  origin: Extract<PluginOrigin, { type: "github" }>;
}

/** 市场插件的下载地点，如个人所设定。 */
export interface PluginDownloadSettings {
  download: PluginDownloadSource;
  /** 对于 `proxy`：放在 GitHub 地址之前，结束于 `/`。 */
  proxy: string;
}

/** 指数最多是主要指数。 */
export const PLUGIN_MARKET_EXTRA_MAX = 5;

/** 市场读取的：主指数，然后其他指数依序排列。 */
export interface PluginMarketSources {
  url: string | undefined;
  extra: readonly string[];
}

export interface PluginMarketOptions {
  /** `index.json`；没有市场就没有市场，什么也没有拿来。 */
  url?: string | undefined;
  /** 更多指数，在主索引之后。 */
  extra?: readonly string[];
  /** 保留最后一个索引，用于网络下架时。 */
  directory: string;
  fetch?: typeof fetch;
  now?: () => number;
  /** 取代市场钥匙，用于测试。 */
  keys?: PluginReleaseKeys;
  /** 系统时区， `auto` 下载时通过；用于测试。 */
  timeZone?: string;
}

/** 一张索引，以及网络下架时在磁盘上的最后一张。技能市场读取自己的版本。 */
export class MarketSource<Index = MarketIndex> {
  index: { digest: string; data: Index } | undefined;
  /** 最后一次尝试失败了，所以显示的东西可能已经过时了。 */
  stale = false;
  #checkedAt: number | undefined;
  #refreshing: Promise<void> | undefined;
  /** 读一次，所以慢读不能取代带给人们的新鲜感。 */
  #saved: Promise<void> | undefined;

  constructor(
    readonly url: string,
    readonly file: string,
    private readonly network: { read(url: string, maxBytes: number): Promise<Buffer>; now(): number },
    /** 在每个索引有自己文件之前的副本，当这个索引没有时读取。 */
    private readonly legacy?: string,
    /** 有效的索引是什么；插件市场默认是。 */
    private readonly valid: (value: unknown) => value is Index = (value): value is Index => Check(MarketIndex, value),
  ) {}

  /** 现在读索引，除非在 `maxAgeMs` 内读，以及这是否有效，所以它所说的是当前。 */
  async fresh(maxAgeMs = FRESH_MS): Promise<boolean> {
    await (this.#saved ??= this.#readSaved());
    const recent = !this.stale && this.#checkedAt !== undefined && this.network.now() - this.#checkedAt < maxAgeMs;
    if (!recent) await (this.#refreshing ??= this.#refresh().finally(() => { this.#refreshing = undefined; }));
    return !this.stale && this.index !== undefined;
  }

  /** 索引，最多每半小时读一次，或故障后提前读一次；网络下架时，最后读一次。 */
  async current(): Promise<Index | undefined> {
    await (this.#saved ??= this.#readSaved());
    const due = this.#checkedAt === undefined || this.network.now() - this.#checkedAt >= (this.stale ? RETRY_MS : REFRESH_MS);
    if (due) {
      this.#refreshing ??= this.#refresh().finally(() => { this.#refreshing = undefined; });
      // 等待第一个指数的人没有其他东西可以显示。
      if (!this.index) await this.#refreshing;
      else void this.#refreshing;
    }
    return this.index?.data;
  }

  async #readSaved(): Promise<void> {
    const text = await readFile(this.file).catch(() => this.legacy ? readFile(this.legacy).catch(() => undefined) : undefined);
    if (!text) return;
    try {
      const data: unknown = JSON.parse(text.toString("utf8"));
      if (this.valid(data)) this.index = { digest: sha256(text), data };
    } catch {
      // 损坏的副本只是缓存。
    }
  }

  async #refresh(): Promise<void> {
    try {
      const pointer = JSON.parse((await this.network.read(this.url, POINTER_MAX_BYTES)).toString("utf8")) as { latest?: unknown; sha256?: unknown };
      const digest = typeof pointer.latest === "string" ? /^index\.([0-9a-f]{64})\.json$/.exec(pointer.latest)?.[1] : undefined;
      if (!digest) throw new Error("The index pointer is malformed");
      if (this.index?.digest !== digest) {
        const bytes = await this.network.read(new URL(pointer.latest as string, this.url).href, INDEX_MAX_BYTES);
        // 名字是散列，只有那时才值得分析。
        if (sha256(bytes) !== digest) throw new Error("The index doesn't match its checksum");
        const data: unknown = JSON.parse(bytes.toString("utf8"));
        if (!this.valid(data)) throw new Error("The index is malformed");
        await this.#save(bytes);
        if (this.legacy) await rm(this.legacy, { force: true }).catch(() => undefined);
        this.index = { digest, data };
      }
      this.stale = false;
    } catch {
      this.stale = true;
    }
    this.#checkedAt = this.network.now();
  }

  async #save(bytes: Buffer): Promise<void> {
    await mkdir(path.dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, bytes, { flag: "wx" });
      await rename(temporary, this.file);
    } finally {
      await rm(temporary, { force: true });
    }
  }
}

export class PluginMarket {
  readonly #directory: string;
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  readonly #keys: PluginReleaseKeys;
  readonly #timeZone: string;
  /** 主要的指数是第一；没有市场时没有。 */
  #sources: MarketSource[] = [];
  #images = new Map<string, Promise<MarketImage>>();
  #download: PluginDownloadSettings = { download: "auto", proxy: "" };

  constructor(options: PluginMarketOptions) {
    this.#directory = options.directory;
    this.#fetch = options.fetch ?? ((...request) => fetch(...request));
    this.#now = options.now ?? Date.now;
    this.#keys = options.keys ?? MARKET_RELEASE_KEYS;
    this.#timeZone = options.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    this.setSources({ url: options.url, extra: options.extra ?? [] }, path.join(options.directory, "market-index.json"));
  }

  /**
   * 从现在开始从这些索引中读取。地址不是 HTTPS ( 或该计算机上的 HTTP )，则被传递；没有主索引，就没有市场。索引在保存所读内容之前读取。
   */
  // compat：自β.5.8起，从β.7和2026-12-31中删除 `legacy`，在每一个索引有自己的文件之前，主要副本是 market-index.json。
  setSources(sources: PluginMarketSources, legacy?: string): void {
    const main = sources.url && isIndexUrl(sources.url) ? sources.url : undefined;
    const urls = main ? [...new Set([main, ...sources.extra.filter(isIndexUrl).slice(0, PLUGIN_MARKET_EXTRA_MAX)])] : [];
    const known = new Map(this.#sources.map((source) => [source.url, source]));
    const network = { read: (url: string, maxBytes: number) => this.#read(url, maxBytes), now: () => this.#now() };
    this.#sources = urls.map((url) => known.get(url)
      ?? new MarketSource(url, path.join(this.#directory, `market-index-${sha256(Buffer.from(url)).slice(0, 16)}.json`), network, url === main ? legacy : undefined));
    this.#images.clear();
  }

  /** 从现在开始，插件下载在哪里。 */
  setDownload(settings: PluginDownloadSettings): void {
    this.#download = settings;
  }

  /** 浏览器显示的，在 `locale` 中。保留出版商被忽略，因为它们不能添加。 */
  async listing(locale: string | undefined): Promise<PluginMarketListing> {
    const sources = this.#sources;
    if (!sources.length) return { status: "off", plugins: [], blocked: [] };
    const indexes = await Promise.all(sources.map((source) => source.current()));
    const language = locale === "zh-CN" ? "zh-CN" : "en";
    const plugins: MarketPlugin[] = [];
    const seen = new Set<string>();
    indexes.forEach((index, at) => {
      if (!index) return;
      // 主索引决定它所列出的插件；另一个只添加它没有的。
      for (const plugin of listed(index, sources[at]!.url, language, at === 0)) {
        if (seen.has(plugin.id)) continue;
        seen.add(plugin.id);
        plugins.push(plugin);
      }
    });
    const featured = indexes[0]?.featured ?? [];
    const featuredAt = (plugin: MarketPlugin) => featured.indexOf(plugin.id);
    const most = { stars: Math.max(0, ...plugins.map((plugin) => plugin.stars ?? 0)) };
    const now = this.#now();
    const scores = new Map(plugins.map((plugin) => [plugin.id, marketScore(plugin, most, now)]));
    // 在等分分之间，一个发行的更经常被保持更多；名称决定最后。
    const released = new Set(indexes.flatMap((index) => (index?.versions ?? []).flatMap((item) => item.plugin && item.release ? [`${item.plugin.id}@${item.version}`] : [])));
    const releases = new Map<string, number>();
    for (const key of released) releases.set(key.slice(0, key.lastIndexOf("@")), (releases.get(key.slice(0, key.lastIndexOf("@"))) ?? 0) + 1);
    plugins.sort((a, b) =>
      Number(b.featured) - Number(a.featured) ||
      featuredAt(a) - featuredAt(b) ||
      scores.get(b.id)! - scores.get(a.id)! ||
      (releases.get(b.id) ?? 0) - (releases.get(a.id) ?? 0) ||
      a.displayName.localeCompare(b.displayName));
    // 任何索引的块控点：任何版本都无法到达，不论发现它的人在列表中。
    const blocked = indexes.flatMap((index) => (index?.versions ?? []).flatMap((version) => {
      const reason = version.rejected?.find((item) => item.startsWith("blocked: "));
      return reason ? [{ repository: version.repository, ...(version.plugin ? { id: version.plugin.id } : {}), version: version.version, reason: reason.slice("blocked: ".length) }] : [];
    }));
    const statusOf = (source: MarketSource, index: MarketIndex | undefined) => !index ? "unavailable" as const : source.stale ? "stale" as const : "ready" as const;
    return {
      status: statusOf(sources[0]!, indexes[0]),
      plugins,
      blocked,
      sources: sources.map((source, at) => ({ url: source.url, status: statusOf(source, indexes[at]) })),
    };
  }

  /**
   * 图标或截图索引列表（主目录，或 `from`），通过守护进程从索引旁边读取，所以它使用应用的网络设置。
   * 图标被选中为已安装的插件，并且必须是其名称所显示的类型；截图必须是 PNG 、 JPEG 或 WebP。
   * 其内容命名，故一读而存。
   */
  async image(file: string, role: "icon" | "screenshot", from?: string): Promise<MarketImage | undefined> {
    const source = from === undefined ? this.#sources[0] : this.#sources.find((item) => item.url === from);
    const index = await source?.current();
    const url = index && indexImage(source!.url, file);
    if (!url) return undefined;
    // 以内容命名，文件可以是插件的图标，也可以是另一个屏幕截图；每一个文件都按要求检查。
    const icon = role === "icon";
    if (!index.versions.some(({ plugin }) => icon ? plugin?.icon === file : plugin?.screenshots?.some((shot) => shot.path === file))) return undefined;
    const expected = icon ? PLUGIN_ICON_MEDIA_TYPES[file.slice(file.lastIndexOf(".") + 1).toLowerCase() as keyof typeof PLUGIN_ICON_MEDIA_TYPES] : undefined;
    if (icon && !expected) return undefined;
    // 其它地方没有跟随：图像必须来自索引的宿主。
    return this.#picture(`${icon ? "icon" : "screenshot"}:${url}`, url, icon ? PLUGIN_ICON_MAX_BYTES : PLUGIN_SCREENSHOT_MAX_BYTES,
      icon ? (bytes) => validatePluginIconImage(bytes, expected) : undefined);
  }

  /**
   * 出版商的 GitHub 化身，由 GitHub 的 ID 代号来表示。只有主索引给出一个寄存器，从 GitHub 的化身主机到它方向的任何地方。
   */
  async avatar(id: string): Promise<MarketImage | undefined> {
    const index = await this.#sources[0]?.current();
    const listed = index && Object.values(index.repositories).some((facts) => facts.avatar && AVATAR.exec(facts.avatar)?.[1] === id);
    if (!listed) return undefined;
    // 它很少改变，所以在应用运行时读取的副本会保留。
    return this.#picture(`avatar:${id}`, `https://avatars.githubusercontent.com/u/${id}?s=96`, AVATAR_MAX_BYTES);
  }

  #picture(key: string, url: string, maxBytes: number, check?: (bytes: Buffer) => Promise<MarketImage>): Promise<MarketImage> {
    let read = this.#images.get(key);
    if (!read) {
      read = this.#read(url, maxBytes, "error").then((bytes) => {
        if (check) return check(bytes);
        const mediaType = sniffImageType(bytes);
        if (!mediaType) throw new Error("The image isn't a PNG, JPEG or WebP");
        return { bytes, mediaType, revision: sha256(bytes) };
      });
      this.#images.set(key, read);
      // 下次再次尝试失败的读取。
      read.catch(() => this.#images.delete(key));
      if (this.#images.size > IMAGE_CACHE_LIMIT) this.#images.delete(this.#images.keys().next().value!);
    }
    return read;
  }

  /**
   * 索引对一个发布版本的描述：市场记录通过检查其签名后安装，以及下载到哪里，用于 UI 的 `locale`； undefined 当没有哪个版本列出该版本时。
   * 第一个列出它的索引决定了，一个主要的第一。
   * 拒绝，封锁或不，不能添加的版本，无论该名者在哪里找到其名字。
   */
  async release(id: string, version: string, locale?: string): Promise<MarketRelease | undefined> {
    let main: MarketIndex | undefined;
    for (const [at, source] of this.#sources.entries()) {
      const index = await source.current();
      // 没有主索引，就不知道它是否屏蔽了一个版本，所以没有其他索引为其中一个担保。
      if (!index && at === 0) return undefined;
      if (!index) continue;
      main ??= index;
      const listed = listedVersion(index, id, version);
      // 主指数转而转去的，无论它是否列在其他位置。
      const rejected = (rejectedVersion(index, id, version) ?? (at > 0 ? rejectedVersion(main, id, version) : undefined))?.rejected;
      if (rejected?.length) {
        const blocked = rejected.find((item) => item.startsWith("blocked: "));
        throw new PluginMarketError(blocked
          ? `${id} ${version} was blocked: ${blocked.slice("blocked: ".length)}`
          : `${id} ${version} can't be added: ${rejected[0]}`);
      }
      if (listed) return this.#vouch(listed, locale);
    }
    return undefined;
  }

  /**
   * `release`，由索引读取刚刚读取的：更新对象不审查的可依赖性。当一个索引现在无法读取或者没有列出版本时，无法定义，所以这样的更新要等待到该对象。
   */
  async vouchedRelease(id: string, version: string): Promise<MarketRelease | undefined> {
    const fresh = await Promise.all(this.#sources.map((source) => source.fresh()));
    if (!fresh.length || fresh.some((ok) => !ok)) return undefined;
    // 任何将其关闭的索引都会决定，如插件页所示，主索引必须列出。
    for (const source of this.#sources) {
      const index = await source.current();
      const rejected = index && rejectedVersion(index, id, version)?.rejected?.[0];
      if (rejected) throw new PluginMarketError(`${id} ${version} can't be added: ${rejected.replace(/^blocked: /, "blocked, ")}`);
    }
    const main = await this.#sources[0]!.current();
    const entry = main && listedVersion(main, id, version);
    return entry ? this.#vouch(entry) : undefined;
  }

  #vouch(entry: IndexedVersion, locale?: string): MarketRelease {
    const { id, version, url, size, sha256, key, signature } = entry.release!;
    const release = { id, version, url, size, sha256, key, signature };
    try {
      verifyReleaseSignature(release, this.#keys);
    } catch (cause) {
      if (cause instanceof PluginReleaseError) throw new PluginMarketError(`${cause.message}, so it can't be added.`);
      throw cause;
    }
    return { release, urls: this.#urls(entry, locale), origin: { type: "github", repository: entry.repository, commit: entry.commit, release: entry.tag } };
  }

  /**
   * 在发布下载时，按尝试顺序：镜像， GitHub，或 GitHub 地址前的人物代理。
   * 每份副本都保存在签名的文摘上，所以都一样安全。
   * GitHub 上没有副本的发行（它的标记来源， GitHub 不保留字节的字节）仅来自镜像。
   */
  #urls(entry: IndexedVersion, locale: string | undefined): string[] {
    const mirror = entry.release!.url;
    const github = entry.github;
    if (!github) return [mirror];
    const { download, proxy } = this.#download;
    if (download === "github") return [github];
    if (download === "mirror") return [mirror];
    if (download === "proxy") return [`${proxy}${github}`];
    // 在中国大陆或中国大陆，镜像先；在其他地方， GitHub。然后是另一个。
    return locale === "zh-CN" || MAINLAND_TIME_ZONES.has(this.#timeZone) ? [mirror, github] : [github, mirror];
  }

  async #read(url: string, maxBytes: number, redirect: RequestRedirect = "follow"): Promise<Buffer> {
    const response = await this.#fetch(url, { redirect, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return readLimited(response, maxBytes);
  }
}

/** 是否该应用运行一个版本，通过插件 API 索引表示需要；一个更古老的索引不表示，所以可能。 */
const runsHere = (version: IndexedVersion) => {
  const api = version.plugin?.api;
  // 此应用无法读取的范畴在检查软件包时被拒绝，所以它也不会在这里运行。
  return api === undefined || satisfiesVersionRange(PLUGIN_HOST_API_VERSION, api);
};
/** 一个版本是否需要比这个版本更新的 OhMyGame。 */
const needsNewerApp = (version: IndexedVersion) => {
  const api = version.plugin?.api;
  return api !== undefined && pluginApiIssue({ engines: { "ohmygame-api": api } })?.fix === "update-app";
};

/**
 * 插件会列出一个索引列表，每个列表都由这个应用可以运行的最新版本，或者在没有应用时是它最新的。 `main` 是它是否是主要索引：只有一个主索引列表、 已核实的源、 假象、 恒星和下载被取用。另一个插件会说它们来自哪个索引。
 */
function listed(index: MarketIndex, url: string, language: "en" | "zh-CN", main: boolean): MarketPlugin[] {
  const newest = new Map<string, IndexedVersion>();
  const runnable = new Map<string, IndexedVersion>();
  const waiting = new Map<string, IndexedVersion>();
  for (const item of index.versions) {
    const id = item.plugin?.id;
    // 安装的条目会使用，没有发布内容的副本不会使用。
    const version = id && listedVersion(index, id, item.version);
    if (!id || !version) continue;
    // OhMyGame 的自有插件带有它的封印，所以只有主索引列出它们。
    if (!main && id.startsWith(`${OHMYGAME_PUBLISHER}/`)) continue;
    const current = newest.get(id);
    if (!current || isNewerListing(version.version, current.version)) newest.set(id, version);
    const into = runsHere(version) ? runnable : needsNewerApp(version) ? waiting : undefined;
    const best = into?.get(id);
    if (into && (!best || isNewerListing(version.version, best.version))) into.set(id, version);
  }
  // 一个寄存器的恒星是插件中唯一一个没有其他的，与 OhMyGame 的自己拥有的，共享一个不同的是。
  const plugins = new Map<string, Set<string>>();
  for (const item of index.versions) if (item.plugin) plugins.set(item.repository, (plugins.get(item.repository) ?? new Set()).add(item.plugin.id));
  // 制作的那天也是这样；一个分享的插件首次发布，并在这里首次发布。
  const firstReleases = new Map<string, string>();
  for (const item of index.versions) {
    const id = item.plugin?.id;
    const first = id && firstReleases.get(id);
    if (id && item.publishedAt && (!first || item.publishedAt < first)) firstReleases.set(id, item.publishedAt);
  }
  return [...newest.values()].map((top): MarketPlugin => {
    const version = runnable.get(top.plugin!.id) ?? top;
    // 等待更新的 OhMyGame 的更新版本：一旦应用有了它就提供。
    const wait = waiting.get(top.plugin!.id);
    const needsApp = wait && (wait === version || isNewerListing(wait.version, version.version)) ? wait.version : undefined;
    const plugin = version.plugin!;
    // 主索引检查显示，寄存器的主人是出版商，所以其主人的面孔是出版商的。
    const facts = main ? index.repositories[version.repository] : undefined;
    const text = (values: Record<string, string>) => values[language] ?? values.en ?? "";
    const file = (value: string | undefined) => (value && indexImage(url, value) ? value : undefined);
    const avatar = facts?.avatar && AVATAR.exec(facts.avatar)?.[1];
    const icon = file(plugin.icon);
    const screenshots = (plugin.screenshots ?? []).flatMap((shot) => {
      const caption = shot.caption && text(shot.caption);
      return file(shot.path) ? [{ path: shot.path, ...(caption ? { caption } : {}) }] : [];
    });
    const categories = plugin.categories?.filter((category): category is PluginCategory => (PLUGIN_CATEGORIES as readonly string[]).includes(category));
    const longDescription = plugin.longDescription && text(plugin.longDescription);
    const words = (values: Record<string, string>[] | undefined) => [...new Set((values ?? []).map(text).filter(Boolean))];
    const keywords = words(plugin.keywords).slice(0, PLUGIN_KEYWORDS_MAX);
    const names = words(plugin.names);
    const providerKinds = PROVIDER_KINDS.filter((kind) => plugin.providerKinds?.includes(kind));
    const created = (plugins.get(version.repository)?.size === 1 ? facts?.createdAt : undefined) ?? firstReleases.get(plugin.id);
    return {
      id: plugin.id,
      version: version.version,
      displayName: text(plugin.displayName) || plugin.id,
      description: text(plugin.description),
      asks: plugin.grants,
      adds: plugin.adds,
      ...(categories?.length ? { categories } : {}),
      ...(keywords.length ? { keywords } : {}),
      ...(names.length ? { names } : {}),
      ...(providerKinds.length ? { providerKinds } : {}),
      ...(plugin.appliesTo?.length ? { appliesTo: plugin.appliesTo } : {}),
      ...(plugin.beta ? { beta: true } : {}),
      ...(longDescription ? { longDescription } : {}),
      ...(icon ? { icon } : {}),
      ...(avatar ? { avatar } : {}),
      ...(screenshots.length ? { screenshots } : {}),
      ...(version.publishedAt ? { publishedAt: version.publishedAt } : {}),
      ...(created ? { createdAt: created } : {}),
      size: version.release!.size,
      ...(needsApp ? { needsApp } : {}),
      repository: `https://github.com/${version.repository}`,
      sourceVerified: main,
      ...(facts?.stars !== undefined && plugins.get(version.repository)?.size === 1 ? { stars: facts.stars } : {}),
      featured: main && index.featured.includes(plugin.id),
      ...(main ? {} : { source: url }),
    };
  });
}

/** HTTPS，或本计算机上的普通 HTTP。 */
export function isIndexUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || (url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname));
  } catch {
    return false;
  }
}

/**
 * 插件索引的版本允许某人安装：一个带有签名的记录，从它的出版商的存储器中准确命名该插件和版本。
 * 保留出版商但 OhMyGame 的不能加，所以没有列入。
 * 找不到的版本没有签名，所以不能拿到卡片。
 */
function listedVersion(index: MarketIndex, id: string, version: string): IndexedVersion | undefined {
  const publisher = id.slice(0, id.indexOf("/"));
  if (publisher !== OHMYGAME_PUBLISHER && RESERVED_PUBLISHERS.has(publisher)) return undefined;
  return index.versions.find((item) => item.plugin?.id === id && item.version === version && !item.rejected?.length
    && (publisher !== OHMYGAME_PUBLISHER || isOfficialRepository(item.repository))
    && item.release?.id === id && item.release.version === version && isPluginVersion(version) && /^[0-9a-f]{40}$/.test(item.commit));
}

/**
 * 索引的插件版本已转而删除。这样版本不再说明它持有的插件，所以它是该插件的版本中的其他版本的源头。
 */
function rejectedVersion(index: MarketIndex, id: string, version: string): IndexedVersion | undefined {
  // 其列出的版本的第二版被转而发布，而不是该版本。
  if (listedVersion(index, id, version)) return undefined;
  const repositories = new Set(index.versions.filter((item) => item.plugin?.id === id).map((item) => item.repository.toLowerCase()));
  // 一个被封存的版本仍然表示它持有哪个插件，因为一个寄存器可以持有几个。
  return index.versions.find((item) => item.version === version && item.rejected?.length
    && (item.plugin ? item.plugin.id === id : repositories.has(item.repository.toLowerCase())));
}

/** 释放总是比预释放要好，无论数字怎么说；预释放只有在没有其他东西时才会显示。 */
function isNewerListing(candidate: string, current: string): boolean {
  const [candidateRelease, currentRelease] = [candidate, current].map((version) => !version.split("+")[0]!.includes("-"));
  return candidateRelease === currentRelease ? isNewerPluginVersion(candidate, current) : candidateRelease!;
}

const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

export async function readLimited(response: Response, maxBytes: number): Promise<Buffer> {
  const reader = response.body?.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  for (let next = await reader?.read(); next && !next.done; next = await reader?.read()) {
    size += next.value.byteLength;
    if (size > maxBytes) {
      await reader?.cancel();
      throw new Error("The answer is larger than allowed");
    }
    chunks.push(Buffer.from(next.value));
  }
  return Buffer.concat(chunks);
}

/**
 * 索引列表的图像，作为索引目录下方的地址，位于自己的主机：平方名称，没有 `.` 或 `..`，所以索引不能指向他人的服务器的应用，索引自己的地址是 HTTPS，或者这个计算机上的 HTTP ( `isIndexUrl` )，图像的地址也是。
 */
export function indexImage(indexUrl: string, file: string): string | undefined {
  if (file.length > 500 || !/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(file) || file.split("/").some((part) => part === "." || part === "..")) return undefined;
  return new URL(file, indexUrl).href;
}
