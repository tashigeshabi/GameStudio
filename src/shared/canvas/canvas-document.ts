import type { AgentModelRef, AssetCanvasTextGenerationRequest, ThreadItemErrorCode } from "@/shared/contracts/contracts.js";

export const CANVAS_INDEX_FILE = "canvas/index.json";
export const canvasDocumentPath = (id: string) => `canvas/documents/${id}.md`;
export interface CanvasMarkdownDocument { id: string; title: string; markdown: string }
export interface CanvasDocumentDetail { document: CanvasMarkdownDocument; revision: string }
export interface CanvasDocumentGenerationRequest extends AssetCanvasTextGenerationRequest { revision: string }
export type CanvasDocumentGenerationResult =
  | { status: "complete"; markdown: string }
  | { status: "incomplete" | "empty"; markdown: string; error: string; errorCode?: ThreadItemErrorCode };
export type CanvasDocumentGenerationResponse = CanvasDocumentGenerationResult & { model: AgentModelRef; revision: string };
export function createCanvasDocument(title: string): CanvasMarkdownDocument {
  return { id: crypto.randomUUID(), title, markdown: "" };
}
/** 将一个文档作为一，两个编辑，或者两个标题都更改时，或者相同或相邻行，则一无所获。 */
export function mergeCanvasDocumentContent(base: CanvasMarkdownDocument, local: CanvasMarkdownDocument, remote: CanvasMarkdownDocument): CanvasMarkdownDocument | undefined {
  if (base.id !== local.id || base.id !== remote.id) return undefined;
  const title = mergeWhole(base.title, local.title, remote.title);
  const markdown = mergeWhole(base.markdown, local.markdown, remote.markdown) ?? mergeCanvasLines(base.markdown, local.markdown, remote.markdown);
  return title === undefined || markdown === undefined ? undefined : { ...local, title, markdown };
}

function mergeWhole(before: string, ours: string, theirs: string): string | undefined {
  return ours === theirs || before === theirs ? ours : before === ours ? theirs : undefined;
}

/** 比较超过两端共享的线条；过去合并时报告为冲突而不是计算。 */
const MAX_MERGE_CELLS = 4_000_000;

/**
 * 由三向合并按线进行：在两侧均不改变的线之间，一边的拉伸会改变，一边的拉伸会改变，两侧的拉伸会改变一次。不同的拉伸冲突会改变一次。
 */
export function mergeCanvasLines(base: string, ours: string, theirs: string): string | undefined {
  const before = base.split("\n"), left = ours.split("\n"), right = theirs.split("\n");
  const toLeft = matchLines(before, left), toRight = matchLines(before, right);
  if (!toLeft || !toRight) return undefined;
  const merged: string[] = [];
  let i = 0, l = 0, r = 0;
  for (;;) {
    // 双方的下一线保留，或者结束。
    let j = i;
    while (j < before.length && (toLeft[j]! < 0 || toRight[j]! < 0)) j++;
    const end = j < before.length;
    const chunk = mergeChunk(before.slice(i, j), left.slice(l, end ? toLeft[j] : left.length), right.slice(r, end ? toRight[j] : right.length));
    if (!chunk) return undefined;
    merged.push(...chunk);
    if (!end) return merged.join("\n");
    merged.push(before[j]!);
    i = j + 1; l = toLeft[j]! + 1; r = toRight[j]! + 1;
  }
}

function mergeChunk(base: string[], ours: string[], theirs: string[]): string[] | undefined {
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((line, index) => line === b[index]);
  if (same(ours, base)) return theirs;
  if (same(theirs, base) || same(ours, theirs)) return ours;
  return undefined;
}

/** `base` 的每条线路， `other` 的线路会保持其最长的普通子序列，即-1。 */
function matchLines(base: string[], other: string[]): number[] | undefined {
  const match = new Array<number>(base.length).fill(-1);
  let start = 0, endBase = base.length, endOther = other.length;
  while (start < endBase && start < endOther && base[start] === other[start]) { match[start] = start; start++; }
  while (endBase > start && endOther > start && base[endBase - 1] === other[endOther - 1]) { endBase--; endOther--; match[endBase] = endOther; }
  const rows = endBase - start, columns = endOther - start;
  if (rows * columns > MAX_MERGE_CELLS) return undefined;
  // 长度[a][b]：基数[起始+a.]和其他[起始+b.]最长的常见运行。
  const lengths = Array.from({ length: rows + 1 }, () => new Uint32Array(columns + 1));
  for (let a = rows - 1; a >= 0; a--) for (let b = columns - 1; b >= 0; b--)
    lengths[a]![b] = base[start + a] === other[start + b] ? lengths[a + 1]![b + 1]! + 1 : Math.max(lengths[a + 1]![b]!, lengths[a]![b + 1]!);
  for (let a = 0, b = 0; a < rows && b < columns;) {
    if (base[start + a] === other[start + b]) { match[start + a] = start + b; a++; b++; }
    else if (lengths[a + 1]![b]! >= lengths[a]![b + 1]!) a++;
    else b++;
  }
  return match;
}
