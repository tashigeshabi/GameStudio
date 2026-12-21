import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

/** 年龄，天数，之后文件历史可以自动清除；0 保存。 */
export const FILE_HISTORY_AUTO_CLEAR_DAYS = [0, 7, 30, 90, 365] as const;

/**
 * 每一个项目的文件历史要自动清除多少天，并带有它的prune。0，默认值，保存到用户清除为止。
 */
export class FileHistorySettingsStore {
  #days = 0;
  #problem?: string;
  #loaded?: Promise<void>;
  #queue = Promise.resolve();
  readonly #file: string;

  constructor(directory: string) {
    this.#file = path.join(directory, "file-history-settings.json");
  }

  async get(): Promise<{ autoClearDays: number; problem?: string }> {
    await (this.#loaded ??= this.#load());
    return {
      autoClearDays: this.#days,
      ...(this.#problem ? { problem: this.#problem } : {}),
    };
  }

  set(autoClearDays: number): Promise<{ autoClearDays: number }> {
    const run = this.#queue.then(async () => {
      await this.get();
      if (this.#problem) throw new Error(this.#problem);
      if (!allowed(autoClearDays)) throw new Error("Invalid file history age");
      await mkdir(path.dirname(this.#file), { recursive: true });
      const temporary = `${this.#file}.${randomUUID()}.tmp`;
      try {
        await writeFile(
          temporary,
          JSON.stringify({ version: 1, autoClearDays }) + "\n",
          { mode: 0o600 },
        );
        await rename(temporary, this.#file);
      } finally {
        await rm(temporary, { force: true });
      }
      this.#days = autoClearDays;
      return { autoClearDays };
    });
    this.#queue = run.then(
      () => {},
      () => {},
    );
    return run;
  }

  async #load(): Promise<void> {
    try {
      const stored = JSON.parse(await readFile(this.#file, "utf8")) as Record<
        string,
        unknown
      >;
      if (
        stored.version !== 1 ||
        !allowed(stored.autoClearDays) ||
        Object.keys(stored).some(
          (key) => !["version", "autoClearDays"].includes(key),
        )
      )
        throw new Error("Unsupported settings");
      this.#days = stored.autoClearDays;
    } catch (cause) {
      // 无法读取的设置为无所解析，并保留原样。
      this.#days = 0;
      if ((cause as NodeJS.ErrnoException).code !== "ENOENT")
        this.#problem =
          "File history settings cannot be read. Fix or remove file-history-settings.json before changing them.";
    }
  }
}

function allowed(days: unknown): days is number {
  return (FILE_HISTORY_AUTO_CLEAR_DAYS as readonly unknown[]).includes(days);
}
