import type { CreateProjectRequest, ProjectState, ProjectRunSettings } from "@/shared/contracts/contracts.js";
import { request } from "@/renderer/api/core/request.js";
import { saveNewGameLayout } from "@/renderer/layouts/workspace-layout.js";
import { ipcError } from "@/renderer/api/core/errors.js";
import { composerDrafts } from "@/renderer/features/chat/composer-drafts.js";
import { forgetLastProject } from "@/renderer/pages/settings/general-preferences.js";

export async function createProject(input: CreateProjectRequest = {}): Promise<ProjectState> {
  const project = await request<ProjectState>("/projects", { method: "POST", body: JSON.stringify(input) });
  saveNewGameLayout(project);
  return project;
}

/** 选择打开名称的目录类型，如新项目对话框列出类型；不加表示时无。 */
export async function getProjectFolderType(workspacePath: string): Promise<{ type?: string }> {
  return request("/projects/folder-type", { method: "POST", body: JSON.stringify({ workspacePath }) });
}

export async function listProjects(): Promise<ProjectState[]> {
  return request("/projects");
}

export async function renameProject(projectId: string, name: string): Promise<ProjectState> {
  return request(`/projects/${projectId}`, { method: "PATCH", body: JSON.stringify({ name }) });
}

export async function updateProjectRunSettings(projectId: string, input: ProjectRunSettings): Promise<ProjectState> {
  return request(`/projects/${projectId}/settings/run`, {
    method: "PUT",
    body: JSON.stringify(input),
  });
}

export async function duplicateProject(projectId: string): Promise<ProjectState> {
  return request(`/projects/${projectId}/duplicate`, { method: "POST" });
}

/** 删除项目是否保存其文件：桌面应用将 Project 的自带副本放入回收站中。 */
export function projectRemovalKeepsFiles(): boolean {
  return typeof window !== "undefined" && typeof window.ohMyGameDesktop?.removeProject === "function";
}

/**
 * 将一个项目从 Project 中取出。在桌面应用中，任何内容都不会被删除：选择的目录会保留， Project 存储中的项目会转到回收站。在其他地方， Project 存储中的项目会被删除。
 */
export async function deleteProject(projectId: string): Promise<void> {
  const remove = window.ohMyGameDesktop?.removeProject;
  if (remove) await remove(projectId).catch((cause: unknown) => { throw ipcError(cause); });
  else await request(`/projects/${projectId}`, { method: "DELETE" });
  composerDrafts.deleteProject(projectId);
  forgetLastProject(projectId);
}

/** 设置 → 一般 → 项目位置；无位置表示 Project 的自存。 */
export async function getProjectLocation(): Promise<{ location?: string; storage?: string }> {
  return request("/settings/project-location");
}

export async function setProjectLocation(location: string | undefined): Promise<{ location?: string; storage?: string }> {
  return request("/settings/project-location", { method: "PUT", body: JSON.stringify({ location: location ?? null }) });
}

export async function getProject(projectId: string): Promise<ProjectState> {
  return request(`/projects/${projectId}`);
}
