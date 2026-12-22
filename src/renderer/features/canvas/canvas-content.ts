import { useRef, useSyncExternalStore } from "react";
import type { AssetCanvasNode } from "@/shared/contracts/contracts.js";
import type { CanvasWorkspaceDetail } from "@/shared/canvas/canvas-workspace.js";
import type { CanvasDocuments } from "./canvas-document-node.js";
import type { CanvasTables } from "./canvas-table-node.js";

export type CanvasDocument = CanvasWorkspaceDetail["documents"][number];

/**
 * 工作区的文档和表格作为新编辑器的节点机构阅读。
 * 工作区在每个渲染上再次使两个物体都成为了两个对象；一个身体只遵循自己的文档，所以打入一个文件不会画其他的。
 * 他们的行动通过裁判到达工作区，所以一个机构可以从它最后的调用中调用他们。
 */
export class CanvasContent {
  #listeners = new Set<() => void>();
  constructor(public documents: CanvasDocuments, public tables: CanvasTables) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  };

  /** 取工作区的最新文档和表格。 */
  set(documents: CanvasDocuments, tables: CanvasTables): void {
    const before = this.documents, beforeTables = this.tables;
    this.documents = documents; this.tables = tables;
    const changed = before.documents !== documents.documents || before.generations !== documents.generations
      || before.documentIssues !== documents.documentIssues || beforeTables.issues !== tables.issues;
    if (changed) for (const listener of this.#listeners) listener();
  }

  readonly document = (id: string | undefined): CanvasDocument | undefined => id ? this.documents.documents.find((doc) => doc.id === id) : undefined;
}

/** `read` 给出的，在其中每个项都是相同的数组，所以一个正体只有在一个变化时才会再次绘制。 */
export function useItems<T>(subscribe: (listener: () => void) => () => void, read: () => readonly T[]): readonly T[] {
  const last = useRef<readonly T[]>([]);
  return useSyncExternalStore(subscribe, () => {
    const found = read();
    if (found.length !== last.current.length || found.some((item, index) => item !== last.current[index])) last.current = found;
    return last.current;
  });
}

/** `sources` 显示的文档。 */
export function useSourceDocuments(content: CanvasContent, sources: readonly AssetCanvasNode[]): readonly CanvasDocument[] {
  return useItems(content.subscribe, () => sources.flatMap((source) => {
    const doc = source.type === "document" ? content.document(source.data.documentId) : undefined;
    return doc ? [doc] : [];
  }));
}
