import { randomUUID } from "node:crypto";
import type { Stats } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  rmdir,
  symlink,
} from "node:fs/promises";
import path from "node:path";
import ignore, { type Ignore } from "ignore";
import type { ProjectState, TurnChanges } from "../../../shared/contracts/contracts.js";
import { countLineChanges } from "../../../shared/utils/line-diff.js";
import { MEDIA_JOBS_DIRECTORY, PROJECT_BUILD_DIRECTORY, PROJECT_DATA_DIRECTORY, PROJECT_IDENTITY_FILES, PROJECT_LOCAL_DIRECTORY } from "../../../shared/project/project-layout.js";
import { changeText, MAX_CHANGE_BYTES } from "./file-line-changes.js";
import {
  BUFFERED_BYTES,
  FileChangedError,
  CheckpointFileTooLargeError,
  DamagedObjectError,
  ObjectVerifier,
  SourceError,
  type ObjectSignature,
  TREE_MODE,
  blobId,
  fileBlobId,
  fromSource,
  initialize,
  readBlobLimited,
  readCommit,
  readCommitTree,
  readHead,
  readObject,
  readObjectType,
  readTree,
  hasObjectFile,
  listObjects,
  removeObject,
  writeAtomically,
  writeBlobTo,
  writeCommit,
  writeFileBlob,
  writeFileCopyBlob,
  writeHead,
  writeObject,
  writeTree,
  type Commit,
  type TreeEntry,
} from "./checkpoint-objects.js";

type CheckpointProject = Pick<ProjectState, "workspacePath" | "storagePath">;

export interface CheckpointChange {
  /** 工作区路径与前向斜线。 */
  path: string;
  kind: "added" | "modified" | "removed";
}

export interface CheckpointRestoreResult {
  /** 之前的工作区，所以 `restore` 可以收回变化。 */
  previous: string;
  /** 已写入或删除的工作区路径，按路径顺序排列。 */
  changed: string[];
}

export interface CheckpointUndoResult extends CheckpointRestoreResult {
  /**
   * 无法简单地按路径顺序放回的路径。请参见 `CheckpointStore.undo`。 `"keep"` 将它们保留在原样，并列出覆盖它们的道路列表。
   */
  conflicts: string[];
}

export interface CheckpointPruneResult {
  /** 有多少存储的物体被移除，以及磁盘上它们取走了多少字节。 */
  removed: number;
  bytes: number;
}

/** 商店的店面以及之前清理历史的什么都会消除它。 */
export interface CheckpointUsage extends CheckpointPruneResult {
  /** 店里所有东西的字节。 */
  held: number;
}

/** 包含更改以撤销的两张快照，例如一个 Agent 轮次。 */
export interface CheckpointRange {
  before: string;
  after: string;
}

export interface CheckpointUndoOptions {
  /** 只恢复这些已撤销路径到其实际的未读快照。 */
  reapply?: Record<string, string>;
  /**
   * 如何处理冲突：不要走那些道路，或覆盖所列的道路。
   * 列表后成为冲突的文件不在其中，所以拒绝撤销。
   * 列表中的路径会像逆差运行时一样被覆盖，同时也是再次保存时： `previous` 持有它。
   * 没有这种解决，冲突就会遭到拒绝。
   */
  conflicts?: "keep" | { overwrite: readonly string[] };
}

/**
 * 恢复或撤消因这些路径而被拒绝。工作区没有被触动。 `blocked` 是其中不能被放回的，无论是呼叫者选择什么。
 */
export class CheckpointConflictError extends Error {
  constructor(
    readonly conflicts: string[],
    readonly blocked: string[],
  ) {
    super(
      `These files cannot be put back without losing later changes: ${conflicts.join(", ")}`,
    );
  }
}

/**
 * 在恢复或撤销时，其它东西改变了此文件。文件原样保留，已经更改的东西被收回，操作可以再次尝试。
 */
export class CheckpointChangedError extends Error {
  constructor(readonly path: string) {
    super(
      `The workspace changed while a checkpoint was being put back: ${path}`,
    );
  }
}

/**
 * 恢复或撤消失败的部分方式，无法收回它已经改变的全部。 `previous` 维持工作区的原样，或者在以前恢复或撤消从未结束的工作区之前。 `found` 维持工作区的原样。
 * 两者仅在之前出现过这样一次之后才有所不同，此后对工作区所做的事情仅是 `found`。
 */
export class CheckpointIncompleteError extends Error {
  constructor(
    readonly previous: string,
    readonly found: string,
    cause: unknown,
  ) {
    super("The workspace is partly changed", { cause });
  }
}

interface FileEntry {
  oid: string;
  mode: string;
}

interface Change {
  path: string;
  /** diff 的侧面文件开始；无时缺席。 */
  from?: FileEntry;
  /** diff 的侧面的文件会引出；无时缺席。 */
  to?: FileEntry;
}

/** 说明磁盘上的文件仍然是被读或写的。 */
interface FileSignature {
  size: number;
  mtimeMs: number;
  ctimeMs: number;
  ino: number;
  dev: number;
}

/**
 * 文件作为操作读写它。之前更改过的文件可以再次更改，而不显示大小或时间，因此这样的文件又因其内容而得名。
 */
interface RecordedFile extends FileSignature {
  unsettled: boolean;
}

type Signatures = Map<string, RecordedFile>;
/**
 * 上次快照的文件，以便下一个文件只读那些已更改的文件。 `object` 是 blob 的对象文件在上次发现整个文件时的样子，因此它不会再次被读取，而它看起来仍然如此，而系统还没有重新开始。
 */
type StatCache = Map<string, FileSignature & FileEntry & { object?: ObjectSignature }>;

interface Snapshot extends Commit {
  commit: string;
  /** 每一张档案都印着，就像散步时看到的。 */
  seen: Signatures;
  paths: WorkspacePaths;
  /** 每个目录的 `.gitignore` 规则都进入了行走中。 */
  rules: Map<string, GitignoreRules>;
}

interface Walk {
  gitdir: string;
  workspace: string;
  started: number;
  cached: StatCache;
  settled: StatCache;
  seen: Signatures;
  paths: WorkspacePaths;
  objects: ObjectVerifier;
  unreadable: string[];
  rules: Map<string, GitignoreRules>;
}

interface Comparison {
  changes: Change[];
  omitted: Change[];
}

/** 操作已经做了一些改变以及它写的每一份文件之后的样子。 */
interface Progress {
  made: Change[];
  written: Signatures;
}

const STAT_CACHE_FILE = "ohmygame-stat-cache.json";
const UNFINISHED_FILE = "ohmygame-unfinished.json";
const PRUNED_FILE = "ohmygame-pruned.json";
// 当用户上次清除历史时，最新的历史时间。
const CLEARED_FILE = "ohmygame-cleared.json";
// 可以在写出名字的条目之前的一段时间内进行一个快照：当整个运行结束时，关闭一个轮次的快照会被录制下来。最近写的东西被保存下来，需要的一切都包含在其中。
const PRUNE_GRACE_MS = 24 * 60 * 60 * 1000;
const FILE_CONCURRENCY = 16;
// 保存最后抓图的项目的缓存，这样下一快照既不读也不写没有改变的快照。
const KEPT_STAT_CACHES = 8;
const READ_ATTEMPTS = 3;
// 最近更改的文件可以再次更改，而不显示大小或时间：文件系统在 Linux 上保存的时间不超过几毫秒，在 FAT 上保存两秒。下一张快照会读到它，而不是信任缓存。
const UNSETTLED_MS = 2_000;
// 依赖性和版本控制无论位于何处都被忽略。
// 构建输出和此计算机的 OhMyGame 的文件仅保留在工作区根：游戏可能保留自己的 `levels/build/`。
// `.ohmygame/` 的其余部分被保存，与文件树和已公布的档案不同，因为素材元数据必须与其描述的素材一起返回。
// 项目的封面和标志在轮次时保持不变。
// 生成历史和 Godot 生成的缓存不是项目创建状态。
const EXCLUDED_ANYWHERE = new Set(["node_modules", ".git"]);
const EXCLUDED_AT_ROOT = new Set([
  "dist",
  "build",
  "out",
  ".godot",
  PROJECT_LOCAL_DIRECTORY,
  PROJECT_BUILD_DIRECTORY,
  ...PROJECT_IDENTITY_FILES,
  ".ohmygame-install-pending",
  // compat：自β.5.5起，从β.7和2026-12-06。项目将智能体附件保存在 `.data/` 中，Node缩略图和故事运行时间更新直接保存在 `.ohmygame/` 中。
  ".data/agent-attachments",
  ".ohmygame/thumbnails",
  ".ohmygame/story-runtime",
  MEDIA_JOBS_DIRECTORY,
  // compat：自β.5.13起，从β.7和2027-01-05中删除。画布保持了这里的世代历史。
  "canvas/jobs.json",
]);
// 项目的 `.gitignore` 文件忽略的是什么，也被忽略了，不管它们在哪里，除了 OhMyGame 为项目保存的文件在工作区根，它必须和它们描述的素材一起返回， `.gitignore` 文件本身，它们都说出每个快照留下的东西。
const GITIGNORE = ".gitignore";
// compat：自β.5.5起，从β.7和2026-12-06。移除 `.data`。项目保存了它们的素材记录。
const KEPT_DESPITE_GITIGNORE = [PROJECT_DATA_DIRECTORY, ".data", "canvas"];
const MAX_GITIGNORE_BYTES = 1024 * 1024;
const CASE_INSENSITIVE =
  process.platform === "darwin" || process.platform === "win32";
