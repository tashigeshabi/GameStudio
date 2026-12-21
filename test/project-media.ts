import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ToolMediaFiles } from "../src/daemon/services/tools.js";
import { getWorkspaceMedia } from "../src/daemon/modules/project/workspace.js";

/**
 * 一个项目的媒体作为一个工具读取其参考文献： `files` 写到 `directory` 的目录中，由他们在项目 `project` 中的路径找到。
 */
export async function projectMedia(directory: string, files: Record<string, Uint8Array>): Promise<ToolMediaFiles> {
  const folder = path.join(directory, "project");
  await mkdir(folder, { recursive: true });
  for (const [name, contents] of Object.entries(files)) await writeFile(path.join(folder, name), contents);
  return async (projectId, filePath) => {
    if (projectId !== "project") throw new Error("Project not found");
    const media = await getWorkspaceMedia(folder, filePath);
    return { name: path.basename(media.relativePath), absolutePath: media.absolutePath, mediaType: media.mediaType, contentType: media.contentType, size: media.size };
  };
}
