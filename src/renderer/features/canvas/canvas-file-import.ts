import { MAX_ASSET_CANVAS_NODES } from "@/shared/canvas/asset-canvas-schema.js";
import type { CanvasAssetCatalogEntry } from "@/shared/canvas/canvas-assets.js";
import { isResizableCanvasNodeType, RESIZABLE_CANVAS_NODE_SIZES } from "@/shared/canvas/canvas-node-layout.js";
import { importCanvasCsv } from "@/shared/canvas/canvas-table.js";
import type { AssetCanvasNode, AssetCanvasNodeType, LibraryUploadMediaType } from "@/shared/contracts/contracts.js";
import { fileExtension, mediaFileInfo } from "@/shared/media/media-files.js";
import { addCanvasMedia, createCanvasImportFolder, importCanvasFile } from "@/renderer/api/api.js";
import { placeInOpenSpace, snapCanvasPosition } from "./canvas-alignment.js";
import type { CanvasDocuments } from "./canvas-document-node.js";
import type { CanvasTables } from "./canvas-table-node.js";
import type { TransferredFile } from "@/renderer/utils/file-transfer.js";
import { errorMessage } from "./asset-canvas-flow.js";
import { t } from "@/renderer/i18n.js";

export type CanvasImportKind =
  | { kind: "document" }
  | { kind: "table"; delimiter: "," | "\t" }
  | { kind: "media"; mediaType: LibraryUploadMediaType }
  | { kind: "file" };

const DOCUMENT_EXTENSIONS = [".md", ".markdown", ".txt"];
const TABLE_EXTENSIONS = { ".csv": ",", ".tsv": "\t" } as const;

/** 文档，表格和库媒体获得自己的节点；任何其他文件作为文件节点保存在项目中。 */
export function canvasImportKind(name: string): CanvasImportKind {
  const extension = fileExtension(name).toLowerCase();
  if (DOCUMENT_EXTENSIONS.includes(extension)) return { kind: "document" };
  if (extension === ".csv" || extension === ".tsv")
    return { kind: "table", delimiter: TABLE_EXTENSIONS[extension] };
  const media = mediaFileInfo(name);
  return media
    ? { kind: "media", mediaType: media.contentType }
    : { kind: "file" };
}

/** 一个已丢弃的目录或归档所携带的系统文件，无人需要导入。 */
export function isIgnoredImportPath(relativePath: string): boolean {
  const parts = relativePath.split(/[\\/]/);
  const name = parts.at(-1) ?? "";
  if (
    /^(?:\.DS_Store|Thumbs\.db|desktop\.ini)$/i.test(name) ||
    name.startsWith("._")
  )
    return true;
  // 目录内，隐藏的文件和目录会留在后面；自行选择的隐藏文件不会。
  return parts.some(
    (part, index) =>
      part === "__MACOSX" ||
      (parts.length > 1 && index > 0 && part.startsWith(".")),
  );
}

export interface DroppedFolder {
  name: string;
  /** 每个文件及其目录在所丢的 one，“” 中，用于顶级。 */
  files: { file: File; directory: string }[];
  bytes: number;
}

/** 将一个传输分割到它携带的目录中，并自行选择文件。 */
export function droppedFolders(transferred: readonly TransferredFile[]): {
  folders: DroppedFolder[];
  files: TransferredFile[];
} {
  const folders = new Map<string, DroppedFolder>();
  const files: TransferredFile[] = [];
  for (const item of transferred) {
    const parts = (item.relativePath ?? "").split("/");
    if (parts.length < 2) {
      files.push(item);
      continue;
    }
    const name = parts[0]!;
    const folder = folders.get(name) ?? { name, files: [], bytes: 0 };
    folder.files.push({
      file: item.file,
      directory: parts.slice(1, -1).join("/"),
    });
    folder.bytes += item.file.size;
    folders.set(name, folder);
  }
  return { folders: [...folders.values()], files };
}