const TEMPORARY_PREFIX = ".ohmygame-checkpoint-";
const TEMPORARY_SUFFIX = ".tmp";
// 读取时已丢失的文件被忽略在快照之外：它同时被更改的目录。
const GONE = new Set(["ENOENT", "ENOTDIR", "EISDIR"]);
// 还有一个文件或目录被忽略，可能不读，或另一个程序在 Windows 上打开，并被快照命名：否则路径会看起来像一个没有的路径。
const UNREADABLE = new Set(["EACCES", "EPERM", "EBUSY"]);

/** 持有项目检查站的 git 目录，它位于工作区之外，随项目一起被移除。 */
export function checkpointDirectory(project: CheckpointProject): string {
  return path.join(
    project.storagePath ?? path.dirname(project.workspacePath),
    "checkpoints",
  );
}

function excluded(relativePath: string): boolean {
  if (EXCLUDED_AT_ROOT.has(relativePath)) return true;
  const name = path.posix.basename(relativePath);
  // 许多文件系统忽略大小写，那里 `.Git` 是和 `.git` 相同的目录。
  return temporary(name) || EXCLUDED_ANYWHERE.has(name.toLowerCase());
}

/** 无论名字是哪个，这个商店都会提供它所写的文件，然后再重新命名它们的位置。 */
function temporary(name: string): boolean {
  return name.startsWith(TEMPORARY_PREFIX) && name.endsWith(TEMPORARY_SUFFIX);
}

/**
 * 工作区的一个目录中适用的 `.gitignore` 规则，从根到根。如在 git 中，说出路径的最深层文件决定了，被忽略的目录下面的任何内容都无法查看。
 */
class GitignoreRules {
  static readonly none = new GitignoreRules([]);

  private constructor(
    readonly levels: ReadonlyArray<{ base: string; rules: Ignore }>,
  ) {}

  /** `base` 的目录规则，其 `.gitignore` 持有 `rules`。 */
  within(base: string, rules: Ignore | undefined): GitignoreRules {
    return rules ? new GitignoreRules([...this.levels, { base, rules }]) : this;
  }

  ignores(relativePath: string, folder: boolean): boolean {
    if (
      path.posix.basename(relativePath) === GITIGNORE ||
      KEPT_DESPITE_GITIGNORE.some(
        (kept) => relativePath === kept || relativePath.startsWith(`${kept}/`),
      )
    )
      return false;
    for (let index = this.levels.length - 1; index >= 0; index -= 1) {
      const { base, rules } = this.levels[index]!;
      const local = base ? relativePath.slice(base.length + 1) : relativePath;
      let result: { ignored: boolean; unignored: boolean };
      try {
        result = rules.test(folder ? `${local}/` : local);
      } catch {
        // 火柴不取的名字被记录下来，它永远不会失去任何东西。
        return false;
      }
      if (result.ignored) return true;
      if (result.unignored) return false;
    }
    return false;
  }
}

/**
 * 抓图是否记录了工作区的路径，这样 Undo就可以带回一个更改：它没有被排除，路上没有 `.gitignore` 忽略它。 `folder` 说路径是否是一个目录。规则被保存，所以请询问其中之一，一次是同一个工作区的许多路径。
 */
export function checkpointCoverage(
  workspacePath: string,
): (relativePath: string, folder: boolean) => Promise<boolean> {
  const cache = new Map<string, Promise<GitignoreRules>>();
  const rulesIn = (folder: string): Promise<GitignoreRules> => {
    let rules = cache.get(folder);
    if (!rules) {
      rules = (async () => {
        const inherited = folder
          ? await rulesIn(path.posix.dirname(folder) === "." ? "" : path.posix.dirname(folder))
          : GitignoreRules.none;
        const file = path.join(workspacePath, ...folder.split("/").filter(Boolean), GITIGNORE);
        // 如同快照一样，链接的忽略文件没有规则。
        if (!(await lstat(file).catch(() => undefined))?.isFile()) return inherited;
        const content = await readFile(file).catch(() => undefined);
        return content ? inherited.within(folder, gitignoreRules(content)) : inherited;
      })();
      cache.set(folder, rules);
    }
    return rules;
  };
  return async (relativePath, folder) => {
    const parts = relativePath.split("/");
    for (let index = 1; index <= parts.length; index += 1) {
      const prefix = parts.slice(0, index).join("/");
      if (excluded(prefix)) return false;
      // 被忽略的目录下面没有任何内容被查看。
      const rules = await rulesIn(parts.slice(0, index - 1).join("/"));
      if (rules.ignores(prefix, index < parts.length || folder)) return false;
    }
    return true;
  };
}

/** 规则为 `.gitignore`。未定义的是一个太大或匹配者无法接受的：它忽略了任何内容。 */
function gitignoreRules(content: Buffer): Ignore | undefined {
  if (content.length > MAX_GITIGNORE_BYTES) return undefined;
  try {
    // Git 比较没有文件系统默认情况下进行的名称。
    return ignore({ ignorecase: CASE_INSENSITIVE }).add(
      content.toString("utf8"),
    );
  } catch {
    // 规定配对者不能无视任何东西，无论他们在哪里读。
    return undefined;
  }
}

/**
 * 一个项目在 git 对象商店中的工作区的快照，因此两个快照之间的变化可以显示并取消。
 * 商店从不使用工作区自己的 `.git`，而是忽略了它的 `.gitignore` 文件忽略的内容。
 * 被排除的路径从不记录，也从不触碰。
 * 操作中一个 `.gitignore` 所看到的快照路径既不是忽略的，也不是一个在其中一条被拍摄时无法读取的路径：每个快照都命名了这些路径。
 * 恢复或撤销文件只当快照保持磁盘上的文件，才能替换或删除文件，所以它覆盖的可以返回。守护进程必须使用一个存储：每个存储一次运行一个项目上的操作。
 */
export class CheckpointStore {
  constructor(private readonly onSnapshot?: (workspace: string, commit: string) => void) {}
  readonly #queues = new Map<string, Promise<unknown>>();
  readonly #limit = limiter(FILE_CONCURRENCY);
  readonly #objects = new ObjectVerifier();
  readonly #gitignores = new Map<string, Ignore | undefined>();
  /** 上次读或写时的商店存储器，以及它的文件看起来是什么样子。 */
  readonly #statCaches = new Map<string, { file: FileSignature; cache: StatCache }>();
  /** 每个店铺一个通行证：一个小便，一个清晰的，或者找到一个清晰的会消除的。 */
  readonly #prunes = new Map<
    string,
    {
      issued: Set<string>;
      result: Promise<CheckpointUsage | undefined>;
      /** 是否这个传球是普鲁纳，同时到期的普鲁纳可以加入。 */
      prune: boolean;
    }
  >();

  /** 记录工作区的状态并返回它所持有的承诺。 */
  snapshot(project: CheckpointProject): Promise<string> {
    return this.#serialize(
      project,
      async () => (await this.#snapshot(project)).commit,
    );
  }

  /**
   * 当项目没有进行或正在等待时，即决解决。
   * 一个即将删除项目的呼叫者等待它，因为一个仍在运行的操作会写到商店。
   * 从此以后直到目录消失，它必须不再要求：当目录被移除时，操作会开始。
   */
  async settled(project: CheckpointProject): Promise<void> {
    const key = checkpointDirectory(project);
    // 等待的时候也要求行动。
    for (
      let queued = this.#queues.get(key);
      queued;
      queued = this.#queues.get(key)
    )
      await queued;
  }

