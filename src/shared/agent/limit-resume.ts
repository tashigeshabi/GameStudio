import type { AgentUsageLimit } from "@/shared/contracts/contracts.js";

/** 一旦限制重新发送，发送到智能体的文本将保留英文。 */
export const LIMIT_RESUME_PROMPT = "Continue where you left off.";

/** 报告重置后边缘，所以第一次请求不再被拒绝。 */
export const LIMIT_RESUME_MARGIN_MS = 30_000;

/**
 * 继续（ms）：每个耗尽的窗口之后的边距失败掉落到里面的已重置，或者当没有人报告未来重置时的 undefined。失败后打开的窗口被其他工作耗尽，一个没有长度的窗口无法放置，因此无法重启旧的对话。
 */
export function limitResumeAt(limits: readonly AgentUsageLimit[] | undefined, failedAt: number, now = Date.now()): number | undefined {
  const resets = (limits ?? [])
    .filter((limit) => limit.usedPercent >= 100 && limit.resetsAt !== undefined && limit.windowMinutes !== undefined)
    .filter((limit) => limit.resetsAt! * 1000 > now && (limit.resetsAt! - limit.windowMinutes! * 60) * 1000 <= failedAt)
    .map((limit) => limit.resetsAt! * 1000);
  return resets.length ? Math.max(...resets) + LIMIT_RESUME_MARGIN_MS : undefined;
}
