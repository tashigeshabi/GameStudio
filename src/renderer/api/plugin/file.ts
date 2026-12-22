import { request } from "@/renderer/api/core/request.js";
import { apiUrl, runtimeHeaders } from "@/renderer/api/core/runtime.js";
import { responseError } from "@/renderer/api/core/errors.js";

const pluginFilesPath = (projectId: string, plugin: string) => `/projects/${encodeURIComponent(projectId)}/plugin-files/${plugin}`;

/** 添加一个文件，插件的页面会制作到项目的媒体上。 */
export async function addPluginAsset(projectId: string, plugin: string, name: string, contents: Blob, prompt?: string): Promise<{ id: string; path: string; name: string; mediaType: string }> {
  const query = new URLSearchParams({ name, ...(prompt ? { prompt } : {}) });
  const asset = await request<{ path: string; name: string; mediaType: string }>(`/projects/${encodeURIComponent(projectId)}/plugin-library/${plugin}?${query}`, {
    method: "POST",
    headers: { "content-type": "application/octet-stream" },
    body: contents,
  });
  // `library.add` 用一个库 id 解决；文件的路径代表它。
  return { id: asset.path, path: asset.path, name: asset.name, mediaType: asset.mediaType };
}

/** 命名面板，以便其文件操作可以加入运行在那里的工具。 */
const panelHeader = (panel?: string): Record<string, string> => panel ? { "x-plugin-panel": panel } : {};

export async function listPluginFiles(projectId: string, plugin: string, options: { path?: string; recursive?: boolean }, panel?: string): Promise<unknown> {
  const query = new URLSearchParams({ ...(options.path ? { path: options.path } : {}), ...(options.recursive ? { recursive: "true" } : {}) });
  return request(`${pluginFilesPath(projectId, plugin)}?${query}`, { headers: panelHeader(panel) });
}

export async function readPluginFile(projectId: string, plugin: string, filePath: string, panel?: string): Promise<Blob> {
  const response = await fetch(apiUrl(`${pluginFilesPath(projectId, plugin)}/content?path=${encodeURIComponent(filePath)}`), { headers: { ...runtimeHeaders(), ...panelHeader(panel) } });
  if (!response.ok) throw await responseError(response);
  return response.blob();
}

export async function writePluginFile(projectId: string, plugin: string, filePath: string, contents: Blob, panel?: string): Promise<string> {
  const { value } = await request<{ value: string }>(`${pluginFilesPath(projectId, plugin)}/content?path=${encodeURIComponent(filePath)}`, {
    method: "PUT",
    headers: { "content-type": "application/octet-stream", ...panelHeader(panel) },
    body: contents,
  });
  return value;
}

export async function createPluginFolder(projectId: string, plugin: string, folderPath: string, panel?: string): Promise<string> {
  const { value } = await request<{ value: string }>(`${pluginFilesPath(projectId, plugin)}/folder`, { method: "POST", body: JSON.stringify({ path: folderPath }), headers: panelHeader(panel) });
  return value;
}

export async function movePluginFile(projectId: string, plugin: string, from: string, to: string, panel?: string): Promise<string> {
  const { value } = await request<{ value: string }>(`${pluginFilesPath(projectId, plugin)}/move`, { method: "POST", body: JSON.stringify({ from, to }), headers: panelHeader(panel) });
  return value;
}

export async function deletePluginFile(projectId: string, plugin: string, filePath: string, panel?: string): Promise<void> {
  await request(`${pluginFilesPath(projectId, plugin)}?path=${encodeURIComponent(filePath)}`, { method: "DELETE", headers: panelHeader(panel) });
}