  /** 列出两个快照之间不同的文件，按路径顺序排列。无法读取的路径没有列出。 */
  async diff(
    project: CheckpointProject,
    from: string,
    to: string,
  ): Promise<CheckpointChange[]> {
    const gitdir = checkpointDirectory(project);
    const { changes } = await this.#compare(
      gitdir,
      await readCommit(gitdir, from),
      await readCommit(gitdir, to),
    );
    return changes
      .map((change): CheckpointChange => ({
        path: change.path,
        kind: !change.from ? "added" : !change.to ? "removed" : "modified",
      }))
      .sort((left, right) => compare(left.path, right.path));
  }

  /** `to` 能否读取 `from` 路径，所以比较他们不能说是否改变了。 */
  async lostSight(
    project: CheckpointProject,
    from: string,
    to: string,
  ): Promise<boolean> {
    const gitdir = checkpointDirectory(project);
    const [before, after] = await Promise.all([
      readCommit(gitdir, from),
      readCommit(gitdir, to),
    ]);
    return after.unreadable.some((file) => !before.unreadable.includes(file));
  }

  /** 不可更改的，为期末摘要的限定文本统计。 */
  async summarize(
    project: CheckpointProject,
    from: string,
    to: string,
  ): Promise<TurnChanges> {
    const items = [];
    const text = async (commit: string, filePath: string) => {
      try {
        return changeText(
          await this.read(project, commit, filePath, MAX_CHANGE_BYTES),
        );
      } catch (cause) {
        if (cause instanceof CheckpointFileTooLargeError) return undefined;
        throw cause;
      }
    };
    for (const change of await this.diff(project, from, to)) {
      const before =
        change.kind === "added" ? "" : await text(from, change.path);
      const after =
        change.kind === "removed" ? "" : await text(to, change.path);
      items.push({
        ...change,
        ...(before !== undefined && after !== undefined
          ? { lines: countLineChanges(before, after) }
          : {}),
      });
    }
    return { files: items.length, items };
  }

  /**
   * 读取一个文件作为快照持有它，或者符号链接的目标。快照没有文件时未定义。整个文件保存在内存中，所以这是用于diff视图显示的文件。
   */
  async read(
    project: CheckpointProject,
    commit: string,
    filePath: string,
    maxBytes?: number,
  ): Promise<Uint8Array | undefined> {
    const gitdir = checkpointDirectory(project);
    let tree = await readCommitTree(gitdir, commit);
    const names = filePath.split("/");
    for (const [index, name] of names.entries()) {
      const entry = (await this.#entries(gitdir, tree)).get(name);
      if (index === names.length - 1)
        return entry && entry.mode !== TREE_MODE
          ? maxBytes === undefined
            ? await readObject(gitdir, entry.oid, "blob")
            : await readBlobLimited(gitdir, entry.oid, maxBytes)
          : undefined;
      if (entry?.mode !== TREE_MODE) return undefined;
      tree = entry.oid;
    }
    return undefined;
  }

  /**
   * 恢复或撤销前的快照从未结束，例如因为应用退出，所以可能已经离开了部分的工作区。
   * 恢复它使工作区恢复原样。
   * 上次恢复或撤销时未定义。
   * 无法读取或格式错误的记录是错误，而不是没有恢复。
   */
  async unfinished(project: CheckpointProject): Promise<string | undefined> {
    return this.#unfinished(checkpointDirectory(project));
  }

  async #unfinished(gitdir: string): Promise<string | undefined> {
    let text: string;
    try {
      text = await readFile(path.join(gitdir, UNFINISHED_FILE), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      // Windows 报告 ENOENT，而不是 ENOTDIR，当一个文件站点应该位于商店目录的位置。
      if ((await lstat(gitdir).catch(() => undefined))?.isDirectory() === false)
        throw error;
      return undefined;
    }
    const { previous } = JSON.parse(text) as { previous?: unknown };
    if (typeof previous !== "string" || !/^[0-9a-f]{40}$/.test(previous))
      throw new Error("Invalid checkpoint recovery record");
    await readCommit(gitdir, previous);
    return previous;
  }

  /**
   * 删除不再有名字的快照，并仅保留文件。 `referenced` 列出了商店外的东西仍然名下的快照，例如每一次谈话的每个分支的条目。
   * 最新一幕一份未完成的修复回到了店里每张快照都会在松树开花时被传出以及最后一天写的所有东西都用完。
   * shapt不保存是因为是另一个人的母体：每个shaptit是，所以商店的 `git log` 停止了一个被移除的地方。
   * 一个被命名且无法读取的快照或目录会在任何东西被移除之前停止prune，因为需要的东西并不为人所知。
   * 一个根本不存在的东西就什么都不需要了。
   * 命名的快照需要什么，和其他操作一起设计。对象点数、 最终可达性检查和移除等它们。 `proceed` 被问到轮到它们时，当它说不时，比如当项目被删除或更改时，便留待稍后。
   * 与 `before` 一样，prune 也从该时间开始清除历史，就像 `clear` 那样，让用户选择自动清除： `referenced` 然后只命名当时保存的东西。
   * 同步请求共享运行中的 prune。当最后一个 prune 低于 `interval` 之前时未定义。
   */
  prune(
    project: CheckpointProject,
    referenced: () => Promise<Iterable<string>>,
    options: {
      interval?: number;
      proceed?: () => boolean;
      before?: number;
    } = {},
  ): Promise<CheckpointPruneResult | undefined> {
    return withoutHeld(
      this.#sweep(project, referenced, options, true, options.before, true),
    );
  }

  /**
   * 应用户要求删除 `before` 之前的历史，这是自时代以来的毫秒时间： `referenced` 不需要的一切都去，无论对话名称如何。 `referenced` 列出了快照以保持完整，呼叫者在那个时候选择了。
   * 之后，开始的轮次无法扭转。
   * 其它的保存是 `prune` 保存它，最新的快照无论时间如何都保留。
   * `proceed` 和共享的跑道通行证与 `prune` 一样，只是这段等待着一个正在进行的传道，而不是加入：它消除了那一个留下的东西。
   */
  clear(
    project: CheckpointProject,
    referenced: () => Promise<Iterable<string>>,
    options: { before: number; proceed?: () => boolean },
  ): Promise<CheckpointPruneResult | undefined> {
    return withoutHeld(
      this.#sweep(project, referenced, options, true, options.before, false),
    );
  }

  /**
   * 商店持有的磁盘。 `referenced`，以及 `clear` 将删除的：这些快照不需要的。任何东西都不用移除，也没有商店。
   */
  async usage(
    project: CheckpointProject,
    referenced?: () => Promise<Iterable<string>>,
  ): Promise<CheckpointUsage> {
    if (referenced)
      return (await this.#sweep(project, referenced, {}, false, undefined, false)) as CheckpointUsage;
    // 大小只读目录，所以它不会等待被拍摄的快照，也不会等待它们。
    const gitdir = checkpointDirectory(project);
    if (!(await present(path.join(gitdir, "HEAD"))))
      return { removed: 0, bytes: 0, held: 0 };
    let held = 0;
    // 仅留下未完成的写作文件的时间为0：正在办理的传票可能还需要。
    for (const object of await listObjects(gitdir, 0)) held += object.size;
    return { removed: 0, bytes: 0, held };
  }

  async #sweep(
    project: CheckpointProject,
    referenced: (() => Promise<Iterable<string>>) | undefined,
    options: {
      interval?: number;
      proceed?: () => boolean;
    },
    remove: boolean,
    cleared: number | undefined,
    prune: boolean,
  ): Promise<CheckpointUsage | undefined> {
    const gitdir = checkpointDirectory(project);
    // 只有普鲁纳最多在一个间隔中出现一次，然后加入一个正在进行的普鲁纳。其他任何情况都会在经过之后出现，同样清除的普鲁纳也是如此，它移除了不止一个没有的普鲁纳。
    const running = this.#prunes.get(gitdir);
    if (prune && cleared === undefined && running?.prune) return running.result;
    for (
      let pending = running;
      pending;
      pending = this.#prunes.get(gitdir)
    )
      await pending.result.catch(() => {});
    // 从现在起，在删除之前可以发出一个快照，尽管以前没有命名。
    const issued = new Set<string>();
    const run = async (): Promise<CheckpointUsage | undefined> => {
      // 没有检查站的项目没有从这里得到商店。
      if (!(await present(path.join(gitdir, "HEAD"))))
        return { removed: 0, bytes: 0, held: 0 };
      if (
        prune &&
        !(await due(gitdir, Date.now(), options.interval ?? 0))
      )
        return undefined;
      const kept = new Set<string>();
      if (referenced)
        for (const root of await referenced()) {
          if (!/^[0-9a-f]{40}$/.test(root)) continue;
          await this.#keep(gitdir, root, kept);
        }
      return this.#serialize(project, async () => {
        const started = Date.now();
        if (
          options.proceed?.() === false ||
          !(await present(path.join(gitdir, "HEAD"))) ||
          (prune && !(await due(gitdir, started, options.interval ?? 0)))
        )
          return undefined;
        const recent = started - PRUNE_GRACE_MS;
        const objects = await listObjects(gitdir, recent);
        const roots = [
          ...issued,
          (await readHead(gitdir)) ?? "",
          (await this.#unfinished(gitdir)) ?? "",
          ...objects
            .filter((object) => object.changedMs >= recent)
            .map((object) => object.oid),
        ];
        for (const root of roots)
          if (/^[0-9a-f]{40}$/.test(root)) await this.#keep(gitdir, root, kept);
        // 明确记录首先出现：如果去掉停站，那段时间的转折仍然说它们已经清除，而不是命名那些消失而不说原因的快照。
        if (remove && cleared !== undefined) {
          const record = path.join(gitdir, CLEARED_FILE);
          const known = await this.#cleared(gitdir);
          const existing = await present(record);
          // 在无法读取未知或较新版本的现有记录时，绝不删除对象：在重新启动后，将不会有可靠的边界来标记受影响的转折。
          if (existing && known === undefined)
            throw new Error("The checkpoint clear record is invalid or unsupported");
          await writeAtomically(
            gitdir,
            record,
            JSON.stringify({
              version: 1,
              before: Math.max(cleared, known ?? 0),
            }),
          );
        }
        const result: CheckpointUsage = { removed: 0, bytes: 0, held: 0 };
        for (const object of objects) {
          result.held += object.size;
          if (kept.has(object.oid) || object.changedMs >= recent) continue;
          // 一个文件另一个程序（在 Windows 上，常是病毒扫描仪）为下一个通过而保留。
          if (remove && !(await removeObjectIfFree(gitdir, object.oid))) continue;
          result.removed += 1;
          result.bytes += object.size;
        }
        if (remove)
          await writeAtomically(
            gitdir,
            path.join(gitdir, PRUNED_FILE),
            JSON.stringify({ at: started }),
          );
        return result;
      });
    };
    const result = run().finally(() => this.#prunes.delete(gitdir));
    this.#prunes.set(gitdir, { issued, result, prune });
    return result;
  }

  /**
   * 用户在之前清除历史的时间，以世纪以来的毫秒表示，或以 undefined 表示。在它命名已消失的快照之前开始的轮次，因此对话显示它没有Undo。
   */
  async cleared(project: CheckpointProject): Promise<number | undefined> {
    return this.#cleared(checkpointDirectory(project));
  }

  async #cleared(gitdir: string): Promise<number | undefined> {
    let record: unknown;
    try {
      record = JSON.parse(
        await readFile(path.join(gitdir, CLEARED_FILE), "utf8"),
      );
    } catch {
      return undefined;
    }
    const { version, before } = (record ?? {}) as {
      version?: unknown;
      before?: unknown;
    };
    return version === 1 && typeof before === "number" && Number.isFinite(before)
      ? before
      : undefined;
  }

  /** 商店是否还持有快照。 */
  held(project: CheckpointProject, commit: string): Promise<boolean> {
    return hasObjectFile(checkpointDirectory(project), commit);
  }

  /** 将对象添加到 `kept` 中，随其需要。阅读会与其他读数平行进行，一次读数。Name。 */
  async #keep(gitdir: string, oid: string, kept: Set<string>): Promise<void> {
    if (kept.has(oid)) return;
    kept.add(oid);
    let type: "blob" | "tree" | "commit";
    try {
      type = await this.#limit(() => readObjectType(gitdir, oid));
    } catch (error) {
      // 完全不存在的物体不需要任何东西。存在并且不能读的物体会停止弹簧。
      if (
        error instanceof DamagedObjectError &&
        !(await hasObjectFile(gitdir, oid))
      )
        return;
      throw error;
    }
    if (type === "commit")
      await this.#keep(
        gitdir,
        (await this.#limit(() => readCommit(gitdir, oid))).tree,
        kept,
      );
    if (type !== "tree") return;
    const entries = await this.#limit(() => readTree(gitdir, oid));
    await all(
      entries.map(async (entry) => {
        if (entry.mode === TREE_MODE) await this.#keep(gitdir, entry.oid, kept);
        else kept.add(entry.oid);
      }),
    );
  }

  /**
   * 将整个工作区放回快照。
   * 只有不同文件会被写入或删除。
   * 当一个文件无法返回时，它就被拒绝，因为不属于检查站的某个文件，例如被排除在外的文件目录，已经到位，或者因为现在无法阅读其位置。
   * 必须将未完成的行动首先恢复到记录的回收检查站。
   */
  restore(
    project: CheckpointProject,
    commit: string,
    complete?: (previous: string) => Promise<void>,
  ): Promise<CheckpointRestoreResult> {
    return this.#serialize(project, async () => {
      const recovering = await this.unfinished(project);
      if (recovering && commit !== recovering)
        throw new CheckpointIncompleteError(
          recovering,
          (await this.#snapshot(project)).commit,
          new Error("Recover the unfinished checkpoint operation first"),
        );
      const gitdir = checkpointDirectory(project);
      const target = await readCommit(gitdir, commit);
      const current = await this.#snapshot(project);
      const { changes, omitted } = await this.#compare(gitdir, current, target);
      // 目标文件虽然可以读到位置，但被忽略的是一个现在无法读到的位置。
      const missed = unread([target]);
      const unreadable = paths(
        omitted.filter((change) => change.to && !within(change.path, missed)),
      );
      const blocked = [
        ...unreadable,
        ...(await this.#blocked(project, current, changes, [target])),
      ].sort(compare);
      if (blocked.length) throw new CheckpointConflictError(blocked, blocked);
      await this.#apply(project, current, changes, true, complete);
      return { previous: current.commit, changed: paths(changes) };
    });
  }

  /**
   * 收回两个快照之间的变化，并留下其他的现在。已经是属于它了。
   * 文档在之后又被更改，或者由于后来出现的东西处于其位置而无法返回时，则属于冲突。
   * 与其相对应的，也是在自己的道路上发生的冲突。
   * 冲突导致断面被拒绝，没有任何触摸，除非呼叫者说要保持这些路径的原状或列出其中的每一条路径作为覆盖路径。
   * 不属于检查站的文件从不被移除，因此即使当时他们屏蔽的文件也被拒绝，而现在无法读取的范畴文件也一样。
   * 两种快照之一无法读取的路径，不是它们之间变化的一部分：在那里或下面所更改的东西不被收回，被移出的文件作为添加的一则内容计算。
   */
  undo(
    project: CheckpointProject,
    range: CheckpointRange,
    options: CheckpointUndoOptions = {},
  ): Promise<CheckpointUndoResult> {
    return this.#serialize(project, async () => {
      const unfinished = await this.unfinished(project);
      if (unfinished)
        throw new CheckpointIncompleteError(
          unfinished,
          (await this.#snapshot(project)).commit,
          new Error("Recover the unfinished checkpoint operation first"),
        );
      const gitdir = checkpointDirectory(project);
      const [before, after] = await Promise.all([
        readCommit(gitdir, range.before),
        readCommit(gitdir, range.after),
      ]);
      // 选项可以来自代码，没有类型，除了路径列表，没有其他任何内容可以覆盖。
      const overwrite =
        options.conflicts &&
        typeof options.conflicts === "object" &&
        Array.isArray(options.conflicts.overwrite)
          ? new Set<string>(options.conflicts.overwrite)
          : undefined;
      const current = await this.#snapshot(project);
      const groups = new Map<string, Set<string>>();
      for (const [file, commit] of Object.entries(options.reapply ?? {})) {
        const scope = groups.get(commit) ?? new Set<string>();
        scope.add(file);
        groups.set(commit, scope);
      }
      const targets = await Promise.all(
        [...groups].map(async ([commit, scope]) => ({
          snapshot: await readCommit(gitdir, commit),
          scope,
        })),
      );
      const protectedCommits = [
        before,
        after,
        ...targets.map((target) => target.snapshot),
      ];
      const plan = async (overwrite: boolean) => {
        const plans = options.reapply
          ? await Promise.all(
              targets.map(({ snapshot, scope }) =>
                this.#undoing(
                  gitdir,
                  snapshot,
                  before,
                  current,
                  overwrite,
                  scope,
                ),
              ),
            )
          : [await this.#undoing(gitdir, before, after, current, overwrite)];
        return {
          changes: [
            ...new Map(
              plans
                .flatMap((plan) => plan.changes)
                .map((change) => [change.path, change]),
            ).values(),
          ],
          changedAgain: [
            ...new Set(plans.flatMap((plan) => plan.changedAgain)),
          ],
          unreadable: [...new Set(plans.flatMap((plan) => plan.unreadable))],
        };
      };
      const { changes, changedAgain, unreadable } = await plan(
        overwrite !== undefined,
      );
      const blocked = [
        ...unreadable,
        ...(await this.#blocked(project, current, changes, protectedCommits)),
      ].sort(compare);
      const conflicts = [...new Set([...changedAgain, ...blocked])].sort(
        compare,
      );
      // 覆写失去了后来的每场冲突状态，所以召唤者必须给每个冲突命名。
      const refused = overwrite
        ? blocked.length > 0 || conflicts.some((file) => !overwrite.has(file))
        : conflicts.length > 0 && options.conflicts !== "keep";
      if (refused && !overwrite) {
        // 只有在冲突被掩盖时，没有选择才能退缩：在冲突被保留时，更多的冲突就阻碍了冲突。
        const overwriting = await plan(true);
        throw new CheckpointConflictError(
          conflicts,
          [
            ...unreadable,
            ...(await this.#blocked(
              project,
              current,
              overwriting.changes,
              protectedCommits,
            )),
          ].sort(compare),
        );
      }
      if (refused) throw new CheckpointConflictError(conflicts, blocked);
      const applied = changes.filter(
        (change) => !blocked.includes(change.path),
      );
      await this.#apply(project, current, applied, false);
      return { previous: current.commit, changed: paths(applied), conflicts };
    });
  }

  /**
   * 仅从快照中找出一个撤销的改变，哪个路径在范围之后又被更改，哪些范围的文件现在无法读取。
   */
  async #undoing(
    gitdir: string,
    before: Commit,
    after: Commit,
    current: Snapshot,
    overwrite: boolean,
    scope?: Set<string>,
  ): Promise<{
    changes: Change[];
    changedAgain: string[];
    unreadable: string[];
  }> {
    // 自从这三幅画都从这三幅画中得知了之后，所发生的一切，这样他们中任何一部都无法读到的，就被写下来或删除。
    const [{ changes: ranged }, { changes: since }, { changes: back }] =
      await Promise.all([
        this.#compare(gitdir, before, after),
        this.#compare(gitdir, after, current, [before]),
        this.#compare(gitdir, current, before, [after]),
      ]);
    const inRange = new Set(
      paths(ranged).filter((file) => !scope || scope.has(file)),
    );
    const edited = new Set(paths(since));
    // 将区域文件带回需要什么；已经返回的文件不在其中。
    const wanted = back.filter((change) => inRange.has(change.path));

    // 无法写入文件，而另一个文件是其目录必须所在的地方，或者下面是它必须所在的地方。
    const present = new Map(
      back
        .filter((change) => change.from)
        .map((change) => [change.path, change]),
    );
    const below = new Map<string, Change[]>();
    for (const change of present.values()) {
      for (const folder of parents(change.path)) {
        const files = below.get(folder);
        if (files) files.push(change);
        else below.set(folder, [change]);
      }
    }
    const obstacles = (change: Change): Change[] =>
      change.to
        ? [
            ...parents(change.path).flatMap(
              (folder) => present.get(folder) ?? [],
            ),
            ...(below.get(change.path) ?? []),
          ]
        : [];

    // 区域本身留下的障碍与逆差一起消失；后来出现或改变的障碍留下。
    const later = (change: Change): string[] =>
      paths(obstacles(change)).filter((obstacle) => edited.has(obstacle));
    // 这样后期文件也根据自己的路径命名：覆盖删除它。
    const changedAgain = [
      ...new Set(
        wanted.flatMap((change) =>
          edited.has(change.path) || later(change).length
            ? [change.path, ...later(change)]
            : [],
        ),
      ),
    ];
    const changes = new Map(
      wanted
        .filter((change) => overwrite || !changedAgain.includes(change.path))
        .map((change) => [change.path, change]),
    );
    // 重叠冲突也澄清了回溯文件的阻碍因素。
    for (const change of [...changes.values()]) {
      for (const obstacle of obstacles(change))
        changes.set(obstacle.path, obstacle);
    }
    const now = unread([current]);
    return {
      changes: [...changes.values()],
      changedAgain,
      // 工作区的 `.gitignore` 忽略的范围的文件，现在也没有被触摸过，因此被命名。
      unreadable: [...inRange].filter(
        (file) => within(file, now) || ignoredNow(current, file),
      ),
    };
  }

  /**
   * 查看工作区，然后它的任何东西都改变。
   * 当要替换或删除的文件不再是快照所持有的文件时，丢弃。
   * 返回无法创建的文件，因为有些更改没有删除，这些文件的位置是：文件名称不同，仅出现在忽略大小写的文件系统中，包含文件被排除或无法读取的目录，或无法查看的地方。 `also` 是从此位置旁传来的更改。
   */
  async #blocked(
    project: CheckpointProject,
    current: Snapshot,
    changes: Change[],
    also: Commit[],
  ): Promise<string[]> {
    const workspace = project.workspacePath;
    const unreadable = unread([current, ...also]);
    const removing = new Set<string>();
    await all(
      changes.map(
        async (change) =>
          change.from &&
          (await this.#limit(async () => {
            const stats = await this.#recorded(
              project,
              current.seen,
              change,
              current.paths,
            );
            if (!change.to) removing.add(identity(stats));
          })),
      ),
    );

    const places = new Map<string, Promise<"free" | "folder" | "taken">>();
    const place = (relative: string): Promise<"free" | "folder" | "taken"> => {
      let found = places.get(relative);
      if (!found) {
        found = this.#limit(async () => {
          await current.paths.check(relative);
          const stats = await lstat(path.join(workspace, relative)).catch(
            (error: NodeJS.ErrnoException) => error.code ?? "",
          );
          if (typeof stats === "string")
            return UNREADABLE.has(stats) ? "taken" : "free";
          if (stats.isDirectory()) return "folder";
          return removing.has(identity(stats)) ? "free" : "taken";
        });
        places.set(relative, found);
      }
      return found;
    };
    const blocked: string[] = [];
    await all(
      changes.map(async (change) => {
        if (change.from || !change.to) return;
        for (const folder of parents(change.path)) {
          const found = await place(folder);
          if (found === "taken") blocked.push(change.path);
          if (found !== "folder") return;
        }
        const found = await place(change.path);
        if (
          found === "taken" ||
          (found === "folder" &&
            !(await current.paths.holdsOnly(
              change.path,
              removing,
              unreadable,
              current.rules,
            )))
        )
          blocked.push(change.path);
      }),
    );
    return blocked.sort(compare);
  }

  /** 返回要替换或删除的文件的状态，并在不是记录的文件时丢弃。 */
  async #recorded(
    project: CheckpointProject,
    recorded: Signatures,
    change: Change,
    paths: WorkspacePaths,
  ): Promise<Stats> {
    await paths.check(change.path);
    const file = path.join(project.workspacePath, change.path);
    const stats = await present(file);
    const signature = recorded.get(change.path);
    if (
      !stats ||
      !signature ||
      stats.isDirectory() ||
      !sameFile(signature, stats)
    )
      throw new CheckpointChangedError(change.path);
    if (signature.unsettled) {
      const oid = await (
        stats.isSymbolicLink()
          ? readlink(file, { encoding: "buffer" }).then(blobId)
          : fileBlobId(file, stats.size)
      ).catch(() => undefined);
      if (oid !== change.from!.oid)
        throw new CheckpointChangedError(change.path);
    }
    await paths.check(change.path);
    return stats;
  }

  /**
   * 更改。当它部分失败时，已经做的更改会被收回。 `whole` 说，一旦更改，工作区就再次成为快照，就像恢复后一样。
   */
  async #apply(
    project: CheckpointProject,
    current: Snapshot,
    changes: Change[],
    whole: boolean,
    complete?: (previous: string) => Promise<void>,
  ): Promise<void> {
    const gitdir = checkpointDirectory(project);
    const unfinished = path.join(gitdir, UNFINISHED_FILE);
    if (changes.length === 0 && !complete)
      return whole ? await rm(unfinished, { force: true }) : undefined;
    // 最后一个状态已经是完整的，而这个操作所发现的状态是无效的。因此，该状态保持不变，只有恢复它才能将其删除。
    const earlier = await this.#unfinished(gitdir);
    const previous = earlier ?? current.commit;
    // 说，直到到达终点，如果这一进程没有达到，该回到哪里去。
    if (!earlier)
      await writeAtomically(gitdir, unfinished, JSON.stringify({ previous }));
    const progress: Progress = { made: [], written: new Map() };
    try {
      await this.#make(
        project,
        changes,
        current.seen,
        progress,
        false,
        current.paths,
      );
      // 恢复检查点一直保留到相关对话倒转时为止。其故障文件会在此操作中卷回。
      await complete?.(current.commit);
    } catch (cause) {
      // 返回的内容已经放在商店里，所以这不需要新的快照空间。
      const inverse = progress.made.map((change): Change => ({
        path: change.path,
        ...(change.to ? { from: change.to } : {}),
        ...(change.from ? { to: change.from } : {}),
      }));
      await this.#make(
        project,
        inverse,
        progress.written,
        { made: [], written: new Map() },
        true,
        current.paths,
      ).catch(() => {
        throw new CheckpointIncompleteError(previous, current.commit, cause);
      });
      if (earlier)
        throw new CheckpointIncompleteError(previous, current.commit, cause);
      await rm(unfinished, { force: true });
      throw cause;
    }
    if (whole || !earlier)
      await rm(unfinished, { force: true }).catch((cause) => {
        throw new CheckpointIncompleteError(previous, current.commit, cause);
      });
  }

  /**
   * 写入并删除工作区文件，如修改时所言和注释。文件只有在 `recorded` 所言时才被替换或删除。更改失败后会继续，尽量放回。
   */
  async #make(
    project: CheckpointProject,
    changes: Change[],
    recorded: Signatures,
    progress: Progress,
    goOn: boolean,
    paths: WorkspacePaths,
  ): Promise<void> {
    const workspace = project.workspacePath;
    const failures: unknown[] = [];
    // 移位先让文件取代目录，反之亦然。
    for (const change of changes) {
      if (change.to || (failures.length && !goOn)) continue;
      try {
        await this.#recorded(project, recorded, change, paths);
        await rm(path.join(workspace, change.path), { force: true });
        progress.made.push(change);
        await paths.removeEmptyParents(change.path);
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length && !goOn) throw failures[0];
    // 更改被收回时，任何内容都无法写： `all` 等待每一份写。
    await all(
      changes.map(
        async (change) =>
          change.to &&
          (await this.#limit(async () => {
            await this.#place(project, change, recorded, progress, paths);
          })),
      ),
    ).catch((error: unknown) => {
      failures.push(error);
    });
    if (failures.length) throw failures[0];
  }

  /**
   * 设置一个文件并记录突变。内容首先会转到旁边的临时文件，所以失败不会留下半个文件。
   */
  async #place(
    project: CheckpointProject,
    change: Change,
    recorded: Signatures,
    progress: Progress,
    paths: WorkspacePaths,
  ): Promise<void> {
    const gitdir = checkpointDirectory(project);
    const entry = change.to!;
    const file = path.join(project.workspacePath, change.path);
    const replaced = change.from
      ? await this.#recorded(project, recorded, change, paths)
      : undefined;
    await paths.prepare(change.path);
    // 临时名称不以文件的自有名称为基础，而该名称可能已经是某个名称可以存在的时间。
    const beside = path.join(
      path.dirname(file),
      `${TEMPORARY_PREFIX}${randomUUID()}${TEMPORARY_SUFFIX}`,
    );
    try {
      if (entry.mode === "120000") {
        const target = await readObject(gitdir, entry.oid, "blob");
        await paths.check(change.path);
        await symlink(target, beside);
      } else {
        // 文件有它从一开始就替换的允许；只有它能否执行才来自快照。
        const kept = replaced?.isFile() ? replaced.mode & 0o777 : undefined;
        await writeBlobTo(gitdir, entry.oid, beside, kept, () =>
          paths.check(change.path),
        );
        await paths.check(change.path);
        const mode = kept ?? (await lstat(beside)).mode & 0o777;
        await paths.check(change.path);
        await chmod(
          beside,
          entry.mode === "100755"
            ? mode | ((mode & 0o444) >> 2)
            : mode & ~0o111,
        );
      }
      // 写内容需要时间，所以在拍摄前，这个地方会再次被审视。
      if (change.from) await this.#recorded(project, recorded, change, paths);
      else {
        const existing = await present(file);
        if (existing?.isDirectory()) await paths.removeEmptyTree(change.path);
        else if (existing) throw new CheckpointChangedError(change.path);
      }
      await paths.check(change.path);
      await rename(beside, file);
      // 在任何错误的簿记前登记突变。如果没有书面签名滚动，则拒绝此文件并保留回收。
      progress.made.push(change);
      await paths.check(change.path);
      progress.written.set(change.path, {
        ...signatureOf(await lstat(file)),
        unsettled: true,
      });
    } catch (error) {
      await (async () => {
        await paths.check(change.path);
        await rm(beside, { force: true });
        await paths.removeEmptyParents(change.path);
      })().catch(() => {});
      throw error;
    }
  }

  /** 商店的存储器。之前读过或写过，之后没有改变的商店不再读过。 */
  async #readStatCache(gitdir: string): Promise<StatCache> {
    const file = await lstat(path.join(gitdir, STAT_CACHE_FILE)).catch(() => undefined);
    const kept = this.#statCaches.get(gitdir);
    this.#statCaches.delete(gitdir);
    if (!file) return new Map();
    if (kept && sameFile(kept.file, file)) {
      this.#keepStatCache(gitdir, kept);
      return kept.cache;
    }
    const cache = await readStatCache(gitdir);
    if (!cache) return new Map();
    this.#keepStatCache(gitdir, { file: signatureOf(file), cache });
    return cache;
  }

  /**
   * 将发现的快照写成Stat缓存，除非它从文件中读到的缓存已经持有它们：一个没有更改的条目就是所读的。另一个商店同时写的条目覆盖了文件，或者没有读取，仅意味着文件再次被读取。
   */
  async #writeStatCache(
    gitdir: string,
    read: StatCache,
    settled: StatCache,
  ): Promise<void> {
    if (
      this.#statCaches.get(gitdir)?.cache === read &&
      settled.size === read.size &&
      [...settled].every(([name, entry]) => read.get(name) === entry)
    )
      return;
    const target = path.join(gitdir, STAT_CACHE_FILE);
    this.#statCaches.delete(gitdir);
    try {
      await writeAtomically(gitdir, target, JSON.stringify(Object.fromEntries(settled)));
      this.#keepStatCache(gitdir, { file: signatureOf(await lstat(target)), cache: settled });
    } catch {
      // 缓存只用于速度，所以写不出来不是快照的失败。
    }
  }

  #keepStatCache(gitdir: string, kept: { file: FileSignature; cache: StatCache }): void {
    this.#statCaches.set(gitdir, kept);
    if (this.#statCaches.size > KEPT_STAT_CACHES)
      this.#statCaches.delete(this.#statCaches.keys().next().value!);
  }

  #issue(gitdir: string, commit: string): void {
    this.#prunes.get(gitdir)?.issued.add(commit);
  }

  async #snapshot(project: CheckpointProject): Promise<Snapshot> {
    const gitdir = checkpointDirectory(project);
    // 一个被移除的项目已经没有工作区，也不得将存储的目录带回。列出工作区显示它存在，并且是一个目录。
    await fromSource(readdir(project.workspacePath));
    await initialize(gitdir);
    const paths = await WorkspacePaths.open(project.workspacePath);
    const walk: Walk = {
      gitdir,
      workspace: project.workspacePath,
      started: Date.now(),
      cached: await this.#readStatCache(gitdir),
      settled: new Map(),
      seen: new Map(),
      paths,
      objects: this.#objects,
      unreadable: [],
      rules: new Map(),
    };
    const tree =
      (await this.#writeDirectory(walk, "", GitignoreRules.none)) ??
      (await writeTree(gitdir, [], walk.objects));
    await this.#writeStatCache(gitdir, walk.cached, walk.settled);
    const unreadable = walk.unreadable.sort(compare);
    const head = await readHead(gitdir);
    const recorded = head
      ? await readCommit(gitdir, head).catch(() => undefined)
      : undefined;
    if (
      head &&
      recorded?.tree === tree &&
      recorded.unreadable.join("\0") === unreadable.join("\0")
    ) {
      this.#issue(gitdir, head);
      return {
        commit: head,
        tree,
        unreadable,
        seen: walk.seen,
        paths,
        rules: walk.rules,
      };
    }
    const commit = await writeCommit(
      gitdir,
      tree,
      recorded ? head : undefined,
      unreadable,
      walk.objects,
    );
    await writeHead(gitdir, commit);
    this.onSnapshot?.(project.workspacePath, commit);
    this.#issue(gitdir, commit);
    return {
      commit,
      tree,
      unreadable,
      seen: walk.seen,
      paths,
      rules: walk.rules,
    };
  }

  /**
   * 将一个目录写成树，当其中没有保存时返回其 id，或 undefined。可能无法读取的条目会被注意，目录一次并放在自己的路径下，被忽略。 `.gitignore` 忽略的也一样。
   * 上面的目录和每个目录在列出之前都要检查，在全部阅读之后还要检查，在树被写成之前还要检查。
   * 同时，一个目录交换了链接，它本来可以从工作区外阅读文件，因此在树抓住它们之前不能显示快照，因为要检查每个文件在读完之前和之后。
   * 检查每个文件只会缩小一个被交换然后放回的目录不被注意的时间，它花费了大部分时间来拍摄一个文件没有改变的工作区的快照。
   */
  async #writeDirectory(
    walk: Walk,
    relative: string,
    inherited: GitignoreRules,
  ): Promise<string | undefined> {
    await walk.paths.directory(relative);
    const names = await this.#limit(() =>
      fromSource(readdir(path.join(walk.workspace, relative))),
    );
    // 先记录忽略文件，然后使用这些精确的字节作为规则。单独读取它就可以跳过从未保存过的规则的文件。
    const own = names.includes(GITIGNORE)
      ? await this.#writeEntry(walk, relative, GITIGNORE, inherited)
      : undefined;
    const rules =
      own && own.mode !== TREE_MODE && own.mode !== "120000"
        ? inherited.within(
            relative,
            await this.#gitignore(walk.gitdir, own.oid),
          )
        : inherited;
    walk.rules.set(relative, rules);
    const entries = (
      await all(
        names.map(async (name) =>
          name === GITIGNORE
            ? own
            : this.#writeEntry(walk, relative, name, rules),
        ),
      )
    ).filter((entry) => entry !== undefined);
    await walk.paths.directory(relative);
    return entries.length
      ? await this.#limit(() => writeTree(walk.gitdir, entries, walk.objects))
      : undefined;
  }

  /** 记录一个目录条目，包括兄弟姐妹使用的忽略文件。 */
  async #writeEntry(
    walk: Walk,
    relative: string,
    name: string,
    rules: GitignoreRules,
  ): Promise<TreeEntry | undefined> {
    const entryPath = relative ? `${relative}/${name}` : name;
    if (excluded(entryPath)) {
      // 已经断绝了多少恢复。现在没有恢复工作：一次一次行动。
      if (temporary(name)) {
        await walk.paths.check(entryPath);
        await rm(path.join(walk.workspace, entryPath), { force: true }).catch(
          () => {},
        );
      }
      return undefined;
    }
    try {
      const file = await this.#limit(async () => {
        const stats = await fromSource(
          lstat(path.join(walk.workspace, entryPath)),
        );
        if (rules.ignores(entryPath, stats.isDirectory())) return undefined;
        if (stats.isDirectory()) {
          walk.paths.record(entryPath, stats);
          return "folder" as const;
        }
        return stats.isFile() || stats.isSymbolicLink()
          ? await this.#writeFile(walk, entryPath, stats)
          : undefined;
      });
      if (file !== "folder") return file && { ...file, name };
      const oid = await this.#writeDirectory(walk, entryPath, rules);
      return oid ? { mode: TREE_MODE, name, oid } : undefined;
    } catch (error) {
      if (!(error instanceof SourceError)) throw error;
      // 构建工具，外部编辑器可以在读取前删除或替换一个列表文件。
      if (GONE.has(error.code ?? "")) return undefined;
      if (!UNREADABLE.has(error.code ?? "")) throw error;
      walk.unreadable.push(entryPath);
      return undefined;
    }
  }

  /** 存储一个文件或符号链接并返回其树项。在读取时更改的文件会被再次读取。 */
  async #writeFile(
    walk: Walk,
    entryPath: string,
    first: Stats,
  ): Promise<FileEntry> {
    const absolute = path.join(walk.workspace, entryPath);
    for (let stats = first, attempt = 1; ; attempt += 1) {
      const mode = stats.isSymbolicLink()
        ? "120000"
        : stats.mode & 0o111
          ? "100755"
          : "100644";
      const cached = walk.cached.get(entryPath);
      let oid: string | undefined;
      let object: ObjectSignature | undefined;
      if (cached && cached.mode === mode && sameFile(cached, stats)) {
        const found = await walk.objects.verified(
          walk.gitdir,
          cached.oid,
          "blob",
          cached.object,
        );
        if (found) {
          oid = cached.oid;
          object = found.signature;
        }
      }
      if (!oid) {
        try {
          oid = stats.isSymbolicLink()
            ? await writeObject(
                walk.gitdir,
                "blob",
                await fromSource(readlink(absolute, { encoding: "buffer" })),
                walk.objects,
              )
            : await writeFileBlob(
                walk.gitdir,
                absolute,
                stats.size,
                walk.objects,
              );
        } catch (error) {
          if (!(error instanceof FileChangedError)) throw error;
          // 最后一次尝试之后，一个不持續的文件会被从副本中记录下来。
          if (attempt === READ_ATTEMPTS)
            oid = await writeFileCopyBlob(walk.gitdir, absolute, walk.objects);
        }
        const after = await fromSource(lstat(absolute));
        // 一份大文件被读了两次，结果相同，这充分表明它仍然保留。
        const changed =
          !oid || (stats.size <= BUFFERED_BYTES && !sameFile(stats, after));
        if (attempt < READ_ATTEMPTS && changed) {
          stats = after;
          continue;
        }
      }
      const signature = signatureOf(stats);
      const unsettled =
        Math.max(stats.mtimeMs, stats.ctimeMs) > walk.started - UNSETTLED_MS;
      walk.seen.set(entryPath, { ...signature, unsettled });
      if (!unsettled)
        walk.settled.set(
          entryPath,
          // 读到的条目保留不变，因为其中没有任何变化，而缓存没有变化。
          cached &&
            cached.oid === oid &&
            cached.mode === mode &&
            cached.object === object &&
            sameFile(cached, signature)
            ? cached
            : { ...signature, mode, oid: oid!, ...(object ? { object } : {}) },
        );
      return { mode, oid: oid! };
    }
  }

  /**
   * 比较两个快照。
   * 每一个比较都经过这里，因为这就是无法读取的快照路径被忽略的地方：这样一条路径，以及它下面的一切，都不是一个看快照的比较的一部分。
   * 即时提示没有说明那里有什么，因此路径不能显示为添加或删除，不得写或删除。
   * 以任何拼写方式表示的路径都不变：见 `folded`。 `also` 是更直接的描述，呼叫者与这两个人一起看。
   * 其中任何一个的 `.gitignore` 文件忽略的路径被完全忽略。
   */
  async #compare(
    gitdir: string,
    from: Commit,
    to: Commit,
    also: Commit[] = [],
  ): Promise<Comparison> {
    const snapshots = [from, to, ...also];
    const unreadable = unread(snapshots);
    const comparison: Comparison = { changes: [], omitted: [] };
    for (const change of await this.#diff(
      gitdir,
      snapshots.map((snapshot) => snapshot.tree),
      snapshots.map(() => GitignoreRules.none),
    ))
      (within(change.path, unreadable)
        ? comparison.omitted
        : comparison.changes
      ).push(change);
    return comparison;
  }

  /**
   * 收集前两棵树之间不同的文件，仅用于 `#compare`。
   * 树上有同样的身份被完全跳过。
   * 其他树只读到他们的 `.gitignore` 文件：每个快照都持有在拍摄时应用的，所以一个轮次，改变一个 `.gitignore` 既不显示，也不收回只有一方忽略的文件。
   */
  async #diff(
    gitdir: string,
    trees: Array<string | undefined>,
    inherited: GitignoreRules[],
    prefix = "",
    changes: Change[] = [],
  ): Promise<Change[]> {
    const [from, to] = trees;
    if (from === to) return changes;
    const entries = await Promise.all(
      trees.map((tree) => this.#entries(gitdir, tree)),
    );
    const rules = await Promise.all(
      entries.map(async (found, index) => {
        const file = found.get(GITIGNORE);
        return file && file.mode !== TREE_MODE && file.mode !== "120000"
          ? inherited[index]!.within(
              prefix,
              await this.#gitignore(gitdir, file.oid),
            )
          : inherited[index]!;
      }),
    );
    const [before, after] = entries as [
      Map<string, TreeEntry>,
      Map<string, TreeEntry>,
    ];
    for (const name of new Set([...before.keys(), ...after.keys()])) {
      const left = before.get(name);
      const right = after.get(name);
      const entryPath = prefix ? `${prefix}/${name}` : name;
      // 旧检查站可能包含现在被排除在外的道路。
      if (excluded(entryPath)) continue;
      if (left?.oid === right?.oid && left?.mode === right?.mode) continue;
      // 每一个快照的规则都被问到路径是什么；一个不坚持它要求两者。
      const kinds = [left, right].flatMap((entry) =>
        entry ? [entry.mode === TREE_MODE] : [],
      );
      if (
        rules.some((own, index) => {
          const entry = entries[index]!.get(name);
          return (entry ? [entry.mode === TREE_MODE] : kinds).some((folder) =>
            own.ignores(entryPath, folder),
          );
        })
      )
        continue;
      const leftTree = left?.mode === TREE_MODE ? left.oid : undefined;
      const rightTree = right?.mode === TREE_MODE ? right.oid : undefined;
      if (leftTree || rightTree)
        await this.#diff(
          gitdir,
          [
            leftTree,
            rightTree,
            ...entries.slice(2).map((found) => {
              const entry = found.get(name);
              return entry?.mode === TREE_MODE ? entry.oid : undefined;
            }),
          ],
          rules,
          entryPath,
          changes,
        );
      const leftFile =
        left && !leftTree ? { oid: left.oid, mode: left.mode } : undefined;
      const rightFile =
        right && !rightTree ? { oid: right.oid, mode: right.mode } : undefined;
      if (leftFile || rightFile)
        changes.push({
          path: entryPath,
          ...(leftFile ? { from: leftFile } : {}),
          ...(rightFile ? { to: rightFile } : {}),
        });
    }
    return changes;
  }

  /** 存储 `.gitignore` 的规则。它们由内容保存，每个商店都一样。 */
  async #gitignore(gitdir: string, oid: string): Promise<Ignore | undefined> {
    if (!this.#gitignores.has(oid)) {
      let rules: Ignore | undefined;
      try {
        rules = gitignoreRules(
          await readBlobLimited(gitdir, oid, MAX_GITIGNORE_BYTES),
        );
      } catch (cause) {
        if (!(cause instanceof CheckpointFileTooLargeError)) throw cause;
      }
      if (this.#gitignores.size >= 1_024)
        this.#gitignores.delete(this.#gitignores.keys().next().value!);
      this.#gitignores.set(oid, rules);
    }
    return this.#gitignores.get(oid);
  }

  async #entries(
    gitdir: string,
    tree: string | undefined,
  ): Promise<Map<string, TreeEntry>> {
    if (!tree) return new Map();
    return new Map(
      (await readTree(gitdir, tree)).map((entry) => [entry.name, entry]),
    );
  }

  /** 一个项目的快照和更改一次运行一个：两个对话可能同时在其中起作用。 */
  #serialize<T>(
    project: CheckpointProject,
    operation: () => Promise<T>,
  ): Promise<T> {
    const key = checkpointDirectory(project);
    const result = (this.#queues.get(key) ?? Promise.resolve()).then(
      operation,
      operation,
    );
    const settled = result.catch(() => {});
    this.#queues.set(key, settled);
    void settled.then(() => {
      if (this.#queues.get(key) === settled) this.#queues.delete(key);
    });
    return result;
  }
}

