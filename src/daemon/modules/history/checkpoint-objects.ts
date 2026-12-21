import { createHash, randomUUID, type Hash } from "node:crypto";
import { createReadStream, createWriteStream, type Stats } from "node:fs";
import {
  copyFile,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import { uptime } from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import {
  constants,
  createDeflate,
  createInflate,
  deflate,
  inflate,
  inflateSync,
} from "node:zlib";

/**
 * 检查点需要的光线存储器部分：松散的物体、树木、承诺和一条分支。 `git` 可以读取结果，但这里不需要它。
 * 每个文件都以临时名称写成，然后重新命名，因此一个半途而废的过程不会留下损坏的对象。
 * 失去动力的机器仍然可以，所以读取时会对照其ID检查对象。
 */

export interface TreeEntry {
  /** `40000` 用于目录， `100644` 或 `100755` 用于文件， `120000` 用于符号链接。 */
  mode: string;
  name: string;
  oid: string;
}

/** 无法读取要存储的文件。 `code` 是文件系统的错误代码。 */
export class SourceError extends Error {
  constructor(
    readonly code: string | undefined,
    cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
  }
}

/** 正在保存的文件在读取时没有被静止。 */
export class FileChangedError extends Error {}

/** 存储的物体不是其标识所代表的。 */
export class DamagedObjectError extends Error {
  constructor(readonly oid: string) {
    super(`Checkpoint object ${oid} is damaged`);
  }
}

/** 工作区的记录真让人费解。 */
export interface Commit {
  tree: string;
  /** 原在那些路径，无法按路径顺序阅读，树上或下面都无任何东西可看。 */
  unreadable: string[];
}

export const TREE_MODE = "40000";
const HEAD_REF = "refs/heads/checkpoints";
const MESSAGE = "checkpoint\n";
const UNREADABLE_LINE = /^checkpoint\n\nunreadable: ([^\n]*)\n$/;
/** 较大的文件是流化的，而不是被保存在内存中，被读过两次：一次是用于他们的ID，一次是存储它们。 */
export const BUFFERED_BYTES = 4 * 1024 * 1024;
// 脱脂最多能缩小内容约一千次，所以这个小物体在记忆中可以安全地充气。
const BUFFERED_OBJECT_BYTES = 64 * 1024;
// 等离子本身用于松散对象：素材几乎不压缩，所以速度更重要。
const COMPRESSION = { level: 1 };

const deflateBuffer = promisify(deflate);
const inflateBuffer = promisify(inflate);

export type ObjectType = "blob" | "tree" | "commit";

/** 显示一个对象文件仍然是被检查的：它的身份，大小和时间。 */
interface ObjectFile {
  dev: number;
  ino: number;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
}

/**
 * 一个对象文件作为检查找到了它的全部。电源切除可以留下一个系统尚未写入的文件，并且看起来没有不同，所以检查结果只算到系统再次启动： `boot` 是检查它的系统启动时，自时代开始后为毫秒。
 */
export interface ObjectSignature extends ObjectFile {
  boot: number;
}

// 系统开始的时间，如时钟及其上升时间所显示的那样，随时钟移动，并在读数之间移动最多1秒。一个重新启动至少要到系统运行之前的时间。
const SAME_BOOT_MS = 10_000;
let systemStarted: number | undefined;

/** 当系统开始的时候，这个过程首先发现它。 */
function systemStart(): number {
  return (systemStarted ??= Date.now() - uptime() * 1_000);
}

/** 仅对身份、大小和时间没有变化的已结算对象重新使用验证。 */
export class ObjectVerifier {
  readonly #verified = new Map<string, { type: ObjectType; stats: Stats }>();

  async has(gitdir: string, oid: string, type: ObjectType): Promise<boolean> {
    return (await this.verified(gitdir, oid, type)) !== undefined;
  }

  /**
   * 检查一个对象是否像 `has` 一样，并返回其文件的外观，由调用者记录： undefined 当对象丢失或损坏时，没有一个最近写到的签名，无法被其时代再次知道。
   * 虽然文件看起来仍然是 `recorded`，但自系统上次启动以来，它已经返回了早先的检查，因此它不再被读取了。
   * 打电话者保留着这些签名，所以无论商店有多少物品，这都保留着这些签名。
   */
  async verified(
    gitdir: string,
    oid: string,
    type: ObjectType,
    recorded?: ObjectSignature,
  ): Promise<{ signature?: ObjectSignature } | undefined> {
    const target = objectPath(gitdir, oid);
    const stats = await objectStats(target);
    if (!stats?.isFile() || stats.size === 0) {
      this.#verified.delete(target);
      return undefined;
    }
    if (
      recorded &&
      Math.abs(recorded.boot - systemStart()) <= SAME_BOOT_MS &&
      sameObject(recorded, stats)
    )
      return { signature: recorded };
    const cached = this.#verified.get(target);
    if (cached?.type === type && sameObject(cached.stats, stats))
      return { signature: objectSignature(stats) };
    this.#verified.delete(target);
    try {
      if (type === "blob") await verifyBlob(gitdir, oid);
      else await readObject(gitdir, oid, type);
    } catch (error) {
      if (error instanceof DamagedObjectError) return undefined;
      throw error;
    }
    const after = await objectStats(target);
    if (!after?.isFile() || !sameObject(stats, after)) return undefined;
    // 年轻对象可以在文件系统的时间戳分辨率内再次改变。
    if (Math.max(after.mtimeMs, after.ctimeMs) > Date.now() - 2_000) return {};
    if (this.#verified.size >= 4_096)
      this.#verified.delete(this.#verified.keys().next().value!);
    this.#verified.set(target, { type, stats: after });
    return { signature: objectSignature(after) };
  }
}

async function objectStats(target: string): Promise<Stats | undefined> {
  return await lstat(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
}

function objectSignature(stats: Stats): ObjectSignature {
  return {
    dev: stats.dev,
    ino: stats.ino,
    size: stats.size,
    mtimeMs: stats.mtimeMs,
    ctimeMs: stats.ctimeMs,
    boot: systemStart(),
  };
}

function sameObject(left: ObjectFile, right: ObjectFile): boolean {
  return (
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.size === right.size &&
    left.mtimeMs === right.mtimeMs &&
    left.ctimeMs === right.ctimeMs
  );
}

/** 标记失败为读取要存储的文件，以免被保存失败。 */
export async function fromSource<T>(operation: Promise<T>): Promise<T> {
  return await operation.catch((error: NodeJS.ErrnoException) => {
    throw new SourceError(error.code, error);
  });
}

export async function initialize(gitdir: string): Promise<void> {
  if (await exists(path.join(gitdir, "HEAD"))) return;
  // 商店中的目录不是随它一起制作的：目录不见了的地方，项目被移除了。
  await mkdir(gitdir).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
  });
  await mkdir(path.join(gitdir, "objects"), { recursive: true });
  await mkdir(path.join(gitdir, "refs", "heads"), { recursive: true });
  await writeAtomically(
    gitdir,
    path.join(gitdir, "config"),
    "[core]\n\trepositoryformatversion = 0\n\tfilemode = true\n\tbare = true\n",
  );
  await writeAtomically(
    gitdir,
    path.join(gitdir, "HEAD"),
    `ref: ${HEAD_REF}\n`,
  );
}

/** 最新承诺，或者说 undefined，当还没有。 */
export async function readHead(gitdir: string): Promise<string | undefined> {
  const oid = await readFile(path.join(gitdir, HEAD_REF), "utf8").then(
    (text) => text.trim(),
    () => undefined,
  );
  return oid && isOid(oid) ? oid : undefined;
}

export async function writeHead(gitdir: string, commit: string): Promise<void> {
  await writeAtomically(gitdir, path.join(gitdir, HEAD_REF), `${commit}\n`);
}

export async function writeObject(
  gitdir: string,
  type: ObjectType,
  content: Buffer,
  objects = new ObjectVerifier(),
): Promise<string> {
  const header = Buffer.from(`${type} ${content.length}\0`);
  const oid = createHash("sha1").update(header).update(content).digest("hex");
  const target = objectPath(gitdir, oid);
  const valid = () => objects.has(gitdir, oid, type);
  if (!(await valid())) {
    const deflated = await deflateBuffer(
      Buffer.concat([header, content]),
      COMPRESSION,
    );
    await storeObject(
      target,
      (temporary) => writeFile(temporary, deflated, { flag: "wx" }),
      valid,
    );
  }
  return oid;
}

/** 将文件内容存储为 blob。存储已持有的内容不会被压缩并再次写入。 */
export async function writeFileBlob(
  gitdir: string,
  file: string,
  size: number,
  objects = new ObjectVerifier(),
): Promise<string> {
  if (size <= BUFFERED_BYTES)
    return await writeObject(
      gitdir,
      "blob",
      await fromSource(readFile(file)),
      objects,
    );
  const oid = await fileBlobId(file, size);
  const target = objectPath(gitdir, oid);
  const valid = () => objects.has(gitdir, oid, "blob");
  if (await valid()) return oid;
  await storeObject(
    target,
    async (temporary) => {
      const written = createHash("sha1");
      await pipeline(
        fileBlob(file, size, written),
        createDeflate(COMPRESSION),
        createWriteStream(temporary, { flags: "wx" }),
      );
      if (written.digest("hex") !== oid)
        throw new FileChangedError(`${file} changed while it was read`);
    },
    valid,
  );
  return oid;
}

/** ID文件的内容是一个blob，没有存储它。 */
export async function fileBlobId(file: string, size: number): Promise<string> {
  if (size <= BUFFERED_BYTES) return blobId(await fromSource(readFile(file)));
  const hash = createHash("sha1");
  for await (const _ of fileBlob(file, size, hash)) {
    /* 读读就是找到身份证明的。 */
  }
  return hash.digest("hex");
}

export function blobId(content: Buffer): string {
  return createHash("sha1")
    .update(`blob ${content.length}\0`)
    .update(content)
    .digest("hex");
}

/** 一个大文件，与其标题为blob。完全 `size` 字节被读取，因此一个同时增长的文件仍然给出一个与标题匹配的对象。 */
async function* fileBlob(
  file: string,
  size: number,
  hash: Hash,
): AsyncGenerator<Buffer> {
  const header = Buffer.from(`blob ${size}\0`);
  hash.update(header);
  yield header;
  let read = 0;
  const stream = createReadStream(file, { end: size - 1 });
  try {
    const chunks = stream[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
    for (
      let next = await fromSource(chunks.next());
      !next.done;
      next = await fromSource(chunks.next())
    ) {
      hash.update(next.value);
      read += next.value.length;
      yield next.value;
    }
  } finally {
    stream.destroy();
  }
  if (read !== size)
    throw new FileChangedError(`${file} changed while it was read`);
}

/** 从一个无法静止的文件中存储文件。 */
export async function writeFileCopyBlob(
  gitdir: string,
  file: string,
  objects = new ObjectVerifier(),
): Promise<string> {
  const copy = temporaryPath(gitdir);
  try {
    await fromSource(copyFile(file, copy));
    return await writeFileBlob(gitdir, copy, (await lstat(copy)).size, objects);
  } finally {
    await rm(copy, { force: true });
  }
}

export async function readObject(
  gitdir: string,
  oid: string,
  type: ObjectType,
): Promise<Buffer> {
  const stored = await readFile(objectPath(gitdir, oid)).catch(
    (error: NodeJS.ErrnoException) => {
      throw error.code === "ENOENT" ? new DamagedObjectError(oid) : error;
    },
  );
  const object = await inflateBuffer(stored).catch(() => {
    throw new DamagedObjectError(oid);
  });
  const end = object.indexOf(0);
  if (createHash("sha1").update(object).digest("hex") !== oid)
    throw new DamagedObjectError(oid);
  if (
    end === -1 ||
    object.toString("latin1", 0, end) !== `${type} ${object.length - end - 1}`
  )
    throw new Error(`Checkpoint object ${oid} is not a ${type}`);
  return object.subarray(end + 1);
}

export class CheckpointFileTooLargeError extends Error {
  constructor(readonly preview: Buffer = Buffer.alloc(0)) {
    super("Checkpoint file is too large to display");
  }
}

/**
 * 即使高度压缩的blobs也存在内存。匹配时验证完整的对象；一旦显示限制超过，停止充气。
 */
export async function readBlobLimited(
  gitdir: string,
  oid: string,
  limit: number,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let length = 0;
  let tooLarge: CheckpointFileTooLargeError | undefined;
  const destination = new Writable({
    write(chunk: Buffer, _encoding, done) {
      length += chunk.length;
      if (length > limit) {
        const remaining = limit - (length - chunk.length);
        if (remaining > 0)
          chunks.push(Buffer.from(chunk.subarray(0, remaining)));
        tooLarge = new CheckpointFileTooLargeError(
          Buffer.concat(chunks, limit),
        );
        done(tooLarge);
      } else {
        chunks.push(Buffer.from(chunk));
        done();
      }
    },
  });
  try {
    await streamBlob(gitdir, oid, destination);
  } catch (cause) {
    throw tooLarge ?? cause;
  }
  return Buffer.concat(chunks, length);
}

/** 写入新文件。呼叫者验证其路径，并拥有任何部分输出的清理。 */
export async function writeBlobTo(
  gitdir: string,
  oid: string,
  target: string,
  mode?: number,
  check?: () => Promise<void>,
): Promise<void> {
  const size = await lstat(objectPath(gitdir, oid)).then(
    (stats) => stats.size,
    () => 0,
  );
  if (size <= BUFFERED_OBJECT_BYTES) {
    const content = await readObject(gitdir, oid, "blob");
    await check?.();
    await writeFile(target, content, { flag: "wx", mode });
    return;
  }
  await check?.();
  await streamBlob(
    gitdir,
    oid,
    createWriteStream(target, { flags: "wx", mode }),
  );
}

/** 读取一个块通过，当 `DamagedObjectError` 缺失或不全时丢出。 */
export async function verifyBlob(gitdir: string, oid: string): Promise<void> {
  await streamBlob(gitdir, oid).catch((error: NodeJS.ErrnoException) => {
    throw error.code === "ENOENT" ? new DamagedObjectError(oid) : error;
  });
}

/** 将一个blob的内容流到一个文件，当一个文件被给出时，并对照其ID检查。 */
async function streamBlob(
  gitdir: string,
  oid: string,
  destination?: NodeJS.WritableStream,
): Promise<void> {
  const hash = createHash("sha1");
  let header = Buffer.alloc(0);
  let size: number | undefined;
  let read = 0;
  let damaged: DamagedObjectError | undefined;
  function reject(): never {
    damaged = new DamagedObjectError(oid);
    throw damaged;
  }
  async function* content(
    chunks: AsyncIterable<Buffer>,
  ): AsyncGenerator<Buffer> {
    for await (const chunk of chunks) {
      hash.update(chunk);
      let bytes = chunk;
      if (size === undefined) {
        const end = chunk.indexOf(0);
        header = Buffer.concat([
          header,
          end === -1 ? chunk : chunk.subarray(0, end),
        ]);
        if (header.length > 64) reject();
        if (end === -1) continue;
        const match = /^blob (0|[1-9][0-9]*)$/.exec(header.toString("latin1"));
        if (!match || !Number.isSafeInteger(Number(match[1]))) reject();
        size = Number(match[1]);
        bytes = chunk.subarray(end + 1);
      }
      read += bytes.length;
      if (read > size) reject();
      yield bytes;
    }
  }
  const source = createReadStream(objectPath(gitdir, oid));
  const inflater = createInflate();
  inflater.on("error", (error: NodeJS.ErrnoException) => {
    if (String(error.code).startsWith("Z_"))
      damaged ??= new DamagedObjectError(oid);
  });
  try {
    if (destination) await pipeline(source, inflater, content, destination);
    else
      await pipeline(
        source,
        inflater,
        content,
        async (chunks: AsyncIterable<Buffer>) => {
          for await (const _ of chunks) {
            /* 读它就是支票。 */
          }
        },
      );
  } catch (error) {
    // 腐败输入与全盘等输出失败区分开来。节点可以在验证阶段失败后报告下游的 AbortError；保存原有的腐败而不是隐藏。
    throw (
      damaged ??
      (String((error as NodeJS.ErrnoException).code).startsWith("Z_")
        ? new DamagedObjectError(oid)
        : error)
    );
  }
  if (size === undefined || read !== size || hash.digest("hex") !== oid)
    throw new DamagedObjectError(oid);
}

export async function writeTree(
  gitdir: string,
  entries: TreeEntry[],
  objects?: ObjectVerifier,
): Promise<string> {
  // Git 命令树名，将目录比对，如其名称以斜线结束。
  const sorted = entries
    .map((entry) => ({
      entry,
      key: Buffer.from(
        entry.mode === TREE_MODE ? `${entry.name}/` : entry.name,
      ),
    }))
    .sort((left, right) => Buffer.compare(left.key, right.key));
  return await writeObject(
    gitdir,
    "tree",
    Buffer.concat(
      sorted.flatMap(({ entry }) => [
        Buffer.from(`${entry.mode} ${entry.name}\0`),
        Buffer.from(entry.oid, "hex"),
      ]),
    ),
    objects,
  );
}

export async function readTree(
  gitdir: string,
  oid: string,
): Promise<TreeEntry[]> {
  const content = await readObject(gitdir, oid, "tree");
  const entries: TreeEntry[] = [];
  for (let cursor = 0; cursor < content.length;) {
    const space = content.indexOf(0x20, cursor);
    const end = content.indexOf(0, space);
    if (space <= cursor || end <= space + 1 || end + 21 > content.length)
      throw new DamagedObjectError(oid);
    const mode = content.toString("latin1", cursor, space);
    const name = content.toString("utf8", space + 1, end);
    if (
      ![TREE_MODE, "100644", "100755", "120000"].includes(mode) ||
      name === "." ||
      name === ".." ||
      name.includes("/") ||
      (process.platform === "win32" && /[\\:]/.test(name))
    )
      throw new DamagedObjectError(oid);
    entries.push({
      mode,
      name,
      oid: content.toString("hex", end + 1, end + 21),
    });
    cursor = end + 21;
  }
  return entries;
}

/** 写入承诺。无法读取的路径会进入其信息。 */
export async function writeCommit(
  gitdir: string,
  tree: string,
  parent: string | undefined,
  unreadable: string[],
  objects?: ObjectVerifier,
): Promise<string> {
  const signature = `OhMyGame <checkpoints@ohmygame.local> ${Math.floor(Date.now() / 1000)} +0000`;
  const text = `tree ${tree}\n${parent ? `parent ${parent}\n` : ""}author ${signature}\ncommitter ${signature}\n\n${messageFor(unreadable)}`;
  return await writeObject(gitdir, "commit", Buffer.from(text), objects);
}

/** 承诺的信息。路径为 JSON，以便一个有换行符的名称保留在一条线上。 */
function messageFor(unreadable: string[]): string {
  return unreadable.length
    ? `${MESSAGE}\nunreadable: ${JSON.stringify(unreadable)}\n`
    : MESSAGE;
}

export async function readCommitTree(
  gitdir: string,
  commit: string,
): Promise<string> {
  const match = /^tree ([0-9a-f]{40})\n/.exec(
    (await readObject(gitdir, commit, "commit")).toString("latin1"),
  );
  if (!match) throw new DamagedObjectError(commit);
  return match[1]!;
}

/** 读取一个承诺的树和写作时无法读取的路径。 */
export async function readCommit(
  gitdir: string,
  commit: string,
): Promise<Commit> {
  const text = (await readObject(gitdir, commit, "commit")).toString("utf8");
  const message = text.slice(text.indexOf("\n\n") + 2);
  const unreadable =
    message === MESSAGE
      ? []
      : pathList(UNREADABLE_LINE.exec(message)?.[1] ?? "");
  // 不能发出的消息不能读成没有列表的一条：每一个路径都会算作被读到的一条。也不象 `writeCommit` 所写的那样被选中的列表，一条路径完全无法代表任何文件。
  if (!unreadable || messageFor(unreadable) !== message)
    throw new Error(`Checkpoint ${commit} does not say what could not be read`);
  return { tree: text.slice(5, 45), unreadable };
}

/** 文本列出为 JSON 的工作区路径，或者 undefined，但它只是路径顺序中的此类路径。 */
function pathList(json: string): string[] | undefined {
  try {
    const paths: unknown = JSON.parse(json);
    const follows = (
      entry: unknown,
      index: number,
      entries: unknown[],
    ): boolean =>
      typeof entry === "string" &&
      (index === 0 || (entries[index - 1] as string) < entry) &&
      entry
        .split("/")
        .every((name) => name !== "" && name !== "." && name !== "..");
    return Array.isArray(paths) && paths.every(follows)
      ? (paths as string[])
      : undefined;
  } catch {
    return undefined;
  }
}

/** 写一个小的店卷，如它的分店，这样它要么是旧的，要么是新来的。 */
export async function writeAtomically(
  gitdir: string,
  target: string,
  content: string,
): Promise<void> {
  const temporary = temporaryPath(gitdir);
  try {
    await writeFile(temporary, content, { flag: "wx" });
    await rename(temporary, target);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

const objectWrites = new Map<string, Promise<void>>();

async function storeObject(
  target: string,
  write: (temporary: string) => Promise<void>,
  valid: () => Promise<boolean>,
): Promise<void> {
  await mkdir(path.dirname(target), { recursive: true });
  const previous = objectWrites.get(target);
  let release!: () => void;
  const finished = new Promise<void>((resolve) => (release = resolve));
  objectWrites.set(target, finished);
  try {
    if (previous) await previous;
    // 电话员的支票可能比刚刚完成的另一封信早。
    if (await valid()) return;
    // 名字 git 给出了自己未完成的物体，它知道会忽略这些物体。
    const temporary = path.join(path.dirname(target), `tmp_obj_${randomUUID()}`);
    try {
      await write(temporary);
      await rename(temporary, target);
    } catch (error) {
      await rm(temporary, { force: true });
      // 另一个过程可能存储了相同的内容，而这个过程却写了。
      if (error instanceof FileChangedError || !(await valid())) throw error;
    }
  } finally {
    release();
    if (objectWrites.get(target) === finished) objectWrites.delete(target);
  }
}

/** 商店在磁盘上保存的松散物体。 */
export interface StoredObject {
  oid: string;
  size: number;
  /** 当对象文件被写入或上次更改时。 */
  changedMs: number;
}

/**
 * 列出存储的松散对象，并删除一个从未在 `before` 之前留下的结束对象。一个不象对象一样命名的文件将被留下。
 */
export async function listObjects(
  gitdir: string,
  before: number,
): Promise<StoredObject[]> {
  const root = path.join(gitdir, "objects");
  const objects: StoredObject[] = [];
  for (const folder of await readdir(root)) {
    if (!/^[0-9a-f]{2}$/.test(folder)) continue;
    for (const name of await readdir(path.join(root, folder))) {
      const file = path.join(root, folder, name);
      if (name.startsWith("tmp_obj_")) {
        const stats = await objectStats(file);
        if (stats && changedMs(stats) < before) await rm(file, { force: true });
        continue;
      }
      if (!/^[0-9a-f]{38}$/.test(name)) continue;
      const stats = await objectStats(file);
      if (stats?.isFile())
        objects.push({
          oid: folder + name,
          size: stats.size,
          changedMs: changedMs(stats),
        });
    }
  }
  return objects;
}

/** 删除一个松散的对象，以及留空时的目录。 */
export async function removeObject(gitdir: string, oid: string): Promise<void> {
  const target = objectPath(gitdir, oid);
  await rm(target, { force: true });
  await rmdir(path.dirname(target)).catch(() => {});
}

/** 商店是否有此 ID 的对象文件，是否完整。 */
export async function hasObjectFile(
  gitdir: string,
  oid: string,
): Promise<boolean> {
  return (await objectStats(objectPath(gitdir, oid))) !== undefined;
}

/** 存储对象的类型，仅从其头读取，这样大块块不会被充气。 */
export async function readObjectType(
  gitdir: string,
  oid: string,
): Promise<ObjectType> {
  let start: Buffer;
  const file = await open(objectPath(gitdir, oid)).catch(
    (error: NodeJS.ErrnoException) => {
      throw error.code === "ENOENT" ? new DamagedObjectError(oid) : error;
    },
  );
  try {
    const buffer = Buffer.alloc(256);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    start = buffer.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
  let header: Buffer;
  try {
    // 开始一个被膨胀的物体膨胀自己去。
    header = inflateSync(start, { finishFlush: constants.Z_SYNC_FLUSH });
  } catch {
    throw new DamagedObjectError(oid);
  }
  const type = header.toString("latin1", 0, Math.max(header.indexOf(0x20), 0));
  if (type === "blob" || type === "tree" || type === "commit") return type;
  throw new DamagedObjectError(oid);
}

function changedMs(stats: Stats): number {
  return Math.max(stats.mtimeMs, stats.ctimeMs);
}

function objectPath(gitdir: string, oid: string): string {
  // 药剂来自呼叫者，他们成为一条道路的一部分。
  if (!isOid(oid)) throw new Error("Not a checkpoint id");
  return path.join(gitdir, "objects", oid.slice(0, 2), oid.slice(2));
}

function isOid(value: string): boolean {
  return /^[0-9a-f]{40}$/.test(value);
}

function temporaryPath(gitdir: string): string {
  return path.join(gitdir, `tmp_${randomUUID()}`);
}

async function exists(target: string): Promise<boolean> {
  return await lstat(target).then(
    () => true,
    () => false,
  );
}
