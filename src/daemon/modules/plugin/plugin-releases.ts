import { createHash, createPublicKey, randomUUID, verify } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { Type, type Static } from "typebox";
import { Errors } from "typebox/value";
import {
  PLUGIN_ARCHIVE_MAX_BYTES,
  PLUGIN_ARCHIVE_MAX_ENTRIES,
} from "../../../shared/plugins/plugins.js";
import { isNewerPluginVersion, isPluginVersion } from "../../../shared/plugins/plugins.js";
import { extractArchive } from "../../storage/archive-extraction.js";
import { indexPluginPackage, type PluginIndex, type PluginIndexEntry } from "./plugin-index.js";
import type { PluginServices } from "./plugin-services.js";

// 目录中的插件。
// 发行是包的 ZIP，其记录上标注其id，版本，摘要和出版商键的签名。
// 应用信任几个键，每个键都为自己的出版商；只有当其键可能为其出版商签名时，其字节才安装，匹配摘要，签名检查，内部的包说出相同的id和版本。
//
// 版本在 `<plugin-store>/packages/` 下并肩安装，因此更新后不会自行改变一个项目：每个项目保留版本的 `ohmygame.json` 披针直到被移动者移动，而后移就是回滚。

export const Release = Type.Object(
  {
    id: Type.String({ pattern: "^[a-z0-9]+(?:-[a-z0-9]+)*/[a-z0-9]+(?:-[a-z0-9]+)*$" }),
    version: Type.String({ minLength: 5, maxLength: 256 }),
    url: Type.String({ pattern: "^https://", maxLength: 2048 }),
    size: Type.Integer({ minimum: 1, maximum: PLUGIN_ARCHIVE_MAX_BYTES }),
    sha256: Type.String({ pattern: "^[0-9a-f]{64}$" }),
    key: Type.String({ pattern: "^[a-z0-9-]{1,64}$" }),
    signature: Type.String({ minLength: 1, maxLength: 200 }),
  },
  { additionalProperties: false },
);

const Catalog = Type.Object(
  {
    schema: Type.Literal(1),
    plugins: Type.Array(
      Type.Object(
        {
          id: Type.String(),
          releases: Type.Array(Release, { maxItems: 200 }),
        },
        { additionalProperties: false },
      ),
      { maxItems: 5000 },
    ),
  },
  { additionalProperties: true },
);

export type PluginRelease = Static<typeof Release>;
export type PluginCatalog = Static<typeof Catalog>;

/**
 * 键入应用信任，通过id：一个Ed25519公钥（SPKI，Base64），以及它为其所签名的出版商，每张的 `*`，就像市场的关键一样。
 */
export type PluginReleaseKeys = Record<string, { publicKey: string; publishers: readonly string[] | "*" }>;

/**
 * 市场的关键，它会签下每个发布其索引列表（WhiteTowerAI/ohmygame-plugins）的单位。索引检查每个出版商拥有它的存储器，所以每个出版商的关键标志。
 */
export const MARKET_RELEASE_KEYS: PluginReleaseKeys = {
  "ohmygame-market-1": { publicKey: "MCowBQYDK2VwAyEA8sWKJq/mIHK7kKptXzPMAvUfM8sbx3pqo7s7zrCXU7s=", publishers: "*" },
};

export class PluginReleaseError extends Error {
  readonly statusCode = 400;

  constructor(message: string, readonly retryable = false) {
    super(message);
  }
}

/** 字节是发行的签名封面。 */
export function releaseMessage(release: Pick<PluginRelease, "id" | "version" | "sha256">): Buffer {
  return Buffer.from(`ohmygame-plugin-release:1\n${release.id}\n${release.version}\n${release.sha256}`);
}

export function readCatalog(value: unknown): PluginCatalog {
  const errors = [...Errors(Catalog, value)];
  if (errors.length)
    throw new PluginReleaseError(
      `The plugin catalog is invalid: ${errors.slice(0, 3).map((error) => `${error.instancePath || "/"} ${error.message}`).join("; ")}`,
    );
  return value as PluginCatalog;
}