/**
 * 工作区的 `.gitignore` 文件是否忽略了抓取时的路径，作为文件，或放在被忽略的目录下面。目录下面的路径没有被忽略。
 */
function ignoredNow(snapshot: Snapshot, filePath: string): boolean {
  const names = filePath.split("/");
  for (let index = 0; index < names.length; index += 1) {
    const rules = snapshot.rules.get(names.slice(0, index).join("/"));
    if (!rules) return false;
    if (
      rules.ignores(
        names.slice(0, index + 1).join("/"),
        index < names.length - 1,
      )
    )
      return true;
  }
  return false;
}

/** 等待每一次行动，同样在一次失败之后，这样，当失败报告时，任何行动都无法运行。 */
async function all<T>(operations: Array<Promise<T>>): Promise<T[]> {
  const settled = await Promise.allSettled(operations);
  const failed = settled.find((result) => result.status === "rejected");
  if (failed) throw failed.reason;
  return settled.map((result) => (result as PromiseFulfilledResult<T>).value);
}

function compare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function paths(changes: Change[]): string[] {
  return changes.map((change) => change.path).sort(compare);
}

/** 路径的目录从上到下。 */
function parents(filePath: string): string[] {
  const names = filePath.split("/");
  return names.slice(1).map((_, index) => names.slice(0, index + 1).join("/"));
}

