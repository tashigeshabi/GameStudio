import { open, readFile, realpath, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Type, type Static } from "typebox";
import { Check } from "typebox/value";
import type { LibraryAssetSourcing, LibrarySource, LibrarySourceItem, LibrarySourceResults, LibrarySourceSearchRequest, LibraryUploadMediaType } from "@/shared/contracts/contracts.js";
import { ASSET_SOURCE_MEDIA } from "@/shared/plugins/plugin-manifest.js";
import type { PluginLocale } from "@/daemon/modules/plugin/plugin-index.js";
import type { PluginServices } from "@/daemon/modules/plugin/plugin-services.js";
import { isMediaOfType } from "./media-routes.js";
import type { ProjectManager } from "@/daemon/modules/project/project.service.js";
import { workspaceMediaInfo } from "@/daemon/modules/project/workspace.js";
import { LIBRARY_UPLOAD_MAX_BYTES } from "@/shared/media/media-files.js";
import { embedOf } from "@/shared/utils/library-embeds.js";

/** 消息源的电话失败了，页面所听到的状态。 */
export class AssetSourceError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
  }
}

const Optional = (maxLength: number) => Type.Optional(Type.String({ minLength: 1, maxLength }));
const HttpsUrl = Type.Optional(Type.String({ pattern: "^https://", maxLength: 2000 }));

/** 源的 `search` 返回的是什么；这些字段以外的字段被忽略了。 */
const SearchResults = Type.Object({
  items: Type.Array(Type.Object({
    id: Type.String({ minLength: 1, maxLength: 500 }),
    name: Type.String({ minLength: 1, maxLength: 200 }),
    mediaType: Type.Union(ASSET_SOURCE_MEDIA.map((media) => Type.Literal(media))),
    thumbnail: Type.Optional(Type.String({ pattern: "^(?:https://|data:image/(?:png|jpeg|webp|gif);base64,)", maxLength: 1_000_000 })),
    // 在加成前播放，所以是页面可以播放的声音：从网络上播放，或者在结果中携带。
    preview: Type.Optional(Type.String({ pattern: "^(?:https://|data:audio/(?:wav|mpeg|ogg|mp4);base64,)", maxLength: 4_000_000 })),
    width: Type.Optional(Type.Integer({ minimum: 1 })),
    height: Type.Optional(Type.Integer({ minimum: 1 })),
    duration: Type.Optional(Type.Number({ minimum: 0 })),
    author: Optional(200),
    license: Optional(200),
    url: HttpsUrl,
    // 只从一个站点保留其插件要求连接；见 `embedOf`。
    embed: Optional(2000),
  }), { maxItems: 100 }),
  next: Optional(2000),
});

/** 源的 `fetch` 返回了什么：它保存在它的数据目录中的文件，项目需要它。 */
const FetchResult = Type.Object({
  file: Type.String({ minLength: 1, maxLength: 1000 }),
  name: Optional(200),
  author: Optional(200),
  license: Optional(200),
  url: HttpsUrl,
});

/**
 * 插件的素材来源：在项目素材显示之前搜索、检查，以及个人或智能体补充的内容，从插件的数据目录中取入项目媒体。
 */
export class LibrarySources {
  /** 每个插件都添加，一次一个：一个源可能保存每个取到的同名。 */
  readonly #adding = new Map<string, Promise<unknown>>();

  constructor(
    private readonly plugins: PluginServices,
    private readonly projects: Pick<ProjectManager, "addMedia" | "sourcedMedia">,
  ) {}

  /** `folder` 项目中插件的源头。 */
  list(folder: string, locale?: PluginLocale): Promise<LibrarySource[]> {
    return this.plugins.assetSources(folder, locale);
  }

