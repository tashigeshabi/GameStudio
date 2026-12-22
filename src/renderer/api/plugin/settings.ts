import type { PluginLogView, PluginSourceUpdate, PluginUninstallPreview } from "@/shared/plugins/plugins.js";
import { request } from "@/renderer/api/core/request.js";
import { pluginPath } from "@/renderer/api/plugin/path.js";
import { syncPluginTheme } from "@/renderer/app/appearance.js";
import { listPluginThemes } from "@/renderer/api/plugin/store.js";
import { language } from "@/renderer/i18n.js";

/** 应用启动后插件日志，证书被编辑，是否隔离。 */
export function readPluginLog(id: string): Promise<PluginLogView> {
  return request(`/plugin-store/${pluginPath(id)}/log`);
}

/** 将面板未发现的错误添加到其插件日志中。 */
export async function reportPluginPanelError(id: string, text: string): Promise<void> {
  await request(`/plugin-store/${pluginPath(id)}/log`, { method: "POST", body: JSON.stringify({ text: text.slice(0, 4000) }) });
}

/** 服务是否以安全模式启动，没有插件运行。 */
export function readPluginStatus(): Promise<{ safeMode: boolean }> {
  return request("/plugin-store/status");
}

/** 安装插件来源的更新软件包；在启动时和插件页打开时检查。 */
export function readPluginUpdates(): Promise<PluginSourceUpdate[]> {
  return request("/plugin-store/updates");
}

/** 使用每个安装的插件版本的项目。 */

export function readPluginUninstall(id: string, version: string): Promise<PluginUninstallPreview> {
  return request(`/plugin-store/${pluginPath(id)}/${encodeURIComponent(version)}/uninstall`);
}

/** 解析一个版本； `keepData` 保留最后一个版本的设置和数据，以便日后安装。 */
export async function uninstallStorePlugin(id: string, version: string, options: { keepData?: boolean } = {}): Promise<void> {
  await request(`/plugin-store/${pluginPath(id)}/${encodeURIComponent(version)}${options.keepData ? "?keepData=true" : ""}`, { method: "DELETE" });
  void syncPluginTheme(listPluginThemes, id);
}

export async function readStorePluginConfiguration(id: string): Promise<import("@/shared/plugins/plugins.js").StorePluginConfiguration> {
  return request(`/plugin-store/${pluginPath(id)}/configuration`);
}

export function readPluginSettingsStatus(id: string, signal?: AbortSignal): Promise<import("@/shared/plugins/plugin-settings.js").PluginSettingsStatus> {
  return request(`/plugin-store/${pluginPath(id)}/settings-status?locale=${encodeURIComponent(language)}`, { signal });
}

export function runPluginSettingsAction(id: string, command: string): Promise<import("@/shared/plugins/plugin-settings.js").PluginSettingsStatus> {
  return request(`/plugin-store/${pluginPath(id)}/settings-actions/${encodeURIComponent(command)}?locale=${encodeURIComponent(language)}`, { method: "POST" });
}

export function testPluginMcpServer(id: string, server: string): Promise<import("@/shared/plugins/plugins.js").PluginMcpResult> {
  return request(`/plugin-store/${pluginPath(id)}/mcp-servers/${encodeURIComponent(server)}/test?locale=${encodeURIComponent(language)}`, { method: "POST" });
}

/** 保存一些设置； `null` 将一个设置放回默认值。 */
export async function saveStorePluginConfiguration(id: string, changes: Record<string, string | boolean | null>): Promise<import("@/shared/plugins/plugins.js").StorePluginConfiguration> {
  return request(`/plugin-store/${pluginPath(id)}/configuration`, { method: "PUT", body: JSON.stringify(changes) });
}

export function readPluginToolAccess(id: string, signal?: AbortSignal): Promise<import("@/shared/plugins/plugin-hooks.js").SavedToolApproval[]> {
  return request(`/plugin-store/${pluginPath(id)}/tool-access`, { signal });
}

export function revokePluginToolAccess(id: string, key: string): Promise<import("@/shared/plugins/plugin-hooks.js").SavedToolApproval[]> {
  return request(`/plugin-store/${pluginPath(id)}/tool-access`, { method: "DELETE", body: JSON.stringify({ key }) });
}
