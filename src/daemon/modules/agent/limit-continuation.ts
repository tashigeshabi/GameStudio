import type { AgentUsageLimit, LimitResume } from "../../../shared/contracts/contracts.js";
import { limitResumeAt } from "../../../shared/agent/limit-resume.js";

/** 自动续接到期后，若其他会话仍占用项目，按此间隔重试。 */
const PROJECT_BUSY_RETRY_MS = 30_000;

export interface LimitContinuationSnapshot {
  /** 编码智能体和账户限制属于。 */
  account: string;
  limits?: readonly AgentUsageLimit[];
  enabled: boolean;
  projectBusy: boolean;
  send(): void;
}

/** 一旦对话无法接收到信息，即未定义：它已经消失，脱离了编码智能体，或者其项目还没有准备好。 */
type LimitContinuationLookup = (projectId: string, conversationId: string) => Promise<LimitContinuationSnapshot | undefined>;

interface Scheduled {
  projectId: string;
  conversationId: string;
  failedAt: number;
  account?: string;
  at?: number;
  skipped: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

/**
 * 继续按使用限制停止的对话，一旦它重新发送。调度会停留在内存中，所以它运行时 OhMyGame 打开，以显示的谈话为准，并在 OhMyGame 退出时结束。对话中发生的其它事都会通过 `changed` 结束。
 */
export class LimitContinuations {
  readonly #scheduled = new Map<string, Scheduled>();

  constructor(private readonly lookup: LimitContinuationLookup) {}

  changed(projectId: string, conversationId: string, limitReached: boolean): void {
    this.#remove(key(projectId, conversationId));
    if (!limitReached) return;
    const scheduled: Scheduled = { projectId, conversationId, failedAt: Date.now(), skipped: false };
    this.#scheduled.set(key(projectId, conversationId), scheduled);
    this.#settleInBackground(scheduled);
  }

  /** 限制报告可以在其解释失败后提出。 */
  limitsReported(): void {
    for (const scheduled of this.#scheduled.values()) {
      if (scheduled.at === undefined) this.#settleInBackground(scheduled);
    }
  }

  /** 轮次的牌子上显示的是什么？ */
  async status(projectId: string, conversationId: string): Promise<LimitResume | undefined> {
    const scheduled = this.#scheduled.get(key(projectId, conversationId));
    const snapshot = scheduled && await this.#settle(scheduled);
    if (!snapshot || scheduled?.at === undefined) return undefined;
    return { at: scheduled.at, state: !snapshot.enabled ? "off" : scheduled.skipped ? "skipped" : "armed" };
  }

  /** 那个人开始写一条信息，所以接下来要说什么是他们的。 */
  skip(projectId: string, conversationId: string): void {
    const scheduled = this.#scheduled.get(key(projectId, conversationId));
    if (scheduled) scheduled.skipped = true;
  }

  close(): void {
    for (const id of [...this.#scheduled.keys()]) this.#remove(id);
  }

  /** 到期时正常工作。未定义何时替换或同时结束。 */
  async #settle(scheduled: Scheduled): Promise<LimitContinuationSnapshot | undefined> {
    const snapshot = await this.lookup(scheduled.projectId, scheduled.conversationId);
    if (!this.#applies(scheduled, snapshot)) return undefined;
    scheduled.account = snapshot.account;
    scheduled.at ??= limitResumeAt(snapshot.limits, scheduled.failedAt);
    if (scheduled.at !== undefined) scheduled.timer ??= this.#start(scheduled, scheduled.at - Date.now());
    return snapshot;
  }

  #settleInBackground(scheduled: Scheduled): void {
    void this.#settle(scheduled).catch((cause) => console.warn("Could not schedule the continue after a usage limit", cause));
  }

  /** 每次检查后都会直接询问，中间之间没有等待。结束一个不再适用的日程。 */
  #applies(scheduled: Scheduled, snapshot: LimitContinuationSnapshot | undefined): snapshot is LimitContinuationSnapshot {
    const id = key(scheduled.projectId, scheduled.conversationId);
    if (this.#scheduled.get(id) !== scheduled) return false;
    if (snapshot && (scheduled.account ?? snapshot.account) === snapshot.account) return true;
    this.#remove(id);
    return false;
  }

  #start(scheduled: Scheduled, delay: number): ReturnType<typeof setTimeout> {
    return setTimeout(() => {
      void this.#due(scheduled).catch((cause) => console.warn("Could not continue after a usage limit", cause));
    }, delay);
  }

  async #due(scheduled: Scheduled): Promise<void> {
    const snapshot = await this.lookup(scheduled.projectId, scheduled.conversationId);
    if (!this.#applies(scheduled, snapshot)) return;
    if (snapshot.enabled && !scheduled.skipped && snapshot.projectBusy) {
      scheduled.timer = this.#start(scheduled, PROJECT_BUSY_RETRY_MS);
      return;
    }
    this.#remove(key(scheduled.projectId, scheduled.conversationId));
    // 查完之后就再也没指望了所以不能在中间传出一个人的信息。
    if (snapshot.enabled && !scheduled.skipped) snapshot.send();
  }

  #remove(id: string): void {
    clearTimeout(this.#scheduled.get(id)?.timer);
    this.#scheduled.delete(id);
  }
}

function key(projectId: string, conversationId: string): string {
  return `${projectId}:${conversationId}`;
}
