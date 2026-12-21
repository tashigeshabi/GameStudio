import { lstatSync, watch, type FSWatcher } from "node:fs";
import path from "node:path";
import type { CanvasSyncScope } from "../../../shared/canvas/canvas-workspace.js";
import { isProjectMediaPath, PROJECT_DATA_DIRECTORY } from "../../../shared/project/project-layout.js";

type Listener = (changed: CanvasSyncScope[]) => void;
const all: CanvasSyncScope[] = ["workspace", "board", "jobs"];

/** 窗口之间共享本地手表。事件无效快照，因此批次只需要每个范围一次。 */
export function createCanvasWatches() {
  const projects = new Map<string, { listeners: Set<Listener>; close: () => void }>();
  return (workspace: string, listener: Listener) => {
    let project = projects.get(workspace);
    if (!project) {
      const listeners = new Set<Listener>();
      const close = watchWorkspace(workspace, (changed) => {
        for (const notify of listeners) notify(changed);
      });
      project = { listeners, close };
      projects.set(workspace, project);
    }
    project.listeners.add(listener);
    // 签名后抓图还覆盖了在没有连接窗口的情况下所做的修改。
    listener(all);
    return () => {
      if (!project.listeners.delete(listener) || project.listeners.size) return;
      project.close();
      projects.delete(workspace);
    };
  };
}

function watchWorkspace(workspace: string, notify: Listener) {
  const watches = new Map<string, FSWatcher>();
  const pending = new Set<CanvasSyncScope>();
  let timer: NodeJS.Timeout | undefined;
  function changed(...scopes: CanvasSyncScope[]) {
    for (const scope of scopes) pending.add(scope);
    timer ??= setTimeout(() => {
      timer = undefined;
      const scopes = [...pending];
      pending.clear();
      notify(scopes);
    }, 75);
  }

  function attach(folder: "" | "canvas" | "assets" | typeof PROJECT_DATA_DIRECTORY) {
    watches.get(folder)?.close();
    watches.delete(folder);
    try {
      const directory = path.join(workspace, folder);
      if (!lstatSync(directory).isDirectory()) return;
      const watcher = watch(directory, { recursive: !!folder, persistent: false }, (event, filename) => {
        if (!filename) {
          if (!folder) { attach("canvas"); attach("assets"); attach(PROJECT_DATA_DIRECTORY); }
          changed(...all);
          return;
        }
        const name = filename.replaceAll("\\", "/");
        if (!folder) {
          if (name === "canvas" || name === "assets") {
            if (event === "rename") attach(name);
            if (name === "canvas") changed(...all);
            else changed("workspace");
          } else if (name === PROJECT_DATA_DIRECTORY && event === "rename") {
            // 目录出现时所持有的东西，如素材记录和历史，从未听说过。
            attach(PROJECT_DATA_DIRECTORY);
            changed("workspace", "jobs");
          }
        } else if (folder === "assets") changed("workspace");
        // OhMyGame 的目录中，只有它的媒体，他们的记录和一代历史是该布料所要听到的。
        else if (folder === PROJECT_DATA_DIRECTORY) {
          if (name === "jobs" || name.startsWith("jobs/")) changed("jobs");
          else if (name === "assets.json" || isProjectMediaPath(`${PROJECT_DATA_DIRECTORY}/${name}/`)) changed("workspace");
        }
        else if (/^(boards|editor)(\/[^/]+\.json)?$/.test(name)) changed("board");
        else if (/^(documents|tables)(\/[^/]+\.(md|json))?$/.test(name) || name === "index.json") changed("workspace");
      });
      watches.set(folder, watcher);
      watcher.on("error", () => {
        watcher.close();
        changed(...all);
      });
    } catch { /* 缺少目录可以稍后出现。客户端也会定期调节。 */ }
  }
  attach("");
  attach("canvas");
  attach("assets");
  attach(PROJECT_DATA_DIRECTORY);
  return () => {
    clearTimeout(timer);
    for (const watcher of watches.values()) watcher.close();
  };
}
