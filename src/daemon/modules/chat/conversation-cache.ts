import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { open, stat } from "node:fs/promises";
import { setImmediate } from "node:timers/promises";
import { CURRENT_SESSION_VERSION, parseSessionEntries, SessionManager, type FileEntry, type SessionInfo } from "@earendil-works/pi-coding-agent";
import type { PromptImage, ProjectState } from "@/shared/contracts/contracts.js";
import type { ConversationImageStore } from "./conversation-images.js";
import { boundToolOutput, MAX_TOOL_OUTPUT } from "@/daemon/modules/agent/tool-output.js";

interface CachedSession {
  signature: string;
  inode: number;
  size: number;
  offset: number;
  /** 文件的第一和最后一个字节是读的，从一个重写中告诉一个附件，而不再读一遍全部内容。 */
  sample: string;
  appendable: boolean;
  entries: FileEntry[];
  manager: SessionManager;
}

export type ConversationInfo = Pick<SessionInfo, "path" | "id" | "name" | "created" | "modified" | "messageCount" | "firstMessage">;

/** 仅读 UI 视图，且没有图像和长的工具输出。绝不将这些管理器传递给智能体。 */
export class ConversationCache {
  readonly #cache = new Map<string, CachedSession>();
  readonly #loading = new Map<string, Promise<SessionManager | undefined>>();
  readonly #metadata = new Map<string, { signature: string; info: ConversationInfo }>();

  constructor(private readonly images?: ConversationImageStore) {}

