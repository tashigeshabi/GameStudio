import type {
  ProviderSummary,
  CustomProviderDetails,
  DiscoverProviderModelsRequest,
  DiscoveredProviderModels,
  SaveCustomProviderRequest,
  ProviderModelSettings,
  CustomProviderModel,
  Model3DDefinition,
  ModelProviderEndpointSettings,
  ResponsesTransportSettings,
  ResponsesTransportMode,
} from "@/shared/contracts/contracts.js";
import { request } from "@/renderer/api/core/request.js";
import { language } from "@/renderer/i18n.js";
import { notifyAgentModelsChanged } from "@/renderer/pages/settings/model-settings-events.js";

export async function listProviders(): Promise<ProviderSummary[]> {
  return request(`/settings/providers?locale=${encodeURIComponent(language)}`);
}

export async function setProviderEnabled(providerId: string, enabled: boolean): Promise<ProviderSummary> {
  const result = await request<ProviderSummary>(`/settings/models/providers/${encodeURIComponent(providerId)}/enabled`, { method: "PATCH", body: JSON.stringify({ enabled }) });
  notifyAgentModelsChanged();
  return result;
}

export async function getCustomProvider(providerId: string): Promise<CustomProviderDetails> {
  return request(`/settings/models/providers/${encodeURIComponent(providerId)}/custom`);
}

export async function discoverCustomProviderModels(settings: DiscoverProviderModelsRequest, signal?: AbortSignal): Promise<DiscoveredProviderModels> {
  return request("/settings/models/providers/discover", { method: "POST", body: JSON.stringify(settings), signal });
}

export async function saveCustomProvider(settings: SaveCustomProviderRequest, providerId?: string): Promise<CustomProviderDetails> {
  const result = await request<CustomProviderDetails>(providerId ? `/settings/models/providers/${encodeURIComponent(providerId)}/custom` : "/settings/models/providers/custom", { method: providerId ? "PUT" : "POST", body: JSON.stringify(settings) });
  notifyAgentModelsChanged();
  return result;
}

export async function removeProvider(providerId: string): Promise<void> {
  await request(`/settings/models/providers/${encodeURIComponent(providerId)}`, { method: "DELETE" });
  notifyAgentModelsChanged();
}

export async function refreshProviderModels(providerId: string): Promise<ProviderModelSettings> {
  const result = await request<ProviderModelSettings>(`/settings/models/providers/${encodeURIComponent(providerId)}/models/refresh`, { method: "POST" });
  notifyAgentModelsChanged();
  return result;
}

export async function getProviderModels(providerId: string): Promise<ProviderModelSettings> {
  return request(`/settings/models/providers/${encodeURIComponent(providerId)}/models`);
}

export async function setProviderModelVisibility(providerId: string, ids: string[], visible: boolean): Promise<ProviderModelSettings> {
  const result = await request<ProviderModelSettings>(`/settings/models/providers/${encodeURIComponent(providerId)}/models/visibility`, { method: "PUT", body: JSON.stringify({ ids, visible }) });
  notifyAgentModelsChanged();
  return result;
}

export async function addCustomProviderModel(providerId: string, model: CustomProviderModel | Model3DDefinition): Promise<ProviderModelSettings> {
  const result = await request<ProviderModelSettings>(`/settings/models/providers/${encodeURIComponent(providerId)}/models/custom`, { method: "POST", body: JSON.stringify(model) });
  notifyAgentModelsChanged();
  return result;
}

export async function updateProviderModel3D(providerId: string, model: Model3DDefinition): Promise<ProviderModelSettings> {
  const result = await request<ProviderModelSettings>(`/settings/models/providers/${encodeURIComponent(providerId)}/models/${encodeURIComponent(model.id)}`, { method: "PUT", body: JSON.stringify(model) });
  notifyAgentModelsChanged();
  return result;
}

export async function resetProviderModel3D(providerId: string, modelId: string): Promise<ProviderModelSettings> {
  const result = await request<ProviderModelSettings>(`/settings/models/providers/${encodeURIComponent(providerId)}/models/${encodeURIComponent(modelId)}/overrides`, { method: "DELETE" });
  notifyAgentModelsChanged();
  return result;
}

export async function removeCustomProviderModel(providerId: string, modelId: string): Promise<ProviderModelSettings> {
  const result = await request<ProviderModelSettings>(`/settings/models/providers/${encodeURIComponent(providerId)}/models/custom/${encodeURIComponent(modelId)}`, { method: "DELETE" });
  notifyAgentModelsChanged();
  return result;
}

export async function getOpenAIEndpointSettings(): Promise<ModelProviderEndpointSettings> {
  return request("/settings/models/providers/openai/endpoint");
}

export async function getResponsesTransport(provider: string): Promise<ResponsesTransportSettings> {
  return request(`/settings/models/providers/${encodeURIComponent(provider)}/transport`);
}

export async function updateResponsesTransport(provider: string, mode: ResponsesTransportMode): Promise<ResponsesTransportSettings> {
  return request(`/settings/models/providers/${encodeURIComponent(provider)}/transport`, { method: "PUT", body: JSON.stringify({ mode }) });
}

export async function updateOpenAIEndpointSettings(baseUrl: string): Promise<ModelProviderEndpointSettings> {
  return request("/settings/models/providers/openai/endpoint", {
    method: "PUT",
    body: JSON.stringify({ baseUrl }),
  });
}
