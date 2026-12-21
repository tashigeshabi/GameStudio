import type { ApprovalDecision, ApprovalRequestDetails } from "../../shared/agent/agent-runtimes.js";
import type { NativeActivity, NativeTask } from "../../shared/contracts/contracts.js";
import { record } from "./driver-context.js";
import type { NativeActivityStore } from "./native-activity.js";

/** 一条线 Codex 开始用于这个对话线的子剂，或者另一个子剂。 */
export interface CodexChild {
  threadId: string;
  title: string;
  /** 开始于规划，所以可能只读。 */
  readOnly: boolean;
  /** 轮次了，停止它。 */
  turnId?: string;
  /** 对话的线的转动运行转动工作。 */
  rootTurnId?: string;
}

interface Command {
  threadId: string;
  itemId: string;
  turnId?: string;
  processId?: string;
  command: string;
  output: string;
  /** 它已经超越了它的轮回，所以它表现为一项任务。 */
  background: boolean;
}

/** 追踪器向应用服务器询问什么。 */
export interface CodexTaskControl {
  /** 将子代理线条的信息路径到此对话中。 */
  bind(threadId: string): void;
  /** 线程命令仍然运行，按项目排列。 */
  terminals(threadId: string): Promise<Array<{ itemId: string; processId?: string }>>;
  terminate(threadId: string, processId: string): Promise<void>;
  interrupt(threadId: string, turnId: string): Promise<void>;
}

/** 运行的背景命令被检查的次数，因为 Codex 可能不会报告命令的结束。 */
const TERMINAL_POLL_MS = 2_000;
const MAX_COMMAND_OUTPUT = 4_000;
/** 完成的轮次的指令从未报告过，但经过这么多次后会被删除。 */
const MAX_COMMANDS = 200;

const subagentTask = (threadId: string) => `subagent:${threadId}`;
const terminalTask = (threadId: string, itemId: string) => `terminal:${threadId}:${itemId}`;

/**
 * 遵循 Codex 的子代理和背景命令横跨转折，从应用服务器对对话线索及其子代理线索的通知中，将其显示为对话的本土任务。
 */
export class CodexTasks {
  readonly #children = new Map<string, CodexChild>();
  readonly #commands = new Map<string, Command>();
  #poll?: ReturnType<typeof setTimeout>;
  #polling = false;
  #closed = false;

  constructor(
    private readonly store: NativeActivityStore,
    private readonly control: CodexTaskControl,
  ) {}

  child(threadId: unknown): CodexChild | undefined {
    return typeof threadId === "string" ? this.#children.get(threadId) : undefined;
  }

  get hasBackgroundWork(): boolean {
    return this.store.hasRunningTasks;
  }

  snapshot(): NativeActivity {
    return this.store.snapshot();
  }

  answer(requestId: string, decision: ApprovalDecision): boolean {
    return this.store.answer(requestId, decision);
  }

