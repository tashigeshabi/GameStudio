import { workspaceVersion, assertWorkspaceVersion } from "@/renderer/features/workspace/workspace-version.js";
import { bodyError } from "@/renderer/api/core/errors.js";
import { buildWebGame } from "@/renderer/api/publish/build.js";
import { exportProject } from "@/renderer/api/project/archive.js";

/**
 * 保存一个项目的归档，或者它的网页构建，作为 `fileName`。桌面应用在到达时将其写入磁盘，所以一个大型项目既保存一个小项目，也保存一个小项目；一个浏览器首先下载它。如果被请求人取消保存，则决定给 false。
 */
export async function saveProjectDownload(kind: "project" | "web", projectId: string, fileName: string, version?: string): Promise<boolean> {
  const save = window.ohMyGameDesktop?.saveServiceDownload;
  if (save) {
    const route = `/projects/${encodeURIComponent(projectId)}/${kind === "web" ? "build" : "export"}`;
    const current = version ?? workspaceVersion(projectId);
    assertWorkspaceVersion(projectId, current);
    const result = await save(route, current, fileName);
    if (result.status === "refused") throw bodyError(result.code, result.body);
    return result.status === "saved";
  }
  const file = kind === "web" ? await buildWebGame(projectId, version) : await exportProject(projectId, version);
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
  return true;
}
