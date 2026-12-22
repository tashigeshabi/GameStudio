import { apiUrl, runtimeHeaders, projectRuntimeHeaders } from "@/renderer/api/core/runtime.js";
import { responseError } from "@/renderer/api/core/errors.js";
import type { ProjectCoverState, ProjectCoverMode, ProjectAppearance, ProjectState } from "@/shared/contracts/contracts.js";
import { request } from "@/renderer/api/core/request.js";

export async function getProjectCover(projectId: string): Promise<Blob | undefined> {
  const response = await fetch(apiUrl(`/projects/${projectId}/cover`), { headers: runtimeHeaders() });
  if (response.status === 404) return undefined;
  if (!response.ok) throw await responseError(response);
  return response.blob();
}

export async function getProjectCoverState(projectId: string): Promise<ProjectCoverState> {
  return request(`/projects/${projectId}/cover/state`);
}

export async function setProjectCover(projectId: string, cover: Blob, source: ProjectCoverMode = "custom"): Promise<void> {
  const suffix = source === "auto" ? "?source=auto" : "";
  const response = await fetch(apiUrl(`/projects/${projectId}/cover${suffix}`), {
    method: "PUT",
    headers: { "content-type": "image/webp", ...projectRuntimeHeaders(projectId) },
    body: cover,
  });
  if (!response.ok) throw await responseError(response);
}

export async function setProjectCoverMode(projectId: string, mode: ProjectCoverMode): Promise<void> {
  await request(`/projects/${projectId}/cover/state`, { method: "PUT", body: JSON.stringify({ mode }) });
}

export async function setProjectAppearance(projectId: string, appearance: Omit<ProjectAppearance, "logo">): Promise<ProjectState> {
  return request(`/projects/${projectId}/appearance`, { method: "PUT", body: JSON.stringify(appearance) });
}

export async function getProjectLogo(projectId: string): Promise<Blob | undefined> {
  const response = await fetch(apiUrl(`/projects/${projectId}/logo`), { headers: runtimeHeaders() });
  if (response.status === 404) return undefined;
  if (!response.ok) throw await responseError(response);
  return response.blob();
}

export async function setProjectLogo(projectId: string, logo: Blob | undefined): Promise<ProjectState> {
  const response = await fetch(apiUrl(`/projects/${projectId}/logo`), logo
    ? { method: "PUT", headers: { "content-type": "image/webp", ...projectRuntimeHeaders(projectId) }, body: logo }
    : { method: "DELETE", headers: projectRuntimeHeaders(projectId) });
  if (!response.ok) throw await responseError(response);
  return response.json() as Promise<ProjectState>;
}
