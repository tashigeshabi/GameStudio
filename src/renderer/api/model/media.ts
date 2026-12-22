import type {
  ProviderSummary,
  OpenAIImageConnectionSettings,
  SaveOpenAIImageConnectionRequest,
  DiscoverOpenAIImageModelsRequest,
  DiscoveredOpenAIImageModels,
  ImageModelCatalog,
  MediaModelUsage,
  AgentModelRef,
  MediaModelDefaults,
  ProjectState,
  MediaModelCatalog,
  VideoModel,
  Model3DModel,
  Model3DAnimationAction,
} from "@/shared/contracts/contracts.js";
import { request } from "@/renderer/api/core/request.js";
import { notifyAgentModelsChanged } from "@/renderer/pages/settings/model-settings-events.js";
import type { PluginMediaKind, PluginMediaModelList, PluginSave3DModel } from "@/shared/plugins/plugin-manifest.js";
import { language } from "@/renderer/i18n.js";
import type { AudioModelCatalog } from "@/shared/media/audio.js";

export async function recheckCodexImages(): Promise<ProviderSummary> {
  return request("/settings/models/providers/codex-cli/images/recheck", { method: "POST" });
}

export async function getOpenAIImageSettings(): Promise<OpenAIImageConnectionSettings> {
  return request("/settings/models/providers/openai/images");
}

export async function saveOpenAIImageSettings(settings: SaveOpenAIImageConnectionRequest): Promise<OpenAIImageConnectionSettings> {
  const saved = await request<OpenAIImageConnectionSettings>("/settings/models/providers/openai/images", { method: "PUT", body: JSON.stringify(settings) });
  notifyAgentModelsChanged();
  return saved;
}

export async function discoverOpenAIImageModels(settings: DiscoverOpenAIImageModelsRequest, signal?: AbortSignal): Promise<DiscoveredOpenAIImageModels> {
  return request("/settings/models/providers/openai/images/discover", { method: "POST", body: JSON.stringify(settings), signal });
}

export async function removeOpenAIImageSettings(): Promise<OpenAIImageConnectionSettings> {
  const saved = await request<OpenAIImageConnectionSettings>("/settings/models/providers/openai/images", { method: "DELETE" });
  notifyAgentModelsChanged();
  return saved;
}

/** 插件提供者的某种媒体模型，设置中。 */
export async function getPluginMediaModels(providerId: string, kind: PluginMediaKind): Promise<PluginMediaModelList> {
  return request(`/plugin-media-providers/${encodeURIComponent(providerId)}/models/${encodeURIComponent(kind)}`);
}

/** 通过插件的适配器列出供应商的某种型号。 */
export async function listPluginMediaModels(providerId: string, kind: PluginMediaKind): Promise<PluginMediaModelList> {
  return request(`/plugin-media-providers/${encodeURIComponent(providerId)}/models/${encodeURIComponent(kind)}/list`, { method: "POST" });
}

export async function setPluginMediaModelsShown(providerId: string, kind: PluginMediaKind, ids: string[], shown: boolean): Promise<PluginMediaModelList> {
  const result = await request<PluginMediaModelList>(`/plugin-media-providers/${encodeURIComponent(providerId)}/models/${encodeURIComponent(kind)}`, { method: "PUT", body: JSON.stringify({ ids, shown }) });
  notifyAgentModelsChanged();
  return result;
}

export async function savePluginModel3D(providerId: string, edit: PluginSave3DModel): Promise<PluginMediaModelList> {
  const result = await request<PluginMediaModelList>(`/plugin-media-providers/${encodeURIComponent(providerId)}/models/3d/definitions`, { method: "POST", body: JSON.stringify(edit) });
  notifyAgentModelsChanged();
  return result;
}

export async function removePluginModel3D(providerId: string, modelId: string, revision: string, reset = false): Promise<PluginMediaModelList> {
  const result = await request<PluginMediaModelList>(`/plugin-media-providers/${encodeURIComponent(providerId)}/models/3d/definitions/${encodeURIComponent(modelId)}`, { method: "DELETE", body: JSON.stringify({ revision, reset }) });
  notifyAgentModelsChanged();
  return result;
}