/**
 * 一个文件系统可能为同名所有名字拼写：有许多忽略大小写，有些则重音字母是如何拼凑在一起的。如果一个文件系统将这些名字分开，则只会留下更多的人。
 */
function folded(filePath: string): string {
  return filePath.normalize("NFC").toLowerCase();
}

/** 这些快照无法读取的路径，拼写为 `within` 寻找它们。 */
function unread(snapshots: Commit[]): Set<string> {
  return new Set(
    snapshots.flatMap((snapshot) => snapshot.unreadable.map(folded)),
  );
}

/** 路径是这些地方之一还是低于其中之一，以任意拼写方式出现。 */
function within(filePath: string, places: ReadonlySet<string>): boolean {
  const spelled = folded(filePath);
  return (
    places.has(spelled) || parents(spelled).some((folder) => places.has(folder))
  );
}

function signatureOf(stats: Stats): FileSignature {
  return {
    size: stats.size,
    mtimeMs: stats.mtimeMs,
    ctimeMs: stats.ctimeMs,
    ino: stats.ino,
    dev: stats.dev,
  };
}

/** 不同的文件或挂载即使大小和粗时标匹配，也会使缓存无效。 */
function sameFile(recorded: FileSignature, stats: FileSignature): boolean {
  return (
    recorded.dev === stats.dev &&
    recorded.ino === stats.ino &&
    recorded.size === stats.size &&
    recorded.mtimeMs === stats.mtimeMs &&
    recorded.ctimeMs === stats.ctimeMs
  );
}

