import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { Check, Errors } from "typebox/value";
import { replaceFile } from "@/daemon/storage/replace-file.js";

// 设计用画布/( src/daemon/modules/canvas/canvas-workspace.ts ) 写着什么：它的索引，列表和指示，以及每个画板，文档，表格和图案的一个文件。
// 其它可能包括游戏的.compat：自β.5.13起，从β.7和2027-01-05中删除 `editor`：版本1板保持了它们的布局.compat：自β.5.13起，从β.7和2027-01-05中删除。 assets.json 和 jobs.json：自其媒体记录和历史进入。 ohmygame/. 以来，没有打开画布。
const DESIGN_CANVAS_FILES = new Set(["index.json", "assets.json", "jobs.json", "AGENTS.md", "README.md"]);
const DESIGN_CANVAS_ENTRIES: Record<string, RegExp> = {
  boards: /^[^/]+\.json$/,
  editor: /^[^/]+\.json$/,
  tables: /^[^/]+\.json$/,
  documents: /^[^/]+\.md$/,
  schemas: /^[^/]+\.schema\.json$/,
};

/** 工作区路径，每个名称是否是根 `canvas/` 目录中保存的文件之一。 */
export function isDesignCanvasFile(parts: readonly string[]): boolean {
  if (parts[0] !== "canvas") return false;
  if (parts.length === 2) return DESIGN_CANVAS_FILES.has(parts[1]!);
  return parts.length === 3 && Object.hasOwn(DESIGN_CANVAS_ENTRIES, parts[1]!) && DESIGN_CANVAS_ENTRIES[parts[1]!]!.test(parts[2]!);
}

export class CanvasError extends Error { constructor(message: string, readonly statusCode = 400) { super(message); } }

export async function canvasPath(workspace: string, name: string, create = false): Promise<string> {
  const segments = name.split("/");
  if (segments.some((part) => !/^[a-zA-Z0-9_.-]+$/.test(part) || part === "." || part === "..")) throw new CanvasError("Invalid canvas path");
  let directory = workspace;
  for (const part of ["canvas", ...segments.slice(0, -1)]) {
    directory = path.join(directory, part);
    if (create) await mkdir(directory).catch((cause) => { if (cause.code !== "EEXIST") throw cause; });
    if ((await lstat(directory)).isSymbolicLink()) throw new CanvasError("Canvas directories must not be symbolic links");
  }
  const file = path.join(directory, segments.at(-1)!);
  try { if ((await lstat(file)).isSymbolicLink()) throw new CanvasError("Canvas files must not be symbolic links"); }
  catch (cause) { if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause; }
  return file;
}

export async function readCanvasFile(workspace: string, name: string, limit = 4 * 1024 * 1024): Promise<string | undefined> {
  try {
    const text = await readFile(await canvasPath(workspace, name), "utf8");
    if (Buffer.byteLength(text) > limit) throw new CanvasError(`canvas/${name}: file is too large`);
    return text;
  } catch (cause) { if ((cause as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw cause; }
}

/** `migrate` 在计划检查前，会带出一个较老的形状更新。 */
export function parseCanvasJson<T>(text: string, name: string, schema: object, validator?: { Check(value: unknown): boolean }, migrate?: (value: unknown) => unknown): T {
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new CanvasError(`canvas/${name}: invalid JSON`); }
  if (migrate) value = migrate(value);
  if (!(validator ? validator.Check(value) : Check(schema, value))) {
    const issues = [...Errors(schema, value)].slice(0, 8).map((issue) => `${issue.instancePath || "/"}: ${issue.message}`);
    throw new CanvasError(`canvas/${name}: ${issues.join("; ")}`);
  }
  return value as T;
}

export async function writeCanvasFile(workspace: string, name: string, text: string): Promise<void> {
  const destination = await canvasPath(workspace, name, true), temporary = `${destination}.${randomUUID()}.tmp`;
  try { await writeFile(temporary, text, { encoding: "utf8", flag: "wx" }); await replaceFile(temporary, destination); }
  finally { await rm(temporary, { force: true }); }
}

export const writeCanvasJson = (workspace: string, name: string, value: unknown) => writeCanvasFile(workspace, name, `${JSON.stringify(value, null, 2)}\n`);
