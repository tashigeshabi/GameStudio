import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import type { Stats } from "node:fs";
import { access, chmod, link, lstat, mkdir, open, readdir, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { mediaFileInfo } from "@/shared/media/media-files.js";
import { pageCanRead } from "@/shared/plugins/plugin-ui-protocol.js";
import { PROJECT_FILE_NAME } from "@/shared/project/project-file.js";
import { checkpointCoverage } from "@/daemon/modules/history/checkpoints.js";
import { workspaceEntryName } from "@/daemon/modules/project/project.service.js";
import { resolveWorkspaceDirectory, resolveWorkspaceEntry, WorkspaceError } from "@/daemon/modules/project/workspace.js";

// 插件的页面可能与其项目的文件有什么关系，给 `project.files`。
// 页面是沙箱，并且没有运行它外的自有代码，因此这些规则也使得能力不会变得比它所说的要多：隐藏的文件有秘密和工具的设置，其中有一些运行命令，以及项目使用的插件的项目文件名称。
// 本地法典不受此约束。
//
// 每个更改都是一个人可以撤销的，所以一个页面只改变项目快照所保存的东西，而它移动或删除的目录则不持有其他东西。
// 检查屏蔽页面；守护进程自己的作者等待页面的更改，计算机上的另一个程序已经可以让当事人访问这些文件了。

/** 页面最多时可以同时写；守护进程保存在记忆中。 */
export const PLUGIN_FILE_MAX_BYTES = 200 * 1024 * 1024;
/** 上市后有多少个条目上面说它停止了短。 */
const LIST_MAX_ENTRIES = 10_000;
/** 递归式上市并不包含生成的工具；其中之一的上市仍然显示。 */
const GENERATED_DIRECTORIES = new Set(["build", "dist", "node_modules", "out"]);
/** 移动或删除的目录虽然被隐藏，但名称可能保留：没有秘密或设置，并且保留或打算丢失。 */
// 而不是一个。gitignore：它的规则决定了什么是快照，所以拿走一个目录也会夺走它所无法达到的。
const HARMLESS_HIDDEN = new Set([".ds_store", ".gitkeep", ".keep"]);
/** 如何告诉一个智能体如何工作；一个改变它的页面会告诉智能体怎么做。 */
// 智能体也读取了它们的变体，如 Codex 的 AGENTS.override.md 和 Claude 代码的 CLAUDE.local.md。
const isAgentInstructions = (name: string) => /^(?:agents|claude|gemini)(?:\.[^.]+)*\.md$/i.test(name);

export class PluginFileError extends Error {
  constructor(
    message: string,
    readonly statusCode = 400,
  ) {
    super(message);
  }
}

export interface PluginFileEntry {
  /** 相对项目，有前锋斜线。 */
  path: string;
  kind: "file" | "folder";
  /** 文件大小以字节表示。 */
  size?: number;
  /** 当它最后一次改变，作为一个 ISO 日期。 */
  modified: string;
  /** 一个媒体文件的类型，例如 `image/png`。 */
  mediaType?: string;
}

/** 分割一个页面路径，拒绝任何页面都无法到达的路径。 */
function readablePath(value: string): string {
  const parts = value.replaceAll("\\", "/").split("/");
  for (const part of parts) {
    // Windows 将名称的后缀空格放下，所以 " AGENTS.md " 是 AGENTS.md。
    if (workspaceEntryName(part) !== part) throw new PluginFileError("Invalid file or folder name");
    if (part.startsWith(".") && !pageCanRead(parts.join("/"))) throw new PluginFileError("Pages can't use hidden files and folders", 403);
    // CLAUDE ~1等 Windows 短名可以作为隐藏或保护条目的另一种名称。
    if (/~\d/.test(part)) throw new PluginFileError("Pages can't use short file names", 403);
  }
  return parts.join("/");
}

/** 页面要更改的路径也是如此。 */
export function writablePath(value: string): string {
  const normalized = readablePath(value);
  const parts = normalized.split("/");
  // OhMyGame 的媒体读取，不更改：游戏自行抄袭。
  if (parts[0]!.startsWith(".")) throw new PluginFileError("Pages can't change hidden files and folders", 403);
  // 许多文件系统忽略了大小写，这里的Canvas是画布目录。
  if (parts[0]!.toLowerCase() === "canvas") throw new PluginFileError("Manage Canvas documents and boards in Design", 403);
  if (normalized.toLowerCase() === PROJECT_FILE_NAME.toLowerCase())
    throw new PluginFileError("Pages can't change the project file", 403);
  if (isAgentInstructions(parts.at(-1)!))
    throw new PluginFileError("Pages can't change an agent's instructions", 403);
  return normalized;
}

const exists = (target: string) =>
  lstat(target).then(
    () => true,
    (cause: NodeJS.ErrnoException) => {
      if (cause.code === "ENOENT" || cause.code === "ENOTDIR") return false;
      throw cause;
    },
  );

/** 让 `relative` 的目录一次一个，因此拒绝使用其中的链接而不是跟随。 */
async function ensureFolder(workspacePath: string, relative: string): Promise<void> {
  let current = "";
  for (const part of relative.split("/").filter(Boolean)) {
    current = current ? `${current}/${part}` : part;
    try {
      await resolveWorkspaceDirectory(workspacePath, current);
    } catch (cause) {
      if (!(cause instanceof WorkspaceError) || cause.code !== "ENOENT") throw cause;
      const { absolutePath } = await parentOf(workspacePath, current);
      await mkdir(absolutePath);
    }
  }
}

/** `relative` 的新条目会在哪里，在已知位于工作区内的目录中。 */
async function parentOf(workspacePath: string, relative: string): Promise<{ absolutePath: string }> {
  const parent = path.posix.dirname(relative);
  const directory = await resolveWorkspaceDirectory(workspacePath, parent === "." ? "" : parent);
  return { absolutePath: path.join(directory, path.posix.basename(relative)) };
}

export async function listPluginFiles(
  workspacePath: string,
  { folder = "", recursive = false }: { folder?: string; recursive?: boolean } = {},
): Promise<{ entries: PluginFileEntry[]; truncated: boolean }> {
  const start = folder ? readablePath(folder) : "";
  const root = await resolveWorkspaceDirectory(workspacePath, start);
  const entries: PluginFileEntry[] = [];
  let truncated = false;
  const visit = async (directory: string, prefix: string) => {
    const found = await readdir(directory, { withFileTypes: true });
    found.sort((a, b) => a.name.localeCompare(b.name));
    for (const item of found) {
      if (item.name.startsWith(".") || item.isSymbolicLink() || !(item.isFile() || item.isDirectory())) continue;
      if (entries.length >= LIST_MAX_ENTRIES) {
        truncated = true;
        return;
      }
      const relative = prefix ? `${prefix}/${item.name}` : item.name;
      const absolute = path.join(directory, item.name);
      const stats = await stat(absolute).catch(() => undefined);
      if (!stats) continue; // 上市时就不见了。
      const mediaType = item.isFile() ? mediaFileInfo(item.name)?.contentType : undefined;
      entries.push({
        path: relative,
        kind: item.isFile() ? "file" : "folder",
        ...(item.isFile() ? { size: stats.size } : {}),
        modified: stats.mtime.toISOString(),
        ...(mediaType ? { mediaType } : {}),
      });
      if (recursive && item.isDirectory() && !GENERATED_DIRECTORIES.has(item.name)) await visit(absolute, relative);
    }
  };
  await visit(root, start);
  return { entries, truncated };
}

/** 发送到页面的文件，其中的blob需要显示为图像或播放类型。 */
export async function openPluginFile(workspacePath: string, requested: string) {
  const relative = readablePath(requested);
  const { absolutePath } = await resolveWorkspaceEntry(workspacePath, relative);
  // 管子会等一个作家，并保持工作区当它等待。
  if (!(await stat(absolutePath)).isFile()) throw new PluginFileError("Path is not a file");
  // 读到的是被检查的内容：打开的文件是现在的路径名称，途中没有链接。
  const handle = await open(absolutePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const opened = await handle.stat();
    if (!opened.isFile()) throw new PluginFileError("Path is not a file");
    // 同一文件的另一个名称可能隐藏，或者项目之外。
    if (opened.nlink > 1) throw new PluginFileError("Pages can't read a file that has other names", 403);
    const now = await stat((await resolveWorkspaceEntry(workspacePath, relative)).absolutePath);
    if (now.ino !== opened.ino || now.dev !== opened.dev) throw new PluginFileError("The file changed while it was opened", 409);
    return {
      size: opened.size,
      contentType: mediaFileInfo(absolutePath)?.contentType ?? "application/octet-stream",
      stream: () => handle.createReadStream(),
    };
  } catch (cause) {
    await handle.close();
    throw cause;
  }
}

const NOT_KEPT = "Undo can't bring this back, as the project's snapshots leave it out (a .gitignore, node_modules or build output), so a page can't change it";

/** 拒绝一个条目Undo无法带回原样：链接，管道或类似，与其他名字的文件，或者无法读取的文件。 */
async function assertKept(absolute: string, shown: string, stats: Stats): Promise<void> {
  if (stats.isSymbolicLink() || !(stats.isFile() || stats.isDirectory())) throw new PluginFileError(`${shown} is a link or not a plain file, so a page can't change it`, 403);
  // 撤消会带回另一个名称的内容作为自己的文件，然后页面可以读取。
  if (stats.isFile() && stats.nlink > 1) throw new PluginFileError(`${shown} has other names, so a page can't change it`, 403);
  // 一张快照不包含它不能读到的东西，或者它不能列出的目录，所以Undo无法带回它。
  try {
    await access(absolute, constants.R_OK | (stats.isDirectory() ? constants.X_OK : 0));
  } catch {
    throw new PluginFileError(`${shown} can't be read, so Undo couldn't bring it back`, 403);
  }
}

/**
 * 拒绝一个快照无法列出的目录下面的路径，并且会将它与其中的所有内容一起删除，因此 Undo永远不会看到变化。尚未到此的目录是由变化所制作的，也可以是。
 */
async function assertListed(workspacePath: string, relative: string): Promise<void> {
  const folders = relative.split("/").slice(0, -1);
  for (let depth = 0; depth <= folders.length; depth++) {
    const shown = folders.slice(0, depth).join("/");
    try {
      await access(path.join(workspacePath, ...folders.slice(0, depth)), constants.R_OK | constants.X_OK);
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === "ENOENT") return;
      throw new PluginFileError(`${shown || "The project folder"} can't be listed, so Undo couldn't bring back what is in it`, 403);
    }
  }
}

