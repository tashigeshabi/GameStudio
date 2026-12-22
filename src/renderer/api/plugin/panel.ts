import { request } from "@/renderer/api/core/request.js";
import { language } from "@/renderer/i18n.js";

/** 一个插件板块，一个项目的插件，并附有其页面地址。 */
export interface PluginPanel {
  id: string;
  plugin: string;
  version: string;
  title: string;
  area: "left" | "center" | "right" | "bottom";
  when?: string;
  /** 专门小组只有在接到要求时才开放，而不是第一次开放。 */
  opens?: "onRequest";
  capabilities: import("@/shared/plugins/plugin-ui-protocol.js").PluginUiCapabilities;
  commands: string[];
  accent?: import("@/shared/plugins/plugin-ui-protocol.js").PluginAccent;
  url?: string;
  /** 项目所携带的插件的面板，其页面保留了项目中的错误。 */
  copy?: true;
  /** 插件构建器草稿的面板，预览在工作区中。 */
  draft?: boolean;
  /** 草稿的命令，它的页面运行：应用的种类，它的代码通过 `runDraftPageCommand`。 */
  draftCommands?: import("@/shared/plugins/plugins.js").ProjectPluginCommand[];
}

export async function getPluginPanels(projectId: string, locale: "en" | "zh-CN"): Promise<PluginPanel[]> {
  return request(`/projects/${encodeURIComponent(projectId)}/plugin-panels?locale=${locale}`);
}

/** 页面的 `net.fetch`，由守护进程制作。 */
export async function pluginNetFetch(projectId: string, plugin: string, body: { url: string; method?: string; headers?: Record<string, string>; body?: string }): Promise<import("@/shared/plugins/plugin-ui-protocol.js").PluginUiFetchResponse> {
  return request(`/projects/${encodeURIComponent(projectId)}/plugin-net/${plugin}`, { method: "POST", body: JSON.stringify(body) });
}

/** 项目活动插件的画布节点，以应用语言使用。 */
export async function getProjectPluginCanvas(projectId: string): Promise<import("@/shared/plugins/plugins.js").ProjectPluginCanvas> {
  return request(`/projects/${encodeURIComponent(projectId)}/plugin-canvas?locale=${encodeURIComponent(language)}`);
}

export async function getPluginPageValue(projectId: string, plugin: string, key: string): Promise<unknown> {
  return (await request<{ value: unknown }>(`/projects/${encodeURIComponent(projectId)}/plugin-storage/${plugin}/${encodeURIComponent(key)}`)).value;
}

export async function setPluginPageValue(projectId: string, plugin: string, key: string, value: unknown): Promise<void> {
  await request(`/projects/${encodeURIComponent(projectId)}/plugin-storage/${plugin}/${encodeURIComponent(key)}`, { method: "PUT", body: JSON.stringify({ value }) });
}

/** 插件页面列出其项目文件。 */
/** 项目最新轮次，改变了文件，为带有 `project.history` 的页面。 */
export async function getPluginHistory(projectId: string, plugin: string, limit?: number): Promise<unknown> {
  return request(`/projects/${encodeURIComponent(projectId)}/plugin-data/${plugin}/history${limit === undefined ? "" : `?limit=${limit}`}`);
}

/** 这个项目的谈话，按日与模式，用什么来做一个与 `project.usage` 的页面。 */
export async function getPluginUsage(projectId: string, plugin: string): Promise<unknown> {
  return request(`/projects/${encodeURIComponent(projectId)}/plugin-data/${plugin}/usage`);
}
