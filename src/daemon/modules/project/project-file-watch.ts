import { watch, type FSWatcher } from "node:fs";
import { HOOK_FILES_MAX } from "../../../shared/plugins/plugin-hooks.js";

// 监视想要知道文件何时更改的插件的项目目录：本地的 `files.changed` 钩，或者读取项目文件的页面。在 `DEBOUNCE_MS` 内部的更改会一起发送。

const DEBOUNCE_MS = 500;
/** 无插件更改的目录会听到：工具的自身状态，以及依赖性。 */
const IGNORED = new Set([".git", "node_modules", ".ohmygame"]);

export type FileChangeListener = (folder: string, change: { paths: string[]; truncated?: boolean }) => void;

/** 插件所见的路径被更改，或者一个他们不听到的 undefined。 */
export function watchedPath(name: string): string | undefined {
  const path = name.replaceAll("\\", "/").replace(/^\.\/+/, "");
  if (!path || path.split("/").some((segment) => IGNORED.has(segment))) return undefined;
  return path;
}

interface Watch {
  watcher: FSWatcher;
  pending: Set<string>;
  /** 有些变化没有名字，或者不止一个事件携带。 */
  overflow: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

export class ProjectFileWatches {
  readonly #watches = new Map<string, Watch>();
  readonly #listener: FileChangeListener;
  readonly #debounceMs: number;

  constructor(listener: FileChangeListener, options: { debounceMs?: number } = {}) {
    this.#listener = listener;
    this.#debounceMs = options.debounceMs ?? DEBOUNCE_MS;
  }

  watching(folder: string): boolean {
    return this.#watches.has(folder);
  }

  /** 开始或停止观看 `folder`。 */
  set(folder: string, on: boolean): void {
    if (!on) {
      this.close(folder);
      return;
    }
    if (this.#watches.has(folder)) return;
    let watcher: FSWatcher;
    try {
      watcher = watch(folder, { recursive: true, persistent: false }, (_event, name) => this.#changed(folder, watcher, name));
    } catch {
      // 无法被观看的目录仍然有效；插件只是不听到它的文件。
      return;
    }
    watcher.on("error", () => {
      if (this.#watches.get(folder)?.watcher === watcher) this.close(folder);
    });
    this.#watches.set(folder, { watcher, pending: new Set(), overflow: false });
  }

  close(folder: string): void {
    const watched = this.#watches.get(folder);
    if (!watched) return;
    clearTimeout(watched.timer);
    watched.watcher.close();
    this.#watches.delete(folder);
  }

  dispose(): void {
    for (const folder of [...this.#watches.keys()]) this.close(folder);
  }

  #changed(folder: string, watcher: FSWatcher, name: string | Buffer | null) {
    const watched = this.#watches.get(folder);
    if (watched?.watcher !== watcher) return;
    if (name === null) watched.overflow = true;
    else {
      const path = watchedPath(String(name));
      if (!path) return;
      if (watched.pending.size < HOOK_FILES_MAX) watched.pending.add(path);
      else if (!watched.pending.has(path)) watched.overflow = true;
    }
    watched.timer ??= setTimeout(() => {
      watched.timer = undefined;
      const paths = [...watched.pending].sort();
      const truncated = watched.overflow;
      watched.pending.clear();
      watched.overflow = false;
      if (this.#watches.get(folder) !== watched) return;
      try {
        this.#listener(folder, { paths, ...(truncated ? { truncated } : {}) });
      } catch {
        // 失守的听者，不能阻止表。
      }
    }, this.#debounceMs);
    watched.timer.unref?.();
  }
}
