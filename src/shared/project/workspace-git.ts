import type { CheckpointChangeItem, CheckpointFileView } from "@/shared/contracts/contracts.js";

/** 目前的工作区与 HEAD 相比有所变化，独立于轮次检查站。 */
export interface WorkspaceGitChange extends Pick<
  CheckpointChangeItem,
  "path" | "kind" | "lines"
> {
  untracked?: boolean;
  conflicted?: boolean;
}

export interface WorkspaceGitChanges {
  available: boolean;
  /** 在第一次承诺之前或当 Git 无法使用时缺席。 */
  head?: string;
  changes: WorkspaceGitChange[];
}

export interface WorkspaceGitFileView extends CheckpointFileView {
  /** 链接和子模块列表中不读其目标。 */
  unsupported?: boolean;
}
