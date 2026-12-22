import { request } from "@/renderer/api/core/request.js";
import { notifyAgentModelsChanged } from "@/renderer/pages/settings/model-settings-events.js";
import type { AudioVoicePage } from "@/shared/media/audio.js";
import { apiUrl, runtimeHeaders } from "@/renderer/api/core/runtime.js";
import { responseError } from "@/renderer/api/core/errors.js";

export async function updateVolcengineTtsApiKey(apiKey: string): Promise<{ configured: boolean; defaultVoiceId?: string }> {
  const result = await request<{ configured: boolean; defaultVoiceId?: string }>("/settings/models/providers/volcengine-tts", {
    method: "PUT",
    body: JSON.stringify({ apiKey }),
  });
  notifyAgentModelsChanged();
  return result;
}

export async function updateElevenLabsSettings(apiKey: string): Promise<{ configured: boolean }> {
  const result = await request<{ configured: boolean }>("/settings/models/providers/elevenlabs", { method: "PUT", body: JSON.stringify({ apiKey }) });
  notifyAgentModelsChanged();
  return result;
}

export async function removeElevenLabsSettings(): Promise<void> {
  await request("/settings/models/providers/elevenlabs/credential", { method: "DELETE" });
  notifyAgentModelsChanged();
}

/** 音频提供者从其账户中列出一页声音。 */
export async function listAudioVoices(provider: string, query: { search?: string; pageToken?: string } = {}): Promise<AudioVoicePage> {
  const params = new URLSearchParams();
  if (query.search?.trim()) params.set("search", query.search.trim());
  if (query.pageToken) params.set("pageToken", query.pageToken);
  return request(`/audio-providers/${encodeURIComponent(provider)}/voices${params.size ? `?${params}` : ""}`);
}

export async function saveVolcengineTtsDefaultVoiceId(defaultVoiceId: string | null): Promise<{ configured: boolean; defaultVoiceId?: string }> {
  return request<{ configured: boolean; defaultVoiceId?: string }>("/settings/models/providers/volcengine-tts", {
    method: "PUT",
    body: JSON.stringify(defaultVoiceId ? { defaultVoiceId } : { defaultVoiceId: null }),
  });
}

export interface VolcengineTtsPreviewInput {
  /** Doubao 语音模型进行测试；语音合成未设置时。种子音频将文本读作描述。 */
  model?: "seed-tts-2.0" | "seed-audio-1.0";
  text: string;
  voiceId?: string;
  language?: string;
  style?: string;
  speed?: number;
}

export async function previewVolcengineTtsSpeech(input: VolcengineTtsPreviewInput): Promise<Blob> {
  const response = await fetch(apiUrl("/settings/models/providers/volcengine-tts/preview"), {
    method: "POST",
    headers: { "content-type": "application/json", ...runtimeHeaders() },
    body: JSON.stringify(input),
  });
  if (!response.ok) throw await responseError(response);
  return response.blob();
}

/** Doubao Speech 连接； `distinctKeys` 表示两个服务仍然使用分开保存的键。 */
export function getVolcengineTtsSettings(): Promise<{ configured: boolean; distinctKeys?: boolean; defaultVoiceId?: string }> { return request("/settings/models/providers/volcengine-tts"); }
