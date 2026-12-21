import { cp, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import type { ProjectState, ProjectType } from "../../../shared/contracts/contracts.js";
import { EXAMPLE_DOWNLOAD_UNAVAILABLE, isPreparedExampleCatalog, type ExampleArchiveKind, type ExampleSummary, type PreparedExample, type PreparedExampleCatalog } from "../../../shared/types/examples.js";
import { PROJECT_FILE_NAME } from "../../../shared/project/project-file.js";
import { LoopbackFileServer } from "../../services/loopback-file-server.js";
import { ProjectWorkspaceError, type ProjectManager } from "./project.service.js";
import { ExampleDownloads, hasExampleEntrypoint } from "./example-downloads.js";
import { fitCopiedCanvasViews } from "../canvas/canvas-workspace.js";

export class ExampleError extends Error {
  constructor(message: string, readonly statusCode: 400 | 404 | 502, readonly code?: string, options?: ErrorOptions) {
    super(message, options);
  }
}

// 在目录中文件桌面 OS 的叶子；仅保留这些数的目录为空。
const IGNORABLE_WORKSPACE_FILES = new Set([".DS_Store", "Thumbs.db", "desktop.ini"]);

/**
 * 编目和覆盖的飞船与应用。只有 Play 和 Remix 需要项目文件。
 */
export class ExampleStore {
  readonly #downloads: ExampleDownloads;
  readonly #playServer = new LoopbackFileServer();
  readonly #playUrls = new Map<string, Promise<string>>();
  #catalog?: PreparedExampleCatalog;
  #cacheCleanup?: Promise<void>;

  constructor(
    private readonly directory: string | undefined,
    dataDirectory: string,
    private readonly preparedDirectory?: string,
  ) {
    this.#downloads = new ExampleDownloads(path.join(dataDirectory, "examples-cache-v1"));
  }

  async load(warn: (message: string) => void): Promise<void> {
    this.#catalog = undefined;
    if (!this.directory) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(path.join(this.directory, "catalog.json"), "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      return warn(`Examples catalog could not be read: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!isPreparedExampleCatalog(parsed)) return warn("Examples catalog is invalid");
    this.#catalog = parsed;
    if (parsed.version === 2) {
      this.#cacheCleanup = this.#downloads.removeOtherRevisions(parsed.source.commit)
        .catch((error: unknown) => warn(`Could not clean older example downloads: ${String(error)}`));
    }
  }

  list(): ExampleSummary[] {
    return this.#catalog?.examples.map(({ id, type, name, description }) => ({ id, type, name, description })) ?? [];
  }

  async cover(id: string): Promise<Buffer | undefined> {
    const example = this.#example(id);
    if (!example) return undefined;
    return readFile(path.join(this.directory!, example.cover));
  }

  /** 返回一个循环回放的 URL，播放此示例，每次运行时会构建该实例。 */
  async playUrl(id: string): Promise<string> {
    const example = this.#example(id);
    if (!example) throw new ExampleError(`Example not found: ${id}`, 404);
    let url = this.#playUrls.get(id);
    if (!url) {
      url = this.#payloadDirectory(example, example.play ? "play" : "files").then((directory) => this.#playServer.mount(directory)).then((mount) => mount.url);
      this.#playUrls.set(id, url);
      url.catch(() => this.#playUrls.delete(id));
    }
    return url;
  }

  stopDownloads(): void {
    this.#downloads.stop();
  }

  async close(): Promise<void> {
    await Promise.all([this.#downloads.close(), this.#cacheCleanup]);
    await Promise.allSettled(this.#playUrls.values());
    this.#playUrls.clear();
    await this.#playServer.close();
  }

  async #payloadDirectory(example: PreparedExample, kind: ExampleArchiveKind): Promise<string> {
    const relative = kind === "play" ? example.play! : example.directory;
    // 1版本目录名称项目已经在磁盘上准备。
    if (this.#catalog!.version === 1) return path.join(this.directory!, relative);
    const commit = this.#catalog!.source.commit;
    const entrypoint = kind === "files" && example.play ? "package.json" : "index.html";
    try {
      const prepared = await this.#localPrepared(example.id, commit, kind, entrypoint);
      return prepared ?? await this.#downloads.get(commit, example.id, kind, entrypoint);
    } catch (cause) {
      throw new ExampleError("Could not download this example. Try again.", 502, EXAMPLE_DOWNLOAD_UNAVAILABLE, { cause });
    }
  }

  async #localPrepared(id: string, commit: string, kind: ExampleArchiveKind, entrypoint: string): Promise<string | undefined> {
    // 重新使用已有的开发下载或本地清晰的未发表的针头。删除与版本 1 的读取器的折叠值。
    if (!this.preparedDirectory) return undefined;
    const catalog: unknown = await readFile(path.join(this.preparedDirectory, "catalog.json"), "utf8")
      .then((text): unknown => JSON.parse(text)).catch(() => undefined);
    if (!isPreparedExampleCatalog(catalog) || catalog.version !== 1
      || catalog.source.commit !== commit || catalog.source.repository !== this.#catalog!.source.repository) return undefined;
    const example = catalog.examples.find((item) => item.id === id);
    const relative = kind === "play" ? example?.play : example?.directory;
    if (!relative) return undefined;
    const directory = path.join(this.preparedDirectory, relative);
    if (await hasExampleEntrypoint(directory, entrypoint)) return directory;
  }

  /** 创建一个项目，其工作区以实例为起始。 */
  async createProject(
    projects: ProjectManager,
    id: string,
    options: { type?: ProjectType; name?: string; workspacePath?: string } = {},
  ): Promise<ProjectState> {
    const example = this.#example(id);
    if (!example) throw new ExampleError(`Example not found: ${id}`, 404);
    if (options.type && options.type !== example.type) {
      throw new ExampleError("The example does not match the project type", 400);
    }
    // 绝不将示例文件混合到已经持有工作的目录中：无法不接触用户文件就清除失败的副本。
    const requireEmptyWorkspace = async () => {
      if (options.workspacePath && !(await isEmptyDirectory(options.workspacePath))) {
        throw new ProjectWorkspaceError("Choose an empty folder to start from an example");
      }
    };
    await requireEmptyWorkspace();
    const source = await this.#payloadDirectory(example, "files");
    await requireEmptyWorkspace();
    const project = await projects.create(options.name?.trim() || example.name, example.type, options.workspacePath);
    try {
      // 逐项复制条目：工作区目录本身已经存在， fs.cp 在覆盖被禁用时将它视为冲突。
      for (const entry of await readdir(source)) {
        // 项目已经命名了它的类型；一个实例的自有文件是按实例的要求来描述的。
        const named = entry === PROJECT_FILE_NAME;
        await cp(path.join(source, entry), path.join(project.workspacePath, entry), {
          recursive: true,
          force: named,
          errorOnExist: !named,
        });
      }
      // compat：自β.5.13起，从β.7和2027-01-05中删除，并加 fitCopiedCanvasViews。例子仍然是版本1的板。
      await fitCopiedCanvasViews(project.workspacePath);
      await projects.setCover(project.id, await readFile(path.join(this.directory!, example.cover)), "auto");
      await projects.storeSettings(project.id);
      return await projects.refreshPreviewReadiness(project.id);
    } catch (error) {
      await projects.delete(project.id);
      throw error;
    }
  }

  #example(id: string): PreparedExample | undefined {
    return this.#catalog?.examples.find((example) => example.id === id);
  }
}

async function isEmptyDirectory(directory: string): Promise<boolean> {
  try {
    return (await readdir(directory)).every((entry) => IGNORABLE_WORKSPACE_FILES.has(entry));
  } catch {
    // 让项目创建报告一个缺失或无法读取的目录。
    return true;
  }
}