const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;
const MAX_FOLDER_IMPORT_FILES = 5_000;
const MAX_FOLDER_IMPORT_BYTES = 2 * 1024 * 1024 * 1024;

/** 板上一个节点作为编辑器持有，用于节点限制和寻找空闲空间。 */
export interface CanvasImportPlacedNode {
  type?: string;
  position: { x: number; y: number };
  width?: number;
  height?: number;
  measured?: { width?: number; height?: number };
}

/** 文件导入到哪里，编辑器在文件输入时显示什么。 */
export interface CanvasImportTarget {
  projectId: string;
  documents: Pick<CanvasDocuments, "add" | "update">;
  tables: Pick<CanvasTables, "add" | "storage">;
  /** 董事会现在的节点。 */
  nodes: () => readonly CanvasImportPlacedNode[];
  /** 询问已丢弃的目录是完整还是作为文件来；没有任何东西可以取消导入。 */
  askFolders: (folders: DroppedFolder[]) => Promise<"folder" | "files" | undefined>;
  /** 媒体文件导入添加到项目中。 */
  onAssetsAdded: (entries: CanvasAssetCatalogEntry[]) => void;
}

/**
 * 副本已丢弃、粘贴或选择的文件进入项目，并在空格中为每个接近 `position` 的用户创建节点：文档和表格获得自己的文件，介质为素材，目录为 1 文件节点，其他任何文件节点。
 * 呼叫者添加节点；一个失败的文件在 `failures` 中命名，其余的仍然进来。
 */
export async function importCanvasFiles(
  source: TransferredFile[] | Promise<TransferredFile[]>,
  position: { x: number; y: number },
  target: CanvasImportTarget,
): Promise<{ nodes: AssetCanvasNode[]; failures: string[] }> {
  const failures: string[] = [];
  const imported: AssetCanvasNode[] = [];
  try {
    const accepted = (await source).filter(
      ({ file, relativePath }) => !isIgnoredImportPath(relativePath ?? file.name),
    );
    let { folders, files: chosen } = droppedFolders(accepted);
    if (folders.length) {
      // 一个目录很容易被错误地掉下来，并且可以持有许多文件，所以先问。
      const choice = await target.askFolders(folders);
      if (!choice) return { nodes: [], failures };
      if (choice === "files") {
        chosen = accepted;
        folders = [];
      }
    }
    if (folders.reduce((count, folder) => count + folder.files.length, 0) > MAX_FOLDER_IMPORT_FILES)
      throw new Error(t("assetCanvas.folderFileLimit"));
    if (folders.reduce((bytes, folder) => bytes + folder.bytes, 0) > MAX_FOLDER_IMPORT_BYTES)
      throw new Error(t("assetCanvas.folderSizeLimit"));
    const files = chosen.map(({ file }) => ({ file, kind: canvasImportKind(file.name) }));
    if (files.length > 1_000) throw new Error(t("assetCanvas.importLimit"));
    if (target.nodes().length + files.length + folders.length > MAX_ASSET_CANVAS_NODES)
      throw new Error(t("assetCanvas.nodeLimit"));
    let placed = 0;
    const nextPosition = () => {
      const index = placed++;
      return snapCanvasPosition({ x: position.x + (index % 3) * 480, y: position.y + Math.floor(index / 3) * 560 });
    };
    for (const folder of folders) {
      try {
        const root = (await createCanvasImportFolder(target.projectId, folder.name)).path;
        const queue = [...folder.files];
        await Promise.all(
          Array.from({ length: Math.min(4, queue.length) }, async () => {
            for (let item = queue.shift(); item; item = queue.shift()) {
              const { file, directory } = item;
              try {
                await importProjectFile(target.projectId, file, directory ? `${root}/${directory}` : root);
              } catch (cause) {
                failures.push(`${[folder.name, directory, file.name].filter(Boolean).join("/")}: ${errorMessage(cause)}`);
              }
            }
          }),
        );
        imported.push({ id: crypto.randomUUID(), type: "file", position: nextPosition(), data: { path: root, directory: true } });
      } catch (cause) {
        failures.push(`${folder.name}: ${errorMessage(cause)}`);
      }
    }
    for (const { file, kind } of files) {
      const at = nextPosition();
      try {
        imported.push(await importFile(file, kind, at, target));
      } catch (cause) {
        failures.push(`${file.name}: ${errorMessage(cause)}`);
      }
    }
    const existing = target.nodes();
    if (existing.length + imported.length > MAX_ASSET_CANVAS_NODES) throw new Error(t("assetCanvas.canvasFull"));
    // 表和文档以默认大小开始；其他节点为它们选定的控件留有余地。
    const occupied = existing.map((node) => ({ ...node.position, width: node.measured?.width ?? footprint(node).width, height: node.measured?.height ?? footprint(node).height }));
    for (const node of imported) {
      const { width, height } = footprint(node);
      node.position = placeInOpenSpace(node.position, { width, height }, occupied);
      occupied.push({ ...node.position, width, height });
    }
    return { nodes: imported, failures };
  } catch (cause) {
    failures.push(errorMessage(cause));
    return { nodes: [], failures };
  }
}

