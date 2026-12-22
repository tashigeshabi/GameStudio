import { request } from "@/renderer/api/core/request.js";
import type { ProjectState, ProjectRunSettings } from "@/shared/contracts/contracts.js";
import type { GameTuningState, GameTuningScalar } from "@/shared/contracts/game-tuning.js";

/**
 * 启动项目的预览，或者重用运行中的预览。 `background` 是用于应用本身的工作，作为缩略语：它不计为从其他地方启动项目的人，所以这样的项目回答 `PROJECT_NOT_STARTED`。
 */
export async function ensureProjectPreview(projectId: string, { background = false }: { background?: boolean } = {}): Promise<{ url: string; title: string }> {
  return request(`/projects/${encodeURIComponent(projectId)}/preview?reuse=1${background ? "&background=1" : ""}`, { method: "POST" });
}

export async function startPreview(projectId: string, reinstall = false): Promise<{ url: string }> {
  return request(`/projects/${projectId}/preview${reinstall ? "?reinstall=1" : ""}`, { method: "POST" });
}

export async function stopPreview(projectId: string): Promise<{ preview: ProjectState["preview"] }> {
  return request(`/projects/${projectId}/preview`, { method: "DELETE" });
}

export async function acquirePreview(projectId: string, leaseId: string, automatic = false, paused = false): Promise<void> {
  await request(`/projects/${projectId}/preview/leases/${leaseId}`, { method: "PUT", body: JSON.stringify({ automatic, paused }) });
}

export function getGameTuning(projectId: string): Promise<GameTuningState> {
  return request(`/projects/${projectId}/tuning`);
}

/** 传递值到运行中的游戏，而不保存它们； null 返回到保存的内容。 */
export function setGameTuningDraft(projectId: string, values: Record<string, GameTuningScalar | null>): Promise<GameTuningState> {
  return request(`/projects/${projectId}/tuning/draft`, { method: "PUT", body: JSON.stringify({ values }) });
}

export function saveGameTuning(projectId: string): Promise<{ state: GameTuningState; changeId?: string }> {
  return request(`/projects/${projectId}/tuning/save`, { method: "POST" });
}

/** 将预览页的下击键转换为 `preview.picked` 事件，或停止此操作。 */
export async function setPreviewPicking(projectId: string, client: string, active: boolean): Promise<void> {
  await request(`/projects/${projectId}/preview/picking`, { method: "PUT", body: JSON.stringify({ client, active }) });
}

export async function releasePreview(projectId: string, leaseId: string): Promise<void> {
  await request(`/projects/${projectId}/preview/leases/${leaseId}`, { method: "DELETE" });
}

export async function inspectProjectPreview(projectId: string, settings: ProjectRunSettings): Promise<{ mode?: string; manager?: string; source?: string; error?: string }> {
  return request(`/projects/${projectId}/preview/inspect`, { method: "POST", body: JSON.stringify(settings) });
}

/** 打开项目游戏人物页中的游戏板地图； null 关闭。 */
export async function setPreviewInputMap(projectId: string, map: import("@/shared/preview/preview-input.js").GamepadKeyMap | null): Promise<void> {
  await request(`/projects/${encodeURIComponent(projectId)}/preview/input-map`, { method: "PUT", body: JSON.stringify({ map }) });
}
