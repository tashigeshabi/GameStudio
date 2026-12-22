import type {
  CheckpointChangeItem,
  CheckpointFileView,
  CheckpointUndoRequest,
  CheckpointUndoResponse,
  CheckpointHistory,
} from "@/shared/contracts/contracts.js";
import { request } from "@/renderer/api/core/request.js";

/** 列出检查点消息的轮次位置。 */
export async function getCheckpointChanges(projectId: string, conversationId: string, checkpointId: string): Promise<CheckpointChangeItem[]> {
  const { changes } = await request<{ changes: CheckpointChangeItem[] }>(`/projects/${projectId}/conversations/${conversationId}/checkpoints/${encodeURIComponent(checkpointId)}/changes`);
  return changes;
}

/** 阅读其中的一份文件，就像轮次前一样，如轮次离开一样。 */
export async function getCheckpointFile(projectId: string, conversationId: string, checkpointId: string, filePath: string): Promise<CheckpointFileView> {
  return request(`/projects/${projectId}/conversations/${conversationId}/checkpoints/${encodeURIComponent(checkpointId)}/file?path=${encodeURIComponent(filePath)}`);
}

/**
 * 收回一个轮次的文件更改并保持对话。
 * 没有 `conflicts`，它以409状态拒绝，在轮次后再次更改文件时拒绝 `ApiError.conflicts` 中的路径。
 * 要覆盖它们， `expected` 将显示的路径命名为用户；当其他文件现在被更改时，它拒绝同样的方式。
 */
export async function undoCheckpoint(projectId: string, conversationId: string, checkpointId: string, conflicts?: CheckpointUndoRequest["conflicts"], expected?: string[]): Promise<CheckpointUndoResponse> {
  return changeCheckpointFiles("undo", projectId, conversationId, checkpointId, conflicts, expected);
}

/** 重新应用仅已撤销路径，与 Undo 相同的冲突检查。 */
export async function reapplyCheckpoint(projectId: string, conversationId: string, checkpointId: string, conflicts?: CheckpointUndoRequest["conflicts"], expected?: string[]): Promise<CheckpointUndoResponse> {
  return changeCheckpointFiles("reapply", projectId, conversationId, checkpointId, conflicts, expected);
}

function changeCheckpointFiles(direction: "undo" | "reapply", projectId: string, conversationId: string, checkpointId: string, conflicts?: CheckpointUndoRequest["conflicts"], expected?: string[]): Promise<CheckpointUndoResponse> {
  return request(`/projects/${projectId}/conversations/${conversationId}/checkpoints/${encodeURIComponent(checkpointId)}/${direction}`, {
    method: "POST",
    body: JSON.stringify({ conflicts, expected } satisfies CheckpointUndoRequest),
  });
}

/** 恢复或撤销是否被切断，可能已经留下了项目文件部分更改。 */
export async function getUnfinishedRestore(projectId: string): Promise<boolean> {
  const { unfinished } = await request<{ unfinished: boolean }>(`/projects/${projectId}/checkpoints/unfinished`);
  return unfinished;
}

/**
 * 列出在恢复或被截断的撤销后将文件放回会做什么：“ 添加” 带回文件，“ 被删除 ” 把它拿走。这些项目对文件的状态没有说明。
 */
export async function getUnfinishedChanges(projectId: string): Promise<CheckpointChangeItem[]> {
  const { changes } = await request<{ changes: CheckpointChangeItem[] }>(`/projects/${projectId}/checkpoints/unfinished/changes`);
  return changes;
}

/** 恢复或撤销被切断的文件之前，将文件放回原位。 */
export async function restoreUnfinished(projectId: string): Promise<void> {
  return request(`/projects/${projectId}/checkpoints/unfinished/restore`, { method: "POST" });
}

/** 项目的文件历史会用磁盘记录什么。时间，以及它释放前的清除历史，以及多少转折无法恢复。 */
export async function getCheckpointHistory(projectId: string, before?: number): Promise<CheckpointHistory> {
  return request(`/projects/${projectId}/checkpoints/history${before === undefined ? "" : `?before=${before}`}`);
}

/** 在每一项目的文件历史被自动清除了多少天之后；0 保存它。 */
export function getFileHistorySettings(): Promise<{ autoClearDays: number; problem?: string }> {
  return request("/settings/file-history");
}

export function setFileHistorySettings(autoClearDays: number): Promise<{ autoClearDays: number }> {
  return request("/settings/file-history", { method: "PUT", body: JSON.stringify({ autoClearDays }) });
}

/** 从一个时间之前删除项目的文件历史。时间的转折无法再被撤销。 */
export async function clearCheckpointHistory(projectId: string, before: number): Promise<void> {
  await request(`/projects/${projectId}/checkpoints/history/clear`, { method: "POST", body: JSON.stringify({ before }) });
}
