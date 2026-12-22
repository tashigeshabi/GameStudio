import type { ProjectState } from "@/shared/contracts/contracts.js";
import { projectRemovalKeepsFiles } from "@/renderer/api/api.js";
import { t } from "@/renderer/i18n.js";

/**
 * 将项目从 OhMyGame 中取出确认，及其文件发生的情况：个人选择的目录会保留；在桌面应用中， OhMyGame 存储中的项目会转到回收站；其它地方会被删除。
 */
export function projectRemoval(project: ProjectState): { title: string; description: string; deletes: boolean } {
  const title = t("projects.removeTitle", { name: project.name });
  if (project.workspaceLocation === "external") return { title, description: t("projects.removeKeepsFolder", { path: project.workspacePath }), deletes: false };
  if (projectRemovalKeepsFiles()) {
    const recycleBin = typeof window !== "undefined" && window.ohMyGameDesktop?.platform === "win32";
    return { title, description: t(recycleBin ? "projects.removeToRecycleBin" : "projects.removeToTrash"), deletes: false };
  }
  return { title, description: t("projects.removeDeletes"), deletes: true };
}
