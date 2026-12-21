import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { AssetCanvasEditorLayout, ProjectState } from "../../../shared/contracts/contracts.js";
import { replaceFile } from "../../storage/replace-file.js";

export type CanvasView = AssetCanvasEditorLayout["viewport"];
type CanvasViews = { version: 1; boards: Record<string, CanvasView> };

/**
 * 每个板最后一次显示于此计算机上，保存在项目应用数据而不是其文件中，因此移动视图不会改变项目中的任何内容。打开时，没有一块的板会安装在它的节点上。
 */
const FILE = "canvas-views.json";

function isView(value: unknown): value is CanvasView {
  const view = value as CanvasView;
  return typeof view === "object" && view !== null && [view.x, view.y, view.zoom].every(Number.isFinite) && view.zoom > 0;
}

/** 存储的视图，或者文件缺失时无； `undefined` 无法读取，所以它从未被替换。 */
async function readViews(storagePath: string): Promise<CanvasViews | undefined> {
  let text: string;
  try { text = await readFile(path.join(storagePath, FILE), "utf8"); }
  catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, boards: {} };
    return undefined;
  }
  try {
    const value = JSON.parse(text) as CanvasViews;
    if (value?.version !== 1 || typeof value.boards !== "object" || value.boards === null) return undefined;
    return { version: 1, boards: Object.fromEntries(Object.entries(value.boards).filter(([, view]) => isView(view))) };
  } catch { return undefined; }
}

/** 这个项目的记录目录，电脑保存着项目以外的东西。 */
export const canvasViewStorage = (project: Pick<ProjectState, "workspacePath" | "storagePath">) => project.storagePath ?? path.dirname(project.workspacePath);

export async function readCanvasView(storagePath: string, boardId: string): Promise<CanvasView | undefined> {
  return (await readViews(storagePath))?.boards[boardId];
}

/** 保存棋盘视图，或与 `undefined` 忘却。呼叫者持有画布锁。 */
export async function saveCanvasView(storagePath: string, boardId: string, view: CanvasView | undefined): Promise<void> {
  const views = await readViews(storagePath);
  // 此版本不能读取的文件是原样留下的；视图只是方便。
  if (!views || JSON.stringify(views.boards[boardId]) === JSON.stringify(view)) return;
  if (view && isView(view)) views.boards[boardId] = { x: view.x, y: view.y, zoom: view.zoom };
  else delete views.boards[boardId];
  await mkdir(storagePath, { recursive: true });
  const file = path.join(storagePath, FILE), temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(views)}\n`);
    await replaceFile(temporary, file);
  } finally { await rm(temporary, { force: true }); }
}
