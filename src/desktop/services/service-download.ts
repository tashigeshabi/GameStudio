import { createWriteStream } from "node:fs";
import { rename, rm } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import type { DaemonRuntime, ServiceDownloadResult } from "../../shared/contracts/desktop-runtime.js";

/** 文件窗口可能这样保存：一个项目的存档及其网页构建。 */
const SAVEABLE = /^\/projects\/[^/?#]+\/(?:export|build)$/;

export function serviceDownloadPath(value: unknown): string | undefined {
  return typeof value === "string" && SAVEABLE.test(value) ? value : undefined;
}

/**
 * 保存背景服务直接构建到个人选择的文件的 ZIP。
 * 否则，窗口会在保存之前将整个文件保存在内存中，因为大型项目失败了。
 * 服务是先被问到的，所以在任何对话框之前都会报告拒绝；文件是写在目标旁边的，一旦完成就重新命名，所以失败的保存会留下什么。
 */
export async function saveServiceDownload(options: {
  runtime: DaemonRuntime | undefined;
  path: string;
  version?: string;
  fileName: string;
  chooseFile: (defaultName: string) => Promise<string | undefined>;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
}): Promise<ServiceDownloadResult> {
  const { runtime } = options;
  if (!runtime) throw new Error("The background service is not running.");
  const controller = new AbortController();
  const response = await (options.fetch ?? fetch)(`${runtime.url}${options.path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${runtime.token}`,
      ...(options.version === undefined ? {} : { "x-workspace-version": options.version }),
    },
    signal: controller.signal,
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    let body: unknown = {};
    try { body = JSON.parse(text); } catch { /* 而非 JSON：窗口显示一个通用消息 */ }
    return { status: "refused", code: response.status, body };
  }
  if (!response.body) throw new Error("The background service sent an empty file.");
  const target = await options.chooseFile(safeFileName(options.fileName));
  if (!target) {
    controller.abort();
    return { status: "canceled" };
  }
  const partial = `${target}.download`;
  try {
    await pipeline(
      Readable.fromWeb(response.body as WebReadableStream<Uint8Array>),
      createWriteStream(partial, { flags: "w" }),
    );
    await rename(partial, target);
  } catch (cause) {
    controller.abort();
    await rm(partial, { force: true });
    throw cause;
  }
  return { status: "saved" };
}

/** 保存对话框可以建议的文件名：没有目录，文件系统拒绝的也无。 */
function safeFileName(name: string): string {
  const base = path.basename(name.replace(/\\/g, "/")).replace(/[<>:"|?*\u0000-\u001f]/g, "_").trim();
  return base || "download.zip";
}
