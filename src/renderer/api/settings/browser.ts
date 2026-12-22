import type { BrowserSettings, ProjectBrowser, SavedBrowserTab, PluginBrowserShortcut } from "@/shared/contracts/browser.js";
import { request } from "@/renderer/api/core/request.js";
import { language } from "@/renderer/i18n.js";

/** 浏览器设置了每个项目共享，以及为什么保存的共享无法使用。 */
export async function getBrowserSettings(): Promise<BrowserSettings & { problem?: string }> {
  return request("/settings/browser");
}

export async function setBrowserSettings(settings: BrowserSettings): Promise<BrowserSettings> {
  return request("/settings/browser", { method: "PUT", body: JSON.stringify(settings) });
}

/** 一个项目保存了标签和访问过的站点。 */
export async function getProjectBrowser(projectId: string): Promise<ProjectBrowser & { problem?: string }> {
  return request(`/projects/${encodeURIComponent(projectId)}/browser`);
}

export async function saveBrowserTabs(projectId: string, tabs: SavedBrowserTab[], active: string | undefined): Promise<void> {
  await request(`/projects/${encodeURIComponent(projectId)}/browser/tabs`, { method: "PUT", body: JSON.stringify({ tabs, active }) });
}

/** 网站项目插件在新tab页面上。 */
export async function getPluginBrowserShortcuts(projectId: string): Promise<PluginBrowserShortcut[]> {
  return request(`/projects/${encodeURIComponent(projectId)}/plugin-browser-shortcuts?locale=${encodeURIComponent(language)}`);
}

/** 计算打开其已安装的插件的一块面板的页面，或拒绝它。 */
export async function authorizePluginPanelOpen(projectId: string, plugin: string, panel: string): Promise<void> {
  await request(`/projects/${encodeURIComponent(projectId)}/plugin-panel-open`, { method: "POST", body: JSON.stringify({ plugin, panel }) });
}

export async function authorizePluginBrowserOpen(projectId: string, plugin: string): Promise<void> {
  await request(`/projects/${encodeURIComponent(projectId)}/plugin-browser-open`, { method: "POST", body: JSON.stringify({ plugin }) });
}

export async function recordBrowserVisit(projectId: string, url: string, title: string): Promise<void> {
  await request(`/projects/${encodeURIComponent(projectId)}/browser/visits`, { method: "POST", body: JSON.stringify({ url, title }) });
}

export async function clearBrowserVisits(projectId: string): Promise<void> {
  await request(`/projects/${encodeURIComponent(projectId)}/browser/visits/all`, { method: "DELETE" });
}

export async function forgetBrowserVisit(projectId: string, url: string): Promise<void> {
  await request(`/projects/${encodeURIComponent(projectId)}/browser/visits`, { method: "DELETE", body: JSON.stringify({ url }) });
}
