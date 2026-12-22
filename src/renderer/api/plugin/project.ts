import { request } from "@/renderer/api/core/request.js";
import { language } from "@/renderer/i18n.js";
import { apiUrl, runtimeHeaders } from "@/renderer/api/core/runtime.js";
import { responseError } from "@/renderer/api/core/errors.js";
import { pluginPath } from "@/renderer/api/plugin/path.js";

export async function getProjectPlugins(projectId: string): Promise<import("@/shared/plugins/plugins.js").ProjectPluginsView> {
  return request(`/projects/${encodeURIComponent(projectId)}/plugins?locale=${encodeURIComponent(language)}`);
}

/** 从 GET /项目类型中生成的项目类型：核心类型，或插件中的 `publisher/name:type`。 */
export interface AvailableProjectType {
  id: string;
  title: string;
  description?: string;
  /** 该类型插件：其图标路径在它有时，以及它的包摘要。 */
  plugin?: { id: string; version: string; icon?: string; revision?: string };
  /** 插件会给类型一个卡片图片。 */
  cover?: boolean;
  /** 类型插件要求的人物还没有允许的。 */
  asks?: string[];
}

export async function listProjectTypes(): Promise<AvailableProjectType[]> {
  return request(`/project-types?locale=${encodeURIComponent(language)}`);
}

/** 插件项目类型的图片，用于其卡和新项目对话框。 `type` 是 `publisher/name:type`。 */
export async function readProjectTypeCover(type: string, signal?: AbortSignal): Promise<Blob> {
  const at = type.lastIndexOf(":");
  const response = await fetch(apiUrl(`/plugins/${encodeURIComponent(type.slice(0, at))}/project-types/${encodeURIComponent(type.slice(at + 1))}/cover`), { headers: runtimeHeaders(), signal });
  if (!response.ok) throw await responseError(response);
  return response.blob();
}

/** 在项目中打开或关闭插件。 `id` 是 `publisher/name`。 */
export async function setProjectPlugin(projectId: string, id: string, on: boolean): Promise<void> {
  await request(`/projects/${encodeURIComponent(projectId)}/plugins/${pluginPath(id)}`, { method: "PUT", body: JSON.stringify({ on }) });
}

/** 将一个已安装的插件复制到项目中，替换一个已经在那里复制的；插件更改中的复写将收回。 */
export async function forkProjectPlugin(projectId: string, id: string): Promise<void> {
  await request(`/projects/${encodeURIComponent(projectId)}/plugins/${pluginPath(id)}/fork`, { method: "POST" });
}

/** 删除项目的插件副本，因此它再次使用安装的插件。 */
export async function deleteProjectPluginCopy(projectId: string, id: string): Promise<void> {
  await request(`/projects/${encodeURIComponent(projectId)}/plugins/${pluginPath(id)}/fork`, { method: "DELETE" });
}

/**
 * 当项目关闭时，打开插件。说明为什么不能运行到那里： `not-offered` 不适合项目，或者项目离开状态； undefined 一旦运行，则无法运行。
 */
export async function turnOnProjectPlugin(projectId: string, id: string): Promise<"not-offered" | Exclude<import("@/shared/plugins/plugins.js").ProjectPluginItem["status"], "active" | undefined> | undefined> {
  const item = (await getProjectPlugins(projectId)).plugins.find((plugin) => plugin.id === id);
  if (!item) return "not-offered";
  if (item.status === "active") return undefined;
  if (item.status === "invalid") return item.status;
  if (item.used !== undefined) return item.status;
  await setProjectPlugin(projectId, id, true);
  return undefined;
}

/** 将项目为自己制作的插件 `project/<name>` 变成每个项目的插件，在一个新的插件构建器工作区中； `prompt` 是它的智能体设备被要求用它完成的。 */
export async function makeProjectPluginShared(projectId: string, id: string): Promise<import("@/shared/plugins/plugin-setup.js").PluginSetupSummary & { prompt: string }> {
  return request(`/projects/${encodeURIComponent(projectId)}/plugins/project/${encodeURIComponent(id.slice(id.indexOf("/") + 1))}/builder`, { method: "POST" });
}

/** 保留一个错误的页，用于项目所携带的插件没有被捕获，在项目中，智能体读取它。 */
export async function reportProjectPluginError(projectId: string, id: string, text: string): Promise<void> {
  await request(`/projects/${encodeURIComponent(projectId)}/plugin-errors/${pluginPath(id)}`, { method: "POST", body: JSON.stringify({ text: text.slice(0, 4000) }) });
}

/** 插件命令项目要提供。 */
/** Home 从插件开始的方法开始一个新的项目开始。 */
export async function listPluginStarters(): Promise<{ plugins: string[]; commands: import("@/shared/plugins/plugins.js").ProjectPluginCommand[] }> {
  return request(`/plugin-starters?locale=${encodeURIComponent(language)}`);
}

export async function listProjectPluginCommands(projectId: string): Promise<import("@/shared/plugins/plugins.js").ProjectPluginCommand[]> {
  return request(`/projects/${encodeURIComponent(projectId)}/plugin-commands?locale=${encodeURIComponent(language)}`);
}

/** 项目插件在它的预览中添加什么，例如设备。 */
export async function getProjectPluginPreview(projectId: string): Promise<import("@/shared/plugins/plugins.js").ProjectPluginPreview> {
  return request(`/projects/${encodeURIComponent(projectId)}/plugin-preview?locale=${encodeURIComponent(language)}`);
}

/** 哪个插件在轮次外的项目中变了，是最新的。 */
export async function listProjectPluginChanges(projectId: string): Promise<import("@/shared/plugins/plugins.js").ProjectPluginChange[]> {
  return request(`/projects/${encodeURIComponent(projectId)}/plugin-changes`);
}

export async function undoProjectPluginChange(projectId: string, changeId: string): Promise<void> {
  await request(`/projects/${encodeURIComponent(projectId)}/plugin-changes/${encodeURIComponent(changeId)}/undo`, { method: "POST" });
}

/** 运行一个插件命令， `publisher/name:command`，其代码运行在其插件中。 */
export async function runPluginCommand(projectId: string, command: string, input?: unknown): Promise<{ result: unknown; change?: { id: string; changed: string[] } }> {
  return request(`/projects/${encodeURIComponent(projectId)}/plugin-commands`, { method: "POST", body: JSON.stringify({ command, input }) });
}
