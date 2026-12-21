import { spawn } from "node:child_process";
import { rename, rm } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { downloadRelease, PluginReleaseError } from "../src/daemon/modules/plugin/plugin-releases.js";

// 由编写标注第三方内容的脚本在。 runtime/. 下共享。

/** 将新准备的目录换到原位，恢复旧目录的失败时的功能。 */
export async function replaceDirectory(source: string, destination: string): Promise<void> {
  const backup = `${destination}.previous`;
  await rm(backup, { recursive: true, force: true });
  let hasBackup = false;
  try {
    await rename(destination, backup);
    hasBackup = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  try {
    await rename(source, destination);
  } catch (error) {
    if (hasBackup) await rename(backup, destination);
    throw error;
  }
  if (hasBackup) await rm(backup, { recursive: true, force: true });
}

export function git(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => { stdout += chunk; });
    child.stderr.on("data", (chunk: string) => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", (code) => code === 0 ? resolve(stdout) : reject(new Error(stderr.trim() || `git exited with ${code}`)));
  });
}

const DOWNLOAD_ATTEMPTS = 4;

/** 每份 CI 任务下载相同的档案，主机拒绝其中一部分负载。 */
export async function downloadWithRetry(
  url: string,
  file: string,
  maxBytes: number,
  signal?: AbortSignal,
  { download = downloadRelease, pause = (ms: number): Promise<void> => sleep(ms, undefined, { signal }) } = {},
): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    signal?.throwIfAborted();
    try {
      return await download(url, file, maxBytes, signal);
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException)?.code === "EEXIST") throw cause;
      if (attempt === DOWNLOAD_ATTEMPTS || signal?.aborted || (cause instanceof PluginReleaseError && !cause.retryable)) throw cause;
      console.warn(`Plugin download attempt ${attempt} of ${DOWNLOAD_ATTEMPTS} failed; trying again`);
      await pause(1_000 * 2 ** attempt);
    }
  }
}
