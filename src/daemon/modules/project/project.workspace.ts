import { type ProjectPreviewSettings } from "../../../shared/preview/preview-settings.js";
import { access, lstat, mkdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import type { ProjectState } from "../../../shared/contracts/contracts.js";
import { buildsWebPreview, supportsWebPreview } from "../../../shared/project/project-runtime.js";
import { type PreviewWorkspaceStatus, ProjectWorkspaceError } from "./project.types.js";


export async function isRunnableStartupWorkspace(project: Pick<ProjectState, "type" | "pluginType" | "webPreviewEnabled" | "workspacePath" | "startupDirectory" | "startupScript" | keyof ProjectPreviewSettings>): Promise<boolean> {
  if (project.type === "general" && !supportsWebPreview(project)) return false;
  // 它的插件构建预览服务的内容。
  if (buildsWebPreview(project)) return true;
  try {
    return (await resolvePreviewWorkspace(project)).runnable;
  } catch {
    return false;
  }
}

/** 解析已配置的目录，并检查其预览脚本在一个地方。 */
export async function resolvePreviewWorkspace(project: Pick<ProjectState, "workspacePath" | "startupDirectory" | "startupScript" | keyof ProjectPreviewSettings>): Promise<PreviewWorkspaceStatus & { absolutePath: string; relativePath: string }> {
  const directory = await resolveStartupDirectory(project.workspacePath, project.startupDirectory ?? ".");
  if (project.previewMode === "command") return { ...directory, runnable: !!project.previewCommand?.trim(), mode: "command" as const };
  const script = await previewWorkspaceStatus(directory.absolutePath, project.startupScript ?? "dev");
  if (project.previewMode === "static" || ((project.previewMode ?? "auto") === "auto" && !script.runnable && await exists(path.join(directory.absolutePath, "index.html")))) {
    const runnable = await exists(path.join(directory.absolutePath, "index.html"));
    return { ...directory, runnable, mode: "static" as const, ...(!runnable ? { error: "This folder has no index.html to preview." } : {}) };
  }
  return { ...directory, ...script, mode: "script" as const };
}

export async function previewWorkspaceStatus(workspacePath: string, startupScript = "dev"): Promise<PreviewWorkspaceStatus> {
  const script = normalizeStartupScript(startupScript) ?? "dev";
  const label = script === "dev" ? "dev script" : `${script} script`;
  let text: string;
  try {
    text = await readFile(path.join(workspacePath, "package.json"), "utf8");
  } catch (cause) {
    // 只有没有个人的目录缺乏网络项目；一个无法读取的目录会说原因。
    if ((cause as NodeJS.ErrnoException).code === "ENOENT")
      return { runnable: false, error: `This folder has no package.json ${label} that starts a preview server.`, issue: "no-web-project" };
    return { runnable: false, error: `This folder's package.json can't be read: ${cause instanceof Error ? cause.message : String(cause)}` };
  }
  let packageJson: unknown;
  try {
    packageJson = JSON.parse(text);
  } catch (cause) {
    return { runnable: false, error: `This folder's package.json isn't valid JSON: ${cause instanceof Error ? cause.message : String(cause)}` };
  }
  const scripts = (packageJson as { scripts?: unknown } | null)?.scripts;
  const command = scripts && typeof scripts === "object" ? (scripts as Record<string, unknown>)[script] : undefined;
  if (typeof command !== "string" || !command.trim()) {
    return { runnable: false, error: `This folder has no ${label} that starts a preview server.` };
  }
  if (isNonServerDevCommand(command)) {
    return {
      runnable: false,
      error: `This folder's ${label} runs a non-server task: ${command.trim()}`,
    };
  }
  return { runnable: true };
}

function isNonServerDevCommand(command: string): boolean {
  // 检查发射器和任务名称，而不是服务器选项或路径中的单词。
  const tokens = command.match(/&&|\|\||[;|]|(?:[^\s;&|"']+|"(?:\\.|[^"\\])*"|'[^']*')+/g) ?? [];
  let start = 0;
  for (let end = 0; end <= tokens.length; end++) {
    if (end < tokens.length && !/^(?:&&|\|\||[;|])$/.test(tokens[end]!)) continue;
    const words = tokens.slice(start, end).map((word) => word.replace(/^(["'])(.*)\1$/, "$2").toLowerCase());
    start = end + 1;
    if (/^(?:env|cross-env|cross-env-shell)$/.test(words[0] ?? "")) words.shift();
    while (/^[a-z_]\w*=/.test(words[0] ?? "")) words.shift();
    if (/^(?:npm|pnpm|yarn|bun|npx|bunx)$/.test(words[0] ?? "")) {
      words.shift();
      while (/^(?:--yes|-y|--no-install|--silent|-s)$/.test(words[0] ?? "")) words.shift();
      if (/^(?:run|exec|x)$/.test(words[0] ?? "")) words.shift();
    }
    const launcher = path.posix.basename(words[0] ?? "");
    if (/^(?:build|check|eslint|fmt|format|lint|prettier|test|typecheck|electron(?:-forge|-vite|-builder)?|tauri|godot4?)$/.test(launcher)) return true;
    if (/^(?:vite|next|nuxt|astro|svelte-kit|react-scripts)$/.test(launcher) && /^(?:build|check|lint|test|typecheck)$/.test(words[1] ?? "")) return true;
  }
  return false;
}

export async function resolveStartupDirectory(workspacePath: string, input: string): Promise<{ absolutePath: string; relativePath: string }> {
  if (!isValidStartupDirectory(input)) {
    throw new ProjectWorkspaceError("Startup directory must be a relative path inside the project workspace");
  }
  let workspaceRoot: string;
  try {
    workspaceRoot = await realpath(workspacePath);
  } catch {
    throw new ProjectWorkspaceError("The project workspace is not available");
  }
  const configured = normalizeStartupDirectory(input) ?? ".";
  const candidate = path.resolve(workspaceRoot, configured);
  if (!pathContains(workspaceRoot, candidate)) {
    throw new ProjectWorkspaceError("Startup directory must be inside the project workspace");
  }
  let absolutePath: string;
  try {
    absolutePath = await realpath(candidate);
  } catch {
    throw new ProjectWorkspaceError("Startup directory does not exist");
  }
  if (!pathContains(workspaceRoot, absolutePath)) {
    throw new ProjectWorkspaceError("Startup directory must be inside the project workspace");
  }
  if (!(await lstat(absolutePath)).isDirectory()) {
    throw new ProjectWorkspaceError("Startup directory must be a folder");
  }
  const relativePath = path.relative(workspaceRoot, absolutePath).replaceAll(path.sep, "/");
  return { absolutePath, relativePath: relativePath || "." };
}

export function isValidStartupDirectory(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return trimmed === "" || trimmed === "." || normalizeStartupDirectory(trimmed) !== undefined;
}

export function normalizeStartupDirectory(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().replaceAll("\\", "/");
  if (!normalized || normalized === ".") return undefined;
  if (normalized.startsWith("/") || /^[a-zA-Z]:\//.test(normalized)) return undefined;
  const parts = normalized.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) return undefined;
  return parts.join("/");
}

export function normalizeStartupScript(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim();
  return /^[a-zA-Z0-9][a-zA-Z0-9:._-]*$/.test(normalized) ? normalized : undefined;
}

export function normalizePreviewPath(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().replaceAll("\\", "/");
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(normalized)) return undefined;
  return `/${normalized.replace(/^\/+/, "")}`;
}

export async function exists(target: string): Promise<boolean> {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

export async function isDirectory(target: string): Promise<boolean> {
  try {
    return (await lstat(target)).isDirectory();
  } catch {
    return false;
  }
}

export function pathsOverlap(left: string, right: string): boolean {
  return pathContains(left, right) || pathContains(right, left);
}

function pathContains(parent: string, child: string): boolean {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

export async function ensureDirectory(target: string, create = false): Promise<void> {
  if (create) {
    try {
      await mkdir(target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  const stats = await lstat(target);
  if (stats.isSymbolicLink() || !stats.isDirectory()) throw new Error(`Unsafe generated asset path: ${target}`);
}

export function isProjectId(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
