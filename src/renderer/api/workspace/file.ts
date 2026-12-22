import type { WorkspaceFile, WorkspaceFileContent } from "@/shared/contracts/contracts.js";
import { request } from "@/renderer/api/core/request.js";
import type { WorkspaceGitChanges, WorkspaceGitFileView } from "@/shared/project/workspace-git.js";

export async function listWorkspaceFiles(projectId: string, directory?: string): Promise<WorkspaceFile[]> {
  return request(`/projects/${projectId}/files${directory === undefined ? "" : `?directory=${encodeURIComponent(directory)}`}`);
}

export async function getWorkspaceGitChanges(projectId: string): Promise<WorkspaceGitChanges> {
  return request(`/projects/${encodeURIComponent(projectId)}/git/changes`);
}

export async function getWorkspaceGitFile(projectId: string, filePath: string): Promise<WorkspaceGitFileView> {
  return request(`/projects/${encodeURIComponent(projectId)}/git/file?path=${encodeURIComponent(filePath)}`);
}

export async function createWorkspaceEntry(projectId: string, parent: string, name: string, kind: "file" | "folder"): Promise<{ path: string }> {
  return request(`/projects/${encodeURIComponent(projectId)}/files`, { method: "POST", body: JSON.stringify({ parent, name, kind }) });
}

export async function renameWorkspaceEntry(projectId: string, filePath: string, name: string): Promise<{ path: string }> {
  return request(`/projects/${encodeURIComponent(projectId)}/files?path=${encodeURIComponent(filePath)}`, { method: "PATCH", body: JSON.stringify({ name }) });
}

export async function deleteWorkspaceEntry(projectId: string, filePath: string): Promise<void> {
  await request(`/projects/${encodeURIComponent(projectId)}/files?path=${encodeURIComponent(filePath)}`, { method: "DELETE" });
}

export async function getWorkspaceFile(projectId: string, filePath: string): Promise<WorkspaceFileContent> {
  return request(`/projects/${projectId}/files/content?path=${encodeURIComponent(filePath)}`);
}
