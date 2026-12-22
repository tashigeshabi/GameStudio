import { stat } from "node:fs/promises";
import path from "node:path";
import type { CanvasAssetCatalogEntry, UnavailableCanvasAsset } from "@/shared/canvas/canvas-assets.js";
import type { ProjectAsset, ProjectAssets } from "@/shared/project/project-assets.js";
import type { ProjectManager } from "@/daemon/modules/project/project.service.js";
import type { ProjectState } from "@/shared/contracts/contracts.js";
import { getWorkspaceMedia } from "@/daemon/modules/project/workspace.js";
import { projectAssetAt, readProjectAssets, registerProjectAsset } from "@/daemon/modules/project/project-assets.js";
import type { ToolMediaFiles } from "@/daemon/services/tools.js";
import { readMediaDimensions } from "@/daemon/modules/media/media-dimensions.js";
import { CanvasError } from "./canvas-files.js";

/** 一个项目的媒体文件作为工具读取，项目记录了3D模型的内容，比如它面对的是什么。 */
export function projectToolMedia(projects: Pick<ProjectManager, "get">): ToolMediaFiles {
  return async (projectId, filePath) => {
    const project = projects.get(projectId);
    if (!project) throw new Error("Project not found");
    const media = await getWorkspaceMedia(project.workspacePath, filePath);
    const model3d = media.mediaType === "model"
      ? projectAssetAt((await readProjectAssets(project.workspacePath).catch(() => undefined))?.assets ?? {}, media.relativePath)?.[1].model3d
      : undefined;
    return { name: path.basename(media.relativePath), absolutePath: media.absolutePath, mediaType: media.mediaType, contentType: media.contentType, size: media.size, ...(model3d ? { model3d } : {}) };
  };
}

/** 每个素材都必须记录一个板名；一个已经命名的旧板名在记录消失时仍然可以编辑。 */
export function requireCanvasAssets(registry: ProjectAssets, ids: readonly string[], existingIds: readonly string[] = []): void {
  for (const id of new Set(ids)) {
    if (!registry.assets[id] && !existingIds.includes(id)) throw new CanvasError(`Asset ${id} is not recorded in .ohmygame/assets.json`);
  }
}

/** 向项目添加媒体文件，返回其ID。 */
export async function addCanvasAsset(
  project: ProjectState,
  projects: Pick<ProjectManager, "addMedia">,
  name: string,
  source: { file: string } | { bytes: Uint8Array },
  details: Pick<ProjectAsset, "description" | "prompt" | "audio" | "model3d"> & {
    origin?: "generated" | "imported";
    /** 更小的图片文件，例如3D模型的。 */
    preview?: { bytes: Uint8Array; extension: "png" | "jpg" };
  } = {},
): Promise<{ id: string; asset: ProjectAsset }> {
  const { description, ...media } = details;
  // 无法读取的记录会让文件没有被记录，所以没有复制到其中。
  await readProjectAssets(project.workspacePath);
  const file = await projects.addMedia(project.id, name, source, media);
  return registerProjectAsset(project.workspacePath, { name: path.basename(file), path: file, ...(description ? { description } : {}) });
}

export async function canvasAssetCatalog(workspace: string, registry: ProjectAssets, ids: readonly string[] = Object.keys(registry.assets)): Promise<CanvasAssetCatalogEntry[]> {
  return Promise.all([...new Set(ids)].map(async (id) => {
    const asset = registry.assets[id];
    if (!asset) throw new CanvasError(`Asset ${id} is not recorded in .ohmygame/assets.json`);
    try {
      return await resolveCanvasAsset(workspace, id, asset);
    } catch (cause) { throw new CanvasError(`.ohmygame/assets.json /assets/${id}/path: ${cause instanceof Error ? cause.message : String(cause)}`); }
  }));
}

export async function inspectCanvasAssets(workspace: string, registry: ProjectAssets): Promise<{ assets: CanvasAssetCatalogEntry[]; unavailableAssets: UnavailableCanvasAsset[] }> {
  const results = await Promise.all(Object.entries(registry.assets).map(async ([id, asset]) => {
    try { return { asset: await resolveCanvasAsset(workspace, id, asset) }; }
    catch (cause) {
      const status = (cause as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "unavailable";
      return { issue: { ...asset, id, status, message: cause instanceof Error ? cause.message : String(cause) } satisfies UnavailableCanvasAsset };
    }
  }));
  return { assets: results.flatMap((result) => result.asset ? [result.asset] : []), unavailableAssets: results.flatMap((result) => result.issue ? [result.issue] : []) };
}

async function resolveCanvasAsset(workspace: string, id: string, asset: ProjectAsset): Promise<CanvasAssetCatalogEntry> {
  const file = await getWorkspaceMedia(workspace, asset.path), info = await stat(file.absolutePath);
  const dimensions = file.mediaType === "image" || file.mediaType === "video" ? await readMediaDimensions(file.absolutePath) : undefined;
  return { ...asset, id, contentType: file.contentType, mediaType: file.mediaType, size: info.size, createdAt: info.mtime.toISOString(), ...dimensions };
}
