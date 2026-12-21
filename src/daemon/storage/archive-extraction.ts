import { createWriteStream } from "node:fs";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import yauzl, { type Entry, type ZipFile } from "yauzl";

export interface ArchiveExtractionOptions {
  maxEntries: number;
  maxBytes: number;
  /**
   * 检查安全的相对路径；返回 false 以离开条目，或丢弃以拒绝归档。
   */
  include?: (relativePath: string, entry: Entry) => boolean;
  /** 创建每次失败的错误，所以呼叫者保留自己的类型和措辞。 */
  error: (reason: ArchiveExtractionFailure) => Error;
}

export type ArchiveExtractionFailure =
  | "invalid-zip"
  | "unreadable"
  | "too-large"
  | "invalid-path"
  | "symbolic-link"
  | "duplicate-path";

export interface TarballExtractionOptions {
  maxEntries: number;
  maxBytes: number;
  error: (reason: "invalid-tar" | "too-large" | "invalid-path" | "symbolic-link" | "duplicate-path") => Error;
}

// 一条其另一条已走过的道路，也按大小写不敏感文件系统进行，或将目录命名为文件。
const COLLISIONS = new Set(["EEXIST", "ENOTDIR", "EISDIR"]);

/**
 * 将 ZIP 归档提取到空目标。路径带有反鞭打、 驱动消息、 绝对根或 `.` / `..` 片段拒绝归档， `include` 保存的符号链接也是如此；文件是完全创建的，因此无法替换另一个条目。
 */
export async function extractArchive(
  archivePath: string,
  destination: string,
  options: ArchiveExtractionOptions,
): Promise<void> {
  const zip = await openZip(archivePath, options);
  let entries = 0;
  let bytes = 0;
  try {
    while (true) {
      const entry = await nextEntry(zip, options);
      if (!entry) break;
      entries += 1;
      bytes += entry.uncompressedSize;
      if (
        entries > options.maxEntries ||
        bytes > options.maxBytes ||
        entry.uncompressedSize > options.maxBytes
      ) {
        throw options.error("too-large");
      }
      const relative = archiveEntryPath(entry, options);
      // 来电者自己的路径规则是第一，所以他们决定什么被跳过。
      if (options.include && !options.include(relative, entry)) continue;
      const fileType = (entry.externalFileAttributes >>> 16) & 0xf000;
      if (fileType === 0xa000) throw options.error("symbolic-link");
      try {
        if (relative.endsWith("/")) {
          await mkdir(path.join(destination, relative), { recursive: true });
          continue;
        }
        const target = path.join(destination, relative);
        await mkdir(path.dirname(target), { recursive: true });
        await pipeline(
          await openEntry(zip, entry, options),
          createWriteStream(target, { flags: "wx" }),
        );
        if ((entry.externalFileAttributes >>> 16) & 0o111)
          await chmod(target, 0o755);
      } catch (cause) {
        if (COLLISIONS.has((cause as NodeJS.ErrnoException).code ?? "")) {
          throw options.error("duplicate-path");
        }
        throw cause;
      }
    }
  } finally {
    zip.close();
  }
}

/**
 * 以 `extractArchive` 的相同规则提取 gziped tar 归档。只有文件和目录才会出来：任何链接或设备都会拒绝归档。
 */
export async function extractTarball(
  archivePath: string,
  destination: string,
  options: TarballExtractionOptions,
): Promise<void> {
  const tar = await gunzipLimited(await readFile(archivePath), options);
  let offset = 0;
  let entries = 0;
  let bytes = 0;
  // 一条漫长的道路进入了自己的入口就在它命名之前。
  let longPath: string | undefined;
  while (offset + TAR_BLOCK <= tar.length) {
    const header = tar.subarray(offset, offset + TAR_BLOCK);
    if (header.every((byte) => byte === 0)) break;
    if (!tarChecksumMatches(header)) throw options.error("invalid-tar");
    const size = tarNumber(header, 124, 12, options);
    const type = String.fromCharCode(header[156]!);
    const start = offset + TAR_BLOCK;
    const end = start + size;
    if (end > tar.length) throw options.error("invalid-tar");
    offset = start + Math.ceil(size / TAR_BLOCK) * TAR_BLOCK;
    const body = tar.subarray(start, end);
    if (type === "g") continue;
    if (type === "x") {
      longPath = paxPath(body, options) ?? longPath;
      continue;
    }
    if (type === "L") {
      longPath = tarString(body, 0, body.length);
      continue;
    }
    if (type === "1" || type === "2") throw options.error("symbolic-link");
    if (!["0", "\0", "7", "5"].includes(type)) throw options.error("invalid-tar");
    entries += 1;
    bytes += size;
    if (entries > options.maxEntries || bytes > options.maxBytes) throw options.error("too-large");
    // `tar -C folder .` 以 `./` 开始每个路径，并列出目录本身。
    const name = (longPath ?? tarPath(header)).replace(/^(?:\.\/)+/, "");
    longPath = undefined;
    if (type === "5" && (!name || name === ".")) continue;
    const relative = safeEntryPath(name, options);
    const target = path.join(destination, relative);
    try {
      if (type === "5" || relative.endsWith("/")) {
        await mkdir(target, { recursive: true });
        continue;
      }
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, body, { flag: "wx" });
      if (tarNumber(header, 100, 8, options) & 0o111) await chmod(target, 0o755);
    } catch (cause) {
      if (COLLISIONS.has((cause as NodeJS.ErrnoException).code ?? "")) throw options.error("duplicate-path");
      throw cause;
    }
  }
}

