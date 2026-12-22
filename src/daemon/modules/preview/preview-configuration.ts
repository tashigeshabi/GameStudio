import { realpath } from "node:fs/promises";
import type { ProjectState } from "@/shared/contracts/contracts.js";
import { resolvePreviewWorkspace } from "@/daemon/modules/project/project.service.js";
import { previewDependencyDirectory } from "./preview-launch.js";
import {
  resolvePackageManager,
  resolvePackageManagerExecutable,
} from "@/daemon/services/package-manager.js";
import { projectProcessEnvironment } from "@/daemon/modules/project/project-process.js";

/** 读取环境时不安装依赖性或启动项目代码。 */
export async function inspectPreviewConfiguration(
  project: ProjectState,
): Promise<{
  mode?: string;
  manager?: string;
  source?: string;
  error?: string;
}> {
  try {
    const workspace = await resolvePreviewWorkspace(project);
    if (!workspace.runnable)
      return { mode: workspace.mode, error: workspace.error };
    if (workspace.mode !== "script") return { mode: workspace.mode };
    const directory = await previewDependencyDirectory(
      await realpath(project.workspacePath),
      workspace.absolutePath,
    );
    const { manager, source } = await resolvePackageManager(
      directory,
      project.packageManager,
    );
    try {
      await resolvePackageManagerExecutable(
        manager,
        projectProcessEnvironment(),
      );
    } catch (cause) {
      return {
        mode: "script",
        manager,
        source,
        error: (cause as Error).message,
      };
    }
    return { mode: "script", manager, source };
  } catch (cause) {
    return { error: (cause as Error).message };
  }
}
