import { createReadStream } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import type {
  ExtensionFactory,
  SessionEntry,
} from "@earendil-works/pi-coding-agent";
import type { CheckpointChangeItem } from "../../../shared/contracts/contracts.js";

/** 记录在用户消息之后所带工作区快照的会话项。 */
export const CHECKPOINT_ENTRY = "ohmygame-checkpoint";

/** 工作区和谈话之后写好的会话条目被放回检查站。 */
export const CHECKPOINT_RESTORED_ENTRY = "ohmygame-checkpoint-restored";

/** 当轮次结束时写出会话条目，并用关闭它的快照。 */
export const TURN_END_ENTRY = "ohmygame-turn-end";

/** 返回返回时写入的文件更改后的工作段条目。 */
export const CHECKPOINT_UNDONE_ENTRY = "ohmygame-checkpoint-undone";

export interface StoredCheckpoint {
  version: 1;
  /** 项目的检查站店里的快照。 */
  commit: string;
}

export interface StoredTurnEnd {
  version: 1;
  /** 轮次前的检查站入境证。 */
  checkpoint: string;
  /** 工作区的快照轮次时它离开了。 */
  commit: string;
  /** 两种快照之间有多少文件不同。 */
  files: number;
  /** 不可更改的文件摘要；在较旧的会话中缺席。 */
  items?: CheckpointChangeItem[];
}

export interface StoredCheckpointUndone {
  version: 1;
  /** 轮次处检查站入口的编号被取消。 */
  checkpoint: string;
  /** 工作区的快照恰好是在倒数之前。 */
  previous: string;
  /** 轮次的档案中有多少是原样的。 */
  kept: number;
  /** 解开路径和快照以重新应用每个路径。完整重新应用后空。 */
  reapply?: Record<string, string>;
}

/** 抓图显示一个轮次的文件变化介于两者之间。 */
export interface TurnRange {
  before: string;
  after: string;
}

export function parseStoredCheckpoint(
  value: unknown,
): StoredCheckpoint | undefined {
  if (!value || typeof value !== "object") return undefined;
  const data = value as Partial<StoredCheckpoint>;
  return data.version === 1 && isCommit(data.commit)
    ? { version: 1, commit: data.commit }
    : undefined;
}

export function parseStoredTurnEnd(value: unknown): StoredTurnEnd | undefined {
  if (!value || typeof value !== "object") return undefined;
  const data = value as Partial<StoredTurnEnd>;
  return data.version === 1 &&
    isEntryId(data.checkpoint) &&
    isCommit(data.commit) &&
    isCount(data.files)
    ? {
        version: 1,
        checkpoint: data.checkpoint,
        commit: data.commit,
        files: data.files,
        ...(Array.isArray(data.items) &&
        data.items.length === data.files &&
        data.items.every(isChangeItem)
          ? { items: data.items }
          : {}),
      }
    : undefined;
}

export function parseStoredCheckpointUndone(
  value: unknown,
): StoredCheckpointUndone | undefined {
  if (!value || typeof value !== "object") return undefined;
  const data = value as Partial<StoredCheckpointUndone>;
  return data.version === 1 &&
    isEntryId(data.checkpoint) &&
    isCommit(data.previous) &&
    isCount(data.kept) &&
    (data.reapply === undefined ||
      (data.reapply !== null &&
        typeof data.reapply === "object" &&
        !Array.isArray(data.reapply) &&
        Object.values(data.reapply).every(isCommit)))
    ? {
        version: 1,
        checkpoint: data.checkpoint,
        previous: data.previous,
        kept: data.kept,
        ...(data.reapply ? { reapply: data.reapply } : {}),
      }
    : undefined;
}

/**
 * 查找轮次处的快照，在会话分支的条目中。
 * 轮次的终点是后来的入口，它命名它的检查站，绝不是简单的下一个入口：一个运行的终点在运行结束时一起写。
 * 没有终点的检查站没有范围，例如因为应用在轮次期间退出。
 */
export function turnRange(
  entries: readonly SessionEntry[],
  checkpointId: string,
): TurnRange | undefined {
  const index = entries.findIndex((entry) => entry.id === checkpointId);
  const entry = entries[index];
  const checkpoint =
    entry?.type === "custom" && entry.customType === CHECKPOINT_ENTRY
      ? parseStoredCheckpoint(entry.data)
      : undefined;
  if (!checkpoint) return undefined;
  const end = entries
    .slice(index + 1)
    .map((candidate) =>
      candidate.type === "custom" && candidate.customType === TURN_END_ENTRY
        ? parseStoredTurnEnd(candidate.data)
        : undefined,
    )
    .find((candidate) => candidate?.checkpoint === checkpointId);
  return end ? { before: checkpoint.commit, after: end.commit } : undefined;
}

/**
 * 在这些会话中一个 OhMyGame 条目文件名的每一个快照，在每个分支上：对话不再显示的分支仍然在文件中。
 * 文件被读作文本，这样没有文件会被以更新的格式重写，条目数据中任何地方的每一个ID都会计数，这个版本也不清楚的格式。
 * 一条不是 JSON 的线被传递，因为 Pi 读到对话时会传递给它，所以没有任何东西可以使用其中的条目：一个被剪掉的写法，以及后面所附的条目 Pi。
 * 使用 `since`，仅保留 `since.before` 名称或之后的条目，以清除历史。
 * 输入时间被使用，而不是快照：转动开始于前转动结束的快照，一个比转动老。
 * 一个不写字的条目保留了它所命名的所有东西。 `since.turns` 被告诉了每个轮次开始的时间，对于那个时候之前开始的每一个轮次，也记录在每一个分支上。
 */
