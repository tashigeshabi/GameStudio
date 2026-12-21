import { randomUUID } from "node:crypto";
import type { AgentNotice, AgentNoticeKind, AgentNoticesResponse, AgentWaiting } from "../../../shared/agent/agent-notices.js";
import type { RuntimeEvent, ThreadItem } from "../../../shared/contracts/contracts.js";

/**
 * 关于桌面应用的通知：智能体需要用户在任何地方听到的内容。
 * 它从每个项目读取运行时事件，并保留一个小的日志内存，所以重启时从不重播之前的通知。
 * 停止的轮次不会产生任何结果，而提出计划时，最后会发出计划通知，而不是完成计划通知。
 */
export class AgentNoticeLog {
  readonly epoch = randomUUID();
  readonly #notices: AgentNotice[] = [];
  readonly #waiting = new Map<string, AgentWaiting>();
  /** 由他主持谈判的谈话提出了计划。 */
  readonly #proposedPlans = new Set<string>();
  #latestSeq = 0;

  constructor(
    private readonly projectName: (projectId: string) => string | null,
    private readonly options: { capacity?: number; now?: () => number } = {},
  ) {}

  /** 运行在事件发布内部，因此这里的失败决不能到达发布智能体。 */
  event(event: RuntimeEvent): void {
    try {
      this.#record(event);
    } catch {
      // 通知丢失；转动继续。
    }
  }

  read(after: number): AgentNoticesResponse {
    return {
      epoch: this.epoch,
      latestSeq: this.#latestSeq,
      notices: this.#notices.filter((notice) => notice.seq > after),
      waiting: [...this.#waiting.values()],
    };
  }

  #record(event: RuntimeEvent): void {
    const conversationId = event.conversationId;
    if (!conversationId) return;
    const key = conversationKey(event.projectId, conversationId);
    switch (event.type) {
      case "item.started":
      case "item.updated":
      case "item.completed":
        this.#item(event.projectId, conversationId, event.data.item);
        return;
      case "agent.started":
        this.#proposedPlans.delete(key);
        return;
      case "agent.completed":
        this.#clearRequests(key);
        this.#add(this.#proposedPlans.delete(key) ? "plan" : "completed", event.projectId, conversationId, { resultEventId: event.id });
        return;
      case "agent.error":
        this.#clearRequests(key);
        this.#proposedPlans.delete(key);
        this.#add("failed", event.projectId, conversationId, { resultEventId: event.id });
        return;
      case "agent.cancelled":
        this.#clearRequests(key);
        this.#proposedPlans.delete(key);
        return;
      default:
        return;
    }
  }

  #item(projectId: string, conversationId: string, item: ThreadItem): void {
    if (item.type === "proposedPlan") {
      this.#proposedPlans.add(conversationKey(projectId, conversationId));
      return;
    }
    if (item.type !== "approvalRequest" && item.type !== "userInputRequest") return;
    const id = `${conversationKey(projectId, conversationId)}:${item.id}`;
    if (item.status !== "inProgress") {
      this.#waiting.delete(id);
      return;
    }
    if (this.#waiting.has(id)) return;
    // Claude 代码通过等待批准的工具来提问。
    const kind = item.type === "approvalRequest" && item.request.tool !== "AskUserQuestion" ? "approval" : "question";
    this.#waiting.set(id, { id, kind, projectId, conversationId });
    this.#add(kind, projectId, conversationId, { waitingId: id });
  }

  /** 结束的轮次不再等待它的批准或问题。 */
  #clearRequests(key: string): void {
    for (const [id, waiting] of this.#waiting) {
      if (conversationKey(waiting.projectId, waiting.conversationId) === key) this.#waiting.delete(id);
    }
  }

  #add(kind: AgentNoticeKind, projectId: string, conversationId: string, detail: Pick<AgentNotice, "waitingId" | "resultEventId"> = {}): void {
    this.#notices.push({
      seq: ++this.#latestSeq,
      kind,
      projectId,
      projectName: this.projectName(projectId),
      conversationId,
      ...detail,
      at: (this.options.now ?? Date.now)(),
    });
    const capacity = this.options.capacity ?? 200;
    if (this.#notices.length > capacity) this.#notices.splice(0, this.#notices.length - capacity);
  }
}

function conversationKey(projectId: string, conversationId: string): string {
  return `${projectId}:${conversationId}`;
}
