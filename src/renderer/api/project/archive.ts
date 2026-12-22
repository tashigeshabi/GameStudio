import { apiUrl, projectRuntimeHeaders, runtimeHeaders } from "@/renderer/api/core/runtime.js";
import { responseError } from "@/renderer/api/core/errors.js";
import { t } from "@/renderer/i18n.js";
import type { ProjectState } from "@/shared/contracts/contracts.js";
import { PROJECT_ARCHIVE_CONTENT_TYPE } from "@/shared/project/project-archive.js";

/** 下载项目作为导入为新项目的档案。 */
export async function exportProject(projectId: string, version?: string): Promise<Blob> {
  const response = await fetch(apiUrl(`/projects/${encodeURIComponent(projectId)}/export`), {
    method: "POST",
    headers: projectRuntimeHeaders(projectId, version),
  });
  if (!response.ok) throw await responseError(response);
  return response.blob();
}

/**
 * 早期版本的项目文件名称：其文件名称不含 `.zip`，故事导出后缀为"(项目)"后缀，以两种语言中的任何一种添加。
 */
export function archiveProjectName(fileName: string): string {
  let name = fileName.replace(/\.zip$/i, "");
  for (const lng of ["en", "zh-CN"]) {
    const suffix = ` (${t("canvasSettings.projectFileSuffix", { lng })})`;
    if (name.endsWith(suffix)) {
      name = name.slice(0, -suffix.length);
      break;
    }
  }
  return name.slice(0, 255);
}

/** 从归档创建新项目，将文件流到运行时间。 */
export async function importProject(file: File): Promise<ProjectState> {
  // 命名一个来自先前版本的项目文件，它没有显示。
  const query = new URLSearchParams({ name: archiveProjectName(file.name) });
  const response = await fetch(apiUrl(`/projects/import?${query}`), {
    method: "POST",
    headers: { "content-type": PROJECT_ARCHIVE_CONTENT_TYPE, ...runtimeHeaders() },
    body: file,
  });
  if (!response.ok) throw await responseError(response);
  return response.json() as Promise<ProjectState>;
}
