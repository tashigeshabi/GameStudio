import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { EXTERNAL_MCP_DISABLED_ENV } from "../shared/contracts/external-mcp.js";
import {
  appStartCommand,
  ExternalMcpLauncher,
  type Message,
} from "./services/external-mcp-launcher.js";

/**
 * `ohmygame-mcp` 命令：该应用的可执行文件以带有 `--data-dir` 的节点（`ELECTRON_RUN_AS_NODE=1`）运行，在开发中则运行 `--app`。
 */
function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function main(): Promise<void> {
  if (process.env[EXTERNAL_MCP_DISABLED_ENV] === "1") {
    process.stderr.write(
      "OhMyGame runs this agent itself and already gives it OhMyGame's tools.\n",
    );
    process.exit(1);
  }
  const dataDirectory = argument("--data-dir");
  if (!dataDirectory) {
    process.stderr.write(
      "Usage: ohmygame-mcp --data-dir <OhMyGame data folder>\n",
    );
    process.exit(2);
  }
  const appPath = argument("--app");
  const launcher = new ExternalMcpLauncher({
    dataDirectory,
    write: (message) => process.stdout.write(`${JSON.stringify(message)}\n`),
    startApp: () => {
      const environment = { ...process.env };
      delete environment.ELECTRON_RUN_AS_NODE;
      // 应用的可执行性是作为节点运行此脚本的。
      const { command, args } = appStartCommand(process.execPath, appPath);
      spawn(command, args, {
        detached: true,
        stdio: "ignore",
        env: environment,
      }).unref();
    },
  });
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  lines.on("line", (line) => {
    if (!line.trim()) return;
    let message: Message;
    try {
      message = JSON.parse(line) as Message;
    } catch {
      process.stdout.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })}\n`,
      );
      return;
    }
    void launcher.receive(message);
  });
  lines.once("close", () => {
    void launcher.close().finally(() => process.exit(0));
  });
}

void main();