async function importFile(file: File, kind: CanvasImportKind, position: { x: number; y: number }, target: CanvasImportTarget): Promise<AssetCanvasNode> {
  const id = crypto.randomUUID();
  if (kind.kind === "table") return { id, type: "table", position, data: { tableId: await importTable(file, kind.delimiter, target.tables) } };
  if (kind.kind === "document") {
    if (file.size > 1_000_000) throw new Error(t("assetCanvas.textTooLarge"));
    const text = await file.text();
    const documentId = await target.documents.add();
    if (!documentId) throw new Error(t("assetCanvas.documentCreateFailed"));
    target.documents.update(documentId, { title: fileTitle(file), markdown: text });
    return { id, type: "document", position, data: { documentId } };
  }
  if (kind.kind === "media") {
    if (file.size > MAX_UPLOAD_BYTES) throw new Error(t("assetCanvas.uploadSize"));
    const entry = await addCanvasMedia(target.projectId, file, kind.mediaType);
    target.onAssetsAdded([entry]);
    return { id, type: "asset", position, data: { assetId: entry.id, mediaType: entry.mediaType } };
  }
  return { id, type: "file", position, data: { path: await importProjectFile(target.projectId, file) } };
}

/** 复制一个不是文档、表格或媒体素材的文件到项目；返回其项目路径。 */
async function importProjectFile(projectId: string, file: File, directory?: string): Promise<string> {
  if (file.size > MAX_UPLOAD_BYTES) throw new Error(t("assetCanvas.uploadSize"));
  return (await importCanvasFile(projectId, file, directory)).path;
}

async function importTable(file: File, delimiter: "," | "\t", tables: CanvasImportTarget["tables"]): Promise<string> {
  if (file.size > 4 * 1024 * 1024) throw new Error(t("tableNode.tooLarge"));
  const text = await file.text();
  // 在创建前分析，因此一个错误的文件会留下任何空表。
  const draft = importCanvasCsv({ version: 1, id: "import", title: fileTitle(file), columns: [], rows: [] }, text, delimiter);
  const id = await tables.add();
  if (!id || !tables.storage.sessions.has(id)) throw new Error(t("assetCanvas.tableCreateFailed"));
  tables.storage.update({ ...draft, id }, false);
  return id;
}

function fileTitle(file: File): string {
  return file.name.replace(/\.[^.]+$/, "").slice(0, 200);
}

function footprint(node: { type?: string; width?: number; height?: number }): { width: number; height: number } {
  const type = node.type as AssetCanvasNodeType | undefined;
  return type && isResizableCanvasNodeType(type)
    ? { width: node.width ?? RESIZABLE_CANVAS_NODE_SIZES[type].width, height: node.height ?? RESIZABLE_CANVAS_NODE_SIZES[type].height }
    : { width: 440, height: 520 };
}
