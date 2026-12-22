import { createHash, createPublicKey, verify } from "node:crypto";
import path from "node:path";
import { Type, type Static } from "typebox";
import { Check } from "typebox/value";
import { MEDIA_FILE_TYPES, mediaFileInfo } from "@/shared/media/media-files.js";
import { isSkillName, SKILL_ARCHIVE_MAX_BYTES, type MarketSkill, type SkillMarketListing } from "@/shared/agent/skills.js";
import { indexImage, isIndexUrl, MarketSource, readLimited } from "@/daemon/modules/plugin/plugin-market.js";
import type { PluginReleaseKeys } from "@/daemon/modules/plugin/plugin-releases.js";

// 技能市场： WhiteTowerAI/ohmygame-skills. 构建的指数
// 每个技能有一个归档，用技能市场自己的键在自己发的讯息上签名，因此技能的签名不能通过插件。
// 索引列表，签名保证：只有当签名检查和下载与其摘要匹配时，才会安装归档。
// 见 docs/skills.md.

/** ohmygame-技能工作公布的索引； `OHMYGAME_SKILL_INDEX_URL` 取代它，空的则关闭市场。 */
export const SKILL_INDEX_URL = "https://skills.ohmygame.ai/skills/v1/index.json";

const REQUEST_TIMEOUT_MS = 15_000;
/** 技能下载比索引要大，可能走过一条慢线。 */
const DOWNLOAD_TIMEOUT_MS = 5 * 60_000;
/** 封面和移动预览：封面可能与其技能一样大。 */
const ASSET_MAX_BYTES = 20 * 1024 * 1024;
const ASSET_CACHE_LIMIT = 128;
/** 更大的图片被再次读取而不是保存。 */
const ASSET_CACHE_MAX_BYTES = 1024 * 1024;

const NAME = "^[a-z0-9]+(?:-[a-z0-9]+)*$";
const ASSET = Type.String({ maxLength: 500 });
export const SkillRelease = Type.Object({
  name: Type.String({ pattern: NAME, maxLength: 64 }),
  version: Type.String({ pattern: "^[0-9a-f]{16}$" }),
  url: Type.String({ pattern: "^https://", maxLength: 2048 }),
  size: Type.Integer({ minimum: 1 }),
  sha256: Type.String({ pattern: "^[0-9a-f]{64}$" }),
  key: Type.String({ minLength: 1, maxLength: 64 }),
  signature: Type.String({ minLength: 1, maxLength: 200 }),
});
export type SkillRelease = Static<typeof SkillRelease>;
const IndexedSkill = Type.Object({
  name: Type.String({ pattern: NAME, maxLength: 64 }),
  description: Type.String({ maxLength: 1024 }),
  categories: Type.Array(Type.String({ maxLength: 64 }), { maxItems: 10 }),
  collection: Type.Optional(Type.String({ pattern: NAME, maxLength: 64 })),
  projectTypes: Type.Optional(Type.Array(Type.String({ maxLength: 64 }), { maxItems: 20 })),
  links: Type.Optional(Type.Array(Type.String({ pattern: NAME, maxLength: 64 }), { maxItems: 100 })),
  cover: Type.Optional(ASSET),
  motion: Type.Optional(ASSET),
  scripts: Type.Boolean(),
  size: Type.Integer({ minimum: 0 }),
  release: SkillRelease,
});
type IndexedSkill = Static<typeof IndexedSkill>;
const SkillIndex = Type.Object({
  schemaVersion: Type.Literal(1),
  categories: Type.Array(Type.Object({ id: Type.String({ maxLength: 64 }), name: Type.Record(Type.String(), Type.String({ maxLength: 200 })) }), { maxItems: 100 }),
  collections: Type.Array(Type.Object({
    id: Type.String({ pattern: NAME, maxLength: 64 }),
    title: Type.String({ maxLength: 200 }),
    description: Type.String({ maxLength: 2000 }),
    cover: Type.Optional(ASSET),
    skills: Type.Array(Type.String({ pattern: NAME, maxLength: 64 }), { maxItems: 500 }),
  }), { maxItems: 500 }),
  skills: Type.Array(IndexedSkill, { maxItems: 5000 }),
});
type SkillIndex = Static<typeof SkillIndex>;

export class SkillMarketError extends Error {
  constructor(message: string, readonly statusCode = 400) {
    super(message);
  }
}

/**
 * 技能市场的关键（WhiteTowerAI/ohmygame-skills），与插件市场分开，所以两个寄存器的键都不能为另一个签名。
 */
export const SKILL_RELEASE_KEYS: PluginReleaseKeys = {
  "ohmygame-skills-1": { publicKey: "MCowBQYDK2VwAyEAUpEcRV7qtO5SMuLibqxMY/c/qpEzswqXmmk75EJhKDs=", publishers: "*" },
};

