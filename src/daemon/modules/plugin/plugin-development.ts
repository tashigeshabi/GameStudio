import { watch, type FSWatcher } from "node:fs";
import type { PluginServices } from "./plugin-services.js";
import type { PluginSources } from "./plugin-sources.js";

// 开发中的插件：每件插件都从此计算机上的目录中添加，并再次添加，并随文件有变化时， npm 将从其中发布什么。
// 一个运行其本土代码的主机重启，所以新代码运行，其页面重新加载，因为其软件包摘要是其地址的一部分。
// 它的批准对任何添加的插件有效：超过允许的等待。

/** 编辑会一团糟，因为编辑会保存或写作。 */
const SETTLE_MS = 300;
/** 软件包管理器或 Git 会有什么变化， npm 从未发布。 */
const IGNORED = /^(?:node_modules|\.git)(?:[\\/]|$)/;

interface Watched {
  folder: string;
  watcher?: FSWatcher;
  timer?: ReturnType<typeof setTimeout>;
  /** 刷新运行，以及是否在它期间又发生了变化。 */
  running?: Promise<void>;
  again?: boolean;
}

export class PluginDevelopment {
  readonly #watched = new Map<string, Watched>();
  readonly #errors = new Map<string, string>();
  #closed = false;
  #syncing: Promise<void> = Promise.resolve();

  constructor(
    private readonly services: PluginServices,
    private readonly sources: PluginSources,
    private readonly options: { settleMs?: number } = {},
  ) {}

  /** 为什么插件的目录在上次更改时无法添加，直到它能够添加。 */
  error(id: string): string | undefined {
    return this.#errors.get(id);
  }

  /**
   * 监视开发中的每个插件的目录，并停止监视其它的目录，如在添加或未安装后。有了 `refresh`，如应用启动时，每个目录会先添加，用于同时编辑。
   */
  sync({ refresh = false }: { refresh?: boolean } = {}): Promise<void> {
    const run = this.#syncing.then(async () => {
      if (this.#closed) return;
      const folders = await this.sources.developmentFolders();
      for (const [id, watched] of this.#watched)
        if (folders.get(id) !== watched.folder) this.#stop(id);
      for (const [id] of this.#errors) if (!folders.has(id)) this.#errors.delete(id);
      for (const [id, folder] of folders) {
        if (!this.#watched.has(id)) this.#watch(id, folder);
        if (refresh) this.#schedule(id, 0);
      }
    });
    this.#syncing = run.catch(() => undefined);
    return run;
  }

  /** 等待新鲜的运行或等待现在，等待测试和关闭。 */
  async settled(): Promise<void> {
    await this.#syncing;
    for (const watched of this.#watched.values()) {
      while (watched.timer || watched.running) {
        if (watched.running) await watched.running;
        else await new Promise((resolve) => setTimeout(resolve, 10));
      }
    }
  }

  async close(): Promise<void> {
    this.#closed = true;
    for (const id of [...this.#watched.keys()]) this.#stop(id);
    await this.#syncing;
  }

  #watch(id: string, folder: string): void {
    const watched: Watched = { folder };
    this.#watched.set(id, watched);
    try {
      const watcher = watch(folder, { recursive: true, persistent: false }, (_event, name) => {
        if (name !== null && IGNORED.test(String(name))) return;
        this.#schedule(id);
      });
      watcher.on("error", () => {
        watcher.close();
        if (watched.watcher === watcher) watched.watcher = undefined;
        void this.#fail(id, `OhMyGame stopped seeing changes in ${folder}. Add the folder again to keep developing it.`);
      });
      watched.watcher = watcher;
    } catch {
      void this.#fail(id, `There is no folder at ${folder} to develop from. The last copy added stays.`);
    }
  }

  #stop(id: string): void {
    const watched = this.#watched.get(id);
    if (!watched) return;
    clearTimeout(watched.timer);
    watched.timer = undefined;
    watched.watcher?.close();
    this.#watched.delete(id);
  }

  #schedule(id: string, delay = this.options.settleMs ?? SETTLE_MS): void {
    const watched = this.#watched.get(id);
    if (!watched) return;
    if (watched.running) {
      watched.again = true;
      return;
    }
    clearTimeout(watched.timer);
    watched.timer = setTimeout(() => {
      watched.timer = undefined;
      watched.running = this.#refresh(id).finally(() => {
        watched.running = undefined;
        if (watched.again && this.#watched.get(id) === watched) {
          watched.again = false;
          this.#schedule(id);
        }
      });
    }, delay);
  }

  async #refresh(id: string): Promise<void> {
    try {
      const changed = await this.sources.refreshDevelopment(id);
      const hadError = this.#errors.delete(id);
      if (changed) await this.services.native.reload(id);
      // 添加已通知的每个人；清除错误也需要说明。
      else if (hadError) await this.services.changed();
    } catch (cause) {
      await this.#fail(id, cause instanceof Error ? cause.message : String(cause));
    }
  }

  async #fail(id: string, message: string): Promise<void> {
    if (this.#closed || this.#errors.get(id) === message) return;
    this.#errors.set(id, message);
    await this.services.changed().catch(() => undefined);
  }
}
