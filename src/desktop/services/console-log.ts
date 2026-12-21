import { format } from "node:util";
import type { DesktopRuntimeState } from "../../shared/contracts/desktop-runtime.js";
import type { DesktopUpdateState } from "../../shared/types/desktop-update.js";
import type { LogWriter } from "./log-file.js";
import { createLogRedactor } from "../../shared/utils/log-redaction.js";

const LEVELS = ["debug", "log", "info", "warn", "error"] as const;
const redact = createLogRedactor();

/** 复制控制台输出到日志，因为一个被包的应用没有控制台来显示它。 */
export function recordConsole(
  log: Pick<LogWriter, "line">,
  target: Pick<Console, (typeof LEVELS)[number]> = console,
): void {
  for (const level of LEVELS) {
    const write = target[level].bind(target);
    target[level] = (...values: unknown[]) => {
      log.line(`[${level}] ${format(...values)}`);
      write(...values);
    };
  }
}

interface RendererConsoleMessage {
  level: string;
  message: string;
  sourceId?: string;
  lineNumber?: number;
}

const MAX_RENDERER_MESSAGE_LENGTH = 4_000;

/** 渲染器警告和错误，否则会留在窗口的开发工具中。 */
export function rendererConsoleLines(
  details: RendererConsoleMessage,
): string[] {
  if (details.level !== "warning" && details.level !== "error") return [];
  const file = details.sourceId?.split(/[?#]/, 1)[0]?.split("/").pop();
  const source = file ? ` (${file}:${details.lineNumber ?? 0})` : "";
  const message = redact(details.message, {
    maxLength: MAX_RENDERER_MESSAGE_LENGTH,
  });
  return `${message}${source}`
    .split("\n")
    .map((line) => `[renderer ${details.level}] ${line}`);
}

/** 将结束进程的错误； Electron 仅报告给 stderr。 */
export function recordUncaughtErrors(
  log: Pick<LogWriter, "line"> & { flushSync?(): void },
  target: Pick<NodeJS.Process, "on"> = process,
): void {
  target.on("uncaughtExceptionMonitor", (error, origin) => {
    const text =
      error instanceof Error ? (error.stack ?? error.message) : String(error);
    log.line(`[fatal] ${origin}: ${text}`);
    // 进程可能在背景写入运行前结束。
    log.flushSync?.();
  });
}

/** 每更新失败一行，包含设置页面显示的技术细节。 */
export function updateFailureLine(
  state: DesktopUpdateState,
): string | undefined {
  const status = state.status;
  if (status.type !== "error") return undefined;
  return `[update] ${status.phase} failed (${status.code}): ${status.title}: ${status.detail}`;
}

/** 服务状态发生变化，所以当守护进程重启或停止时会显示日志。 */
export function runtimeStateLine(state: DesktopRuntimeState): string {
  return `[service] ${state.status} (generation ${state.generation}${state.recovered ? ", recovered" : ""})${state.error ? `: ${state.error}` : ""}`;
}