  /**
   * 读取对话线程（`root`）或子剂线程的一条通知。 `readOnly` 表示根当前转动是否为计划。
   */
  notification(root: string, method: string, params: Record<string, unknown>, readOnly: boolean): void {
    if (this.#closed) return;
    const threadId = typeof params.threadId === "string" ? params.threadId : undefined;
    if (!threadId || (threadId !== root && !this.#children.has(threadId))) return;
    const child = this.#children.get(threadId);
    switch (method) {
      case "item/started":
      case "item/completed": {
        const item = record(params.item);
        if (!item) return;
        if (item.type === "subAgentActivity" || item.type === "collabAgentToolCall")
          this.#subagentItem(threadId, item, child?.readOnly ?? readOnly);
        else if (item.type === "commandExecution")
          this.#commandItem(threadId, params.turnId, item, method === "item/completed");
        else if (child && item.type === "agentMessage" && method === "item/completed" && typeof item.text === "string")
          this.store.output(subagentTask(threadId), `${item.text}\n`);
        return;
      }
      case "item/commandExecution/outputDelta": {
        const command = typeof params.itemId === "string" ? this.#commands.get(params.itemId) : undefined;
        if (!command || typeof params.delta !== "string") return;
        command.output = (command.output + params.delta).slice(-MAX_COMMAND_OUTPUT);
        if (command.background) this.store.output(terminalTask(command.threadId, command.itemId), params.delta);
        return;
      }
      case "turn/started": {
        const turn = record(params.turn);
        if (!child || typeof turn?.id !== "string") return;
        child.turnId = turn.id;
        child.rootTurnId = typeof turn.rootTurnId === "string" ? turn.rootTurnId : undefined;
        this.store.run(subagentTask(threadId), "subagent", { title: child.title, canCancel: true });
        return;
      }
      case "turn/completed": {
        const turn = record(params.turn);
        const turnId = typeof turn?.id === "string" ? turn.id : undefined;
        this.#detach(threadId, turnId);
        if (!child || (turnId && child.turnId && turnId !== child.turnId)) return;
        child.turnId = undefined;
        this.store.offerCancel(subagentTask(threadId), false);
        this.store.finish(subagentTask(threadId), turn?.status === "failed" ? "failed" : turn?.status === "interrupted" ? "cancelled" : "completed");
        return;
      }
      case "thread/closed":
        if (child) this.store.finish(subagentTask(threadId), "interrupted");
        return;
      case "serverRequest/resolved":
        this.store.withdraw(params.requestId);
        return;
    }
  }

  /** 询问某人有关副智能体的请求；一旦停止，则无决定权。 */
  ask(threadId: string, rpcId: string | number, request: ApprovalRequestDetails): Promise<ApprovalDecision | undefined> {
    const child = this.#children.get(threadId);
    if (!child) return Promise.resolve(undefined);
    return this.store.ask(subagentTask(threadId), rpcId, child.title, request);
  }

  async cancel(id: string): Promise<void> {
    const command = [...this.#commands.values()].find((entry) => entry.background && terminalTask(entry.threadId, entry.itemId) === id);
    if (command) {
      const processId = command.processId;
      await this.store.cancel(id, async () => {
        if (!processId) throw new Error("Codex has not identified this command's process");
        await this.control.terminate(command.threadId, processId);
        this.#schedulePoll(0);
      });
      return;
    }
    const child = [...this.#children.values()].find((entry) => subagentTask(entry.threadId) === id);
    const turnId = child?.turnId;
    await this.store.cancel(id, async () => {
      if (!child || !turnId) throw new Error("This task cannot be stopped");
      await this.control.interrupt(child.threadId, turnId);
    });
  }

  /** 停止运行，因为对话让它运行的服务器离开。 */
  async stopAll(): Promise<void> {
    const stops: Array<Promise<unknown>> = [];
    for (const command of this.#commands.values())
      if (command.background && command.processId)
        stops.push(this.control.terminate(command.threadId, command.processId));
    for (const child of this.#children.values())
      if (child.turnId) stops.push(this.control.interrupt(child.threadId, child.turnId));
    await Promise.allSettled(stops);
  }

  /** 应用服务器消失了，它运行的一切。 */
  disconnect(): void {
    clearTimeout(this.#poll);
    this.#poll = undefined;
    this.#commands.clear();
    for (const child of this.#children.values()) child.turnId = undefined;
    this.store.disconnect();
  }

  close(): void {
    this.#closed = true;
    this.disconnect();
    this.store.close();
  }

  #subagentItem(threadId: string, item: Record<string, unknown>, readOnly: boolean): void {
    if (item.type === "subAgentActivity") {
      const agent = item.agentThreadId;
      if (typeof agent !== "string" || !agent) return;
      if (item.kind === "started") this.#register(agent, agentTitle(item.agentPath), readOnly);
      // 子代理在父母轮次后结束自己轮次后在这里报告。
      else if (item.kind === "interrupted") this.store.finish(subagentTask(agent), "cancelled");
      return;
    }
    if (item.tool === "spawnAgent" && Array.isArray(item.receiverThreadIds))
      for (const agent of item.receiverThreadIds)
        if (typeof agent === "string" && agent) this.#register(agent, promptTitle(item.prompt), readOnly);
    const states = record(item.agentsStates);
    for (const [agent, raw] of Object.entries(states ?? {})) {
      const status = collabStatus(record(raw)?.status);
      if (status && this.#children.get(agent)?.turnId === undefined) this.store.finish(subagentTask(agent), status);
    }
  }

  #register(threadId: string, title: string, readOnly: boolean): void {
    if (this.#children.has(threadId)) return;
    this.#children.set(threadId, { threadId, title, readOnly });
    this.control.bind(threadId);
    this.store.run(subagentTask(threadId), "subagent", { title });
  }

  #commandItem(threadId: string, turnId: unknown, item: Record<string, unknown>, completed: boolean): void {
    const itemId = item.id;
    if (typeof itemId !== "string") return;
    let command = this.#commands.get(itemId);
    if (!completed) {
      if (command || item.status !== "inProgress") return;
      command = {
        threadId,
        itemId,
        ...(typeof turnId === "string" ? { turnId } : {}),
        command: commandText(item.command),
        output: "",
        background: false,
      };
      this.#commands.set(itemId, command);
      this.#trim();
    }
    if (!command) return;
    if (typeof item.processId === "string" && item.processId) {
      command.processId = item.processId;
      if (command.background) this.store.offerCancel(terminalTask(threadId, itemId), true);
    }
    if (!completed) return;
    this.#commands.delete(itemId);
    if (!command.background) return;
    const id = terminalTask(threadId, itemId);
    if (typeof item.aggregatedOutput === "string" && !command.output) this.store.output(id, item.aggregatedOutput);
    this.store.finish(id, item.status === "failed" || (typeof item.exitCode === "number" && item.exitCode !== 0) ? "failed" : "completed");
  }

  /** 命令在回合结束时仍然运行，在后台继续。 */
  #detach(threadId: string, turnId: string | undefined): void {
    let detached = false;
    for (const command of this.#commands.values()) {
      if (command.threadId !== threadId || command.background || (turnId && command.turnId && command.turnId !== turnId)) continue;
      command.background = true;
      detached = true;
      this.store.run(terminalTask(threadId, command.itemId), "terminal", {
        title: command.command,
        output: command.output,
        canCancel: Boolean(command.processId),
      });
    }
    if (detached) this.#schedulePoll(0);
  }

  #trim(): void {
    if (this.#commands.size <= MAX_COMMANDS) return;
    const stale = [...this.#commands.values()].find(({ background }) => !background);
    if (stale) this.#commands.delete(stale.itemId);
  }

  #schedulePoll(delay = TERMINAL_POLL_MS): void {
    if (this.#closed || this.#polling) return;
    clearTimeout(this.#poll);
    this.#poll = setTimeout(() => void this.#check(), delay);
    this.#poll.unref?.();
  }

  /** Codex 可以结束一个轮次，而不报告一个已经退出的弹壳的命令的结束。 */
  async #check(): Promise<void> {
    this.#poll = undefined;
    const threads = new Set([...this.#commands.values()].filter(({ background }) => background).map(({ threadId }) => threadId));
    if (!threads.size) return;
    this.#polling = true;
    try {
      for (const threadId of threads) {
        let live: Array<{ itemId: string; processId?: string }>;
        try {
          live = await this.control.terminals(threadId);
        } catch {
          // 没有列表，每个命令的结束就是它所告诉我们的。
          continue;
        }
        const running = new Map(live.map((entry) => [entry.itemId, entry.processId]));
        for (const command of [...this.#commands.values()]) {
          if (command.threadId !== threadId || !command.background) continue;
          const id = terminalTask(threadId, command.itemId);
          if (!running.has(command.itemId)) {
            this.#commands.delete(command.itemId);
            this.store.finish(id, "completed");
            continue;
          }
          const processId = running.get(command.itemId);
          if (processId && !command.processId) {
            command.processId = processId;
            this.store.offerCancel(id, true);
          }
        }
      }
    } finally {
      this.#polling = false;
    }
    if (!this.#closed && [...this.#commands.values()].some(({ background }) => background)) this.#schedulePoll();
  }
}

/** 命令，如该人会打它，没有贝壳 Codex 包它。 */
export function commandText(value: unknown): string {
  const text = Array.isArray(value)
    ? value.map(String).join(" ")
    : typeof value === "string"
      ? value
      : "";
  const wrapped = text.match(/^\S*\/(?:ba|z)?sh -l?c (["'])([\s\S]*)\1$/);
  return wrapped ? wrapped[2]! : text;
}

function agentTitle(path: unknown): string {
  const name = typeof path === "string" ? path.split("/").filter(Boolean).at(-1) : undefined;
  return name && name !== "root" ? name : "Codex subagent";
}

function promptTitle(prompt: unknown): string {
  const line = typeof prompt === "string" ? prompt.trim().split("\n")[0]?.trim() : "";
  return line ? line.slice(0, 80) : "Codex subagent";
}

function collabStatus(status: unknown): Exclude<NativeTask["status"], "running"> | undefined {
  switch (status) {
    case "completed":
      return "completed";
    case "interrupted":
    case "shutdown":
      return "cancelled";
    case "errored":
    case "notFound":
      return "failed";
    default:
      return undefined;
  }
}
