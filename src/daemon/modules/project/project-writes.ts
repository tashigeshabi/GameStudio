import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";

export class ProjectWriteError extends Error {
  readonly statusCode = 409;
  constructor(
    message: string,
    readonly code: "workspace_busy" | "workspace_stale",
  ) {
    super(message);
  }
}

/** 请求等待工作区操作多久才被拒绝。 */
const ENTER_WAIT_MS = 120_000;

/**
 * HTTP 请求在独家工作区操作前已经在飞行排水中。短片只读到工作区，在一个工作区中读到，并写到等待。恢复文件会替换：读到结果，写字会被拒绝，而不是在恢复的内容上应用。
 */
export class ProjectWrites {
  #requests = new WeakMap<FastifyRequest, () => void>();
  #running = new WeakSet<FastifyRequest>();
  track(request: FastifyRequest, release: () => void): void {
    this.#requests.set(request, release);
  }
  release(request: FastifyRequest): void {
    this.#requests.get(request)?.();
    this.#requests.delete(request);
  }
  install(app: FastifyInstance): void {
    const writes = this;
    // 断开的客户端不会取消它的处理器。在恢复前排出实际操作，而不是在套接字中止时释放。
    app.addHook("onRoute", (route) => {
      const handler = route.handler;
      route.handler = async function (request, reply) {
        writes.#running.add(request);
        try {
          return await handler.call(this, request, reply);
        } finally {
          writes.#running.delete(request);
          writes.release(request);
        }
      };
    });
    app.addHook("onResponse", async (request) => {
      if (!writes.#running.has(request)) writes.release(request);
    });
    app.addHook("onError", async (request) => {
      if (!writes.#running.has(request)) writes.release(request);
    });
  }
  #states = new Map<
    string,
    {
      version: string;
      active: number;
      lock?: { kind: "snapshot" | "mutation"; done: Promise<void> };
      drained?: () => void;
    }
  >();
  #state(id: string) {
    let state = this.#states.get(id);
    if (!state) {
      state = { version: "0", active: 0 };
      this.#states.set(id, state);
    }
    return state;
  }
  isMutating(id: string): boolean {
    return this.#state(id).lock?.kind === "mutation";
  }
  version(id: string): string {
    return this.#state(id).version;
  }
  initialize(id: string, version: string): void {
    this.#state(id).version = version;
  }
  changed(id: string): string {
    return (this.#state(id).version = randomUUID());
  }
  assertVersion(id: string, version?: string): void {
    const state = this.#state(id);
    if (
      (version !== undefined && version !== state.version) ||
      (version === undefined && state.version !== "0")
    ) {
      throw new ProjectWriteError(
        "The workspace was restored. Reload it before saving changes.",
        "workspace_stale",
      );
    }
  }
  /**
   * 将请求认可到工作区。 `read` 请求不会更改它；写到工作区版本的内容是用它编写的。
   */
  async enter(id: string, read: boolean, version?: string): Promise<() => void> {
    const state = this.#state(id);
    const deadline = Date.now() + ENTER_WAIT_MS;
    while (state.lock && !(read && state.lock.kind === "snapshot")) {
      const remaining = deadline - Date.now();
      if (state.lock.kind === "mutation" && !read || remaining <= 0)
        throw new ProjectWriteError(
          "The workspace is being checkpointed or restored. Try again when it finishes.",
          "workspace_busy",
        );
      let timer!: ReturnType<typeof setTimeout>;
      await Promise.race([
        state.lock.done,
        new Promise<void>((resolve) => { timer = setTimeout(resolve, remaining); }),
      ]);
      clearTimeout(timer);
    }
    // 读取的读取工作区是现在的，所以没有版本可以匹配。
    if (!read) this.assertVersion(id, version);
    state.active++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (--state.active === 0) state.drained?.();
    };
  }
  /**
   * 运行守护进程自己制作的写法，例如保存一个完成的一代输出。
   * 也没有编辑版本可匹配，没有人拒绝，因此它等待一个快照或恢复，。
   * 中止 `signal` 结束等待：删除项目在取消运行时会保留工作区。
   */
  async write<T>(id: string, operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const state = this.#state(id);
    while (state.lock) {
      signal?.throwIfAborted();
      let stop!: () => void;
      const aborted = new Promise<void>((resolve) => { stop = resolve; });
      signal?.addEventListener("abort", stop, { once: true });
      try {
        await Promise.race([state.lock.done, aborted]);
      } finally {
        signal?.removeEventListener("abort", stop);
      }
    }
    signal?.throwIfAborted();
    state.active++;
    try {
      return await operation();
    } finally {
      if (--state.active === 0) state.drained?.();
    }
  }
  async exclusive<T>(id: string, operation: () => Promise<T>): Promise<T> {
    return this.#exclusive(id, operation, "mutation");
  }
  /**
   * 快照可以等待另一个快照，也可以在不出现新转折的情况下恢复。编辑器仍然会排水，在快照读取时会被拒绝。
   */
  async snapshot<T>(id: string, operation: () => Promise<T>): Promise<T> {
    const state = this.#state(id);
    while (state.lock) await state.lock.done;
    return this.#exclusive(id, operation, "snapshot");
  }
  async #exclusive<T>(
    id: string,
    operation: () => Promise<T>,
    kind: "snapshot" | "mutation",
  ): Promise<T> {
    const state = this.#state(id);
    if (state.lock)
      throw new ProjectWriteError(
        "Another workspace operation is running.",
        "workspace_busy",
      );
    let unlock!: () => void;
    const done = new Promise<void>((resolve) => {
      unlock = resolve;
    });
    state.lock = { kind, done };
    try {
      if (state.active)
        await new Promise<void>((resolve) => {
          state.drained = resolve;
        });
      return await operation();
    } finally {
      state.drained = undefined;
      state.lock = undefined;
      unlock();
    }
  }
}