/** 发布比安装时更新，每个插件更新。 */
export function availableUpdates(catalog: PluginCatalog, index: PluginIndex): PluginRelease[] {
  const updates: PluginRelease[] = [];
  for (const plugin of catalog.plugins) {
    const installed = index.get(plugin.id);
    if (!installed) continue;
    const newest = plugin.releases
      .filter((release) => release.id === plugin.id)
      .reduce<PluginRelease | undefined>(
        (best, release) => (!best || isNewerPluginVersion(release.version, best.version) ? release : best),
        undefined,
      );
    if (newest && isNewerPluginVersion(newest.version, installed.version)) updates.push(newest);
  }
  return updates;
}

/** 检查该记录的签名，并使用可能为其出版商签名的键。 */
export function verifyReleaseSignature(release: PluginRelease, keys: PluginReleaseKeys): void {
  const key = keys[release.key];
  const publisher = release.id.split("/")[0]!;
  if (!key) throw new PluginReleaseError(`${release.id} is signed with a key this app doesn't know`);
  if (key.publishers !== "*" && !key.publishers.includes(publisher))
    throw new PluginReleaseError(`The key ${release.key} doesn't sign for ${publisher}`);
  let ok = false;
  try {
    ok = verify(
      null,
      releaseMessage(release),
      createPublicKey({ key: Buffer.from(key.publicKey, "base64"), format: "der", type: "spki" }),
      Buffer.from(release.signature, "base64"),
    );
  } catch {
    ok = false;
  }
  if (!ok) throw new PluginReleaseError(`${release.id} ${release.version} has an invalid signature`);
}

export interface InstallReleaseOptions {
  release: unknown;
  keys: PluginReleaseKeys;
  services: PluginServices;
  /** `<plugin-store>/packages`. */
  directory: string;
  /** 保存释放的存档到文件，最多为 `maxBytes`。 */
  download: (url: string, file: string, maxBytes: number, signal?: AbortSignal) => Promise<void>;
  signal?: AbortSignal;
}

/** 安装一个发布在飞行中，所以两个请求共享一个安装。 */
const installing = new Map<string, Promise<PluginIndexEntry>>();

/**
 * 下载、验证和安装一个版本。返回索引条目；当个人打开时，它要求的就被允许。
 */
export function installRelease(options: InstallReleaseOptions): Promise<PluginIndexEntry> {
  const errors = [...Errors(Release, options.release)];
  if (errors.length)
    return Promise.reject(new PluginReleaseError(
      `The release is invalid: ${errors.slice(0, 3).map((error) => `${error.instancePath || "/"} ${error.message}`).join("; ")}`,
    ));
  const release = options.release as PluginRelease;
  if (!isPluginVersion(release.version))
    return Promise.reject(new PluginReleaseError(`${release.version} isn't a version`));
  const key = `${release.id}@${release.version}`;
  const pending = installing.get(key);
  if (pending) return pending;
  const install = installVerified(release, options).finally(() => installing.delete(key));
  installing.set(key, install);
  return install;
}

async function installVerified(release: PluginRelease, options: InstallReleaseOptions): Promise<PluginIndexEntry> {
  // 签名在下载任何内容之前被检查。
  verifyReleaseSignature(release, options.keys);
  await options.services.ready();
  const installed = options.services.index.get(release.id, release.version);
  if (installed) return installed;

  const directory = path.resolve(options.directory);
  const staging = path.join(directory, `.staging-${randomUUID()}`);
  const archive = `${staging}.zip`;
  await mkdir(staging, { recursive: true });
  try {
    const root = await unpackRelease(release, archive, staging, (file) => options.download(release.url, file, release.size, options.signal));
    // 包在索引或其他任何内容看到之前被检查其解开的位置，所以发行无法替换另一个插件。
    const checked = await indexPluginPackage(root);
    if (!checked.ok)
      throw new PluginReleaseError(
        `${release.id} ${release.version} isn't a valid plugin: ${checked.issues.slice(0, 3).map((issue) => `${issue.path} ${issue.message}`).join("; ")}`,
      );
    if (checked.entry.id !== release.id || checked.entry.version !== release.version)
      throw new PluginReleaseError(
        `The package is ${checked.entry.id} ${checked.entry.version}, not the ${release.id} ${release.version} its release names`,
      );
    return await options.services.installManaged(root, {
      consent: false,
      before: async () => {
        // 脱离的释放会标出包，但不会带有安装源。它不能替换包并继承源的数据。
        if (options.services.index.get(release.id))
          throw new PluginReleaseError(`${release.id} is already installed. Update it from its original source.`);
      },
    });
  } finally {
    await rm(staging, { recursive: true, force: true });
    await rm(archive, { force: true });
  }
}

