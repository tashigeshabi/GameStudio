import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { networkCovers } from "../../../shared/plugins/plugin-manifest.js";
import {
  fetchHost,
  PLUGIN_UI_FETCH_RESPONSE_MAX_BYTES,
  PLUGIN_UI_FETCH_TIMEOUT_MS,
  type PluginUiFetchResponse,
} from "../../../shared/plugins/plugin-ui-protocol.js";
import { PROJECT_PLUGIN_ERRORS_DIRECTORY } from "../../../shared/project/project-layout.js";
import { realFolders } from "../project/project-layout.js";

// 插件的页面询问了项目文件以外的应用：网络，在主机的列表，对于项目所携带的插件，则在项目中为它没有发现的错误设置一个位置。

const ERROR_LOG_MAX_BYTES = 32 * 1024;

/** 在项目中，如果一个页面未发现的错误被保存，则它所携带的插件。 */
export function projectPluginErrorLog(id: string): string {
  return `${PROJECT_PLUGIN_ERRORS_DIRECTORY}/${id.replace("/", "__")}.log`;
}

/** 保留项目所带插件页的最新错误，由项目智能体读取。 */
export async function recordProjectPluginError(workspacePath: string, id: string, text: string): Promise<void> {
  if (!(await realFolders(workspacePath, PROJECT_PLUGIN_ERRORS_DIRECTORY))) return;
  await mkdir(path.join(workspacePath, ...PROJECT_PLUGIN_ERRORS_DIRECTORY.split("/")), { recursive: true });
  const file = path.join(workspacePath, ...projectPluginErrorLog(id).split("/"));
  const before = await readFile(file, "utf8").catch(() => "");
  const next = `${before}${new Date().toISOString()} ${text.slice(0, 4000)}\n`;
  // 只有最新的错误才值得阅读；最古老的行是第一。
  const kept = next.length > ERROR_LOG_MAX_BYTES ? next.slice(next.indexOf("\n", next.length - ERROR_LOG_MAX_BYTES) + 1) : next;
  const stats = await lstat(file).catch(() => undefined);
  if (stats && !stats.isFile()) return;
  await writeFile(file, kept);
}

export class PluginPageFetchError extends Error {
  constructor(message: string, readonly statusCode = 400) {
    super(message);
  }
}

/**
 * 将一个页面的 `net.fetch` 请求，仅发送给主机的 explete 的 `capabilities.network` 列表，由该列表在添加插件时被该人物所看到。任何个人的列表都无法进行：没有 cookie，而一个方向调整会回到页面中，而不是被跟踪到其它地方。
 */
export async function pluginPageFetch(
  network: readonly string[],
  request: { url: string; method?: string; headers?: Record<string, string>; body?: string },
  fetcher: typeof fetch = fetch,
): Promise<PluginUiFetchResponse> {
  const host = fetchHost(request.url);
  if (!host) throw new PluginPageFetchError("net.fetch needs an https: address without a port or user name");
  if (!networkCovers(network, new URL(request.url)))
    throw new PluginPageFetchError(`This page may not reach ${host}; add it to capabilities.network in the plugin's manifest`, 403);
  const method = request.method ?? "GET";
  let response: Response;
  try {
    response = await fetcher(request.url, {
      method,
      headers: request.headers ?? {},
      ...(request.body !== undefined && method !== "GET" && method !== "HEAD" ? { body: request.body } : {}),
      redirect: "manual",
      credentials: "omit",
      signal: AbortSignal.timeout(PLUGIN_UI_FETCH_TIMEOUT_MS),
    });
  } catch (cause) {
    throw new PluginPageFetchError(`${host} could not be reached: ${cause instanceof Error ? cause.message : String(cause)}`, 502);
  }
  const length = Number(response.headers.get("content-length") ?? 0);
  if (length > PLUGIN_UI_FETCH_RESPONSE_MAX_BYTES) throw new PluginPageFetchError("The answer is larger than 5 MB", 502);
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (response.body) {
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.byteLength;
      if (size > PLUGIN_UI_FETCH_RESPONSE_MAX_BYTES) throw new PluginPageFetchError("The answer is larger than 5 MB", 502);
      chunks.push(chunk);
    }
  }
  const headers: Record<string, string> = {};
  for (const name of ["content-type", "content-length", "etag", "last-modified", "location", "retry-after"]) {
    const value = response.headers.get(name);
    if (value !== null) headers[name] = value;
  }
  return { status: response.status, statusText: response.statusText, url: request.url, headers, body: Buffer.concat(chunks).toString("utf8") };
}