function identity(stats: { dev: number; ino: number }): string {
  return `${stats.dev}:${stats.ino}`;
}

/** 检查目录的祖先和叶子；一个移动的目录可以保留每个叶子的身份。 */
class WorkspacePaths {
  readonly #directories = new Map<string, string>();
  readonly #creating = new Map<string, Promise<void>>();

  private constructor(
    readonly workspace: string,
    readonly resolved: string,
  ) {}

  static async open(workspace: string): Promise<WorkspacePaths> {
    const paths = new WorkspacePaths(workspace, await realpath(workspace));
    paths.record("", await lstat(workspace));
    await paths.check("");
    return paths;
  }

  record(relative: string, stats: Stats): void {
    if (!stats.isDirectory()) throw new CheckpointChangedError(relative || ".");
    const recorded = this.#directories.get(relative);
    if (recorded && recorded !== identity(stats))
      throw new CheckpointChangedError(relative || ".");
    this.#directories.set(relative, identity(stats));
  }

  /** 验证每个现有的父，包括根及其确定的位置。 */
  async check(file: string): Promise<void> {
    const resolved = await realpath(this.workspace).catch(() => undefined);
    if (resolved !== this.resolved)
      throw new CheckpointChangedError(file || ".");
    for (const relative of ["", ...parents(file)])
      await this.#known(relative, file);
  }