/** 字节是Skill发行的签名封面。 */
export function skillReleaseMessage(release: Pick<SkillRelease, "name" | "version" | "sha256">): Buffer {
  return Buffer.from(`ohmygame-skill-release:1\n${release.name}\n${release.version}\n${release.sha256}`);
}

/** 检查一个Skill的唱片市场的关键：一个为每个出版商签名。 */
export function verifySkillRelease(release: SkillRelease, keys: PluginReleaseKeys): boolean {
  const key = keys[release.key];
  if (!key || key.publishers !== "*") return false;
  try {
    return verify(null, skillReleaseMessage(release), createPublicKey({ key: Buffer.from(key.publicKey, "base64"), format: "der", type: "spki" }), Buffer.from(release.signature, "base64"));
  } catch {
    return false;
  }
}

/** 市场下载的Skill，然后检查，安装。 */
export interface MarketDownload {
  name: string;
  version: string;
  archive: Buffer;
}

export interface SkillMarketOptions {
  /** `index.json`；没有市场就没有市场。 */
  url?: string | undefined;
  /** 保留最后一个索引，用于网络下架时。 */
  directory: string;
  fetch?: typeof fetch;
  now?: () => number;
  /** 取代市场钥匙，用于测试。 */
  keys?: PluginReleaseKeys;
}

export class SkillMarket {
  readonly #source: MarketSource<SkillIndex> | undefined;
  readonly #fetch: typeof fetch;
  readonly #keys: PluginReleaseKeys;
  readonly #assets = new Map<string, Promise<{ bytes: Buffer; contentType: string }>>();

