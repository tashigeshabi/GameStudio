import type {
  LibraryUploadMediaType,
  LibrarySource,
  LibrarySourceSearchRequest,
  LibrarySourceResults,
  LibrarySourceItem,
} from "@/shared/contracts/contracts.js";
import { request } from "@/renderer/api/core/request.js";
import type { CanvasAssetCatalogEntry } from "@/shared/canvas/canvas-assets.js";
import { apiUrl, runtimeHeaders } from "@/renderer/api/core/runtime.js";
import { responseError } from "@/renderer/api/core/errors.js";
import { language } from "@/renderer/i18n.js";

/** 从此计算机中添加一个介质文件到项目的介质，返回其路径。 */
export async function uploadProjectMedia(projectId: string, file: File, mediaType: LibraryUploadMediaType): Promise<{ path: string }> {
  return request(`/projects/${encodeURIComponent(projectId)}/media?${new URLSearchParams({ name: file.name, mediaType })}`, {
    method: "POST",
    headers: { "content-type": "application/octet-stream" },
    body: file,
  });
}

/** 将项目中的媒体文件复制到项目媒体中，无论是这样还是那样。 */
export async function copyProjectMedia(projectId: string, from: { projectId: string; path: string }): Promise<{ path: string }> {
  return request(`/projects/${encodeURIComponent(projectId)}/media/copy`, { method: "POST", body: JSON.stringify(from) });
}

/** 从此计算机中将媒体文件添加到项目及其画布中。 */
export async function addCanvasMedia(projectId: string, file: File, mediaType: LibraryUploadMediaType): Promise<CanvasAssetCatalogEntry> {
  return request(`/projects/${encodeURIComponent(projectId)}/canvas/assets?${new URLSearchParams({ name: file.name, mediaType })}`, {
    method: "POST",
    headers: { "content-type": "application/octet-stream" },
    body: file,
  });
}

/** 将一个项目的媒体文件放在画布上：这个项目的一个是现在的，另一个项目是复制的。 */
export async function addCanvasMediaFromProject(projectId: string, from: { projectId: string; path: string }): Promise<CanvasAssetCatalogEntry> {
  return request(`/projects/${encodeURIComponent(projectId)}/canvas/assets/media`, { method: "POST", body: JSON.stringify(from) });
}

/** 复制一个不是文档、表格或媒体素材的文件到项目，并与其介质（`.ohmygame/media/files/`）相邻。 */
export async function importCanvasFile(projectId: string, file: File, directory?: string): Promise<{ path: string }> {
  return request(`/projects/${encodeURIComponent(projectId)}/canvas/files?${new URLSearchParams({ name: file.name, ...(directory ? { directory } : {}) })}`, {
    method: "POST",
    headers: { "content-type": "application/octet-stream" },
    body: file,
  });
}

/** 创建在画布填充中导入的目录，并附带项目媒体；重复名称获得后缀。 */
export async function createCanvasImportFolder(projectId: string, name: string): Promise<{ path: string }> {
  return request(`/projects/${encodeURIComponent(projectId)}/canvas/folders`, { method: "POST", body: JSON.stringify({ name }) });
}

export function modelThumbnailQuery(projectId: string, path: string, large: boolean): string {
  const query = new URLSearchParams({ project: projectId, path });
  query.set("size", large ? "large" : "small");
  return query.toString();
}

export async function getModelThumbnail(query: string, signal: AbortSignal): Promise<{ version?: string; image?: Blob }> {
  const response = await fetch(apiUrl("/model-thumbnails?" + query), { headers: runtimeHeaders(), signal });
  if (!response.ok) throw await responseError(response);
  if (!response.headers.get("content-type")?.startsWith("image/png")) return response.json();
  return { image: await response.blob(), version: response.headers.get("etag")?.replaceAll('"', "") };
}

export async function saveModelThumbnail(query: string, version: string, image: Blob): Promise<void> {
  const response = await fetch(apiUrl("/model-thumbnails?" + query + "&version=" + encodeURIComponent(version)), {
    method: "PUT", headers: { ...runtimeHeaders(), "content-type": "application/octet-stream" }, body: image,
  });
  if (!response.ok) throw await responseError(response);
}

/** 项目中插件的素材来源，显示为素材中的标签。 */
export async function listLibrarySources(projectId: string): Promise<LibrarySource[]> {
  return request(`/projects/${encodeURIComponent(projectId)}/asset-sources?locale=${encodeURIComponent(language)}`);
}

export async function searchLibrarySource(projectId: string, search: LibrarySourceSearchRequest, signal?: AbortSignal): Promise<LibrarySourceResults> {
  return request(`/projects/${encodeURIComponent(projectId)}/asset-sources/search`, { method: "POST", body: JSON.stringify(search), ...(signal ? { signal } : {}) });
}

/**
 * 将一个来源的结果下载到项目媒体，其信用值为 CREDITS.md，。
 */
export async function addSourceItemToProject(projectId: string, source: string, item: Pick<LibrarySourceItem, "id" | "mediaType" | "author" | "license" | "url">): Promise<{ path: string; name: string }> {
  const { id, mediaType, author, license, url } = item;
  return request(`/projects/${encodeURIComponent(projectId)}/assets/source`, { method: "POST", body: JSON.stringify({ source, id, mediaType, ...(author ? { author } : {}), ...(license ? { license } : {}), ...(url ? { url } : {}) }) });
}

export async function getConversationImage(url: string, signal?: AbortSignal): Promise<Blob> {
  if (!/^\/projects\/[^/]+\/conversation-images\/[a-f0-9]{64}\.(png|jpg|webp|gif)$/.test(url)) {
    throw new Error("Invalid conversation image reference");
  }
  const response = await fetch(apiUrl(url), { headers: runtimeHeaders(), signal });
  if (!response.ok) throw await responseError(response);
  return response.blob();
}

export async function getWorkspaceAsset(projectId: string, filePath: string, signal?: AbortSignal, thumbnail?: "tile"): Promise<Blob> {
  const response = await fetch(apiUrl(`/projects/${projectId}/files/raw?path=${encodeURIComponent(filePath)}${thumbnail ? "&thumbnail=tile" : ""}`), {
    headers: runtimeHeaders(),
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) throw await responseError(response);
  // 瓷砖只消耗图片，即使服务用原始视频回答。
  if (thumbnail && response.headers.get("content-type")?.startsWith("video/")) {
    await response.body?.cancel();
    return new Blob();
  }
  return response.blob();
}
