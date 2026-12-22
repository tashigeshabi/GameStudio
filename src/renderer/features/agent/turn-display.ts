import { terminalAgentItemId } from "@/shared/agent/turns.js";
import type { ThreadItem, ToolArtifact, Turn } from "@/shared/contracts/contracts.js";
import { projectWorkItems, type WorkDisplayItem } from "./work-items.js";

type AssistantItem = Extract<ThreadItem, { type: "agentMessage" }>;
const compactionMerges = new WeakMap<Turn, WeakMap<Turn, Turn>>();

export interface TurnDisplay {
  user?: Extract<ThreadItem, { type: "userMessage" }>;
  work: WorkDisplayItem[];
  messages: ThreadItem[];
  finalMessages: AssistantItem[];
  waitingAfterResponse?: boolean;
  working: boolean;
  activeRetryId?: string;
  status: Turn["status"];
  hadThinking: boolean;
  durationMs: number;
}

export function mergeCompletedCompactionTurns(turns: readonly Turn[]): Turn[] {
  const result: Turn[] = [];
  for (const turn of turns) {
    const compactionOnly = turn.status === "completed" && turn.items.length > 0 &&
      turn.items.every((item) => item.type === "contextCompaction" && item.status === "completed");
    const previousIndex = compactionOnly ? result.findLastIndex((candidate) =>
      candidate.conversationId === turn.conversationId && !candidate.steering &&
      candidate.items.some((item) => item.type !== "contextCompaction" && item.type !== "modelChange")) : -1;
    if (previousIndex < 0) {
      result.push(turn);
      continue;
    }
    // 压缩机有自己的运行时间轮次取消，但属于之前的历史上的作品。
    const previous = result[previousIndex];
    const mergedForPrevious = compactionMerges.get(previous) ?? new WeakMap<Turn, Turn>();
    let merged = mergedForPrevious.get(turn);
    if (!merged) {
      merged = { ...previous, items: [...previous.items, ...turn.items.map((item) => ({ ...item, turnId: previous.id }))] };
      mergedForPrevious.set(turn, merged);
      compactionMerges.set(previous, mergedForPrevious);
    }
    result[previousIndex] = merged;
  }
  return result;
}

export function projectTurnDisplay(turn: Turn, now = Date.now(), waitingForInput = false): TurnDisplay {
  const active = turn.status === "inProgress";
  const user = turn.items.find((item): item is Extract<ThreadItem, { type: "userMessage" }> => item.type === "userMessage");
  // 仍在等待的请求在作曲家上面的卡片中被回答；一旦得到答复，就属于作品的一部分。
  const items = turn.items.filter((item) => item !== user && item.type !== "plan" && !(item.type === "userInputRequest" && item.status === "inProgress") && !(item.type === "approvalRequest" && item.status === "inProgress") && !isCancelledStatusMessage(item) &&
    !(item.type === "retry" && item.status === "completed"));
  const finalMessages = items.filter(isFinalAnswer);
  const finalStarted = finalMessages.length > 0;
  const activityItems = items.filter((item) => !isFinalAnswer(item));
  const workStarted = activityItems.some((item) => item.type !== "reasoning" && isWorkItem(item));
  const durationMs = turnDurationMs(turn.items);
  const hadThinking = activityItems.some((item) => item.type === "reasoning");

  if (!active) {
    const workItems = activityItems.filter((item) => item.type !== "reasoning" && isWorkItem(item));
    return {
      user,
      work: projectWorkItems(workItems),
      messages: activityItems.filter((item) => !isWorkItem(item)),
      finalMessages,
      working: false,
      status: turn.status,
      hadThinking,
      durationMs,
    };
  }

  const visibleItems = withoutInitialThinking(activityItems);
  const live = !finalStarted;
  const working = workStarted || hasVisibleAssistantText(visibleItems) || hasVisibleAssistantText(finalMessages);
  // 重试尝试更新同一行，可能先于数组中旧的活动。
  const latestActivity = activityItems.reduce<ThreadItem | undefined>((latest, item) => {
    // 失败的尝试可以共享重试的时间戳，而不表示恢复工作。
    if (item.type === "agentMessage" && item.status === "failed") return latest;
    return !latest || (item.timestamp ?? 0) >= (latest.timestamp ?? 0) ? item : latest;
  }, undefined);
  const activeRetryId = live && latestActivity?.type === "retry" && latestActivity.status === "inProgress" ? latestActivity.id : undefined;
  const waiting = !activeRetryId && !waitingForInput && live && working && shouldShowWaiting(visibleItems, now);
  // Pi 可能只在消息结尾处学习此阶段。在消息流出时，将它后面的文本与最后的答案放在同一个位置，直到工具或评论阶段将其投入工作。
  const provisional = items.slice(items.findLastIndex((item) => !isUnclassifiedStream(item)) + 1).filter(isUnclassifiedStream);
  const streamingResponse = provisional.length > 0;
  const visibleWork = streamingResponse ? visibleItems.slice(0, -provisional.length) : visibleItems;
  const work = projectWorkItems(visibleWork, { active: live && !streamingResponse, waiting: waiting && !streamingResponse });
  return {
    user,
    work,
    messages: [],
    finalMessages: [...finalMessages, ...provisional],
    waitingAfterResponse: waiting && streamingResponse,
    working,
    activeRetryId,
    status: turn.status,
    hadThinking,
    durationMs,
  };
}

