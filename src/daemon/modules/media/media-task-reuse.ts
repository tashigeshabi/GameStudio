import { createHash } from "node:crypto";
import {
  GenerationShutdown,
  mediaTaskJournal,
  type MediaTaskJournal,
} from "./media-task-journal.js";

/**
 * 守护进程拥有的付费先决条件，由其它独立的任务共享。范围由主机提供（包、 账户、 输入），绝不是一个插件路径。只有成功、 明确的有效性检查才能取代保存的前提条件。
 */
export class MediaTaskReuse {
  readonly #pending = new Map<string, Promise<unknown>>();
  readonly #shutdown = new AbortController();

  constructor(private readonly directory: string) {}

  async use(
    scope: unknown,
    validate: (value: unknown, signal: AbortSignal) => Promise<boolean>,
    create: (
      journal: MediaTaskJournal,
      signal: AbortSignal,
    ) => Promise<unknown>,
    waiter?: AbortSignal,
  ): Promise<unknown> {
    waiter?.throwIfAborted();
    this.#shutdown.signal.throwIfAborted();
    // 对象字段命令不是不同的钻机设置。保留数组命令，它可以带意义，同时使主机拥有的 JSON 对象正常化。
    const text = JSON.stringify(scope, (_key, value: unknown) =>
      value && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(
            Object.entries(value).sort(([a], [b]) =>
              a < b ? -1 : a > b ? 1 : 0,
            ),
          )
        : value,
    );
    const normalized: unknown = JSON.parse(text);
    const id = createHash("sha256").update(text).digest("hex");
    let work = this.#pending.get(id);
    if (!work) {
      work = this.#run(id, normalized, validate, create).finally(() =>
        this.#pending.delete(id),
      );
      this.#pending.set(id, work);
    }
    // 服务员从来不拥有共享请求或期刊租赁。
    const value = await new Promise<unknown>((resolve, reject) => {
      const abort = () => reject(waiter!.reason);
      waiter?.addEventListener("abort", abort, { once: true });
      void work
        .then(resolve, reject)
        .finally(() => waiter?.removeEventListener("abort", abort));
    });
    return structuredClone(value);
  }

  async #run(
    id: string,
    scope: unknown,
    validate: (value: unknown, signal: AbortSignal) => Promise<boolean>,
    create: (
      journal: MediaTaskJournal,
      signal: AbortSignal,
    ) => Promise<unknown>,
  ): Promise<unknown> {
    const signal = this.#shutdown.signal;
    const journal = await mediaTaskJournal(this.directory, id);
    let creating = false;
    try {
      const previous = await journal.begin(scope);
      if (previous.state === "done") {
        const valid = await validate(structuredClone(previous.outputs), signal);
        signal.throwIfAborted();
        if (valid === true) return previous.outputs;
        if (valid !== false)
          throw new Error(
            "Shared task validation must confirm valid or expired",
          );
        // 保留租约直到旧收据被移除。任何同时代的服务员都无法用其陈旧的过期观察来取代新的条目。
        await journal.clear();
        journal.release();
        return await this.#run(id, scope, validate, create);
      }
      if (previous.state !== "new")
        throw new Error(
          "The shared paid task cannot safely be recreated; check the provider before retrying",
        );
      creating = true;
      const value = await create(journal, signal);
      const text = JSON.stringify(value);
      if (text === undefined || Buffer.byteLength(text) > 16 * 1024)
        throw new Error("Shared task value must fit in 16 KB of JSON");
      const saved: unknown = JSON.parse(text);
      await journal.finish(saved);
      return saved;
    } catch (cause) {
      // 在任何已付的呈件再次尝试之前，拒绝回调。无法确定或已完成的呈件必须保留，包括关闭时。
      if (creating && !journal.hasSubmissions()) await journal.clear();
      throw cause;
    } finally {
      await journal.settled();
      journal.release();
    }
  }

  async close(): Promise<void> {
    this.#shutdown.abort(new GenerationShutdown());
    await Promise.allSettled([...this.#pending.values()]);
  }
}
