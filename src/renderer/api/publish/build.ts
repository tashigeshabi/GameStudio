import type { PublishProjectRequest, PublishResult } from "@/shared/contracts/contracts.js";
import { request } from "@/renderer/api/core/request.js";
import { apiUrl, projectRuntimeHeaders } from "@/renderer/api/core/runtime.js";
import { responseError } from "@/renderer/api/core/errors.js";
import type { PublishContents } from "@/shared/contracts/publish-v1.js";

export async function publishProject(projectId: string, accessToken: string, metadata: Omit<PublishProjectRequest, "accessToken">): Promise<PublishResult> {
  const body: PublishProjectRequest = { accessToken, ...metadata };
  return request(`/projects/${projectId}/publish`, { method: "POST", body: JSON.stringify(body) });
}

/** 下载游戏出版时，以在另一个网站进行主机。 */
export async function buildWebGame(projectId: string, version?: string): Promise<Blob> {
  const response = await fetch(apiUrl(`/projects/${encodeURIComponent(projectId)}/build`), {
    method: "POST",
    headers: projectRuntimeHeaders(projectId, version),
  });
  if (!response.ok) throw await responseError(response);
  return response.blob();
}

export async function getPublishContents(projectId: string): Promise<PublishContents> {
  return request(`/projects/${projectId}/publish/contents`);
}
