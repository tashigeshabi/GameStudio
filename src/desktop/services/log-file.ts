import { appendFileSync, mkdirSync } from "node:fs";
import { mkdir, open, rename, rm, type FileHandle } from "node:fs/promises";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import {
  MAX_LOG_INPUT_LENGTH,
  OMITTED_LOG_TEXT,
} from "../../shared/utils/log-redaction.js";

const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
const DEFAULT_MAX_FILES = 3;

/** 输出以块状到达，并逐行记录。 */
export interface LogStream {
  write(chunk: string | Uint8Array): void;
  /** 记录一个部分的最后一行。 */
  flush(): void;
}

export interface LogWriter {
  line(text: string): void;
  /** 单独的线缓冲器，用于运抵时与其他输出互换的输出。 */
  stream(): LogStream;
}

export interface RotatingLogFileOptions {
  directory: string;
  /** `daemon` 写 `daemon.log`，然后将旧输出移动到 `daemon.1.log`， `daemon.2.log`。 */
  name: string;
  maxBytes?: number;
  /** 包含当前文件。 */
  maxFiles?: number;
  redact?: (line: string) => string;
  now?: () => Date;
}

class LineBuffer implements LogStream {
  #pending = "";
  #discarding = false;
  // 字符可以被一个进程输出的两个块分割。
  readonly #decoder = new StringDecoder("utf8");

  constructor(private readonly emit: (line: string) => void) {}

  write(chunk: string | Uint8Array): void {
    let text =
      typeof chunk === "string"
        ? chunk
        : this.#decoder.write(Buffer.from(chunk));
    if (this.#discarding) {
      const end = text.indexOf("\n");
      if (end === -1) return;
      this.#discarding = false;
      text = text.slice(end + 1);
    }
    this.#pending += text;
    let end = this.#pending.indexOf("\n");
    while (end !== -1) {
      const line = this.#pending.slice(0, end);
      this.emit(
        line.length > MAX_LOG_INPUT_LENGTH
          ? OMITTED_LOG_TEXT
          : line.endsWith("\r")
            ? line.slice(0, -1)
            : line,
      );
      this.#pending = this.#pending.slice(end + 1);
      end = this.#pending.indexOf("\n");
    }
    if (this.#pending.length > MAX_LOG_INPUT_LENGTH) {
      // 继续丢弃直到逻辑行结束。记录一个部分 JSON 记录可以将证书与识别证书的字段分开。
      this.#pending = "";
      this.#discarding = true;
      this.emit(OMITTED_LOG_TEXT);
    }
  }

  flush(): void {
    this.#pending += this.#decoder.end();
    if (this.#pending && !this.#discarding) this.emit(this.#pending);
    this.#pending = "";
    this.#discarding = false;
  }
}

/**
 * 仅附加日志，每行都经过编辑和时间戳。行是写在后台的，所以日志永远不会阻断 Electron 主线程，只保存最新的文件。无法写入的日志会静静地停止：日志永远不会失败应用。
 */
export class RotatingLogFile implements LogWriter, LogStream {
  readonly path: string;
  #output = new LineBuffer((line) => this.line(line));
  #pending: Buffer[] = [];
  #draining?: Promise<void>;
  #handle?: FileHandle;
  #size = 0;
  #failed = false;

  constructor(private readonly options: RotatingLogFileOptions) {
    this.path = this.#file(0);
  }

  write(chunk: string | Uint8Array): void {
    this.#output.write(chunk);
  }

  flush(): void {
    this.#output.flush();
  }

  stream(): LogStream {
    return new LineBuffer((line) => this.line(line));
  }

  /** 带有换行符的文字，如输出错误，每次写一次印行。 */
  line(text: string): void {
    if (this.#failed) return;
    const time = (this.options.now?.() ?? new Date()).toISOString();
    const redacted = this.options.redact ? this.options.redact(text) : text;
    const lines = redacted.split(/\r?\n/).map((line) => `${time} ${line}\n`);
    this.#pending.push(Buffer.from(lines.join(""), "utf8"));
    // 稍后的勾选开始，所以 flushSync 仍然可以取在它之前记录的线路。
    this.#draining ??= Promise.resolve().then(() => this.#drain());
  }

  /** 解决所有已登录的行的文字。 */
  async idle(): Promise<void> {
    while (this.#draining) await this.#draining;
  }

  /**
   * 写入行仍然在等待，同步，以等待一个即将结束且无法等待背景写入的过程。
   */
  flushSync(): void {
    this.flush();
    if (this.#failed || !this.#pending.length) return;
    try {
      mkdirSync(this.options.directory, { recursive: true, mode: 0o700 });
      appendFileSync(this.path, Buffer.concat(this.#pending.splice(0)), {
        mode: 0o600,
      });
    } catch {
      // 对于一个即将结束的进程，我们别无选择。
    }
  }

  async close(): Promise<void> {
    this.flush();
    await this.idle();
    await this.#closeHandle();
  }

  async #drain(): Promise<void> {
    const maxBytes = this.options.maxBytes ?? DEFAULT_MAX_BYTES;
    try {
      while (this.#pending.length) {
        const entries = this.#pending.splice(0);
        let batch: Buffer[] = [];
        let batchSize = 0;
        for (const entry of entries) {
          if (!this.#handle) await this.#open();
          const written = this.#size + batchSize;
          if (written > 0 && written + entry.length > maxBytes) {
            await this.#writeOut(batch);
            batch = [];
            batchSize = 0;
            await this.#rotate();
          }
          batch.push(entry);
          batchSize += entry.length;
        }
        await this.#writeOut(batch);
      }
    } catch {
      this.#failed = true;
      this.#pending = [];
      await this.#closeHandle();
    } finally {
      this.#draining = undefined;
    }
  }

  async #writeOut(batch: Buffer[]): Promise<void> {
    if (!batch.length) return;
    const bytes = Buffer.concat(batch);
    await this.#handle!.write(bytes);
    this.#size += bytes.length;
  }

  async #open(): Promise<void> {
    await mkdir(this.options.directory, { recursive: true, mode: 0o700 });
    this.#handle = await open(this.path, "a", 0o600);
    this.#size = (await this.#handle.stat()).size;
  }

  async #rotate(): Promise<void> {
    // Windows 无法重命名打开的文件。
    await this.#closeHandle();
    const maxFiles = Math.max(1, this.options.maxFiles ?? DEFAULT_MAX_FILES);
    await rm(this.#file(maxFiles - 1), { force: true });
    for (let index = maxFiles - 2; index >= 0; index--) {
      try {
        await rename(this.#file(index), this.#file(index + 1));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    await this.#open();
  }

  async #closeHandle(): Promise<void> {
    const handle = this.#handle;
    this.#handle = undefined;
    await handle?.close().catch(() => {
      // 把手柄是走了，不管怎么样。
    });
  }

  #file(index: number): string {
    const suffix = index === 0 ? "" : `.${index}`;
    return path.join(
      this.options.directory,
      `${this.options.name}${suffix}.log`,
    );
  }
}
