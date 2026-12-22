import { readCanvasTable } from "./canvas-workspace.js";
import { canvasNodeAssetIds } from "@/shared/canvas/canvas-assets.js";
import { resolveAssetCanvasAssetId } from "@/shared/canvas/asset-canvas.js";
import type { CanvasAssetCatalogEntry } from "@/shared/canvas/canvas-assets.js";
import { inspectCanvasBoard, readCanvasIndex, readCanvasDocument } from "./canvas-workspace.js";
import { canvasAssetCatalog } from "./canvas-assets.js";
import { readProjectAssets } from "@/daemon/modules/project/project-assets.js";
import { resolveWorkspaceEntry } from "@/daemon/modules/project/workspace.js";
import { readCanvasFile } from "./canvas-files.js";

export interface CanvasCheckIssue { file: string; message: string }
export interface CanvasCheckResult { ok: boolean; issues: CanvasCheckIssue[] }

export async function checkCanvasWorkspace(workspace: string): Promise<CanvasCheckResult> {
  const issues: CanvasCheckIssue[] = [];
  const inspect = async <T>(file: string, operation: () => Promise<T>): Promise<T | undefined> => {
    try { return await operation(); }
    catch (cause) { issues.push({ file, message: cause instanceof Error ? cause.message : String(cause) }); return undefined; }
  };
  const index = await inspect("canvas/index.json", () => readCanvasIndex(workspace));
  if (!index) {
    if (!issues.length) issues.push({ file: "canvas/index.json", message: "No canvas workspace exists. Create index.json and the files it references." });
    return { ok: false, issues };
  }
  const registry = await inspect(".ohmygame/assets.json", () => readProjectAssets(workspace));
  // 检查的只是董事会使用的东西；项目还记录了其他媒介。
  const assets = new Map<string, CanvasAssetCatalogEntry | undefined>();
  const inspectAsset = async (id: string) => {
    if (!registry?.assets[id] || assets.has(id)) return;
    assets.set(id, (await inspect(`.ohmygame/assets.json /assets/${id}`, () => canvasAssetCatalog(workspace, registry, [id])))?.[0]);
  };
  for (const document of index.documents) await inspect(`canvas/documents/${document.id}.md`, () => readCanvasDocument(workspace, document.id));
  for (const table of index.tables ?? []) await inspect(`canvas/tables/${table.id}.json`, () => readCanvasTable(workspace, table.id));
  const tableIds = new Set((index.tables ?? []).map((table) => table.id));
  const documentIds = new Set(index.documents.map((document) => document.id));
  for (const entry of index.boards) {
    const file = `canvas/boards/${entry.id}.json`, inspected = await inspect(file, () => inspectCanvasBoard(workspace, entry.id)), detail = inspected?.detail;
    if (!detail) { if (!issues.some((issue) => issue.file === file)) issues.push({ file, message: "Board file is missing" }); continue; }
    for (const message of inspected.issues) issues.push({ file, message });
    // compat：自β.5.13起，从β.7和2027-01-05中删除。compat 板块保持自己的布局前编写的指令。
    if (!inspected.legacyView && await readCanvasFile(workspace, `editor/${entry.id}.json`).then((text) => text !== undefined, () => true))
      issues.push({ file: `canvas/editor/${entry.id}.json`, message: `No longer read: set each node's position, and width/height for text, document, table and group nodes, in ${file}` });
    for (const node of detail.board.nodes) if (node.type === "document" && !documentIds.has(node.data.documentId)) issues.push({ file, message: `Node ${node.id}: unknown document ${node.data.documentId}` });
    for (const node of detail.board.nodes) if (node.type === "table" && !tableIds.has(node.data.tableId)) issues.push({ file, message: `Node ${node.id}: unknown table ${node.data.tableId}` });
    for (const node of detail.board.nodes) if (node.type === "file") await resolveWorkspaceEntry(workspace, node.data.path).catch((cause: unknown) => issues.push({ file, message: `Node ${node.id}: file ${node.data.path}: ${cause instanceof Error ? cause.message : String(cause)}` }));
    if (registry) for (const id of canvasNodeAssetIds(detail.board.nodes)) {
      if (!registry.assets[id]) issues.push({ file, message: `Asset ${id} is not recorded in .ohmygame/assets.json` });
      else await inspectAsset(id);
    }
    for (const node of detail.board.nodes) {
      // 插件节点所要的和制作的是什么是插件的要说的；当节点运行时会检查它。
      if (node.type === "plugin") continue;
      const outputId = "assetId" in node.data ? node.data.assetId : undefined;
      const output = outputId ? assets.get(outputId) : undefined;
      const expected = node.type === "asset" ? node.data.mediaType : node.type === "model-3d" || node.type === "animate-3d" ? "model" : node.type;
      if (output && output.mediaType !== expected) issues.push({ file, message: `Node ${node.id}: output asset must be ${expected}, found ${output.mediaType}` });
      const references = node.type === "model-3d" ? [...node.data.images, ...(node.data.source ? [node.data.source] : [])] : node.type === "image" ? node.data.images : node.type === "video" || node.type === "text" || node.type === "document" ? node.data.references ?? [] : node.type === "animate-3d" && node.data.source ? [node.data.source] : [];
      for (const reference of references) {
        const id = resolveAssetCanvasAssetId(detail.board.nodes, reference), asset = id ? assets.get(id) : undefined;
        if (!asset) continue;
        const allowed = node.type === "animate-3d" || node.type === "model-3d" && reference === node.data.source ? asset.contentType === "model/gltf-binary" : node.type === "video" ? asset.mediaType === "image" : node.type === "model-3d" ? ["image/png", "image/jpeg", "image/webp"].includes(asset.contentType) : ["image/png", "image/jpeg", "image/webp", "image/gif"].includes(asset.contentType);
        if (!allowed) issues.push({ file, message: `Node ${node.id}: reference ${id} has unsupported media type ${asset.contentType}` });
      }
    }
  }
  return { ok: !issues.length, issues };
}
