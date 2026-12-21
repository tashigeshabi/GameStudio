import {
  chmod,
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import type { ExternalMcpLauncher } from "../../shared/contracts/external-mcp.js";

export interface LauncherInstallOptions {
  /** `<userData>/bin`，当应用移动或更新时，它会保留放入。 */
  binDirectory: string;
  /** 应用的可执行性，它以节点的形式运行发射装置。 */
  executable: string;
  /** 编译的 `external-mcp-main.js`。 */
  entry: string;
  dataDirectory: string;
  /** app目录 Electron 开发中需要；包装的应用没有它便开始。 */
  appPath?: string;
  platform?: NodeJS.Platform;
}

/**
 * 写入 `ohmygame-mcp` 供客户端启动并返回如何启动它。
 * macOS 和 Linux 上，每开始一次都是一个 shell脚本重写，所以一个客户端的配置在应用移动后继续工作。
 * Windows 客户端直接启动可执行文件：节点不再在没有 shell 的情况下运行 `.cmd` 文件，安装者会保持可执行文件的路径跨越更新。
 */
export async function installExternalMcpLauncher(
  options: LauncherInstallOptions,
): Promise<ExternalMcpLauncher> {
  const args = [
    options.entry,
    "--data-dir",
    options.dataDirectory,
    ...(options.appPath ? ["--app", options.appPath] : []),
  ];
  if ((options.platform ?? process.platform) === "win32")
    return {
      command: options.executable,
      args,
      env: { ELECTRON_RUN_AS_NODE: "1" },
    };
  const file = path.join(options.binDirectory, "ohmygame-mcp");
  const script = [
    "#!/bin/sh",
    "# Starts OhMyGame's MCP server for Claude Code, Codex and other agents. OhMyGame rewrites this file.",
    `ELECTRON_RUN_AS_NODE=1 exec ${[options.executable, ...args].map(shellQuote).join(" ")} "$@"`,
    "",
  ].join("\n");
  await mkdir(options.binDirectory, { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, script, { mode: 0o755 });
  await chmod(temporary, 0o755);
  await rename(temporary, file);
  return { command: file, args: [], env: {} };
}

/**
 * 记录应用正在运行，因此当守护进程启动或重新启动时找不到终点的启动器会等待它而不是启动第二个应用。返回退出的清理。
 */
export async function markExternalMcpApp(
  dataDirectory: string,
  pid = process.pid,
): Promise<() => Promise<void>> {
  const file = path.join(dataDirectory, "external-mcp", "app.json");
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(file, `${JSON.stringify({ version: 1, pid })}\n`, {
    mode: 0o600,
  });
  return async () => {
    // 后期的应用可能已经取代了记录。
    const current = await readFile(file, "utf8").then(
      (text) => (JSON.parse(text) as { pid?: unknown }).pid,
      () => undefined,
    );
    if (current === pid) await rm(file, { force: true });
  };
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}
