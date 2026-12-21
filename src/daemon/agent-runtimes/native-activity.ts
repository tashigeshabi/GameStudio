import { randomUUID } from "node:crypto";
import type {
  ApprovalDecision,
  ApprovalRequestDetails,
} from "../../shared/agent/agent-runtimes.js";
import type { NativeActivity, NativeTask } from "../../shared/contracts/contracts.js";

interface Task extends Omit<NativeTask, "canCancel"> {
  cancelOffered: boolean;
}

/** 将多久公布一项任务或批准事项的变更。 */
const STATE_PUBLISH_MS = 120;
/** 单是新产出就公布多久。 */
const OUTPUT_PUBLISH_MS = 1_000;
/** 输出任务保存：其最新部分。 */
const MAX_OUTPUT = 4_000;
const MAX_TASKS = 80;
const MAX_FINISHED_SHOWN = 20;

/**
 * 一个编码智能体的作品，与对话的转折不同，例如子智能体和背景终端：运行什么，其近期输出，以及等待的批准。司机报告；人看到并阻止了它。
 */
export class NativeActivityStore {
  #tasks = new Map<string, Task>();
  #approvals = new Map<
    string,
    {
      rpcId: string | number;
      item: NativeActivity["approvals"][number];
      resolve: (decision?: ApprovalDecision) => void;
    }
  >();
  #publishTimer?: ReturnType<typeof setTimeout>;
  /** 预定出版时间到期。 */
  #publishAt = 0;
  #closed = false;

  constructor(private readonly publish?: (activity?: NativeActivity) => void) {}

  get hasRunningTasks(): boolean {
    return [...this.#tasks.values()].some(({ status }) => status === "running");
  }

  snapshot(): NativeActivity {
    const tasks = [...this.#tasks.values()].reverse();
    return {
      tasks: [
        ...tasks.filter(({ status }) => status === "running"),
        ...tasks.filter(({ status }) => status !== "running").slice(0, MAX_FINISHED_SHOWN),
      ].map(({ cancelOffered, ...task }) => ({
        ...task,
        canCancel: cancelOffered && task.status === "running" && !task.stopping,
      })),
      approvals: [...this.#approvals.values()].map(({ item }) => item),
    };
  }

  status(id: string): NativeTask["status"] | undefined {
    return this.#tasks.get(id)?.status;
  }

  /** 显示任务为运行，保留它已经显示的，除非它已完成。 */
  run(
    id: string,
    kind: NativeTask["kind"],
    details: { title?: string; description?: string; output?: string; canCancel?: boolean } = {},
  ): void {
    if (this.#closed) return;
    let task = this.#tasks.get(id);
    if (!task) {
      task = { id, kind, output: "", status: "running", cancelOffered: false, stopping: false };
      this.#tasks.set(id, task);
      this.#evict();
    } else if (task.status !== "running") {
      task.status = "running";
      task.stopping = false;
      task.output = "";
      // 跑得又快了，这是最新一例。
      this.#tasks.delete(id);
      this.#tasks.set(id, task);
    }
    if (details.title !== undefined) task.title = details.title.slice(0, 500);
    if (details.description !== undefined) task.description = details.description.slice(0, 2_000);
    if (details.output !== undefined) task.output = details.output.replaceAll("\r\n", "\n").slice(-MAX_OUTPUT);
    if (details.canCancel !== undefined) task.cancelOffered = details.canCancel;
    this.#changed();
  }

  /** 此人现在是否可以停止任务。 */
  offerCancel(id: string, offered: boolean): void {
    const task = this.#tasks.get(id);
    if (!task || task.cancelOffered === offered) return;
    task.cancelOffered = offered;
    this.#changed();
  }

  /** 添加输出一个任务，保留它的最新部分。 */
  output(id: string, text: string): void {
    const task = this.#tasks.get(id);
    if (!task || !text) return;
    task.output = (task.output + text.replaceAll("\r\n", "\n")).slice(-MAX_OUTPUT);
    // 单是输出，运行中的命令可能不断写作，出版次数较少。
    this.#changed(OUTPUT_PUBLISH_MS);
  }

  finish(id: string, status: Exclude<NativeTask["status"], "running">): void {
    const task = this.#tasks.get(id);
    if (!task || task.status !== "running") return;
    task.status = task.stopping && status === "completed" ? "cancelled" : status;
    task.stopping = false;
    for (const [requestId, pending] of this.#approvals) {
      if (pending.item.taskId === id) this.#settle(requestId);
    }
    this.#changed();
  }

  async cancel(id: string, send: () => Promise<void>): Promise<void> {
    const task = this.#tasks.get(id);
    if (task?.status !== "running" || !task.cancelOffered || task.stopping)
      throw new Error("This task cannot be stopped");
    task.stopping = true;
    this.#changed();
    try {
      await send();
    } catch (error) {
      task.stopping = false;
      this.#changed();
      throw error;
    }
  }

  /** 以任务为代表询问人；任务结束或请求被先撤回时，没有决定。 */
  ask(
    taskId: string,
    rpcId: string | number,
    title: string,
    request: ApprovalRequestDetails,
  ): Promise<ApprovalDecision | undefined> {
    if (this.#closed || this.#tasks.get(taskId)?.status !== "running")
      return Promise.resolve(undefined);
    const requestId = randomUUID();
    return new Promise((resolve) => {
      this.#approvals.set(requestId, {
        rpcId,
        item: { requestId, taskId, title, request },
        resolve,
      });
      this.#changed();
    });
  }

  answer(requestId: string, decision: ApprovalDecision): boolean {
    const pending = this.#approvals.get(requestId);
    if (!pending) return false;
    if (decision === "allow-always" && !pending.item.request.always)
      throw new Error("This request can only be allowed once");
    this.#settle(requestId, decision);
    return true;
  }

  /** 智能体撤回了一项请求，例如因为其终止了。 */
  withdraw(rpcId: unknown): void {
    for (const [id, pending] of this.#approvals) {
      if (pending.rpcId === rpcId) this.#settle(id);
    }
  }

  /** 智能体走了：没有什么东西能继续运行，。 */
  disconnect(): void {
    for (const [id] of this.#approvals) this.#settle(id);
    for (const task of this.#tasks.values()) {
      if (task.status === "running") {
        task.status = "interrupted";
        task.stopping = false;
      }
    }
    this.#changed();
  }

  close(): void {
    if (this.#closed) return;
    this.disconnect();
    this.#closed = true;
    clearTimeout(this.#publishTimer);
    this.#publishTimer = undefined;
    this.publish?.();
  }

  #evict(): void {
    if (this.#tasks.size <= MAX_TASKS) return;
    const finished = [...this.#tasks.values()].find(({ status }) => status !== "running");
    if (finished) this.#tasks.delete(finished.id);
  }

  #settle(id: string, decision?: ApprovalDecision): void {
    const pending = this.#approvals.get(id);
    this.#approvals.delete(id);
    pending?.resolve(decision);
    this.#changed();
  }

  #changed(delay = STATE_PUBLISH_MS): void {
    if (this.#closed || !this.publish) return;
    const at = Date.now() + delay;
    if (this.#publishTimer) {
      if (this.#publishAt <= at) return;
      clearTimeout(this.#publishTimer);
    }
    this.#publishAt = at;
    this.#publishTimer = setTimeout(() => {
      this.#publishTimer = undefined;
      this.publish?.(this.snapshot());
    }, delay);
    this.#publishTimer.unref?.();
  }
}
