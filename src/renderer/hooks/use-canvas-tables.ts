import { useEffect, useRef, useReducer } from "react";
import type { CanvasWorkspaceDetail } from "@/shared/canvas/canvas-workspace.js";
import { CanvasTableStorage } from "@/renderer/features/canvas/canvas-table-storage.js";
import { Equal } from "typebox/value";
import { useDesktopClosing } from "@/renderer/features/desktop/desktop-close-guard.js";
import { isDesktopClosing } from "@/renderer/features/desktop/desktop-save.js";

export function useCanvasTables(
  projectId: string,
  workspace?: CanvasWorkspaceDetail,
) {
  const closing = useDesktopClosing();
  const session = useRef<CanvasTableStorage | undefined>(undefined);
  if (session.current?.projectId !== projectId)
    session.current = new CanvasTableStorage(projectId);
  const storage = session.current;
  const [version, render] = useReducer((value) => value + 1, 0);
  useEffect(() => storage.subscribe(render), [storage]);
  const loaded = Boolean(workspace),
    tables = workspace?.tables,
    issues = workspace?.tableIssues;
  useEffect(() => {
    if (loaded && !closing) void storage.sync({ tables, tableIssues: issues });
  }, [storage, loaded, tables, issues, closing]);
  // 一次没有新发现的民意调查保持了同样的工作区，所以一个重新读取失败的表格，会在这里按民意调查的速度重新测试，直到读取成功。
  useEffect(() => {
    if (!storage.readFailed || !loaded || closing) return;
    const timer = window.setTimeout(() => {
      if (!isDesktopClosing()) void storage.sync({ tables, tableIssues: issues });
    }, 3000);
    return () => window.clearTimeout(timer);
  }, [storage, version, loaded, tables, issues, closing]);
  const dirty = [...storage.sessions.values()].some(
    (session) =>
      !session.conflict &&
      !session.issue &&
      !Equal(session.local, session.base.table),
  );
  useEffect(() => {
    if (!dirty || storage.saving || storage.error || closing) return;
    const timer = window.setTimeout(() => {
      if (!isDesktopClosing()) void storage.flush().catch(() => {});
    }, 600);
    return () => window.clearTimeout(timer);
  }, [storage, version, dirty, closing]);
  return storage;
}
