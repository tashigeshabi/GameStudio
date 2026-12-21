import { useCallback } from "react";
import { errorMessage } from "./asset-canvas-flow.js";
import { FileNode } from "./asset-canvas-nodes.js";
import { CanvasDocumentNode, type DocumentNodeRuntime } from "./canvas-document-node.js";
import { CanvasTableNode } from "./canvas-table-node.js";
import { useItems } from "./canvas-content.js";
import { nodeReferences, textModels, useFormNodes, useGeneration } from "./canvas-generation-nodes.js";
import type { BodyProps } from "./canvas-node-registry.js";

/** 一个文档节点：其Markdown文件，编辑到位，下面的表格用模型来起草。 */
export function DocumentBody({ node, selected, actions }: BodyProps) {
  const generation = useGeneration(), { content } = generation, read = useFormNodes(generation, node);
  const id = node.type === "document" ? node.data.documentId : undefined;
  // 当它的文档，模型的草稿，或者为什么不能被读取修改时，再次绘制。
  useItems(content.subscribe, () => [content.document(id), id ? content.documents.generations[id] : undefined, content.documents.documentIssues]);
  if (node.type !== "document") return null;
  const runtime: DocumentNodeRuntime = {
    ...nodeReferences(node, read, actions),
    ...textModels(generation),
    design: content.documents, document: content.document(id), referenceSource: { boardId: generation.store.boardId, nodeId: node.id },
  };
  return <CanvasDocumentNode selected={selected} data={{ documentId: id, documentRuntime: runtime, nodeDetails: actions.details(node), resizeRuntime: actions.resize(node), panelOpen: selected }} />;
}

/** 一个表格节点：它的表格文件，下面的表格，用模型填充。 */
export function TableBody({ node, selected, actions }: BodyProps) {
  const generation = useGeneration(), { content } = generation, storage = content.tables.storage;
  const id = node.type === "table" ? node.data.tableId : undefined;
  const subscribe = useCallback((listener: () => void) => {
    const stopTables = storage.subscribe(listener), stopContent = content.subscribe(listener);
    return () => { stopTables(); stopContent(); };
  }, [storage, content]);
  const session = id ? storage.sessions.get(id) : undefined, table = session?.local;
  const issue = session?.issue ?? content.tables.issues?.find((candidate) => candidate.id === id)?.message;
  // 在其表时再次绘制，模型的草稿，或者为什么不能被读取修改。
  useItems<unknown>(subscribe, () => { const current = id ? storage.sessions.get(id) : undefined; return [current?.local, current?.issue, content.tables.issues, id ? storage.generation(id) : undefined]; });
  if (node.type !== "table") return null;
  return <CanvasTableNode selected={selected} data={{
    tableId: id, nodeDetails: actions.details(node), resizeRuntime: actions.resize(node), panelOpen: selected,
    tableRuntime: { tables: content.tables, ...(table ? { table } : {}), ...(issue ? { issue } : {}), ...textModels(generation) },
  }} />;
}

/** 项目中的文件或目录，桌面应用可以在它的目录中显示。 */
export function FileBody({ node, selected, actions }: BodyProps) {
  const { projectId } = useGeneration();
  if (node.type !== "file") return null;
  const reveal = window.ohMyGameDesktop?.openProjectFile, path = node.data.path;
  return <FileNode selected={selected} data={{
    ...node.data, nodeDetails: actions.details(node),
    fileRuntime: { onReveal: reveal && path ? () => { void reveal(projectId, path, "reveal").catch((cause: unknown) => actions.report(errorMessage(cause))); } : undefined },
  }} />;
}
