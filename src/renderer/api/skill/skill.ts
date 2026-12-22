import type {
  SkillsView,
  InstallSkillsRequest,
  InspectSkillsResult,
  InstallSkillsResult,
  InstalledSkill,
  SkillFileEntry,
} from "@/shared/agent/skills.js";
import { request } from "@/renderer/api/core/request.js";
import { apiUrl, runtimeHeaders } from "@/renderer/api/core/runtime.js";
import { responseError } from "@/renderer/api/core/errors.js";

/** 安装技能：每个项目，以及每个项目自己的。请参看 docs/skills.md. */
export function listSkills(): Promise<SkillsView> {
  return request("/skills?projects=all");
}

/** 技能项目智能体得到的：每个项目，每个 `on` 或关闭这里，以及项目自己的。 */
export function listProjectSkills(projectId: string): Promise<SkillsView> {
  return request(`/skills?project=${encodeURIComponent(projectId)}`);
}

/** 技能会去的地方：每个项目，或者一个项目。 */
export type SkillTarget = { scope: "global" } | { scope: "project"; project: string };

export function inspectSkills(source: InstallSkillsRequest["source"], target: SkillTarget): Promise<InspectSkillsResult> {
  return request("/skills/inspect", { method: "POST", body: JSON.stringify({ source, ...target }) });
}

export function installSkills(source: InstallSkillsRequest["source"], target: SkillTarget, options: { names?: string[]; replace?: boolean } = {}): Promise<InstallSkillsResult> {
  return request("/skills", { method: "POST", body: JSON.stringify({ source, ...target, ...options }) });
}

function skillArchiveQuery(file: File, target: SkillTarget, replace?: boolean, names?: string[]): string {
  const query = new URLSearchParams({ scope: target.scope, name: file.name });
  if (target.scope === "project") query.set("project", target.project);
  if (replace) query.set("replace", "true");
  for (const name of names ?? []) query.append("names", name);
  return query.toString();
}

export function inspectSkillArchive(file: File, target: SkillTarget): Promise<InspectSkillsResult> {
  return request(`/skills/archive/inspect?${skillArchiveQuery(file, target)}`, { method: "POST", body: file, headers: { "content-type": "application/zip" } });
}

export function installSkillArchive(file: File, target: SkillTarget, options: { names?: string[]; replace?: boolean } = {}): Promise<InstallSkillsResult> {
  return request(`/skills/archive?${skillArchiveQuery(file, target, options.replace, options.names)}`, { method: "POST", body: file, headers: { "content-type": "application/zip" } });
}

const skillPath = (skill: Pick<InstalledSkill, "scope" | "name">) => `/skills/${skill.scope}/${encodeURIComponent(skill.name)}`;

const skillProject = (project: string | undefined, prefix: "?" | "&") => project ? `${prefix}project=${encodeURIComponent(project)}` : "";

export function removeSkill(skill: Pick<InstalledSkill, "scope" | "name">, project?: string): Promise<void> {
  return request(`${skillPath(skill)}${skillProject(project, "?")}`, { method: "DELETE" });
}

/** 至别范围： `project` 即是去处，或从何而来。 */
export function moveSkill(skill: Pick<InstalledSkill, "scope" | "name">, project: string): Promise<InstalledSkill> {
  return request(`${skillPath(skill)}/move`, { method: "POST", body: JSON.stringify({ project }) });
}

export function setProjectSkillOn(projectId: string, name: string, on: boolean): Promise<SkillsView> {
  return request(`/projects/${encodeURIComponent(projectId)}/skills/${encodeURIComponent(name)}`, { method: "PUT", body: JSON.stringify({ on }) });
}

export function listSkillFiles(skill: Pick<InstalledSkill, "scope" | "name">, project?: string): Promise<{ entries: SkillFileEntry[]; truncated: boolean }> {
  return request(`${skillPath(skill)}/files${skillProject(project, "?")}`);
}

export async function readSkillFile(skill: Pick<InstalledSkill, "scope" | "name">, project: string | undefined, file: string, signal?: AbortSignal): Promise<Blob> {
  const response = await fetch(apiUrl(`${skillPath(skill)}/file?path=${encodeURIComponent(file)}${skillProject(project, "&")}`), {
    headers: runtimeHeaders(),
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) throw await responseError(response);
  return response.blob();
}