function turnDurationMs(items: ThreadItem[]): number {
  const finishedAt = items.findLast(isFinalAnswer)?.timestamp ?? items.findLast((item) => item.type !== "contextCompaction")?.timestamp;
  const timestamps = items.filter((item) => item.type !== "contextCompaction" || finishedAt === undefined || item.timestamp === undefined || item.timestamp <= finishedAt)
    .map((item) => item.timestamp)
    .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  return timestamps.length >= 2 ? Math.max(...timestamps) - Math.min(...timestamps) : 0;
}

/** 每个文件都按制作顺序存档一次。 */
export function collectArtifacts(items: readonly ThreadItem[]): ToolArtifact[] {
  const seen = new Set<string>();
  return items.flatMap((item) => {
    if ((item.type !== "dynamicToolCall" && item.type !== "mcpToolCall") || !item.artifact || seen.has(item.artifact.path)) return [];
    seen.add(item.artifact.path);
    return [item.artifact];
  });
}

function hasVisibleAssistantText(items: ThreadItem[]): boolean {
  return items.some((item) => item.type === "agentMessage" && Boolean(item.text.trim()));
}

function isWorkItem(item: ThreadItem): boolean {
  return item.type === "reasoning" || item.type === "dynamicToolCall" || item.type === "mcpToolCall" || item.type === "retry" || item.type === "imageRead" || item.type === "approvalRequest" || item.type === "userInputRequest" ||
    (item.type === "contextCompaction" && (item.status === "inProgress" || item.status === "completed")) ||
    (item.type === "agentMessage" && item.phase !== "final_answer");
}

function isFinalAnswer(item: ThreadItem): item is AssistantItem & { phase: "final_answer" } {
  return item.type === "agentMessage" && item.phase === "final_answer";
}

function isUnclassifiedStream(item: ThreadItem): item is AssistantItem & { phase?: undefined; status: "inProgress" } {
  return item.type === "agentMessage" && !item.phase && item.status === "inProgress" && Boolean(item.text.trim());
}

function isCancelledStatusMessage(item: ThreadItem): item is AssistantItem {
  return item.type === "agentMessage" && item.status === "cancelled" && !item.text.trim();
}

function withoutInitialThinking(items: ThreadItem[]): ThreadItem[] {
  const firstVisible = items.findIndex((item) => item.type !== "reasoning");
  return firstVisible < 0 ? [] : items.slice(firstVisible);
}

function shouldShowWaiting(items: ThreadItem[], now: number): boolean {
  const latest = items.at(-1);
  if (!latest || (latest.type === "agentMessage" && latest.status === "inProgress" && !hasStalledAssistantText(items, now))) return false;
  if (latest.type === "retry" || latest.id === terminalAgentItemId(latest.turnId) ||
    (latest.type === "contextCompaction" && latest.status === "inProgress")) return false;
  return !items.some((item) => (item.type === "dynamicToolCall" || item.type === "mcpToolCall") && (item.status === "preparing" || item.status === "inProgress")) &&
    !items.some((item) => item.type === "reasoning" && item.status === "inProgress");
}

const STALLED_TEXT_MS = 1_000;

function hasStalledAssistantText(items: ThreadItem[], now: number): boolean {
  const latest = items.at(-1);
  return latest?.type === "agentMessage" && latest.status === "inProgress" && Boolean(latest.text.trim()) &&
    latest.timestamp !== undefined && now - latest.timestamp >= STALLED_TEXT_MS;
}

/**
 * 显示只比较时间与项目的时间戳加秒，所以在其中两个阈值之间每次建立相同的显示。 `time` 是最后一个通过阈值， `next` 是等待的，这使得一个活动轮次只有在可以改变时才能重建其显示。
 */
export function turnDisplayClock(turn: Turn, now: number): { time: number; next?: number } {
  let time = 0;
  let next: number | undefined;
  for (const item of turn.items) {
    if (item.timestamp === undefined) continue;
    const threshold = item.timestamp + STALLED_TEXT_MS;
    if (threshold <= now) time = Math.max(time, threshold);
    else next = Math.min(next ?? threshold, threshold);
  }
  return { time, next };
}
