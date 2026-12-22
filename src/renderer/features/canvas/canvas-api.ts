import type { CanvasTableDetail, CanvasTableGenerationRequest, CanvasTableGenerationResponse } from "@/shared/canvas/canvas-table.js";
import type { AgentModelRef, AssetCanvasTextGenerationResponse, AssetCanvasTextGenerationSource, TextEffort, ToolJob } from "@/shared/contracts/contracts.js";
import type { CanvasDocumentDetail, CanvasDocumentGenerationRequest, CanvasDocumentGenerationResponse } from "@/shared/canvas/canvas-document.js";
import type { CanvasBoardDetail, CanvasNodeVersion, CanvasWorkspaceDetail, CanvasWorkspaceIndex } from "@/shared/canvas/canvas-workspace.js";
import type { CanvasAssetCatalogEntry } from "@/shared/canvas/canvas-assets.js";
import type { CanvasMediaOperation } from "@/shared/media/media-tools.js";
import type { CanvasOp } from "@/shared/canvas-core/ops.js";
import { request } from "@/renderer/api/api.js";
import type { WorkspaceRequestInit } from "@/renderer/features/workspace/workspace-version.js";
import { t } from "@/renderer/i18n.js";

const base = (projectId: string) => `/projects/${encodeURIComponent(projectId)}/canvas`;
const query = (documentId?: string) => documentId ? `?documentId=${encodeURIComponent(documentId)}` : "";
export function getCanvasWorkspace(id: string): Promise<CanvasWorkspaceDetail>;
export function getCanvasWorkspace(id: string, knownRevision: string): Promise<CanvasWorkspaceDetail | undefined>;
export function getCanvasWorkspace(id: string, knownRevision?: string): Promise<CanvasWorkspaceDetail | undefined> {
  return canvasRequest(`${base(id)}/workspace` + (knownRevision ? `?knownRevision=${encodeURIComponent(knownRevision)}` : ""));
}
export const setMainCanvasDocument = (id: string, documentId: string, version?: string): Promise<void> => canvasRequest(`${base(id)}/main-document`, { method: "PUT", body: JSON.stringify({ documentId }), workspaceVersion: version });
export function getCanvasBoard(id: string, boardId: string): Promise<CanvasBoardDetail>;
export function getCanvasBoard(id: string, boardId: string, knownRevision: string): Promise<CanvasBoardDetail | undefined>;
export function getCanvasBoard(id: string, boardId: string, knownRevision?: string): Promise<CanvasBoardDetail | undefined> {
  return canvasRequest(`${base(id)}/boards/${encodeURIComponent(boardId)}` + (knownRevision ? `?knownRevision=${encodeURIComponent(knownRevision)}` : ""));
}
export const saveCanvasBoard = (id: string, detail: CanvasBoardDetail, version?: string): Promise<CanvasBoardDetail> => canvasRequest(`${base(id)}/boards/${encodeURIComponent(detail.board.id)}`, { method: "PUT", body: JSON.stringify(detail), workspaceVersion: version });
/** 将操作应用到一个板上； `batch` 在事件上命名它们，这样它们的发送者就可以将它们分解。 */
export const sendCanvasOps = (id: string, boardId: string, ops: readonly CanvasOp[], batch: string, version?: string): Promise<{ from: string; revision: string }> => canvasRequest(`${base(id)}/boards/${encodeURIComponent(boardId)}/ops`, { method: "POST", body: JSON.stringify({ ops, batch }), workspaceVersion: version });
export const saveCanvasBoardView = (id: string, boardId: string, view: { x: number; y: number; zoom: number }): Promise<void> => canvasRequest(`${base(id)}/boards/${encodeURIComponent(boardId)}/view`, { method: "PUT", body: JSON.stringify(view) });
export const createCanvasBoard = (id: string, name: string, version?: string): Promise<CanvasWorkspaceIndex> => canvasRequest(`${base(id)}/boards`, { method: "POST", body: JSON.stringify({ name }), workspaceVersion: version });
export const changeCanvasBoard = (id: string, boardId: string, patch: { name?: string; direction?: number }, version?: string): Promise<CanvasWorkspaceIndex> => canvasRequest(`${base(id)}/boards/${encodeURIComponent(boardId)}`, { method: "PATCH", body: JSON.stringify(patch), workspaceVersion: version });
export const deleteCanvasBoard = (id: string, boardId: string, version?: string): Promise<CanvasWorkspaceIndex> => canvasRequest(`${base(id)}/boards/${encodeURIComponent(boardId)}`, { method: "DELETE", workspaceVersion: version });
export const createCanvasDocument = (id: string, title: string, version?: string): Promise<CanvasDocumentDetail> => canvasRequest(`${base(id)}/documents`, { method: "POST", body: JSON.stringify({ title }), workspaceVersion: version });
export const getCanvasDocument = (id: string, documentId?: string): Promise<CanvasDocumentDetail | null> => canvasRequest(`${base(id)}${query(documentId)}`);
export const saveCanvasDocument = (id: string, detail: CanvasDocumentDetail, documentId?: string, version?: string): Promise<CanvasDocumentDetail> => canvasRequest(`${base(id)}${query(documentId)}`, { method: "PUT", body: JSON.stringify(detail), workspaceVersion: version });
export const insertCanvasImage = (id: string, documentId: string, assetId: string, version?: string): Promise<CanvasDocumentDetail> => canvasRequest(`${base(id)}/documents/${encodeURIComponent(documentId)}/images`, { method: "POST", body: JSON.stringify({ assetId }), workspaceVersion: version });
export const listCanvasJobs = (id: string): Promise<ToolJob[]> => canvasRequest(`${base(id)}/jobs`);
/** 每个节点的版本在一个板上，最古老的第一。 */
export const getCanvasBoardVersions = (id: string, boardId: string): Promise<Record<string, CanvasNodeVersion[]>> => canvasRequest(`${base(id)}/boards/${encodeURIComponent(boardId)}/versions`);
/** 运行一个节点和它的后面的节点，顺序； `nodes` 是计划， `job` 是第一次运行。 */
export const regenerateCanvasFrom = (id: string, boardId: string, nodeId: string, version?: string): Promise<{ nodes: string[]; job: ToolJob }> => request(`${base(id)}/boards/${encodeURIComponent(boardId)}/nodes/${encodeURIComponent(nodeId)}/regenerate`, { method: "POST", workspaceVersion: version });
export const generateCanvasMedia = (id: string, boardId: string, nodeId: string, version?: string): Promise<ToolJob> => request(`${base(id)}/boards/${encodeURIComponent(boardId)}/nodes/${encodeURIComponent(nodeId)}/generate`, { method: "POST", workspaceVersion: version });
export const cancelCanvasJob = (id: string, jobId: string): Promise<ToolJob> => canvasRequest(`${base(id)}/jobs/${encodeURIComponent(jobId)}/cancel`, { method: "POST" });
export const generateCanvasText = (id: string, instruction: string, model: AgentModelRef, effort: TextEffort, referenceSource?: AssetCanvasTextGenerationSource, version?: string): Promise<AssetCanvasTextGenerationResponse> => request(`${base(id)}/text/generate`, { method: "POST", body: JSON.stringify({ instruction, model, ...effort, referenceSource }), workspaceVersion: version });
export const generateCanvasDocument = (id: string, documentId: string, input: CanvasDocumentGenerationRequest, version?: string): Promise<CanvasDocumentGenerationResponse> => request(`${base(id)}/documents/${encodeURIComponent(documentId)}/generate`, { method: "POST", body: JSON.stringify(input), workspaceVersion: version });
export type { CanvasMediaOperation } from "@/shared/media/media-tools.js";
export interface CanvasMediaRequest {
  boardId?: string;
  operation: CanvasMediaOperation;
  assetIds: string[];
  options?: Record<string, unknown>;
}
export type CanvasMediaResult =
  | { kind: "asset"; asset: CanvasAssetCatalogEntry }
  | { kind: "assets"; assets: CanvasAssetCatalogEntry[] }
  | { kind: "download"; path: string; name: string; mediaType: string; frameCount?: number }
  | { kind: "text"; text: string };