/**
 * 拒绝更改 `relative`，或当它是一个目录时，无法收回或触及到一个页面。上面写着：什么都没有，或细节，以及对于目录来说，里面的路径。
 */
async function assertChangeable(workspacePath: string, relative: string, covers: ReturnType<typeof checkpointCoverage>): Promise<{ stats: Stats; inside: string[] } | undefined> {
  await assertListed(workspacePath, relative);
  let absolutePath: string;
  try {
    ({ absolutePath } = await resolveWorkspaceEntry(workspacePath, relative));
  } catch (cause) {
    if (cause instanceof WorkspaceError && cause.code === "ENOENT") {
      if (!(await covers(relative, false))) throw new PluginFileError(NOT_KEPT, 403);
      return undefined;
    }
    throw cause;
  }
  const stats = await lstat(absolutePath);
  await assertKept(absolutePath, relative, stats);
  if (!(await covers(relative, stats.isDirectory()))) throw new PluginFileError(NOT_KEPT, 403);
  if (!stats.isDirectory()) return { stats, inside: [] };
  const inside: string[] = [];
  const visit = async (absolute: string, prefix: string) => {
    for (const item of await readdir(absolute, { withFileTypes: true })) {
      if (inside.length >= LIST_MAX_ENTRIES) throw new PluginFileError("This folder holds too much to change from a page", 413);
      const child = prefix ? `${prefix}/${item.name}` : item.name;
      const shown = `${relative}/${child}`;
      const name = item.name.toLowerCase();
      if (item.name.startsWith(".") && !HARMLESS_HIDDEN.has(name)) throw new PluginFileError(`${relative} holds hidden files, so a page can't change it`, 403);
      if (isAgentInstructions(name)) throw new PluginFileError(`${relative} holds an agent's instructions, so a page can't change it`, 403);
      const entry = path.join(absolute, item.name);
      const details = await lstat(entry);
      // 系统断裂不需要再回来。
      if (name !== ".ds_store") {
        await assertKept(entry, shown, details);
        if (!(await covers(shown, details.isDirectory()))) throw new PluginFileError(`${shown}: ${NOT_KEPT}`, 403);
      } else if (!details.isFile()) throw new PluginFileError(`${shown} is a link or not a plain file, so a page can't change this folder`, 403);
      inside.push(child);
      if (details.isDirectory()) await visit(entry, child);
    }
  };
  await visit(absolutePath, "");
  return { stats, inside };
}