/**
 * 下载一个发行的存档到 `archive`，检查它的大小并消化它的记录，然后将其拆解为 `folder`。返回软件包的根。在此之前将检查记录的签名。
 */
export async function unpackRelease(release: Pick<PluginRelease, "id" | "version" | "size" | "sha256">, archive: string, folder: string, download: (file: string) => Promise<void>): Promise<string> {
  await download(archive);
  const { size } = await stat(archive);
  if (size !== release.size)
    throw new PluginReleaseError(`${release.id} ${release.version} is ${size} bytes, not the ${release.size} its release says`);
  const hash = createHash("sha256");
  await pipeline(createReadStream(archive), hash);
  if (hash.digest("hex") !== release.sha256)
    throw new PluginReleaseError(`${release.id} ${release.version} doesn't match its digest`);
  // 包中包含一个目录安装的内容，包括模板的 `.gitignore` 等点文件。只有显示目录有固定位置：包的顶部，或它被拉合的目录内。
  let wrapped = false;
  await extractArchive(archive, folder, {
    maxEntries: PLUGIN_ARCHIVE_MAX_ENTRIES,
    maxBytes: PLUGIN_ARCHIVE_MAX_BYTES,
    include: (relative) => {
      const parts = relative.split("/").filter(Boolean);
      parts.forEach((part, index) => {
        if (part !== ".ohmygame-plugin" || index === 0) return;
        if (index === 1 && !parts[0]!.startsWith(".")) {
          wrapped = true;
          return;
        }
        throw new PluginReleaseError(`${release.id} has a manifest folder outside its package: ${relative}`);
      });
      return true;
    },
    error: (reason) => new PluginReleaseError(`${release.id} ${release.version}'s archive is unusable (${reason})`),
  });
  // 一个包，其目录未打开的包装，已拉到该目录。
  const items = await readdir(folder);
  const root = items.length === 1 && !items[0]!.startsWith(".") && (await stat(path.join(folder, items[0]!))).isDirectory()
    ? path.join(folder, items[0]!)
    : folder;
  if (wrapped && root === folder)
    throw new PluginReleaseError(`${release.id} has a manifest folder outside its package`);
  return root;
}

/** 下载超过 HTTPS，并有大小限制；被应用使用，在测试中替换。 */
export async function downloadRelease(url: string, file: string, maxBytes: number, signal?: AbortSignal): Promise<void> {
  if (!url.startsWith("https://")) throw new PluginReleaseError("Releases download over HTTPS only");
  // 在获取之前保留目的地，因此失败的尝试只删除自己的文件。
  const destination = await open(file, "wx");
  try {
    const response = await fetch(url, { redirect: "follow", ...(signal ? { signal } : {}) });
    if (!response.ok || !response.body) {
      const { status, headers } = response;
      const throttled = status === 403 && (headers.has("retry-after") || headers.get("x-ratelimit-remaining") === "0");
      // GitHub 的发布 CDN 也使用618来进行临时拒绝。
      const retryable = throttled || [408, 425, 429, 500, 502, 503, 504, 618].includes(status);
      throw new PluginReleaseError(`The download failed (${status})`, retryable);
    }
    if (!response.url.startsWith("https://")) throw new PluginReleaseError("The download left HTTPS");
    let received = 0;
    const limit = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        received += chunk.byteLength;
        if (received > maxBytes) done(new PluginReleaseError("The download is larger than allowed"));
        else done(null, chunk);
      },
    });
    await pipeline(
      Readable.fromWeb(response.body as import("node:stream/web").ReadableStream),
      limit,
      destination.createWriteStream(),
      ...(signal ? [{ signal }] : []),
    );
  } catch (error) {
    await destination.close();
    await rm(file, { force: true });
    throw error;
  }
}
