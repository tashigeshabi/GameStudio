import { readdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";
import type { FastifyInstance } from "fastify";
import { ZipFile } from "yazl";
import { diagnosticsFileName } from "../shared/utils/diagnostics.js";
import { createLogRedactor } from "../shared/utils/log-redaction.js";

const APP_VERSION: string = createRequire(import.meta.url)(
  "../../package.json",
).version;
/** 桌面应用所撰写的文件；目录中的其他文件都保留在外。 */
const LOG_FILE = /^(?:main|daemon)(?:\.\d+)?\.log$/;

/** 无法读取的一节说明了为何出口没有失败。 */
export type DiagnosticsSection<T> = T | { error: string };

/** 连接和启用的事物，仅指名称：永远不按键、 账户或路径。 */
export interface DiagnosticsSummary {
  providers: DiagnosticsSection<
    {
      id: string;
      enabled: boolean;
      custom: boolean;
      capabilities: readonly string[];
    }[]
  >;
  agents: DiagnosticsSection<
    {
      id: string;
      enabled: boolean;
      installed: boolean;
      version?: string;
      auth: string;
    }[]
  >;
  plugins: DiagnosticsSection<
    { id: string; version?: string; enabled: boolean; beta?: boolean }[]
  >;
  projects: DiagnosticsSection<Record<string, number>>;
}

/**
 * 人一旦有东西被打破，就会输出诊断，因此一个不能加载的部分会记录在原位，并且木头仍然出口。
 */
export async function diagnosticSection<T>(
  load: () => T | Promise<T>,
): Promise<DiagnosticsSection<T>> {
  try {
    return await load();
  } catch (error) {
    return { error: errorMessage(error) };
  }
}

export interface DiagnosticsOptions<
  Summary extends object = DiagnosticsSummary,
> {
  /** 桌面应用写日志的地方。自动启动的守护进程没有。 */
  logDirectory?: string;
  /** 守护进程描述提供者，智能体和插件；桌面应用，当服务下降时，其状态。 */
  summary: () => Promise<Summary>;
  redact?: (text: string) => string;
  now?: () => Date;
}

/**
 * 错误报告使用 ZIP：桌面日志，其内容在写时会编辑，以及 `system.json`。它没有设置、 对话或项目文件。
 */
export async function diagnosticsArchive<Summary extends object>(
  options: DiagnosticsOptions<Summary>,
): Promise<Buffer> {
  const createdAt = (options.now?.() ?? new Date()).toISOString();
  const redact = options.redact ?? createLogRedactor();
  const logs = await diagnosticSection(() => logFiles(options.logDirectory));
  const summary = await diagnosticSection(options.summary);
  const zip = new ZipFile();
  if (Array.isArray(logs)) {
    for (const log of logs) zip.addBuffer(log.content, `logs/${log.name}`);
  }
  const system = {
    format: 1,
    createdAt,
    app: { version: APP_VERSION },
    system: {
      platform: process.platform,
      arch: process.arch,
      release: os.release(),
      locale: Intl.DateTimeFormat().resolvedOptions().locale,
      cpus: os.cpus().length,
      memoryGb: Math.round(os.totalmem() / 1024 ** 3),
    },
    runtime: {
      node: process.versions.node,
      ...(process.versions.electron
        ? { electron: process.versions.electron }
        : {}),
      ...(process.versions.chrome ? { chrome: process.versions.chrome } : {}),
      uptimeSeconds: Math.round(process.uptime()),
    },
    logs: !options.logDirectory
      ? "not recorded"
      : Array.isArray(logs)
        ? logs.map((log) => log.name)
        : logs,
    ...("error" in summary ? { summaryError: summary.error } : summary),
  };
  zip.addBuffer(
    Buffer.from(
      `${JSON.stringify(system, (_key, value) => (typeof value === "string" ? redact(value) : value), 2)}\n`,
    ),
    "system.json",
  );
  return zipBuffer(zip);
}

export function registerDiagnosticsRoutes(
  app: FastifyInstance,
  options: DiagnosticsOptions,
): void {
  app.post("/diagnostics/export", async (_request, reply) => {
    const now = options.now?.() ?? new Date();
    const archive = await diagnosticsArchive({ ...options, now: () => now });
    return reply
      .type("application/zip")
      .header(
        "content-disposition",
        `attachment; filename="${diagnosticsFileName(now)}"`,
      )
      .send(archive);
  });
}

async function logFiles(
  directory: string | undefined,
): Promise<{ name: string; content: Buffer }[]> {
  if (!directory) return [];
  let names: string[];
  try {
    names = await readdir(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const logs = await Promise.all(
    names
      .filter((name) => LOG_FILE.test(name))
      .sort()
      .map(async (name) => {
        try {
          // 现在读：桌面应用继续附加，一个 ZIP 条目需要固定大小。
          return { name, content: await readFile(path.join(directory, name)) };
        } catch (error) {
          // 旋转可以在列表和读取之间移动一个文件。
          if ((error as NodeJS.ErrnoException).code === "ENOENT")
            return undefined;
          throw error;
        }
      }),
  );
  return logs.filter((log) => log !== undefined);
}

function zipBuffer(zip: ZipFile): Promise<Buffer> {
  const chunks: Buffer[] = [];
  const output = zip.outputStream as Readable;
  const completed = new Promise<Buffer>((resolve, reject) => {
    output.on("data", (chunk: Buffer) => chunks.push(chunk));
    output.once("error", reject);
    zip.on("error", reject);
    output.once("end", () => resolve(Buffer.concat(chunks)));
  });
  zip.end();
  return completed;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
