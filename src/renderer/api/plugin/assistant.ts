import { request } from "@/renderer/api/core/request.js";
import { apiUrl, runtimeHeaders } from "@/renderer/api/core/runtime.js";
import { workspaceVersion } from "@/renderer/features/workspace/workspace-version.js";
import { responseError } from "@/renderer/api/core/errors.js";

/** 人物的语言模型带有 `models` 的页面可能会问。 */
export async function listPluginModels(projectId: string, plugin: string): Promise<unknown> {
  return (await request<{ models: unknown[] }>(`/projects/${encodeURIComponent(projectId)}/plugin-models/${plugin}`)).models;
}

/** 人物的图像或音频模型，一个带有 `media` 的页面可能使用。 */
export async function listPluginGenerationModels(projectId: string, plugin: string, media: "image" | "audio", kind?: string): Promise<unknown> {
  const query = new URLSearchParams({ media, ...(kind ? { kind } : {}) });
  return request(`/projects/${encodeURIComponent(projectId)}/plugin-media/${plugin}?${query}`);
}

/** 为带有 `media` 的页面制作图像或音频；守护进程检查请求。 */
export async function generatePluginMedia(projectId: string, plugin: string, body: unknown, signal: AbortSignal): Promise<{ files: Array<{ data: string; type: string }> }> {
  return request(`/projects/${encodeURIComponent(projectId)}/plugin-media/${plugin}/generate`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
}

/** 询问个人语言模型中的一款带有 `models` 的页面；守护进程检查请求。 */
export async function completePluginModel(projectId: string, plugin: string, body: unknown, signal: AbortSignal): Promise<unknown> {
  return request(`/projects/${encodeURIComponent(projectId)}/plugin-models/${plugin}/complete`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
}

/**
 * 运行一个带有 `models` 的面板助手：守护进程每一次事件作为 JSON 线，然后结果或为什么失败。
 */
export async function runPluginAssistant(projectId: string, plugin: string, panel: string, body: Record<string, unknown>, onEvent: (event: import("@/shared/plugins/plugin-assistant.js").PluginAssistantEvent) => void, signal: AbortSignal): Promise<import("@/shared/plugins/plugin-assistant.js").PluginAssistantResult> {
  const response = await fetch(apiUrl(`/projects/${encodeURIComponent(projectId)}/plugin-assistant/${plugin}`), {
    method: "POST",
    headers: { "content-type": "application/json", ...runtimeHeaders(), "x-workspace-version": workspaceVersion(projectId) },
    body: JSON.stringify({ ...body, panel }),
    signal,
  });
  if (!response.ok || !response.body) throw await responseError(response);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (value) text += value;
    const lines = text.split("\n");
    text = done ? "" : lines.pop()!;
    for (const line of lines) {
      if (!line.trim()) continue;
      const read = JSON.parse(line) as { event?: import("@/shared/plugins/plugin-assistant.js").PluginAssistantEvent; result?: import("@/shared/plugins/plugin-assistant.js").PluginAssistantResult; error?: string };
      if (read.event) onEvent(read.event);
      else if (read.result) return read.result;
      else throw new Error(read.error ?? "The assistant couldn't answer");
    }
    if (done) throw new Error("The assistant stopped without an answer");
  }
}

/** 一个小组的助理谈话，最古老的第一。 */
export async function getPluginAssistantHistory(projectId: string, plugin: string, panel: string): Promise<unknown> {
  return (await request<{ entries: unknown[] }>(`/projects/${encodeURIComponent(projectId)}/plugin-assistant/${plugin}?panel=${encodeURIComponent(panel)}`)).entries;
}

/** 忘记了小组的助理谈话。 */
export async function clearPluginAssistant(projectId: string, plugin: string, panel: string): Promise<void> {
  await request(`/projects/${encodeURIComponent(projectId)}/plugin-assistant/${plugin}?panel=${encodeURIComponent(panel)}`, { method: "DELETE" });
}