export const runCanvasMedia = (id: string, input: CanvasMediaRequest): Promise<CanvasMediaResult> => request(`${base(id)}/media`, { method: "POST", body: JSON.stringify(input) });

export const createCanvasTable = (id: string, title: string, version?: string): Promise<CanvasTableDetail> => canvasRequest(`${base(id)}/tables`, { method: "POST", body: JSON.stringify({ title }), workspaceVersion: version });
export const getCanvasTable = (id: string, tableId: string): Promise<CanvasTableDetail> => canvasRequest(`${base(id)}/tables/${encodeURIComponent(tableId)}`);
export const saveCanvasTable = (id: string, detail: CanvasTableDetail, version?: string): Promise<CanvasTableDetail> => canvasRequest(`${base(id)}/tables/${encodeURIComponent(detail.table.id)}`, { method: "PUT", body: JSON.stringify(detail), workspaceVersion: version });
export const generateCanvasTable = (id: string, tableId: string, input: CanvasTableGenerationRequest, version?: string): Promise<CanvasTableGenerationResponse> => request(`${base(id)}/tables/${encodeURIComponent(tableId)}/generate`, { method: "POST", body: JSON.stringify(input), workspaceVersion: version });

// 本地画布 I/O 应在桌面闭合握手到期前解决。
async function canvasRequest<T>(path: string, init: WorkspaceRequestInit = {}): Promise<T> {
  const signal = AbortSignal.timeout(10_000);
  try { return await request<T>(path, { ...init, signal }); }
  catch (cause) {
    if (signal.aborted) throw new Error(t("canvas.timeout"));
    throw cause;
  }
}
