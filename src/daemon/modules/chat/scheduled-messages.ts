import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ScheduledMessage } from "../../../shared/contracts/contracts.js";

/** 长相之间等待时间最长的信息，这也是应该再次尝试的时间。 */
const CHECK_MS = 30_000;

/** 查找后直接运行，返回 false 或丢弃以等待消息。 */
export type ScheduledSend = () => boolean;

interface Stored extends ScheduledMessage {
  projectId: string;
  conversationId: string;
}

/**
 * 被请求者稍后发送的消息。这些信息被保存，因此它们能从重新开始运行中幸存。寄出的信息中， OhMyGame 关闭后，被保存为丢失，无法在启动时发送，也使崩溃前发送的信息无法两次发送。
 */
export class ScheduledMessages {
  readonly #file: string;
  readonly #messages = new Map<string, Stored>();
  #timer?: ReturnType<typeof setTimeout>;
  #writes: Promise<void> = Promise.resolve();

  constructor(
    dataDirectory: string,
    /** 当对话不复存在时未定义。 */
    private readonly lookup: (projectId: string, conversationId: string, prompt: string) => Promise<ScheduledSend | undefined>,
    private readonly onChange: (projectId: string, conversationId: string, messages: ScheduledMessage[]) => void,
  ) {
    this.#file = path.join(dataDirectory, "scheduled-messages.json");
  }

  async load(): Promise<void> {
    let saved: string;
    try {
      saved = await readFile(this.#file, "utf8");
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === "ENOENT") return;
      throw cause;
    }
    const now = Date.now();
    const { messages } = JSON.parse(saved) as { messages: Stored[] };
    for (const message of messages.map((item) => ({ ...item, ...(item.at <= now ? { missed: true } : {}) }))) this.#messages.set(message.id, message);
    this.#arm();
  }

  list(projectId: string, conversationId: string): ScheduledMessage[] {
    return [...this.#messages.values()]
      .filter((message) => message.projectId === projectId && message.conversationId === conversationId)
      .sort((a, b) => a.at - b.at)
      .map(({ id, prompt, at, missed }) => ({ id, prompt, at, ...(missed ? { missed } : {}) }));
  }

  add(projectId: string, conversationId: string, prompt: string, at: number): void {
    const message: Stored = { id: randomUUID(), projectId, conversationId, prompt, at };
    this.#messages.set(message.id, message);
    this.#changed(message);
  }

  remove(projectId: string, conversationId: string, id: string): boolean {
    const message = this.#messages.get(id);
    if (message?.projectId !== projectId || message.conversationId !== conversationId) return false;
    this.#messages.delete(id);
    this.#changed(message);
    return true;
  }

  /** 等待着所保存的东西。仍在进行的观察发现它的信息已经消失，却一无所获。 */
  async close(): Promise<void> {
    clearTimeout(this.#timer);
    this.#messages.clear();
    await this.#writes;
  }

  #arm(): void {
    clearTimeout(this.#timer);
    const now = Date.now();
    const waiting = [...this.#messages.values()].filter((message) => !message.missed);
    if (!waiting.length) return;
    const untilNext = waiting.map((message) => message.at - now).filter((delay) => delay > 0);
    this.#timer = setTimeout(() => void this.#check(), Math.min(CHECK_MS, ...untilNext));
  }

  async #check(): Promise<void> {
    const now = Date.now();
    const due = [...this.#messages.values()].filter((message) => !message.missed && message.at <= now).sort((a, b) => a.at - b.at);
    for (const message of due) {
      try {
        const send = await this.lookup(message.projectId, message.conversationId, message.prompt);
        // 检查后直接询问，中间没有等待，所以删除的讯息始终不被接受。
        if (this.#messages.get(message.id) !== message || (send && !send())) continue;
        this.#messages.delete(message.id);
        this.#changed(message);
      } catch (cause) {
        console.warn("Could not send a scheduled message yet", cause);
      }
    }
    this.#arm();
  }

  #changed(message: Stored): void {
    this.#save();
    this.onChange(message.projectId, message.conversationId, this.list(message.projectId, message.conversationId));
    this.#arm();
  }

  #save(): void {
    const messages = [...this.#messages.values()].map(({ id, projectId, conversationId, prompt, at }) => ({ id, projectId, conversationId, prompt, at }));
    this.#writes = this.#writes.then(async () => {
      await mkdir(path.dirname(this.#file), { recursive: true });
      const temporary = `${this.#file}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, `${JSON.stringify({ messages }, null, 2)}\n`);
        await rename(temporary, this.#file);
      } catch (cause) {
        await rm(temporary, { force: true });
        throw cause;
      }
    }).catch((cause) => console.warn("Could not save scheduled messages", cause));
  }
}
