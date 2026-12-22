import type { LineChanges } from "@/shared/contracts/contracts.js";

export interface DiffLine {
  kind: "same" | "added" | "removed";
  text: string;
  /** 前面的文本中的行号；添加的行没有。 */
  before?: number;
  /** 后面的文本中的行号；已删除的行没有。 */
  after?: number;
}

/** 一条线条的长度变化周围的线条不变。 */
export type DiffHunk = DiffLine[];

const CONTEXT_LINES = 3;
/** 大部分线条被删除，加在一起，比较所要的。 */
const MAX_EDITS = 2_000;
/** 比较所要采取的最严格的步骤，这样许多重复行的文本就无法支撑它。 */
const MAX_STEPS = 20_000_000;

/**
 * 将两条文本线逐行比较，以便统一视图。每个汉字都保留了两边三条不变的修改线；两条汉字之间的位置没有变化。没有比较行尾和缺失的最后一条新线，因此只有那些文本不同，没有汉字。
 */
export function lineDiff(before: string, after: string): DiffHunk[] {
  const left = splitLines(before);
  const right = splitLines(after);
  let start = 0;
  while (
    start < left.length &&
    start < right.length &&
    left[start] === right[start]
  )
    start += 1;
  let leftEnd = left.length;
  let rightEnd = right.length;
  while (
    leftEnd > start &&
    rightEnd > start &&
    left[leftEnd - 1] === right[rightEnd - 1]
  ) {
    leftEnd -= 1;
    rightEnd -= 1;
  }

  const lines: DiffLine[] = [];
  let l = 0;
  let r = 0;
  const same = () => {
    lines.push({ kind: "same", text: left[l], before: l + 1, after: r + 1 });
    l += 1;
    r += 1;
  };
  const removed = () => {
    lines.push({ kind: "removed", text: left[l], before: l + 1 });
    l += 1;
  };
  const added = () => {
    lines.push({ kind: "added", text: right[r], after: r + 1 });
    r += 1;
  };

  while (l < start) same();
  // 由于需要寻找的差别太多，中间部分被显示为替换的整体。
  const steps = editSteps(
    left.slice(start, leftEnd),
    right.slice(start, rightEnd),
  );
  for (const step of steps ?? [])
    if (step === "same") same();
    else if (step === "removed") removed();
    else added();
  while (l < leftEnd) removed();
  while (r < rightEnd) added();
  while (l < left.length) same();
  return hunks(lines);
}

function splitLines(text: string): string[] {
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/**
 * 将 `left` 去除和添加到 `right` 的最小行，顺序为迈尔斯（"An O( ND） Difference Althom and Its Variation，1986）之后。
 * 对于每一次编辑，它都会保持每个对角上到达的最远点，所以工作遵循的是差异数而不是文本长度。
 * 当存在超过 `MAX_EDITS` 差异时，或者比较会采取超过 `MAX_STEPS` 步骤时，未定义。
 */
function editSteps(
  left: string[],
  right: string[],
): DiffLine["kind"][] | undefined {
  const n = left.length;
  const m = right.length;
  // 单侧空空每行被删除或添加；长度的不同是编辑时的下限。
  if (n === 0 || m === 0 || Math.abs(n - m) > MAX_EDITS) return undefined;
  const most = Math.min(n + m, MAX_EDITS);
  // `left` 中在每对角k=x -y上达到的最远指数，在 `most + k` 中。
  const furthest = new Int32Array(2 * most + 3);
  // 双向对角线 - d 编辑后按原样排列 d，以返回找到的方式。
  const trace: Int32Array[] = [];
  let taken = 0;
  for (let d = 0; d <= most; d += 1) {
    for (let k = -d; k <= d; k += 2) {
      // 一条从对角K+1向下移动的添加线，一条从k-1向右移出的删除线。
      const down =
        k === -d ||
        (k !== d && furthest[most + k - 1] < furthest[most + k + 1]);
      const from = down ? furthest[most + k + 1] : furthest[most + k - 1] + 1;
      let x = from;
      let y = x - k;
      while (x < n && y < m && left[x] === right[y]) {
        x += 1;
        y += 1;
      }
      taken += 1 + x - from;
      if (taken > MAX_STEPS) return undefined;
      furthest[most + k] = x;
      if (x >= n && y >= m) {
        trace.push(furthest.slice(most - d, most + d + 1));
        return walkBack(trace, left, right);
      }
    }
    trace.push(furthest.slice(most - d, most + d + 1));
  }
  return undefined;
}

/** `trace.length - 1` 编辑后到达尾端的路径步骤，从开始。 */
function walkBack(
  trace: Int32Array[],
  left: string[],
  right: string[],
): DiffLine["kind"][] {
  const steps: DiffLine["kind"][] = [];
  let x = left.length;
  let y = right.length;
  for (let d = trace.length - 1; d > 0; d -= 1) {
    // 在d - 1 编辑对角线后 - (d - 1) - d - 1 以 0 到 2 d - 2 的指数表示。
    const before = trace[d - 1]!;
    const at = (diagonal: number) => before[diagonal + d - 1]!;
    const k = x - y;
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1));
    const previous = down ? k + 1 : k - 1;
    const fromX = at(previous);
    const fromY = fromX - previous;
    // 编辑后相等行的运行。
    const startX = down ? fromX : fromX + 1;
    while (x > startX) {
      steps.push("same");
      x -= 1;
      y -= 1;
    }
    steps.push(down ? "added" : "removed");
    x = fromX;
    y = fromY;
  }
  // 从头到尾，在第一次编辑之前，均列。
  while (x > 0) {
    steps.push("same");
    x -= 1;
  }
  return steps.reverse();
}

function hunks(lines: DiffLine[]): DiffHunk[] {
  const result: DiffHunk[] = [];
  let end = 0;
  lines.forEach((line, index) => {
    if (line.kind === "same") return;
    const from = Math.max(index - CONTEXT_LINES, 0);
    const to = Math.min(index + CONTEXT_LINES + 1, lines.length);
    const last = result.at(-1);
    if (last && from <= end) last.push(...lines.slice(end, to));
    else result.push(lines.slice(from, to));
    end = to;
  });
  return result;
}

/** 计算统一视图显示的相同更改的行。 */
export function countLineChanges(before: string, after: string): LineChanges {
  const counts = { added: 0, removed: 0 };
  for (const hunk of lineDiff(before, after)) {
    for (const line of hunk) {
      if (line.kind !== "same") counts[line.kind] += 1;
    }
  }
  return counts;
}
