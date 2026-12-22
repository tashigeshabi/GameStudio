import type { CanvasOpsEvent, CanvasSyncScope } from "@/shared/canvas/canvas-workspace.js";
import { streamSnapshots } from "@/renderer/api/api.js";
import { isDesktopClosing } from "@/renderer/features/desktop/desktop-save.js";

type Listener = (scopes: CanvasSyncScope[]) => void;
type OpsListener = (event: CanvasOpsEvent) => void;
const projects = new Map<string, { controller: AbortController; listeners: Set<Listener>; ops: Set<OpsListener> }>();

/** 这个项目的画布活动，由所有随行的事物分享；当最后的一站停止时，它就会关闭。 */
function follow(projectId: string, add: (project: { listeners: Set<Listener>; ops: Set<OpsListener> }) => () => void): () => void {
  let project = projects.get(projectId);
  if (!project) {
    const created = { controller: new AbortController(), listeners: new Set<Listener>(), ops: new Set<OpsListener>() };
    project = created;
    projects.set(projectId, created);
    void streamSnapshots<CanvasSyncScope[] | CanvasOpsEvent>(`/projects/${encodeURIComponent(projectId)}/canvas/events`, created.controller.signal, (event) => {
      if (Array.isArray(event)) for (const notify of created.listeners) notify(event);
      else for (const notify of created.ops) notify(event);
    });
  }
  const remove = add(project), current = project;
  return () => {
    remove();
    if (!current.listeners.size && !current.ops.size) {
      current.controller.abort();
      projects.delete(projectId);
    }
  };
}

/** 听到任何一个人在项目板上应用的操作，因为守护进程应用了这些操作。 */
export function followCanvasOps(projectId: string, listener: OpsListener): () => void {
  return follow(projectId, ({ ops }) => { ops.add(listener); return () => ops.delete(listener); });
}

export function followCanvasChanges(projectId: string, scope: CanvasSyncScope, refresh: () => Promise<void>) {
  let active = true;
  let running = false;
  let dirty = false;
  // 加载工作区也会恢复其草稿，包括在背景窗口中。
  let needsInitialLoad = scope === "workspace";
  const reconcile = async () => {
    dirty = true;
    if (running) return;
    running = true;
    try {
      while (active && dirty && (needsInitialLoad || !document.hidden) && !isDesktopClosing()) {
        needsInitialLoad = false;
        dirty = false;
        await refresh().catch(() => {});
      }
    } finally { running = false; }
  };
  const listener: Listener = (scopes) => { if (scopes.includes(scope)) void reconcile(); };
  const stop = follow(projectId, ({ listeners }) => { listeners.add(listener); return () => listeners.delete(listener); });
  void reconcile();
  const timer = window.setInterval(reconcile, 60_000);
  document.addEventListener("visibilitychange", reconcile);
  return () => {
    active = false;
    window.clearInterval(timer);
    document.removeEventListener("visibilitychange", reconcile);
    stop();
  };
}