  async search(folder: string, request: LibrarySourceSearchRequest, signal?: AbortSignal): Promise<LibrarySourceResults> {
    const source = await this.#source(folder, request.source);
    if (request.media && !source.media.includes(request.media)) throw new AssetSourceError(`${source.title} has no ${request.media}`, 400);
    if (request.collection && !source.collections?.some((collection) => collection.id === request.collection)) throw new AssetSourceError(`${source.title} has no collection ${request.collection}`, 400);
    const value = await this.#run(folder, source.id, "search", {
      query: request.query,
      ...(request.media ? { media: request.media } : {}),
      ...(request.cursor ? { cursor: request.cursor } : {}),
      ...(request.collection ? { collection: request.collection } : {}),
    }, signal);
    if (!Check(SearchResults, value)) throw new AssetSourceError(`${source.title} returned results OhMyGame can't read`, 502);
    const results = value as Static<typeof SearchResults>;
    return {
      items: results.items.filter((item) => source.media.includes(item.mediaType)).map((item) => pickItem(item, source.embedHosts ?? [])),
      ...(results.next ? { next: results.next } : {}),
    };
  }

  /**
   * 将结果下载到项目的媒体中。它的功劳是源的 `fetch` 给出的，否则就是搜索时显示的。
   */
  async add(project: SourceProject, sourceId: string, item: SourceItemToAdd, signal?: AbortSignal): Promise<SourcedAsset> {
    const source = await this.#source(project.workspacePath, sourceId);
    const before = this.#adding.get(source.plugin) ?? Promise.resolve();
    const added = before.then(() => this.#add(project, source, item, signal));
    const settled = added.catch(() => undefined);
    this.#adding.set(source.plugin, settled);
    void settled.then(() => { if (this.#adding.get(source.plugin) === settled) this.#adding.delete(source.plugin); });
    return added;
  }

  async #add({ projectId, workspacePath }: SourceProject, source: LibrarySource, item: SourceItemToAdd, signal?: AbortSignal): Promise<SourcedAsset> {
    if (!source.media.includes(item.mediaType)) throw new AssetSourceError(`${source.title} has no ${item.mediaType}`, 400);
    // 之前添加的结果是它成为的文件，没有第二次下载。
    const key = `${source.id}#${item.id}`;
    const kept = await this.projects.sourcedMedia(projectId, key);
    if (kept) return { path: kept, name: path.basename(kept), sourcedFrom: { source: source.id, item: item.id, ...credit({}, item) } };
    const value = await this.#run(workspacePath, source.id, "fetch", { id: item.id, mediaType: item.mediaType }, signal);
    if (!Check(FetchResult, value)) throw new AssetSourceError(`${source.title} returned a file OhMyGame can't read`, 502);
    const fetched = value as Static<typeof FetchResult>;
    const file = await this.#fileInDataFolder(source, fetched.file);
    try {
      const name = path.basename(fetched.name ?? fetched.file);
      const media = workspaceMediaInfo(name);
      if (!media || media.mediaType !== item.mediaType) throw new AssetSourceError(`${source.title} returned ${name}, which isn't ${item.mediaType}`, 502);
      const { size } = await stat(file);
      if (size === 0 || size > LIBRARY_UPLOAD_MAX_BYTES) throw new AssetSourceError(`${source.title} returned a file that is empty or larger than 200 MB`, 502);
      // SVG 被检查为整词，作为文本；其他类型被其第一个字节。
      const head = media.contentType === "image/svg+xml" ? await readFile(file) : await readHead(file);
      if (!isMediaOfType(head, media.contentType as LibraryUploadMediaType)) throw new AssetSourceError(`${source.title} returned ${name}, whose data isn't ${media.contentType}`, 502);
      signal?.throwIfAborted();
      return {
        path: await this.projects.addMedia(projectId, name, { file }, { source: key }),
        name,
        sourcedFrom: { source: source.id, item: item.id, ...credit(fetched, item) },
      };
    } finally {
      await rm(file, { force: true });
    }
  }

  async #source(folder: string, id: string): Promise<LibrarySource> {
    const source = (await this.plugins.assetSources(folder)).find((candidate) => candidate.id === id);
    if (!source) throw new AssetSourceError("This source isn't available: its plugin is off in this project, removed or not allowed what it asks for", 404);
    return source;
  }

  async #run(folder: string, source: string, handler: "search" | "fetch", input: unknown, signal?: AbortSignal): Promise<unknown> {
    try {
      return await this.plugins.runAssetSource(folder, source, handler, { input, ...(signal ? { signal } : {}) });
    } catch (cause) {
      if (cause instanceof AssetSourceError) throw cause;
      throw new AssetSourceError(cause instanceof Error ? cause.message : String(cause), 502);
    }
  }

  /** 插件的文件，当它从插件的数据目录中导出时被拒绝。 */
  async #fileInDataFolder(source: LibrarySource, file: string): Promise<string> {
    const folder = await realpath(this.plugins.dataFolder(source.plugin)).catch(() => undefined);
    const resolved = folder ? await realpath(path.resolve(folder, file)).catch(() => undefined) : undefined;
    if (!folder || !resolved || !resolved.startsWith(`${folder}${path.sep}`)) throw new AssetSourceError(`${source.title} returned a file outside its data folder`, 502);
    if (!(await stat(resolved)).isFile()) throw new AssetSourceError(`${source.title} returned something that isn't a file`, 502);
    return resolved;
  }
}

/** 项目的源结果被添加，其源的插件必须被插入。 */
export interface SourceProject {
  projectId: string;
  workspacePath: string;
}

/** 一个来源的结果，添加到一个项目中。 */
export interface SourcedAsset {
  path: string;
  name: string;
  sourcedFrom: LibraryAssetSourcing;
}

/** 加上搜索时显示的功劳，。 */
export type SourceItemToAdd = Pick<LibrarySourceItem, "id" | "mediaType" | "author" | "license" | "url">;

/**
 * 是谁做的，它的执照和页面：每个都是 `fetch` 在给出一个时，或者从搜索结果中，所以一个只在其结果中命名的源仍然保留着他们的素材。
 */
function credit(fetched: Partial<Static<typeof FetchResult>>, item: SourceItemToAdd): { author?: string; license?: string; url?: string } {
  const author = fetched.author ?? item.author;
  const license = fetched.license ?? item.license;
  const url = fetched.url ?? (item.url?.startsWith("https://") ? item.url : undefined);
  return { ...(author ? { author } : {}), ...(license ? { license } : {}), ...(url ? { url } : {}) };
}

function pickItem(item: Static<typeof SearchResults>["items"][number], embedHosts: string[]): LibrarySourceItem {
  const keys = ["id", "name", "mediaType", "thumbnail", "width", "height", "duration", "author", "license", "url", "preview"] as const;
  // 只有声音有东西听。
  const picked = Object.fromEntries(keys.flatMap((key) => item[key] === undefined || (key === "preview" && item.mediaType !== "audio") ? [] : [[key, item[key]]])) as unknown as LibrarySourceItem;
  const embed = item.embed === undefined ? undefined : embedOf(item.embed, embedHosts);
  return embed ? { ...picked, embed } : picked;
}

async function readHead(file: string): Promise<Buffer> {
  const handle = await open(file, "r");
  try {
    const buffer = Buffer.alloc(64 * 1024);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}