  constructor(options: SkillMarketOptions) {
    this.#fetch = options.fetch ?? ((...request) => fetch(...request));
    this.#keys = options.keys ?? SKILL_RELEASE_KEYS;
    const now = options.now ?? Date.now;
    this.#source = options.url && isIndexUrl(options.url)
      // 被地址所保存，所以不同的市场从来没有显示或安装这个一个人的技巧。
      ? new MarketSource<SkillIndex>(options.url, path.join(options.directory, `market-index-${sha256(options.url).slice(0, 16)}.json`),
        { read: (url, maxBytes) => this.#read(url, maxBytes, REQUEST_TIMEOUT_MS), now }, undefined, (value): value is SkillIndex => Check(SkillIndex, value))
      : undefined;
  }

  /** 发现显示，在 `locale` 中：技能的签名检查。 */
  async listing(locale: string | undefined): Promise<SkillMarketListing> {
    if (!this.#source) return { status: "off", categories: [], collections: [], skills: [] };
    const index = await this.#source.current();
    if (!index) return { status: "unavailable", categories: [], collections: [], skills: [] };
    const language = locale === "zh-CN" ? "zh-CN" : "en";
    // 藏品的"技能"没有自己的封面，就显示了藏品的"。
    const covers = new Map(index.collections.flatMap((collection) => collection.cover ? [[collection.id, collection.cover] as const] : []));
    const cover = (file: string | undefined) => (file && this.#assetUrl(file) ? { cover: file } : {});
    const skills = this.#installable(index).map((skill): MarketSkill => ({
      name: skill.name,
      description: skill.description,
      categories: skill.categories,
      ...(skill.collection ? { collection: skill.collection } : {}),
      ...(skill.projectTypes ? { projectTypes: skill.projectTypes } : {}),
      ...(skill.links?.length ? { links: skill.links } : {}),
      ...(cover(skill.cover ?? (skill.collection ? covers.get(skill.collection) : undefined))),
      ...(skill.motion && this.#assetUrl(skill.motion) ? { motion: skill.motion } : {}),
      scripts: skill.scripts,
      size: skill.size,
      version: skill.release.version,
    }));
    const listed = new Set(skills.map(({ name }) => name));
    return {
      status: "ok",
      ...(this.#source.stale ? { stale: true as const } : {}),
      categories: index.categories.map(({ id, name }) => ({ id, name: name[language] ?? name.en ?? id })),
      collections: index.collections.flatMap((collection) => {
        const inside = collection.skills.filter((name) => listed.has(name));
        return inside.length ? [{
          id: collection.id,
          title: collection.title,
          description: collection.description,
          ...(collection.cover && this.#assetUrl(collection.cover) ? { cover: collection.cover } : {}),
          skills: inside,
        }] : [];
      }),
      skills,
    };
  }

  /** 最新版本的每个技能市场列表，按名称。 */
  async versions(): Promise<Map<string, string>> {
    const index = await this.#source?.current();
    return new Map(index ? this.#installable(index).map((skill) => [skill.name, skill.release.version]) : []);
  }

  /**
   * 封面或移动预览索引列表，从索引自己的主机：它的名字是它的文摘，下载必须匹配。
   */
  async asset(file: string): Promise<{ bytes: Buffer; contentType: string } | undefined> {
    const index = await this.#source?.current();
    const url = index && this.#assetUrl(file);
    if (!url) return undefined;
    // 只能看"发现"显示的：一种技术，它的签名检查，和它们集。
    const installable = this.#installable(index);
    const names = new Set(installable.map(({ name }) => name));
    const listed = installable.some((skill) => skill.cover === file || skill.motion === file)
      || index.collections.some((collection) => collection.cover === file && collection.skills.some((name) => names.has(name)));
    const digest = /(?:^|\/)([0-9a-f]{64})\.[a-z0-9]+$/.exec(file)?.[1];
    const type = mediaFileInfo(file);
    if (!listed || !digest || !type || (type.mediaType !== "image" && type.mediaType !== "video")) return undefined;
    let read = this.#assets.get(file);
    if (!read) {
      read = this.#read(url, ASSET_MAX_BYTES, REQUEST_TIMEOUT_MS, "error").then((bytes) => {
        if (sha256(bytes) !== digest) throw new Error("The picture doesn't match its name");
        if (bytes.length > ASSET_CACHE_MAX_BYTES) this.#assets.delete(file);
        return { bytes, contentType: type.contentType };
      });
      this.#assets.set(file, read);
      // 下次再次尝试失败的读取。
      read.catch(() => this.#assets.delete(file));
      if (this.#assets.size > ASSET_CACHE_LIMIT) this.#assets.delete(this.#assets.keys().next().value!);
    }
    return read;
  }

  /**
   * 下载一个技能以及它所链接的技能， `skip` 不命名，每个都检查它所签名的文摘。整个失败。
   */
  async download(name: string, options: { skip?: ReadonlySet<string>; alone?: boolean } = {}): Promise<MarketDownload[]> {
    if (!this.#source) throw new SkillMarketError("The Skills market is off.", 409);
    const index = await this.#source.current();
    if (!index) throw new SkillMarketError("The Skills market can't be reached right now.", 503);
    const installable = new Map(this.#installable(index).map((skill) => [skill.name, skill]));
    if (!installable.has(name)) throw new SkillMarketError(`The Skills market has no Skill named ${name}.`, 404);
    // 技能，然后每一个技能，和他们连接的；通过一个已经存在，作为它可能没有的联系。
    const wanted: IndexedSkill[] = [];
    const seen = new Set<string>();
    const queue = [name];
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      if (seen.has(next)) continue;
      seen.add(next);
      const skill = installable.get(next);
      if (!skill) throw new SkillMarketError(`${name} needs ${next}, which the Skills market doesn't offer right now.`, 502);
      if (next === name || !options.skip?.has(next)) wanted.push(skill);
      if (!options.alone) queue.push(...(skill.links ?? []));
    }
    return Promise.all(wanted.map(async (skill) => {
      const { release } = skill;
      let archive: Buffer;
      try {
        // 仅从市场本身的宿主，而不跟随其他地方。
        archive = await this.#read(release.url, release.size, DOWNLOAD_TIMEOUT_MS, "error");
      } catch (cause) {
        throw new SkillMarketError(`${skill.name} couldn't be downloaded (${(cause as Error).message}).`, 502);
      }
      if (archive.length !== release.size || sha256(archive) !== release.sha256)
        throw new SkillMarketError(`${skill.name} didn't download as the market signed it.`, 502);
      return { name: skill.name, version: release.version, archive };
    }));
  }

  /** 签名检查的技巧，这些是显示或安装的。 */
  #installable(index: SkillIndex): IndexedSkill[] {
    return index.skills.filter((skill) => isSkillName(skill.name) && skill.release.name === skill.name
      && skill.release.size <= SKILL_ARCHIVE_MAX_BYTES && this.#onMarket(skill.release.url) && verifySkillRelease(skill.release, this.#keys));
  }

  /** 索引本身主机上的地址：索引没有签名，因此无法发送下载到其他地方。 */
  #onMarket(url: string): boolean {
    try {
      return Boolean(this.#source) && new URL(url).origin === new URL(this.#source!.url).origin;
    } catch {
      return false;
    }
  }

  #assetUrl(file: string): string | undefined {
    if (!this.#source || !file.startsWith("assets/")) return undefined;
    const extension = file.slice(file.lastIndexOf(".")).toLowerCase();
    return extension in MEDIA_FILE_TYPES ? indexImage(this.#source.url, file) : undefined;
  }

  async #read(url: string, maxBytes: number, timeout: number, redirect: RequestRedirect = "follow"): Promise<Buffer> {
    const response = await this.#fetch(url, { redirect, signal: AbortSignal.timeout(timeout) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return readLimited(response, maxBytes);
  }
}

function sha256(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}