/**
 * 抓图是否保留了 `root` 的路径。快照是 `snapshotRoot` 的，当页面文件是工作区的目录时， `root` 将保存，作为插件构建器草稿的游乐场；它的规则也适用。
 */
function coverage(root: string, snapshotRoot = root): ReturnType<typeof checkpointCoverage> {
  const covers = checkpointCoverage(snapshotRoot);
  const prefix = path.relative(snapshotRoot, root).split(path.sep).join("/");
  return prefix ? (relative, folder) => covers(`${prefix}/${relative}`, folder) : covers;
}

/**
 * 检查一个不写就删除的页面，等待的页面（`plugin-pending-writes.ts`）：拒绝的是什么，更改会是什么。表示是否现在有东西。
 */
export async function checkPluginChange(workspacePath: string, requested: string, kind: "write" | "delete"): Promise<{ path: string; exists: boolean }> {
  const relative = writablePath(requested);
  const existing = await assertChangeable(workspacePath, relative, coverage(workspacePath));
  if (kind === "write" && existing?.stats.isDirectory()) throw new PluginFileError("Path is not a file");
  return { path: relative, exists: !!existing };
}

export async function writePluginFile(workspacePath: string, requested: string, contents: Buffer, snapshotRoot?: string): Promise<string> {
  const relative = writablePath(requested);
  // 链接被拒绝；写作会取代它，目录不能被文件替换。
  const existing = await assertChangeable(workspacePath, relative, coverage(workspacePath, snapshotRoot));
  if (existing?.stats.isDirectory()) throw new PluginFileError("Path is not a file");
  const parent = path.posix.dirname(relative);
  if (parent !== ".") await ensureFolder(workspacePath, parent);
  const { absolutePath } = await parentOf(workspacePath, relative);
  // 脚本可以运行，私人文件也可以运行。
  const mode = existing ? existing.stats.mode & 0o7777 : undefined;
  // 写在旁边并移动到位置，因此文件是旧文件或新文件，两者都从不半。名字很短，这样文件本身的名字接近极限时，仍然有一个文件。
  const temporary = path.join(path.dirname(absolutePath), `.omg-${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, contents, { flag: "wx" });
    if (mode !== undefined) await chmod(temporary, mode);
    await rename(temporary, absolutePath);
  } finally {
    await rm(temporary, { force: true });
  }
  return relative;
}

export async function createPluginFolder(workspacePath: string, requested: string, snapshotRoot?: string): Promise<string> {
  const relative = writablePath(requested);
  // 一个已经存在的目录不会改变，所以只需要保留新的目录。
  if (!(await coverage(workspacePath, snapshotRoot)(relative, true))) throw new PluginFileError(NOT_KEPT, 403);
  await assertListed(workspacePath, relative);
  await ensureFolder(workspacePath, relative);
  return relative;
}

/** 用于没有硬链接的文件系统的代码，由移动检查先进行。 */
const NO_LINKS = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "EXDEV", "ENOSYS", "EMLINK"]);

export async function movePluginFile(workspacePath: string, from: string, to: string, snapshotRoot?: string): Promise<string> {
  const source = writablePath(from);
  const target = writablePath(to);
  if (target === source || target.startsWith(`${source}/`)) throw new PluginFileError("A folder can't move into itself");
  const { absolutePath: origin } = await resolveWorkspaceEntry(workspacePath, source);
  const covers = coverage(workspacePath, snapshotRoot);
  const found = await assertChangeable(workspacePath, source, covers);
  if (!found) throw new WorkspaceError("File not found", "ENOENT");
  const folder = found.stats.isDirectory();
  const { inside } = found;
  // 任何去的地方也必须保存，它中的一切都包括在内。
  if (!(await covers(target, folder))) throw new PluginFileError(`${target}: ${NOT_KEPT}`, 403);
  await assertListed(workspacePath, target);
  for (const child of inside) if (!(await covers(`${target}/${child}`, false))) throw new PluginFileError(`${target}/${child}: ${NOT_KEPT}`, 403);
  const parent = path.posix.dirname(target);
  if (parent !== ".") await ensureFolder(workspacePath, parent);
  const { absolutePath: destination } = await parentOf(workspacePath, target);
  const taken = () => new PluginFileError(`${target} already exists`, 409);
  if (await exists(destination)) throw taken();
  if (!folder) {
    // 文件的新名称，如果取名失败，则旧名去：无所替代。
    let linked = false;
    try {
      await link(origin, destination);
      linked = true;
    } catch (cause) {
      const code = (cause as NodeJS.ErrnoException).code;
      if (code === "EEXIST") throw taken();
      if (!code || !NO_LINKS.has(code)) throw cause;
    }
    if (linked) {
      try {
        await unlink(origin);
      } catch (cause) {
        // 旧名留，故新名去：一动即留一姓。
        await unlink(destination).catch(() => {});
        throw cause;
      }
      return target;
    }
  }
  // 一个目录移动到一个同时被取的名字上，最多只能替换一个空目录，并且只替换系统允许的地方。
  await rename(origin, destination);
  return target;
}

export async function deletePluginFile(workspacePath: string, requested: string, snapshotRoot?: string): Promise<void> {
  const relative = writablePath(requested);
  const { absolutePath } = await resolveWorkspaceEntry(workspacePath, relative);
  await assertChangeable(workspacePath, relative, coverage(workspacePath, snapshotRoot));
  await rm(absolutePath, { recursive: true });
}