export async function referencedSnapshots(
  sessionDirectory: string,
  since?: { before: number; turns?: (taken: number, checkpointId: string) => void },
): Promise<Set<string>> {
  const found = new Set<string>();
  let files: string[];
  try {
    files = (
      await readdir(sessionDirectory, { recursive: true, withFileTypes: true })
    )
      .filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl"))
      .map((entry) => path.join(entry.parentPath, entry.name));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return found;
    throw error;
  }
  for (const file of files) {
    // 每一轮次开始时，通过检查站的进入：一个轮次的终点名，即进入它之前的入口。
    const beginnings = new Map<string, { taken: number; checkpointId: string }>();
    const read = (line: string): { taken: number; checkpointId: string } | undefined => {
      // 只有 OhMyGame 名称快照的条目。无法解析可以保存整张图像的消息行。
      if (!line.includes('"ohmygame-')) return;
      let entry: {
        id?: unknown;
        timestamp?: unknown;
        type?: unknown;
        customType?: unknown;
        data?: unknown;
      };
      try {
        entry = JSON.parse(line) as typeof entry;
      } catch {
        return;
      }
      if (
        entry?.type !== "custom" ||
        typeof entry.customType !== "string" ||
        !entry.customType.startsWith("ohmygame-")
      )
        return;
      const taken = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : Number.NaN;
      // 条目中不写何时写完所有名字。
      if (!since || !(taken < since.before)) collectCommits(entry.data, found);
      if (!since) return;
      const data = entry.data as {
        commit?: unknown;
        checkpoint?: unknown;
      } | null;
      const began = (id: unknown): { taken: number; checkpointId: string } | undefined => {
        const at = typeof id === "string" ? beginnings.get(id) : undefined;
        return at !== undefined && at.taken < since.before ? at : undefined;
      };
      if (
        entry.customType === CHECKPOINT_ENTRY &&
        typeof entry.id === "string" &&
        typeof data?.commit === "string"
      )
        beginnings.set(entry.id, { taken, checkpointId: entry.id });
      if (entry.customType === TURN_END_ENTRY) return began(data?.checkpoint);
      return;
    };
    // 只有结束的轮次才能被逆转，所以只有这样的轮次才算得上失去的轮次。
    const turn = (text: string) => {
      const taken = read(text);
      if (taken !== undefined) since?.turns?.(taken.taken, taken.checkpointId);
    };
    // 一次一个作品：与许多图像的对话可以大于一个字符串可能。
    const decoder = new StringDecoder("utf8");
    let pending: string[] = [];
    for await (const chunk of createReadStream(file, {
      highWaterMark: 64 * 1024,
    }) as AsyncIterable<Buffer>) {
      const pieces = decoder.write(chunk).split("\n");
      if (pieces.length === 1) {
        pending.push(pieces[0]!);
        continue;
      }
      turn(pending.join("") + pieces[0]);
      for (const line of pieces.slice(1, -1)) turn(line);
      pending = [pieces.at(-1)!];
    }
    turn(pending.join("") + decoder.end());
  }
  return found;
}

function collectCommits(value: unknown, found: Set<string>): void {
  if (isCommit(value)) found.add(value);
  else if (value && typeof value === "object")
    for (const item of Object.values(value)) collectCommits(item, found);
}

function isCommit(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{40}$/.test(value);
}

function isEntryId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isChangeItem(value: unknown): value is CheckpointChangeItem {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<CheckpointChangeItem>;
  return (
    typeof item.path === "string" &&
    ["added", "modified", "removed"].includes(item.kind ?? "") &&
    (item.lines === undefined ||
      (isCount(item.lines?.added) && isCount(item.lines?.removed)))
  );
}

/**
 * Pi 扩展，在每个用户消息被激活前先对工作区进行快照。
 * Pi 存储它之前，以及任何工具运行之前，用户消息都会结束，无论是发送、 排队，或引导到运行的转折， Pi 等待这个处理器。
 * 会话工厂会检查一个失败的快照和用于运行的构造推论和工具。
 */
export function checkpointExtension(
  snapshot: () => Promise<string>,
  onFailure?: (cause: unknown) => void,
): ExtensionFactory {
  return (pi) => {
    pi.on("message_end", async (event) => {
      if (event.message.role !== "user") return;
      await recordCheckpoint((data) => pi.appendEntry(CHECKPOINT_ENTRY, data), snapshot, onFailure);
    });
  };
}

/**
 * 抓图工作区，并在用户消息存储之前记录。 Pi 会话从检查点扩展处进行；编码智能体会话，运行不 Pi 扩展时，在同一点上自呼。
 */
export async function recordCheckpoint(
  append: (data: StoredCheckpoint | { version: 1 }) => void,
  snapshot: () => Promise<string>,
  onFailure?: (cause: unknown) => void,
): Promise<void> {
  try {
    append({ version: 1, commit: await snapshot() });
  } catch (cause) {
    // 一个没有承诺的条目说，这个消息没有检查点。一个替换一个编辑的信息就来自那个检查点的入口之后，没有这个信息，它就会被读作自己的信息。
    try {
      append({ version: 1 });
    } finally {
      // Pi 报告扩展错误，但不会停止运行。主机即使在记录空项失败时也必须锁定失败。
      onFailure?.(cause);
    }
    throw cause;
  }
}
