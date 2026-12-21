import { randomUUID } from "node:crypto";

/** 为何对项目窗口的要求没有价值就终止了。 */
export type ClaimFailure = "cancelled" | "unclaimed" | "declined" | "timeout" | "failed";

interface Waiting<T, D> {
  projectId: string;
  detail: D;
  started: boolean;
  declined: string[];
  timer?: NodeJS.Timeout;
  resolve(value: T): void;
  reject(error: Error): void;
}

export interface WindowClaimsOptions {
  /** 应用软件有多少窗口可以打开项目，每个窗口可能都需请求。 */
  windows(projectId: string): number;
  /** 告诉项目窗口请求被放弃了所以那个被它阻止的。 */
  cancel(projectId: string, request: string): void;
  /** 请求失败的错误。 */
  error(kind: ClaimFailure, message: string): Error;
}

/**
 * 请守护进程将项目的打开窗口作为事件，因为它没有自己的页面。
 * 一个窗口在它采取行动之前就声称有请求，所以只有一个如此；一个窗口不能接受它因为什么而下降，一旦每个开放的窗口都存在，请求就因他们的理由而失败。
 * 无人及时提出要求，或要求其打电话者停止，但被放弃，窗口也听到。
 */
export class WindowClaims<T, D> {
  readonly #waiting = new Map<string, Waiting<T, D>>();

  constructor(private readonly options: WindowClaimsOptions) {}

  /**
   * 发布一个带有 `publish` 的请求，并等待窗口的值。 `unclaimed` 是在 `startMs` 内没有窗口声称时的错误。
   */
  request(projectId: string, detail: D, start: {
    startMs: number;
    unclaimed: string;
    signal?: AbortSignal;
    publish(request: string, expires: number): void;
  }): Promise<T> {
    const { signal } = start;
    if (signal?.aborted) return Promise.reject(this.options.error("cancelled", "Cancelled"));
    const request = randomUUID();
    return new Promise<T>((resolve, reject) => {
      const settle = () => {
        clearTimeout(waiting.timer);
        signal?.removeEventListener("abort", abort);
        this.#waiting.delete(request);
      };
      const waiting: Waiting<T, D> = {
        projectId,
        detail,
        started: false,
        declined: [],
        resolve: (value) => { settle(); resolve(value); },
        reject: (error) => { settle(); reject(error); },
      };
      const abort = () => this.#give(request, waiting, "cancelled", "Cancelled");
      this.#waiting.set(request, waiting);
      this.#arm(request, waiting, start.startMs, "unclaimed", start.unclaimed);
      signal?.addEventListener("abort", abort, { once: true });
      start.publish(request, Date.now() + start.startMs);
    });
  }

  /** 这个项目下的一项要求是怎样等待的。 */
  detail(projectId: string, request: string): D | undefined {
    return this.#get(projectId, request)?.detail;
  }

  /**
   * 窗口要求完成 `ms` 请求，并在 `message` 失败后完成。当另一个窗口先取它或者没有东西等待时，错误。
   */
  claim(projectId: string, request: string, ms: number, message: string): boolean {
    const waiting = this.#get(projectId, request);
    if (!waiting || waiting.started) return false;
    waiting.started = true;
    this.#arm(request, waiting, ms, "timeout", message);
    return true;
  }

  /** 窗口不能接受请求；一旦每个开放窗口都说了原因，它就因原因失败。 */
  decline(projectId: string, request: string, reason: string): boolean {
    const waiting = this.#get(projectId, request);
    if (!waiting) return false;
    // 另一扇窗口拿走了。
    if (waiting.started) return true;
    waiting.declined.push(reason);
    if (waiting.declined.length >= this.options.windows(projectId))
      this.#give(request, waiting, "declined", [...new Set(waiting.declined)].join(" "));
    return true;
  }

  /** 要求的窗口的价值，当没有要求等待时，是虚假的。 */
  resolve(projectId: string, request: string, value: T): boolean {
    const waiting = this.#get(projectId, request);
    if (!waiting?.started) return false;
    waiting.resolve(value);
    return true;
  }

  /** 为什么要求窗口失败了，没有要求窗口等待时是虚假的。 */
  fail(projectId: string, request: string, message: string): boolean {
    const waiting = this.#get(projectId, request);
    if (!waiting?.started) return false;
    waiting.reject(this.options.error("failed", message));
    return true;
  }

  /** 每一个声称要求在此项目下等待的是用什么提出的。 */
  *claimed(projectId: string): Iterable<D> {
    for (const waiting of this.#waiting.values()) if (waiting.projectId === projectId && waiting.started) yield waiting.detail;
  }

  #get(projectId: string, request: string): Waiting<T, D> | undefined {
    const waiting = this.#waiting.get(request);
    return waiting?.projectId === projectId ? waiting : undefined;
  }

  #arm(request: string, waiting: Waiting<T, D>, ms: number, kind: ClaimFailure, message: string) {
    clearTimeout(waiting.timer);
    waiting.timer = setTimeout(() => this.#give(request, waiting, kind, message), ms);
  }

  /** 放弃了请求，告诉窗口，所以那个在窗口上行动的人也停止了。 */
  #give(request: string, waiting: Waiting<T, D>, kind: ClaimFailure, message: string) {
    waiting.reject(this.options.error(kind, message));
    this.options.cancel(waiting.projectId, request);
  }
}
