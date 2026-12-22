import type { CheckpointChangeItem, ConversationSummary, ProjectState, ThreadItem } from "@/shared/contracts/contracts.js";
import type { UsageRow } from "@/shared/contracts/usage-stats.js";
import { conversationItems } from "@/daemon/modules/agent/agent.js";
import type { ConversationManager } from "@/daemon/modules/chat/conversations.js";

// 插件页可能读到它的项目，每一个都背着它自己的能力：更改文件的转折（`project.history`） 和项目的对话用到的（`project.usage`）。两者都是只读的。

/** 历史条目中最长的信息。 */
export const HISTORY_MESSAGE_MAX_CHARS = 2_000;
/** 谈话是针对历史的要求，最新的第一。 */
const HISTORY_CONVERSATIONS_MAX = 50;

export interface PluginHistoryTurn {
  conversation: { id: string; title: string };
  /** 消息发出时，作为 ISO 日期。 */
  at?: string;
  /** 那个人问的，切到 `HISTORY_MESSAGE_MAX_CHARS`。 */
  message: string;
  changes: Array<Pick<CheckpointChangeItem, "path" | "kind" | "lines">>;
  /** 轮次的改变被带回了Undo。 */
  undone?: boolean;
}

type UserMessage = Extract<ThreadItem, { type: "userMessage" }> & { timestamp?: number };

/** 项目最新轮次更改文件，最新第一。 */
export async function projectHistory(
  project: ProjectState,
  conversations: Pick<ConversationManager, "list" | "get" | "view">,
  limit: number,
): Promise<PluginHistoryTurn[]> {
  const turns: Array<PluginHistoryTurn & { time: number }> = [];
  const summaries: ConversationSummary[] = (await conversations.list(project)).slice(0, HISTORY_CONVERSATIONS_MAX);
  for (const summary of summaries) {
    // 对话的转折没有更新到最后更新：一旦足够更新的转折进入，其余的则无法排行榜。
    if (turns.length >= limit && Date.parse(summary.updatedAt) < turns[limit - 1]!.time) break;
    const stored = await conversations.get(project, summary.id).catch(() => undefined);
    if (!stored) continue;
    const branch = (await conversations.view(project, stored)).getBranch();
    for (const item of conversationItems(branch, false)) {
      if (item.type !== "userMessage" || !item.changes?.files) continue;
      const message = item as UserMessage;
      turns.push({
        conversation: { id: summary.id, title: summary.title },
        ...(message.timestamp !== undefined ? { at: new Date(message.timestamp).toISOString() } : {}),
        message: message.text.length > HISTORY_MESSAGE_MAX_CHARS ? `${message.text.slice(0, HISTORY_MESSAGE_MAX_CHARS - 1)}…` : message.text,
        changes: (message.changes?.items ?? []).map(({ path, kind, lines }) => ({ path, kind, ...(lines ? { lines } : {}) })),
        ...(message.changes?.undone ? { undone: true } : {}),
        time: message.timestamp ?? Date.parse(summary.updatedAt),
      });
    }
    turns.sort((left, right) => right.time - left.time);
  }
  return turns.slice(0, limit).map(({ time: _, ...turn }) => turn);
}

/** 一日使用项目中一个型号，不使用项目代号。 */
export type PluginUsageRow = Omit<UsageRow, "projectId">;

export function projectUsage(rows: readonly UsageRow[], projectId: string): PluginUsageRow[] {
  return rows.filter((row) => row.projectId === projectId).map(({ projectId: _, ...row }) => row);
}
