import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

/**
 * 当机器的 GPU 进程无法存活时，Chrimium会继续做：它会重启进程几次，然后故意以" GPU 进程无法使用"退出应用。再见。倒计时计算了坠机，过了一个阈值，记录下一轮发射必须运行而不使用 GPU。
 */
export const GPU_CRASH_LIMIT = 3;
/** 更远的崩溃属于 GPU 进程的不同会话。 */
export const GPU_CRASH_WINDOW_MS = 60_000;

interface GpuFallbackFile {
  version: 1;
  disabled: boolean;
}

function read(file: string): GpuFallbackFile | undefined {
  try {
    const value = JSON.parse(readFileSync(file, "utf8"));
    if (!value || value.version !== 1 || typeof value.disabled !== "boolean") return undefined;
    return value;
  } catch {
    return undefined;
  }
}

/** 下一次发射是否带有软件渲染功能运行；在 `app.whenReady()` 之前读取。 */
export function readGpuFallback(file: string): boolean {
  return read(file)?.disabled === true;
}

function write(file: string, value: GpuFallbackFile): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(value)}\n`, { mode: 0o600 });
    renameSync(temporary, file);
  } catch (cause) {
    try {
      rmSync(temporary, { force: true });
    } catch {
      /* 保留写错误。 */
    }
    throw cause;
  }
}

/** 设置：将 GPU 重置在清除旗上，因此适用于下一次发射。 */
export function setGpuFallback(file: string, disabled: boolean): void {
  if (disabled) write(file, { version: 1, disabled: true });
  else rmSync(file, { force: true });
}

/**
 * 一个已消失的孩子进程是否算作 GPU 崩溃。一个 GPU 进程通常结束，例如当 Chromium 重构时，它不是崩溃。
 */
export function isGpuCrash(details: { type: string; reason: string }): boolean {
  return details.type === "GPU" && details.reason !== "clean-exit";
}

/**
 * 计算一次发射的 GPU 进程崩溃。 `gone` 细节在 Chromium 完全放弃 GPU 之前到达，因此，应用在达到阈值时执行的重新启动时，旗帜就已经到位。
 */
export class GpuCrashCounter {
  #crashes = 0;
  #lastCrash = 0;
  /** 固定的本次发射，即使设置在重启前清除了旗子。 */
  readonly startedWithFallback: boolean;

  constructor(
    private readonly file: string,
    private readonly limit = GPU_CRASH_LIMIT,
    private readonly windowMs = GPU_CRASH_WINDOW_MS,
    private readonly now: () => number = Date.now,
  ) {
    this.startedWithFallback = readGpuFallback(file);
  }

  /**
   * 记录 1 已退出 GPU 进程，并说应用是否应该以软件渲染方式重新启动。当限制达到时写回旗。
   */
  recordGpuCrash(): boolean {
    // 重新发射无法恢复已经使用软件渲染的发射。
    if (this.startedWithFallback) return false;
    const at = this.now();
    this.#crashes = at - this.#lastCrash > this.windowMs ? 1 : this.#crashes + 1;
    this.#lastCrash = at;
    if (this.#crashes < this.limit) return false;
    setGpuFallback(this.file, true);
    return true;
  }
}