const TAR_BLOCK = 512;

async function gunzipLimited(
  compressed: Buffer,
  options: TarballExtractionOptions,
): Promise<Buffer> {
  try {
    // 每个条目可以取几个块的标头超出其内容。
    return await promisify(gunzip)(compressed, {
      maxOutputLength: options.maxBytes + (options.maxEntries + 1) * TAR_BLOCK * 8,
    });
  } catch (cause) {
    throw options.error(
      (cause as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE" ? "too-large" : "invalid-tar",
    );
  }
}

function tarString(block: Buffer, start: number, length: number): string {
  const field = block.subarray(start, start + length);
  const end = field.indexOf(0);
  return field.subarray(0, end < 0 ? field.length : end).toString("utf8");
}

function tarNumber(
  block: Buffer,
  start: number,
  length: number,
  options: TarballExtractionOptions,
): number {
  // 二进制形式只针对大小远远超过任何限度的大小。
  if (block[start]! & 0x80) throw options.error("too-large");
  const text = tarString(block, start, length).trim();
  if (!/^[0-7]*$/.test(text)) throw options.error("invalid-tar");
  return text ? Number.parseInt(text, 8) : 0;
}

function tarChecksumMatches(header: Buffer): boolean {
  const expected = Number.parseInt(tarString(header, 148, 8).trim(), 8);
  let sum = 0;
  for (let index = 0; index < TAR_BLOCK; index += 1)
    sum += index >= 148 && index < 156 ? 32 : header[index]!;
  return sum === expected;
}

function tarPath(header: Buffer): string {
  const name = tarString(header, 0, 100);
  const prefix = tarString(header, 257, 6).startsWith("ustar") ? tarString(header, 345, 155) : "";
  return prefix ? `${prefix}/${name}` : name;
}

/** 帕克斯头的 `path` 记录：行数为 `<length> <key>=<value>\n`，长度数为字节。 */
function paxPath(
  body: Buffer,
  options: TarballExtractionOptions,
): string | undefined {
  let found: string | undefined;
  let offset = 0;
  while (offset < body.length) {
    const space = body.indexOf(0x20, offset);
    const length = space < 0 ? Number.NaN : Number(body.subarray(offset, space).toString("utf8"));
    if (!Number.isInteger(length) || length <= space - offset || offset + length > body.length)
      throw options.error("invalid-tar");
    const record = body.subarray(space + 1, offset + length - 1).toString("utf8");
    if (record.startsWith("path=")) found = record.slice("path=".length);
    offset += length;
  }
  return found;
}

function archiveEntryPath(
  entry: Entry,
  options: ArchiveExtractionOptions,
): string {
  return safeEntryPath(entry.fileName, options);
}

function safeEntryPath(
  name: string,
  options: { error: (reason: "invalid-path") => Error },
): string {
  if (
    !name ||
    name.includes("\0") ||
    name.includes("\\") ||
    name.startsWith("/") ||
    /^[A-Za-z]:/.test(name)
  ) {
    throw options.error("invalid-path");
  }
  const segments = name.split("/").filter(Boolean);
  if (
    !segments.length ||
    segments.some((part) => part === "." || part === "..")
  ) {
    throw options.error("invalid-path");
  }
  return `${segments.join("/")}${name.endsWith("/") ? "/" : ""}`;
}

function openZip(
  file: string,
  options: ArchiveExtractionOptions,
): Promise<ZipFile> {
  return new Promise((resolve, reject) =>
    yauzl.open(
      file,
      {
        lazyEntries: true,
        decodeStrings: true,
        validateEntrySizes: true,
      },
      (error, zip) =>
        error || !zip ? reject(options.error("invalid-zip")) : resolve(zip),
    ),
  );
}

function nextEntry(
  zip: ZipFile,
  options: ArchiveExtractionOptions,
): Promise<Entry | undefined> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      zip.off("entry", onEntry);
      zip.off("end", onEnd);
      zip.off("error", onError);
    };
    const onEntry = (entry: Entry) => {
      cleanup();
      resolve(entry);
    };
    const onEnd = () => {
      cleanup();
      resolve(undefined);
    };
    const onError = () => {
      cleanup();
      reject(options.error("invalid-zip"));
    };
    zip.once("entry", onEntry);
    zip.once("end", onEnd);
    zip.once("error", onError);
    zip.readEntry();
  });
}

function openEntry(
  zip: ZipFile,
  entry: Entry,
  options: ArchiveExtractionOptions,
): Promise<NodeJS.ReadableStream> {
  return new Promise((resolve, reject) =>
    zip.openReadStream(entry, (error, stream) =>
      error || !stream ? reject(options.error("unreadable")) : resolve(stream),
    ),
  );
}
