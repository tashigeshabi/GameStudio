import { request } from "@/renderer/api/core/request.js";
import { language } from "@/renderer/i18n.js";
import { pluginPath } from "@/renderer/api/plugin/path.js";
import { notifyAgentModelsChanged } from "@/renderer/pages/settings/model-settings-events.js";
import { syncPluginTheme } from "@/renderer/app/appearance.js";
import type { PluginSkillContent } from "@/shared/plugins/plugins.js";
import { apiUrl, runtimeHeaders } from "@/renderer/api/core/runtime.js";
import { responseError } from "@/renderer/api/core/errors.js";

/** 安装的插件，每版本一行。 */
/** 人物所戴插件的主题，用于设置 QQ外观。 */
export async function listPluginThemes(): Promise<import("@/shared/plugins/plugins.js").PluginTheme[]> {
  return request(`/plugin-themes?locale=${encodeURIComponent(language)}`);
}

export async function listStorePlugins(): Promise<import("@/shared/plugins/plugins.js").StorePlugin[]> {
  return request(`/plugin-store/plugins?locale=${encodeURIComponent(language)}`);
}

/**
 * 打开或关闭每个项目中的插件，允许它要求的；设置它的项目本身保留它。它的主题和模型提供者都遵循它。
 */
export async function setStorePluginEveryProject(id: string, on: boolean): Promise<void> {
  await request(`/plugin-store/${pluginPath(id)}/every-project`, { method: "PUT", body: JSON.stringify({ on }) });
  // 其模范供养者随其来去。
  notifyAgentModelsChanged();
  void syncPluginTheme(listPluginThemes, on ? undefined : id);
}

/** 停止崩溃后再次启动插件。 */
export async function restartStorePlugin(id: string): Promise<void> {
  await request(`/plugin-store/${pluginPath(id)}/restart`, { method: "POST" });
}

/** 复制插件构建器中制作的插件到 `<folder>/<name>`，作为在 `publisher` 下发布的软件包。 */
export async function exportStorePlugin(id: string, publisher: string, folder: string): Promise<{ folder: string }> {
  return request(`/plugin-store/${pluginPath(id)}/export`, { method: "POST", body: JSON.stringify({ publisher, folder }) });
}

/** 阅读一个包而不添加，供当事人审查。 */
/** 市场插件，以应用语言。它从不失败页面：没有索引只列出任何内容。 */
export async function readPluginMarket(): Promise<import("@/shared/plugins/plugins.js").PluginMarketListing> {
  return request(`/plugin-market?locale=${encodeURIComponent(language)}`);
}

/** 发现者从：主索引和任何其他索引中读取。 */
export async function getPluginMarketSettings(): Promise<import("@/shared/plugins/plugins.js").PluginMarketSettings> {
  return request("/settings/plugin-market");
}

export async function setPluginMarketSettings(settings: Omit<import("@/shared/plugins/plugins.js").PluginMarketSettings, "defaultIndex">): Promise<import("@/shared/plugins/plugins.js").PluginMarketSettings> {
  return request("/settings/plugin-market", { method: "PUT", body: JSON.stringify(settings) });
}

export async function inspectAddedPlugin(source: import("@/shared/plugins/plugins.js").PluginAddSource): Promise<import("@/shared/plugins/plugins.js").PluginAddPreview> {
  return request(`/plugin-sources/inspect?locale=${encodeURIComponent(language)}`, { method: "POST", body: JSON.stringify({ source }) });
}

export async function addPlugin(source: import("@/shared/plugins/plugins.js").PluginAddSource, digest: string): Promise<{ id: string; version: string }> {
  // 该语言还决定了市场插件从哪先下载。
  const added = await request<{ id: string; version: string }>(`/plugin-sources/install?locale=${encodeURIComponent(language)}`, { method: "POST", body: JSON.stringify({ source, digest }) });
  void syncPluginTheme(listPluginThemes);
  return added;
}

export async function inspectPluginFile(file: Blob): Promise<import("@/shared/plugins/plugins.js").PluginAddPreview> {
  return uploadPluginPackage(`/plugin-sources/file/inspect?locale=${encodeURIComponent(language)}`, file);
}

export async function addPluginFile(file: Blob, digest: string): Promise<{ id: string; version: string }> {
  const added = await uploadPluginPackage<{ id: string; version: string }>(`/plugin-sources/file/install?digest=${encodeURIComponent(digest)}`, file);
  void syncPluginTheme(listPluginThemes);
  return added;
}

export async function readPluginSkill(pluginId: string, skillId: string): Promise<PluginSkillContent> {
  return request(`/plugins/${encodeURIComponent(pluginId)}/skill-content?id=${encodeURIComponent(skillId)}`);
}

async function uploadPluginPackage<T>(route: string, file: Blob): Promise<T> {
  const response = await fetch(apiUrl(route), { method: "POST", headers: { "content-type": "application/gzip", ...runtimeHeaders() }, body: file });
  if (!response.ok) throw await responseError(response);
  return response.json() as Promise<T>;
}
