/** 询问用户而不是循环之前，有多少个崩溃的主渲染器自动重新加载。 */
export const RENDERER_RELOAD_LIMIT = 2;
/** 撞车比这更远开始重新计数。 */
export const RENDERER_CRASH_WINDOW_MS = 60_000;

export type RendererCrashAction = "ignore" | "reload" | "prompt";

/**
 * 决定桌面主机在主窗口的渲染器进程出乎意料地退出时的反应：为孤立的 crashes/OOMs 自动加载，如果持续在短窗口中崩溃，则返回为提示。
 */
export class RendererCrashRecovery {
  #crashes: number[] = [];

  constructor(
    private readonly limit = RENDERER_RELOAD_LIMIT,
    private readonly windowMs = RENDERER_CRASH_WINDOW_MS,
    private readonly now: () => number = Date.now,
  ) {}

  record(reason: string): RendererCrashAction {
    if (reason === "clean-exit") return "ignore";
    const now = this.now();
    this.#crashes = this.#crashes.filter((at) => now - at <= this.windowMs);
    this.#crashes.push(now);
    return this.#crashes.length <= this.limit ? "reload" : "prompt";
  }

  reset(): void {
    this.#crashes = [];
  }
}
