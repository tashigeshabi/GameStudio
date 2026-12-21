import {
  diagnosticSection,
  diagnosticsArchive,
} from "../../daemon/diagnostics.js";
import type { DesktopRuntimeState } from "../../shared/contracts/desktop-runtime.js";

export interface DesktopDiagnosticsOptions {
  logDirectory: string;
  logs: readonly { idle(): Promise<void> }[];
  service: () => DesktopRuntimeState | undefined;
  redact: (text: string) => string;
  now?: () => Date;
}

/**
 * 由桌面应用本身构建的 ZIP 诊断，因为通常构建它的背景服务没有运行。
 */
export async function desktopDiagnosticsArchive(
  options: DesktopDiagnosticsOptions,
): Promise<Buffer> {
  // 包含仍在写入的行。
  await Promise.all(options.logs.map((log) => log.idle()));
  return diagnosticsArchive({
    logDirectory: options.logDirectory,
    now: options.now,
    redact: options.redact,
    summary: async () => ({
      exportedBy: "desktop",
      service: await diagnosticSection(() => {
        const state = options.service();
        if (!state) return { status: "not started" };
        // 运行时间持有服务地址和访问符；他们不在场。
        return {
          status: state.status,
          generation: state.generation,
          recovered: state.recovered,
          ...(state.error ? { error: state.error } : {}),
        };
      }),
    }),
  });
}
