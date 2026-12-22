import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ProjectState } from "@/shared/contracts/contracts.js";
import { mediaFileInfo } from "@/shared/media/media-files.js";
import { writeAtomically } from "@/daemon/modules/history/checkpoint-objects.js";
import { checkPluginChange, PluginFileError, writablePath, type PluginFileEntry } from "./plugin-files.js";
import { WorkspaceError } from "@/daemon/modules/project/workspace.js";

// 一个小组在项目中工作时会写给自己的目录。
// 转动外的插件被拒绝，因此转动的反转永远不会收回一个面板的编辑，或者反之亦然；这样一面板就无法使用，只要智能体工作。
// 插件的 `projectFiles` 下写作在这里等待：页面立即读回，一旦项目闲置，它们就会降落，作为改变一个人可以撤销的一面。
//
// 它们在项目的其他数据旁边保存，所以退出应用不会丢失它们，在项目下个闲置时它们会降落。最后一个胜负是：智能体编辑在轮次期间被替换到同一个文件，Undo带回它。

/** 如何在项目繁忙时，。 */
export const PENDING_RETRY_MS = 2_000;
/** 项目中可能有多少插件等待。 */
const PENDING_MAX_BYTES = 256 * 1024 * 1024;
const PENDING_MAX_OPERATIONS = 1_000;
const FILE = "pending.json";

type Operation =
  | { op: "write"; path: string; blob: string; size: number; at: string }
  | { op: "delete"; path: string; at: string };

interface Waiting {
  project: ProjectState;
  plugin: string;
  operations: Operation[];
}

export interface PluginPendingWritesOptions {
  /** 等待写作的作品，在落地前再次检视。 */
  projects(): ProjectState[];
  project(id: string): ProjectState | undefined;
  /** 插件是否现在被拒绝。 */
  busy(project: ProjectState): boolean;
  /** 插件是否仍然会写入项目的文件，在它离开土地之前检查。 */
  allowed(project: ProjectState, plugin: string): Promise<boolean>;
  /**
   * 运行 `apply` 以一个可撤销的插件更改。 `apply` 启动前拒绝更改时不运行，如项目忙碌时。
   */
  run(project: ProjectState, plugin: string, title: string, apply: () => Promise<void>): Promise<void>;
  /** 将一个等待者写入或删除到项目文件。 */
  write(project: ProjectState, file: string, contents: Buffer): Promise<void>;
  remove(project: ProjectState, file: string): Promise<void>;
  warn(error: unknown, message: string): void;
}