export async function updateModel3DProviderApiKey(providerId: string, apiKey: string): Promise<{ configured: boolean }> {
  const result = await request<{ configured: boolean }>(`/settings/models/providers/${encodeURIComponent(providerId)}`, { method: "PUT", body: JSON.stringify({ apiKey }) });
  notifyAgentModelsChanged();
  return result;
}

export async function updateSeedanceApiKey(providerId: string, apiKey: string): Promise<{ configured: boolean }> {
  return request(`/settings/models/providers/${encodeURIComponent(providerId)}/seedance-key`, {
    method: "PUT",
    body: JSON.stringify({ apiKey }),
  });
}

export async function updateMinimaxApiKey(providerId: string, apiKey: string): Promise<{ configured: boolean }> {
  return request(`/settings/models/providers/${encodeURIComponent(providerId)}/minimax-key`, {
    method: "PUT",
    body: JSON.stringify({ apiKey }),
  });
}

/** 图片模型由连接的提供者分组，其原因是一个提供者没有。 */
export async function listImageModelCatalog(): Promise<ImageModelCatalog> {
  return request(`/image-models/catalog?locale=${encodeURIComponent(language)}`);
}

export async function setDefaultMediaModel(usage: MediaModelUsage, model?: AgentModelRef): Promise<void> {
  const endpoint = usage === "image" ? "/image-models/default" : usage === "video" ? "/video-models/default" : usage === "3d" ? "/model3d-models/default" : `/audio-models/${usage}/default`;
  await request(endpoint, model ? { method: "PUT", body: JSON.stringify(model) } : { method: "DELETE" });
  notifyAgentModelsChanged();
}

/** kinds 智能体不会生成，除非项目为他们设置模型。 */
export async function listMediaGenerationOff(): Promise<MediaModelUsage[]> {
  return (await request<{ usages: MediaModelUsage[] }>("/media-models/off")).usages;
}

/** 关闭智能体的类；设置默认模型或自动打开。 */
export async function setMediaGenerationOff(usage: MediaModelUsage): Promise<void> {
  await request(`/media-models/${usage}/off`, { method: "PUT" });
  notifyAgentModelsChanged();
}

/** 每种都是一种模型，"关闭"，用于智能体不生成，或被忽略，以遵循全球设定。 */
export async function updateProjectMediaModelDefaults(projectId: string, defaults: MediaModelDefaults, off: readonly MediaModelUsage[] = []): Promise<ProjectState> {
  const body = { ...defaults, ...Object.fromEntries(off.map((usage) => [usage, "off"])) };
  return request(`/projects/${encodeURIComponent(projectId)}/settings/generation-models`, { method: "PUT", body: JSON.stringify(body) });
}

export async function listVideoModelCatalog(): Promise<MediaModelCatalog<VideoModel>> {
  return request("/video-models/catalog");
}

export async function listAudioModelCatalog(): Promise<AudioModelCatalog> {
  return request("/audio-models/catalog");
}

export async function listModel3DCatalog(): Promise<MediaModelCatalog<Model3DModel>> {
  return request("/model3d-models/catalog");
}

/** 预设操作为操纵的人体；空到3D 提供者建立为止。 */
export async function listModel3DAnimations(model?: AgentModelRef, options?: import("@/shared/contracts/contracts.js").Model3DOptions): Promise<Model3DAnimationAction[]> {
  const query = new URLSearchParams({ ...(model ? { provider: model.provider, id: model.id } : {}),
    ...(options?.rigModel ? { rigModel: options.rigModel } : {}), ...(options?.rigType ? { rigType: options.rigType } : {}) });
  return request(`/model3d-animations?${query}`);
}

export async function listModel3DOperations(): Promise<Model3DModel[]> { return request("/model3d-operations"); }

export async function model3DBalance(model: AgentModelRef): Promise<import("@/shared/contracts/contracts.js").Model3DBalance> {
  return request(`/model3d-balance?${new URLSearchParams({ provider: model.provider, id: model.id })}`);
}
