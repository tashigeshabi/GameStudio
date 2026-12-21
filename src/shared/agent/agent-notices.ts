/**
 * 智能体需要用户在不查看时听到的内容：请求批准、 提问、 完成轮次、 提出计划或失败。守护进程记录了这些内容；桌面应用将它们显示为系统通知。通知中从未包含及时或回复的文本。
 */
export type AgentNoticeKind = "approval" | "question" | "plan" | "completed" | "failed";

/** 等待用户采取行动的种类。 */
export type AgentWaitingKind = Extract<AgentNoticeKind, "approval" | "question">;

export interface AgentNotice {
  /** 在一个守护进程内增加；参见 `AgentNoticesResponse.epoch`。 */
  seq: number;
  kind: AgentNoticeKind;
  projectId: string;
  /** 记录通知时项目名称；项目消失时 `null`。 */
  projectName: string | null;
  conversationId: string;
  /** 说明等待通知的内容，以便一旦答复就撤回。 */
  waitingId?: string;
  /** 关闭轮次的运行时间事件，用于检查结果是否在屏幕上。 */
  resultEventId?: number;
  at: number;
}

/** 用户仍然必须采取行动。 */
export interface AgentWaiting {
  id: string;
  kind: AgentWaitingKind;
  projectId: string;
  conversationId: string;
}

export interface AgentNoticesResponse {
  /**
   * 每次守护进程启动时都会更改。一个看到新纪元从 `latestSeq` 恢复而未显示任何内容的阅读器，因此重启时不会重放旧通知。
   */
  epoch: string;
  /** 迄今记录的最高 `seq`；没有记录时为0。 */
  latestSeq: number;
  /** 以 `after` 请求的后方通知，时间最久者为先。 */
  notices: AgentNotice[];
  /** 总是在等待用户，最老的第一。 */
  waiting: AgentWaiting[];
}