/** 项目路径为运单的 `projectFiles` 名称，没有 `./` 或后缀 `/`。 */
export function ownedFolders(projectFiles: readonly string[] | undefined): string[] {
  return (projectFiles ?? []).map((entry) => entry.replace(/^\.\//, "").replace(/\/+$/, "")).filter(Boolean);
}

/** 页面路径是 `owned` 还是其中之一。 */
export function isOwned(file: string, owned: readonly string[]): boolean {
  return owned.some((entry) => file === entry || file.startsWith(`${entry}/`));
}

const under = (file: string, folder: string) => file === folder || file.startsWith(`${folder}/`);

/** 一旦项目再次闲置，就被一个舞台扔下，所以改变是照常的方式。 */
export class ProjectIdle extends Error {
  constructor() {
    super("The project is idle");
  }
}

/** 文件系统错误值得再试一次，例如文件另一个程序在 Windows 上打开了。 */
const PASSING = new Set(["EBUSY", "EPERM", "EACCES", "EAGAIN", "EMFILE", "ENFILE"]);
/** 如此失败的写作在放弃之前，要尝试多少次。 */
const PENDING_ATTEMPTS = 5;

/** 为什么一个等待更改失败，指定计算机上没有路径，因为插件历史到达页面。 */
function reason(cause: unknown): string {
  if (cause instanceof PluginFileError || cause instanceof WorkspaceError) return cause.message;
  const { code } = cause as NodeJS.ErrnoException;
  return code ? `the file system refused it (${code})` : "it failed";
}

export class PluginPendingWrites {
  readonly #waiting = new Map<string, Waiting>();
  /** 等待列表无法读取的插件：它像现在一样被保留，它们不能添加。 */
  readonly #unreadable = new Set<string>();
  readonly #locks = new Map<string, Promise<unknown>>();
  /** 等待写入的尝试失败，以其blob或路径进行。 */
  readonly #attempts = new Map<string, number>();
  #timer?: NodeJS.Timeout;
  #started!: () => void;
  /** 一旦知道插件，就解决，所以插件的访问权限可以在它离开土地之前检查。 */
  readonly #ready = new Promise<void>((resolve) => { this.#started = resolve; });

  constructor(private readonly options: PluginPendingWritesOptions) {}

  /** 读取应用上次停止时所剩的等待内容。运行在页面到达项目之前。 */
  async load(): Promise<void> {
    for (const project of this.options.projects()) {
      const root = path.join(storage(project), "plugin-pending");
      for (const publisher of await readdir(root).catch(() => [])) {
        for (const name of await readdir(path.join(root, publisher)).catch(() => [])) {
          const plugin = `${publisher}/${name}`;
          try {
            const operations = await this.#load(project, plugin);
            if (operations.length) this.#waiting.set(key(project.id, plugin), { project, plugin, operations });
          } catch (error) {
            this.#unreadable.add(key(project.id, plugin));
            this.options.warn(error, `Could not read ${plugin}'s waiting writes`);
          }
        }
      }
    }
  }

  /** 等待插件已知的地盘，并在项目繁忙时继续尝试。 */
  start(): void {
    this.#started();
    this.#timer = setInterval(() => void this.#flushAll(), PENDING_RETRY_MS);
    this.#timer.unref();
    void this.#flushAll();
  }

  stop() {
    clearInterval(this.#timer);
  }

  has(project: ProjectState, plugin: string): boolean {
    return !!this.#waiting.get(key(project.id, plugin))?.operations.length;
  }

  /** 保留页面的写法，直到项目闲置； `ProjectIdle` 已经闲置时。 */
  stageWrite(project: ProjectState, plugin: string, requested: string, contents: Buffer): Promise<string> {
    return this.#staging(project, plugin, async (waiting) => {
      // 现在拒绝，而不是当它降落时，在那里只有历史会说。
      const { path: file } = await checkPluginChange(project.workspacePath, requested, "write");
      const kept = waiting.operations.filter((operation) => operation.op !== "write" || operation.path !== file);
      const bytes = kept.reduce((sum, operation) => sum + (operation.op === "write" ? operation.size : 0), 0);
      if (bytes + contents.length > PENDING_MAX_BYTES || kept.length >= PENDING_MAX_OPERATIONS)
        throw new PluginFileError("Too much is waiting for the agent to finish. Try again once it has.", 409);
      const blob = `${randomUUID()}.bin`;
      const folder = this.#folder(project, plugin);
      await mkdir(folder, { recursive: true });
      await writeFile(path.join(folder, blob), contents, { flag: "wx" });
      await this.#save(project, plugin, waiting, [...kept, { op: "write", path: file, blob, size: contents.length, at: new Date().toISOString() }]);
      return file;
    });
  }

  /** 保留一个页面的删除，直到项目闲置； `ProjectIdle` 已经闲置时。 */
  stageDelete(project: ProjectState, plugin: string, requested: string): Promise<void> {
    return this.#staging(project, plugin, async (waiting) => {
      const { path: file, exists: onDisk } = await checkPluginChange(project.workspacePath, requested, "delete");
      const shown = this.#read(waiting, file) !== undefined || waiting.operations.some((operation) => operation.op === "write" && under(operation.path, file));
      if (this.#deleted(waiting, file) || (!onDisk && !shown)) throw new WorkspaceError("File not found", "ENOENT");
      // 里面等待的东西随它而去，除非磁盘拥有它，否则不需要它自己的删除。
      const kept = waiting.operations.filter((operation) => !under(operation.path, file));
      await this.#save(project, plugin, waiting, onDisk ? [...kept, { op: "delete", path: file, at: new Date().toISOString() }] : kept);
    });
  }

  /**
   * 制作一个插件现在所留下的等待，没有改变它自己的，在它的某一面板的工具更改给谁调用它的文件之前：面板在呼叫时所做的是呼叫者，以及它之前所做的是第一。
   */
  land(project: ProjectState, plugin: string): Promise<void> {
    if (!this.has(project, plugin)) return Promise.resolve();
    return this.#locked(project, plugin, async () => {
      const waiting = this.#waiting.get(key(project.id, plugin));
      if (!waiting?.operations.length) return;
      const operations = waiting.operations;
      const { failed, again } = await this.#apply(project, plugin, operations);
      if (failed.length) this.options.warn(undefined, `Some of ${plugin}'s waiting writes failed: ${failed.join("; ")}`);
      await this.#save(project, plugin, waiting, [...again, ...waiting.operations.slice(operations.length)]);
    });
  }

  /** 最后一个页面中的文件， `deleted`，或者在无物等待时的 undefined。 */
  async read(project: ProjectState, plugin: string, requested: string): Promise<{ size: number; contentType: string; stream(): NodeJS.ReadableStream } | "deleted" | undefined> {
    const waiting = this.#waiting.get(key(project.id, plugin));
    if (!waiting) return undefined;
    const file = requested.replaceAll("\\", "/");
    const found = this.#read(waiting, file);
    if (found === undefined) return this.#deleted(waiting, file) ? "deleted" : undefined;
    let handle;
    try {
      handle = await open(path.join(this.#folder(project, plugin), found.blob), "r");
    } catch (cause) {
      // 飞机同时降落，项目现在就到了。
      if ((cause as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw cause;
    }
    const opened = handle;
    const size = await opened.stat().then((stats) => stats.size, async (cause) => { await opened.close(); throw cause; });
    return {
      size,
      contentType: mediaFileInfo(file)?.contentType ?? "application/octet-stream",
      stream: () => opened.createReadStream(),
    };
  }

  /** 列出项目文件，并列出应用的等待内容。 */
  list(
    project: ProjectState,
    plugin: string,
    listed: { entries: PluginFileEntry[]; truncated: boolean },
    { folder = "", recursive = false }: { folder?: string; recursive?: boolean },
  ): { entries: PluginFileEntry[]; truncated: boolean } {
    const waiting = this.#waiting.get(key(project.id, plugin));
    if (!waiting) return listed;
    const start = folder.replaceAll("\\", "/").replace(/\/+$/, "");
    const shows = (file: string) => {
      if (start && !file.startsWith(`${start}/`)) return false;
      return recursive || !file.slice(start ? start.length + 1 : 0).includes("/");
    };
    const entries = new Map(listed.entries.map((entry) => [entry.path, entry]));
    for (const operation of waiting.operations) {
      if (operation.op === "delete") {
        for (const file of entries.keys()) if (under(file, operation.path)) entries.delete(file);
        continue;
      }
      const parts = operation.path.split("/");
      for (let depth = 1; depth < parts.length; depth++) {
        const folderPath = parts.slice(0, depth).join("/");
        if (shows(folderPath) && !entries.has(folderPath)) entries.set(folderPath, { path: folderPath, kind: "folder", modified: operation.at });
      }
      if (!shows(operation.path)) continue;
      const mediaType = mediaFileInfo(operation.path)?.contentType;
      entries.set(operation.path, { path: operation.path, kind: "file", size: operation.size, modified: operation.at, ...(mediaType ? { mediaType } : {}) });
    }
    return { entries: [...entries.values()], truncated: listed.truncated };
  }

  /** 土地是每个闲置项目中等待的。 */
  async #flushAll(): Promise<void> {
    await Promise.all([...this.#waiting.values()].map(({ project, plugin }) =>
      this.flush(project, plugin).catch((error) => this.options.warn(error, `Could not land ${plugin}'s waiting writes`))));
  }

  /**
   * 当项目闲置时，将一个插件留下的可撤销的更改。哪些不能在下一个尝试中留下。
   */
  async flush(project: ProjectState, plugin: string): Promise<void> {
    if (!this.has(project, plugin)) return;
    await this.#ready;
    return this.#locked(project, plugin, async () => {
      const waiting = this.#waiting.get(key(project.id, plugin));
      if (!waiting?.operations.length) return;
      const current = this.options.project(project.id);
      // 项目已经不复了，数据也随之消失。
      if (!current) {
        this.#waiting.delete(key(project.id, plugin));
        return;
      }
      if (this.options.busy(current)) return;
      const operations = waiting.operations;
      if (!(await this.options.allowed(current, plugin))) {
        this.options.warn(undefined, `${plugin} can't write to the project any more, so its waiting writes were dropped`);
        await this.#save(current, plugin, waiting, []);
        return;
      }
      let applied: { failed: string[]; again: Operation[] } | undefined;
      try {
        await this.options.run(current, plugin, title(operations), async () => {
          applied = await this.#apply(current, plugin, operations);
          if (applied.failed.length) throw new Error(`Some of what the panel saved during the agent's turn couldn't be written. ${applied.failed.join("; ")}`);
        });
      } catch (error) {
        // 拒绝开始前，例如当智能体再次开始时：在以后进行。
        if (!applied) return;
        // 运行的被记录为失败的更改，并保留在文件留下的状态。
        this.options.warn(error, `Some of ${plugin}'s waiting writes failed`);
      }
      await this.#save(current, plugin, waiting, [...applied!.again, ...waiting.operations.slice(operations.length)]);
    });
  }

  /** 进行等待的改变顺序：什么是失败的，什么是再次尝试。 */
  async #apply(project: ProjectState, plugin: string, operations: Operation[]): Promise<{ failed: string[]; again: Operation[] }> {
    const failed: string[] = [];
    const again: Operation[] = [];
    for (const operation of operations) {
      const id = operation.op === "write" ? operation.blob : `${operation.at}\0${operation.path}`;
      try {
        if (operation.op === "write") await this.options.write(project, operation.path, await readFile(path.join(this.#folder(project, plugin), operation.blob)));
        else await this.options.remove(project, operation.path);
        this.#attempts.delete(id);
      } catch (cause) {
        // 别人同时把它拆了。
        if (operation.op === "delete" && cause instanceof WorkspaceError && cause.code === "ENOENT") continue;
        const attempts = (this.#attempts.get(id) ?? 0) + 1;
        const code = (cause as NodeJS.ErrnoException).code;
        if (code && PASSING.has(code) && attempts < PENDING_ATTEMPTS) {
          this.#attempts.set(id, attempts);
          again.push(operation);
          continue;
        }
        this.#attempts.delete(id);
        failed.push(`${operation.path}: ${reason(cause)}`);
      }
    }
    return { failed, again };
  }

  /** 在插件锁下运行一个舞台，一旦确定项目仍然繁忙，可以添加其列表。 */
  #staging<T>(project: ProjectState, plugin: string, stage: (waiting: Waiting) => Promise<T>): Promise<T> {
    return this.#locked(project, plugin, async () => {
      if (this.#unreadable.has(key(project.id, plugin)))
        throw new PluginFileError("What this plugin saved during an earlier agent turn can't be read, so it can't save more until the agent is done.", 409);
      // 智能体完成：在此后作出改变之后，现在土地将变成什么。
      if (!this.options.busy(project)) throw new ProjectIdle();
      return stage(this.#entry(project, plugin));
    });
  }

  #entry(project: ProjectState, plugin: string): Waiting {
    const id = key(project.id, plugin);
    let waiting = this.#waiting.get(id);
    if (!waiting) this.#waiting.set(id, (waiting = { project, plugin, operations: [] }));
    waiting.project = project;
    return waiting;
  }

  /** `file` 的最新等待写法，除非它被删除或有一个目录被持有。 */
  #read(waiting: Waiting, file: string) {
    for (let index = waiting.operations.length - 1; index >= 0; index--) {
      const operation = waiting.operations[index]!;
      if (operation.op === "write" && operation.path === file) return operation;
      if (operation.op === "delete" && under(file, operation.path)) return undefined;
    }
    return undefined;
  }

  #deleted(waiting: Waiting, file: string): boolean {
    for (let index = waiting.operations.length - 1; index >= 0; index--) {
      const operation = waiting.operations[index]!;
      if (operation.op === "write" && operation.path === file) return false;
      if (operation.op === "delete" && under(file, operation.path)) return true;
    }
    return false;
  }

  #folder(project: ProjectState, plugin: string) {
    return path.join(storage(project), "plugin-pending", ...plugin.split("/"));
  }

  async #load(project: ProjectState, plugin: string): Promise<Operation[]> {
    let text: string;
    try {
      text = await readFile(path.join(this.#folder(project, plugin), FILE), "utf8");
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw cause;
    }
    const value = JSON.parse(text) as { version?: unknown; operations?: unknown };
    if (value.version !== 1 || !Array.isArray(value.operations)) throw new Error(`${FILE} isn't one this version of OhMyGame can read`);
    const operations = value.operations as Operation[];
    for (const operation of operations) {
      writablePath(operation.path);
      if (operation.op === "write") {
        if (!/^[0-9a-f-]+\.bin$/.test(operation.blob)) throw new Error(`${FILE} names a file it can't hold`);
        await lstat(path.join(this.#folder(project, plugin), operation.blob));
      } else if (operation.op !== "delete") throw new Error(`${FILE} holds an operation this version of OhMyGame can't run`);
    }
    return operations;
  }

  /** 保留 `operations`，并删除不再等待的；呼叫者持有插件的锁。 */
  async #save(project: ProjectState, plugin: string, waiting: Waiting, operations: Operation[]) {
    const folder = this.#folder(project, plugin);
    if (!operations.length) {
      await rm(folder, { recursive: true, force: true });
      waiting.operations = [];
      this.#waiting.delete(key(project.id, plugin));
      return;
    }
    await mkdir(folder, { recursive: true });
    await writeAtomically(folder, path.join(folder, FILE), `${JSON.stringify({ version: 1, operations }, null, 2)}\n`);
    const blobs = new Set(operations.flatMap((operation) => operation.op === "write" ? [operation.blob] : []));
    for (const operation of waiting.operations)
      if (operation.op === "write" && !blobs.has(operation.blob)) await rm(path.join(folder, operation.blob), { force: true });
    waiting.operations = operations;
  }

  #locked<T>(project: ProjectState, plugin: string, work: () => Promise<T>): Promise<T> {
    const id = key(project.id, plugin);
    const result = (this.#locks.get(id) ?? Promise.resolve()).catch(() => {}).then(work);
    const tail = result.catch(() => {});
    this.#locks.set(id, tail);
    void tail.then(() => {
      if (this.#locks.get(id) === tail) this.#locks.delete(id);
    });
    return result;
  }
}

const key = (projectId: string, plugin: string) => `${projectId}\0${plugin}`;
const storage = (project: ProjectState) => project.storagePath ?? path.join(project.workspacePath, ".data");

function title(operations: Operation[]): string {
  if (operations.length === 1) return `${operations[0]!.op === "write" ? "Write" : "Delete"} ${operations[0]!.path}`;
  return `Save ${operations.length} changes made during the agent's turn`;
}