  async directory(relative: string): Promise<void> {
    await this.check(relative);
    if (relative) await this.#known(relative, relative);
  }

  async #known(relative: string, file: string): Promise<void> {
    const stats = await present(path.join(this.workspace, relative));
    if (
      !stats?.isDirectory() ||
      (this.#directories.get(relative) ??
        [...this.#directories].find(
          ([name]) => folded(name) === folded(relative),
        )?.[1]) !== identity(stats)
    )
      throw new CheckpointChangedError(file || ".");
  }

  /** 一次创建一个家长，在并行文件写入之间共享每个创建。 */
  async prepare(file: string): Promise<void> {
    await this.check("");
    for (const relative of parents(file)) {
      if (this.#directories.has(relative)) {
        await this.directory(relative);
        continue;
      }
      let creating = this.#creating.get(relative);
      if (!creating) {
        creating = this.#create(relative);
        this.#creating.set(relative, creating);
      }
      try {
        await creating;
      } finally {
        if (this.#creating.get(relative) === creating)
          this.#creating.delete(relative);
      }
    }
    await this.check(file);
  }

  async #create(relative: string): Promise<void> {
    await this.check(relative);
    const target = path.join(this.workspace, relative);
    if (await present(target)) throw new CheckpointChangedError(relative);
    await mkdir(target);
    this.record(relative, await lstat(target));
    await this.directory(relative);
  }

  async holdsOnly(
    relative: string,
    removing: ReadonlySet<string>,
    unreadable: ReadonlySet<string>,
    rules: ReadonlyMap<string, GitignoreRules>,
  ): Promise<boolean> {
    await this.directory(relative);
    // 整个快照没有输入的目录被忽略。
    const here = rules.get(relative);
    for (const entry of await readdir(path.join(this.workspace, relative), {
      withFileTypes: true,
    })) {
      const entryPath = `${relative}/${entry.name}`;
      // 被排除或忽略的文件永远不会被删除，即使它与被包含的文件是一个硬链接。
      if (
        excluded(entryPath) ||
        within(entryPath, unreadable) ||
        !here ||
        here.ignores(entryPath, entry.isDirectory())
      )
        return false;
      if (entry.isDirectory()) {
        if (!(await this.holdsOnly(entryPath, removing, unreadable, rules)))
          return false;
      } else {
        await this.check(entryPath);
        if (
          !removing.has(
            identity(await lstat(path.join(this.workspace, entryPath))),
          )
        )
          return false;
      }
    }
    return true;
  }

  /** 删除仅已校验的空目录，绝不翻转替换的符号链接。 */
  async removeEmptyTree(relative: string): Promise<void> {
    await this.directory(relative);
    for (const entry of await readdir(path.join(this.workspace, relative), {
      withFileTypes: true,
    })) {
      if (entry.isDirectory())
        await this.removeEmptyTree(`${relative}/${entry.name}`);
    }
    await this.directory(relative);
    await rmdir(path.join(this.workspace, relative));
    this.#directories.delete(relative);
  }

  async removeEmptyParents(file: string): Promise<void> {
    for (const relative of parents(file).reverse()) {
      if (!this.#directories.has(relative)) return;
      await this.directory(relative);
      try {
        await rmdir(path.join(this.workspace, relative));
        this.#directories.delete(relative);
      } catch (error) {
        if (
          ["ENOTEMPTY", "EEXIST", "EACCES", "EPERM"].includes(
            (error as NodeJS.ErrnoException).code ?? "",
          )
        )
          return;
        throw error;
      }
    }
  }
}