  async info(project: ProjectState, file: string): Promise<ConversationInfo | undefined> {
    const stats = await stat(file).catch(() => undefined);
    if (!stats) { this.#metadata.delete(file); this.#cache.delete(file); return undefined; }
    const signature = fileSignature(stats);
    const cached = this.#metadata.get(file);
    if (cached?.signature === signature) return cached.info;
    const manager = await this.read(project, file);
    if (!manager) return undefined;
    const info = sessionInfo(manager, file, stats.mtime);
    // 缓存字节的签名，而不是更新的附加。
    this.#metadata.set(file, { signature: this.#cache.get(file)?.signature ?? signature, info });
    return info;
  }

  forgetDirectory(directory: string): void {
    for (const file of this.#cache.keys()) if (file.startsWith(`${directory}/`)) this.#cache.delete(file);
    for (const file of this.#metadata.keys()) if (file.startsWith(`${directory}/`)) this.#metadata.delete(file);
  }

  read(project: ProjectState, file: string): Promise<SessionManager | undefined> {
    // 轮次后开始的读取器必须再次验证文件：较早的读取器可能在最后的附加之前检查过它。
    const read = () => this.#read(project, file);
    const promise = (this.#loading.get(file) ?? Promise.resolve()).then(read, read);
    this.#loading.set(file, promise);
    const settled = () => { if (this.#loading.get(file) === promise) this.#loading.delete(file); };
    void promise.then(settled, settled);
    return promise;
  }

  async #read(project: ProjectState, file: string): Promise<SessionManager | undefined> {
    const stats = await stat(file).catch(() => undefined);
    if (!stats) { this.#cache.delete(file); return undefined; }
    const signature = fileSignature(stats);
    const cached = this.#cache.get(file);
    if (cached?.signature === signature) {
      this.#cache.delete(file);
      this.#cache.set(file, cached);
      return cached.manager;
    }
    // 只有在文件从读取的地方成长而不需要迁移时，才会重新使用条目。
    // Pi 仅附加到当前版本的会话，所以其第一个和最后一个字节是读取的，从重写中告诉一个附件。
    // 每一个附件都读一遍，每个附件都让每个消息在长篇大论中在数百个 MB 上等待。
    const appended = cached?.appendable && cached.offset === cached.size && cached.inode === stats.ino && stats.size > cached.size
      && await fileSample(file, cached.size) === cached.sample;
    const entries = appended ? [...cached.entries] : [];
    const start = appended ? cached.offset : 0;
    let offset = start;
    // 内置图像可以使一个记录的数十个 MB。收集字节直到其新行，而不是反复复制和扫描一个不完整的字符串。
    let fragments: Buffer[] = [];
    let pendingBytes = 0;
    if (stats.size > start) {
      for await (const chunk of createReadStream(file, { start, end: stats.size - 1, highWaterMark: 64 * 1024 })) {
        const bytes = chunk as Buffer;
        let chunkStart = 0;
        for (let newline = bytes.indexOf(10); newline >= 0; newline = bytes.indexOf(10, chunkStart)) {
          fragments.push(bytes.subarray(chunkStart, newline));
          pendingBytes += newline - chunkStart;
          const line = Buffer.concat(fragments, pendingBytes).toString("utf8");
          offset += pendingBytes + 1;
          fragments = [];
          pendingBytes = 0;
          for (const entry of parseSessionEntries(line)) {
            entries.push(this.#projectEntry(project.id, entry));
          }
          chunkStart = newline + 1;
        }
        if (chunkStart < bytes.length) {
          fragments.push(bytes.subarray(chunkStart));
          pendingBytes += bytes.length - chunkStart;
        }
        // 事件-浏览转折之间，包括缓冲线条之间的分解和媒体工作。
        await this.images?.flush(project.id);
        await setImmediate();
      }
      const trailing = parseSessionEntries(Buffer.concat(fragments, pendingBytes).toString("utf8"));
      if (trailing.length) {
        entries.push(...trailing.map((entry) => this.#projectEntry(project.id, entry)));
        offset = stats.size;
      }
    }
    if (entries[0]?.type !== "session") return undefined;
    const appendable = entries[0].version === CURRENT_SESSION_VERSION;
    const manager = SessionManager.inMemory(project.workspacePath, undefined, entries);
    const loaded = { signature, inode: stats.ino, size: stats.size, offset,
      sample: await fileSample(file, stats.size), appendable, entries, manager };
    this.#cache.delete(file);
    this.#cache.set(file, loaded);
    while (this.#cache.size > 32) this.#cache.delete(this.#cache.keys().next().value!);
    // 运行可能在此同步读出时完成。包含其最后的附加。
    const latest = await stat(file).catch(() => undefined);
    if (!latest || fileSignature(latest) !== signature) return this.#read(project, file);
    return manager;
  }

  #projectEntry(projectId: string, entry: FileEntry): FileEntry {
    const message = entry.type === "message" ? entry.message : entry.type === "custom_message" ? entry
      : entry.type === "context_edit" ? entry.replacement : undefined;
    if (!message || !("content" in message) || !Array.isArray(message.content)) return entry;
    if ("role" in message && message.role === "toolResult") message.content = shownToolOutput(message.content as { type: string }[]) as typeof message.content;
    if (!this.images) return entry;
    message.content = message.content.map((content) => {
      if (content.type !== "image") return content;
      if (!["image/png", "image/jpeg", "image/webp", "image/gif"].includes(content.mimeType)) return { ...content, data: "" };
      const reference = this.images!.project(projectId, { mediaType: content.mimeType as PromptImage["mediaType"], data: content.data });
      return { ...content, data: "", url: reference.url };
    }) as typeof message.content;
    return entry;
  }
}

/**
 * 只保留工具输出一个对话显示，这正是所有视图需要的。聊天在缩短文本之前会加入结果的文本，因此此选项也会显示相同内容。
 */
function shownToolOutput<T extends { type: string }>(content: T[]): T[] {
  const text = (block: T): block is T & { text: string } => block.type === "text" && typeof (block as { text?: unknown }).text === "string";
  const joined = content.filter(text).map((block) => block.text).join("");
  if (joined.length <= MAX_TOOL_OUTPUT) return content;
  // 切片的字符串保存整个字符串的内存，复制后就让它消失。
  const shown = JSON.parse(JSON.stringify(boundToolOutput(joined))) as string;
  const first = content.find(text);
  return content.flatMap((block) => block === first ? [{ ...block, text: shown }] : text(block) ? [] : [block]);
}

/** 重复的会话的开始和结束会有多少内容显示一个附件。 */
const SAMPLE_BYTES = 64 * 1024;

/** 文件首个 `size` 字节的第一和最后一字节的文摘，这些文摘保存着它的头和最新的记录。 */
async function fileSample(file: string, size: number): Promise<string> {
  const hash = createHash("sha256").update(String(size));
  const handle = await open(file, "r");
  try {
    for (const start of new Set([0, Math.max(0, size - SAMPLE_BYTES)])) {
      const bytes = Buffer.alloc(Math.min(SAMPLE_BYTES, size - start));
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, start);
      hash.update(bytes.subarray(0, bytesRead));
    }
  } finally {
    await handle.close();
  }
  return hash.digest("hex");
}

function fileSignature(stats: { ino: number; size: number; mtimeMs: number; ctimeMs: number }): string {
  return `${stats.ino}:${stats.size}:${stats.mtimeMs}:${stats.ctimeMs}`;
}

function sessionInfo(manager: SessionManager, file: string, mtime: Date): ConversationInfo {
  const header = manager.getHeader()!;
  const messages = manager.getEntries().filter((entry) => entry.type === "message");
  let firstMessage = "";
  let latestActivity = 0;
  for (const entry of messages) {
    const message = entry.message;
    if (message.role !== "user" && message.role !== "assistant") continue;
    const time = typeof message.timestamp === "number" ? message.timestamp : Date.parse(entry.timestamp);
    if (Number.isFinite(time)) latestActivity = Math.max(latestActivity, time);
    if (message.role === "user" && !firstMessage) {
      const content = message.content;
      firstMessage = typeof content === "string" ? content : content.filter((block) => block.type === "text").map((block) => block.text).join(" ");
    }
  }
  const headerTime = Date.parse(header.timestamp);
  // 即使是复制的消息已经过时，最近还是会进行新加固的聊天。
  const activity = header.parentSession && Number.isFinite(headerTime) ? Math.max(latestActivity, headerTime) : latestActivity;
  return { path: file, id: manager.getSessionId(), name: manager.getSessionName(),
    created: new Date(header.timestamp), modified: activity > 0 ? new Date(activity) : Number.isFinite(headerTime) ? new Date(headerTime) : mtime,
    messageCount: messages.length, firstMessage: firstMessage || "(no messages)" };
}
