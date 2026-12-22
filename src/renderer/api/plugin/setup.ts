import { request } from "@/renderer/api/core/request.js";
import { apiUrl, runtimeHeaders } from "@/renderer/api/core/runtime.js";
import { responseError, ApiError } from "@/renderer/api/core/errors.js";
import { syncPluginTheme } from "@/renderer/app/appearance.js";
import { listPluginThemes } from "@/renderer/api/plugin/store.js";

export async function createPluginSetup(pluginId?: string, mode?: import("@/shared/plugins/plugin-setup.js").PluginSetupMode): Promise<import("@/shared/plugins/plugin-setup.js").PluginSetupSummary> {
  return request("/plugins/setup-sessions", { method: "POST", body: JSON.stringify({ pluginId, mode }) });
}

export async function readPluginSetup(id: string): Promise<import("@/shared/plugins/plugin-setup.js").PluginSetupSummary> {
  return request(`/plugins/setup-sessions/${encodeURIComponent(id)}`);
}

export async function deletePluginSetup(id: string): Promise<void> {
  await request(`/plugins/setup-sessions/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function listPluginSetups(): Promise<import("@/shared/plugins/plugin-setup.js").PluginSetupSummary[]> {
  return request("/plugins/setup-sessions");
}

export async function readPluginDraft(id: string): Promise<import("@/shared/plugins/plugin-setup.js").PluginDraft> {
  return request(`/plugins/setup-sessions/${encodeURIComponent(id)}/draft`);
}

export function updatePluginDraftIcon(id: string, input: import("@/shared/plugins/plugin-setup.js").PluginIconUpdate): Promise<import("@/shared/plugins/plugin-setup.js").PluginDraft> {
  return request(`/plugins/setup-sessions/${encodeURIComponent(id)}/icon`, { method: "PUT", body: JSON.stringify(input) });
}

export async function readPluginIconImage(pluginId: string, setupId?: string, signal?: AbortSignal, previewPath?: string): Promise<Blob> {
  const route = setupId ? `/plugins/setup-sessions/${encodeURIComponent(setupId)}/icon` : `/plugins/${encodeURIComponent(pluginId)}/icon`;
  const suffix = setupId && previewPath ? `?${new URLSearchParams({ path: previewPath })}` : "";
  const response = await fetch(apiUrl(`${route}${suffix}`), { headers: runtimeHeaders(), signal });
  if (!response.ok) throw await responseError(response);
  return response.blob();
}

/** 插件的图标给出了它的模型提供者之一。 */
export async function readPluginAgentIcon(agentId: string, signal?: AbortSignal): Promise<Blob> {
  const response = await fetch(apiUrl(`/plugin-agents/${encodeURIComponent(agentId)}/icon`), { headers: runtimeHeaders(), signal });
  if (!response.ok) throw await responseError(response);
  return response.blob();
}

export async function readPluginProviderIcon(providerId: string, signal?: AbortSignal): Promise<Blob> {
  const response = await fetch(apiUrl(`/plugin-providers/${encodeURIComponent(providerId)}/icon`), { headers: runtimeHeaders(), signal });
  if (!response.ok) throw await responseError(response);
  return response.blob();
}

/** 图标或截图插件版本的市场列表，按其路径在软件包中。 */
export async function readPluginMarketImage(path: string, role: "icon" | "screenshot", source: string | undefined, signal?: AbortSignal): Promise<Blob> {
  const response = await fetch(apiUrl(`/plugin-market/images?${new URLSearchParams({ path, role, ...(source ? { source } : {}) })}`), { headers: runtimeHeaders(), signal });
  if (!response.ok) throw await responseError(response);
  return response.blob();
}

/** 市场出版社的 GitHub 阿凡达，由 GitHub 's id为他们代言。 */
export async function readPluginMarketAvatar(id: string, signal?: AbortSignal): Promise<Blob> {
  const response = await fetch(apiUrl(`/plugin-market/avatars/${encodeURIComponent(id)}`), { headers: runtimeHeaders(), signal });
  if (!response.ok) throw await responseError(response);
  return response.blob();
}

/** 安装的插件的截图之一，按其在货单中的位置排列。 */
export async function readPluginScreenshotImage(pluginId: string, index: number, signal?: AbortSignal): Promise<Blob> {
  const response = await fetch(apiUrl(`/plugins/${encodeURIComponent(pluginId)}/screenshots/${index}`), { headers: runtimeHeaders(), signal });
  if (!response.ok) throw await responseError(response);
  return response.blob();
}

export async function readPluginDraftFile(id: string, path: string): Promise<{ path: string; content: string }> {
  return request(`/plugins/setup-sessions/${encodeURIComponent(id)}/file?${new URLSearchParams({ path })}`);
}

export async function installPluginDraft(id: string, revision: string): Promise<import("@/shared/plugins/plugin-setup.js").PluginSetupSummary> {
  const state = await request<import("@/shared/plugins/plugin-setup.js").PluginSetupSummary>(`/plugins/setup-sessions/${encodeURIComponent(id)}/install`, { method: "POST", body: JSON.stringify({ revision }) });
  void syncPluginTheme(listPluginThemes);
  return state;
}

export async function testPluginDraft(id: string, server: string, revision: string): Promise<import("@/shared/plugins/plugins.js").PluginMcpResult> {
  return request(`/plugins/setup-sessions/${encodeURIComponent(id)}/test/${encodeURIComponent(server)}`, { method: "POST", body: JSON.stringify({ revision }) });
}

/** 运行一个草稿中运行其代码的命令之一，正如其页面在预览中要求的那样。 */
export async function runDraftPageCommand(setupId: string, command: string, input?: unknown): Promise<{ result?: unknown; change?: { id: string; changed: string[] } }> {
  return request(`/plugins/setup-sessions/${encodeURIComponent(setupId)}/page-commands`, { method: "POST", body: JSON.stringify(input === undefined ? { command } : { command, input }) });
}

/** 回答工作区智能体关于查看草稿面板的要求：截图，或者为什么没有。 */
export async function answerDraftCapture(setupId: string, requestId: string, answer: { image: import("@/shared/plugins/plugin-setup.js").PanelCapture } | { error: string }): Promise<void> {
  await request(`/plugins/setup-sessions/${encodeURIComponent(setupId)}/captures/${encodeURIComponent(requestId)}`, { method: "POST", body: JSON.stringify(answer) });
}

/**
 * 回答智能体对插件面板的截图：这个窗口拿走了它，然后是图像，或者为什么没有；或者为什么它不能拿走。当没有东西等待的时候，假的，就像另一个窗口先拿走它一样。
 */
export async function answerPluginPanelCapture(projectId: string, requestId: string, answer: { started: true } | { declined: string } | { image: import("@/shared/plugins/plugin-setup.js").PanelCapture } | { error: string }): Promise<boolean> {
  try {
    await request(`/projects/${encodeURIComponent(projectId)}/plugin-panel-captures/${encodeURIComponent(requestId)}`, { method: "POST", body: JSON.stringify(answer) });
    return true;
  } catch (cause) {
    if (cause instanceof ApiError && cause.status === 404) return false;
    throw cause;
  }
}

/**
 * 回答一个插件的面板页运行的工具：页面有调用、 进度、 其结果或错误。当没有等待时，如另一个窗口接下调用或调用者放弃时，错误。
 */
export async function answerPluginPageTool(projectId: string, requestId: string, answer: { started: true } | { declined: string } | { progress: string } | { result: unknown } | { error: string }): Promise<boolean> {
  try {
    await request(`/projects/${encodeURIComponent(projectId)}/plugin-page-tools/${encodeURIComponent(requestId)}`, { method: "POST", body: JSON.stringify(answer) });
    return true;
  } catch (cause) {
    if (cause instanceof ApiError && cause.status === 404) return false;
    throw cause;
  }
}

/** 让我们像现在这样，在工作区里运行一个草稿的本地代码； `key` 是显示的。 */
export async function allowPluginDraftRun(id: string, key: string): Promise<import("@/shared/plugins/plugin-setup.js").PluginDraft> {
  return request(`/plugins/setup-sessions/${encodeURIComponent(id)}/allow-run`, { method: "POST", body: JSON.stringify({ key }) });
}

/** 在工作区运行草稿的工具之一，命令或钩子；它的变化可以被撤销。 */
export async function runPluginDraft(id: string, target: { tool: string } | { command: string } | { hook: string }, input?: unknown): Promise<import("@/shared/plugins/plugin-setup.js").PluginDraftRun> {
  return request(`/plugins/setup-sessions/${encodeURIComponent(id)}/run`, { method: "POST", body: JSON.stringify(input === undefined ? target : { ...target, input }) });
}
