import { appName } from "@/shared/config/index.js";
import type { AgentNoticeKind } from "./agent-notices.js";

/** 系统通知打开的对话，或者主窗口显示的对话。 */
export interface AgentNotificationTarget {
  projectId: string;
  conversationId: string;
}

/** 对话现场已经打开了一个守护进程光标。 */
export interface AgentResultRead extends AgentNotificationTarget {
  epoch: string;
  eventId: number;
}

/**
 * 系统是否允许应用显示通知。 `quiet` 通知没有横幅就到达通知中心。 `unknown` 是一个系统，其应用不能读取许可，例如 Windows； `unavailable` 是 macOS 开发架构，它与其他每个应用共享 Electron 的许可。
 */
export type AgentNotificationPermission = "allowed" | "denied" | "not-determined" | "quiet" | "unknown" | "unavailable";

/**
 * 通知设置和措辞。
 * 渲染器拥有两者，因为设置与其它渲染器偏好共存，措辞遵循 UI 语言；主过程保存了它发送的上一份拷贝，因此通知在窗口关闭时仍然有效。
 * 声音遵循系统的通知设置。
 */
export interface AgentNotificationPreferences {
  enabled: boolean;
  /** `waiting` 和 `unread` 描述Dock徽章，任务栏的覆页或托盘徽章。 */
  text: Record<AgentNoticeKind, string> & { fallbackTitle: string; waiting: string; unread: string };
}

export const DEFAULT_AGENT_NOTIFICATION_PREFERENCES: AgentNotificationPreferences = {
  enabled: true,
  text: {
    fallbackTitle: appName,
    approval: "Waiting for your approval",
    question: "Has a question for you",
    plan: "A plan is ready for your review",
    completed: "Finished",
    failed: "Stopped with an error",
    waiting: "Waiting for you",
    unread: "Unread results",
  },
};

const MAX_TEXT_LENGTH = 200;

/** 检查 IPC 发送的首选项。 */
export function parseAgentNotificationPreferences(value: unknown): AgentNotificationPreferences | undefined {
  if (!value || typeof value !== "object") return undefined;
  const candidate = value as Partial<AgentNotificationPreferences>;
  if (typeof candidate.enabled !== "boolean") return undefined;
  const text = candidate.text as Record<string, unknown> | undefined;
  if (!text || typeof text !== "object") return undefined;
  const parsed = {} as AgentNotificationPreferences["text"];
  for (const key of Object.keys(DEFAULT_AGENT_NOTIFICATION_PREFERENCES.text) as (keyof AgentNotificationPreferences["text"])[]) {
    const entry = text[key];
    if (typeof entry !== "string" || !entry.trim() || entry.length > MAX_TEXT_LENGTH) return undefined;
    parsed[key] = entry;
  }
  return { enabled: candidate.enabled, text: parsed };
}

/** 检查一个通过 IPC 发送的目标； `null` 表示没有对话。 */
export function parseAgentNotificationTarget(value: unknown): AgentNotificationTarget | null | undefined {
  if (value === null) return null;
  if (!value || typeof value !== "object") return undefined;
  const { projectId, conversationId } = value as Partial<AgentNotificationTarget>;
  if (typeof projectId !== "string" || !projectId || projectId.length > 200) return undefined;
  if (typeof conversationId !== "string" || !conversationId || conversationId.length > 200) return undefined;
  return { projectId, conversationId };
}

/** 检查 IPC 上传的光标。 */
export function parseAgentResultRead(value: unknown): AgentResultRead | undefined {
  const target = parseAgentNotificationTarget(value);
  if (!target) return undefined;
  const { epoch, eventId } = value as Partial<AgentResultRead>;
  if (typeof epoch !== "string" || !epoch || epoch.length > 200) return undefined;
  if (typeof eventId !== "number" || !Number.isSafeInteger(eventId) || eventId <= 0) return undefined;
  return { ...target, epoch, eventId };
}