async function present(target: string): Promise<Stats | undefined> {
  return await lstat(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined;
    throw error;
  });
}

// Windows 给文件的错误还有一个程序已经打开，例如病毒扫描仪刚刚读取它。
const HELD_FILE = new Set(["EBUSY", "EPERM", "EACCES"]);

/**
 * 删除对象，在另一个程序持有时，尝试了几次。当它仍然被持有时，或无法被移除时，错误：商店需要的东西没有受到影响，而后传会删除它。
 */
async function removeObjectIfFree(gitdir: string, oid: string): Promise<boolean> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await removeObject(gitdir, oid);
      return true;
    } catch (error) {
      if (!HELD_FILE.has((error as NodeJS.ErrnoException).code ?? "")) throw error;
      if (attempt === 2) return false;
      await new Promise((resolve) => setTimeout(resolve, 50 * (attempt + 1)));
    }
  }
}

/** 连整个店的大小都没有通行证也找到。 */
async function withoutHeld(
  sweep: Promise<CheckpointUsage | undefined>,
): Promise<CheckpointPruneResult | undefined> {
  const result = await sweep;
  return result && { removed: result.removed, bytes: result.bytes };
}

/** 商店是至少 `interval` 之前的最后一次被刷，还是现在不知道还是现在还没有到来。 */
async function due(
  gitdir: string,
  now: number,
  interval: number,
): Promise<boolean> {
  let at: unknown;
  try {
    ({ at } = JSON.parse(
      await readFile(path.join(gitdir, PRUNED_FILE), "utf8"),
    ) as { at?: unknown });
  } catch {
    return true;
  }
  return (
    typeof at !== "number" ||
    !Number.isFinite(at) ||
    at > now ||
    now - at >= interval
  );
}

/** 商店文件中的STAT缓存，或者在无读取时的 undefined。 */
async function readStatCache(gitdir: string): Promise<StatCache | undefined> {
  try {
    const entries = Object.entries(
      JSON.parse(
        await readFile(path.join(gitdir, STAT_CACHE_FILE), "utf8"),
      ) as Record<string, FileSignature & FileEntry & { object?: ObjectSignature }>,
    );
    return new Map(
      entries
        .filter(
          ([, entry]) =>
            entry &&
            typeof entry === "object" &&
            validSignature(entry) &&
            ["100644", "100755", "120000"].includes(entry.mode) &&
            typeof entry.oid === "string" &&
            /^[0-9a-f]{40}$/.test(entry.oid),
        )
        // 无法读取的物体签名只表示该物体再次被读取。
        .map(([name, { object, ...entry }]) => [
          name,
          object &&
          typeof object === "object" &&
          validSignature(object) &&
          Number.isFinite(object.boot)
            ? { ...entry, object }
            : entry,
        ]),
    );
  } catch {
    // 没有缓存，每个文件都会被再次读取，这只会更慢。
    return undefined;
  }
}

function validSignature(signature: FileSignature): boolean {
  return (
    [
      signature.size,
      signature.mtimeMs,
      signature.ctimeMs,
      signature.ino,
      signature.dev,
    ].every(Number.isFinite) &&
    Number.isSafeInteger(signature.size) &&
    signature.size >= 0
  );
}

/** 最多一次运行 `limit` 操作，但启动它们的呼叫却被深深地笼罩。 */
function limiter(
  limit: number,
): <T>(operation: () => Promise<T>) => Promise<T> {
  let running = 0;
  const waiting: Array<() => void> = [];
  return async (operation) => {
    // 完成的操作直接将位置交给下一个等待者。
    if (running < limit) running += 1;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await operation();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running -= 1;
    }
  };
}
