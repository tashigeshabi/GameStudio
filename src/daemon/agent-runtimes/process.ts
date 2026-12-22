import { spawn, type ChildProcess } from "node:child_process";
import { launchCommand } from "./npm-shim.js";
import readline from "node:readline";
import { trackAgentProcess } from "./process-recovery.js";
import {
  registerProjectProcess,
  terminateProjectProcess,
} from "@/daemon/utils/process-lifecycle.js";

export interface AgentProcessOptions {
  binaryPath: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  processDirectory?: string;
  /** CLI 写到的每行都叫 stdout。 */
  onLine?: (line: string) => void;
  onExit?: (
    code: number | null,
    signal: NodeJS.Signals | null,
    stderr: string,
  ) => void;
}

const STDERR_TAIL = 8_000;
let spawnProcess: typeof spawn = spawn;
/** CLI 进程守护进程运行，所以关闭可以等待所有它们停止。 */
const live = new Set<AgentProcess>();

export async function stopAgentProcesses(): Promise<void> {
  await Promise.allSettled([...live].map((child) => child.stop()));
}

/** 测试用假 CLI 取代产卵器。 */
export function setAgentProcessSpawner(
  spawner: typeof spawn | undefined,
): void {
  spawnProcess = spawner ?? spawn;
}

/**
 * CLI 处理守护进程。它运行在自己的进程组中，所以停止结束它开始的所有事务，如果守护进程先死，桌面应用会重新恢复该组。它的 stdin 将保留给继续说话的协议；绝对的二进制路径运行，工作区中从未找到过任何一条。
 */
export class AgentProcess {
  readonly child: ChildProcess;
  #stderr = "";
  #exited: Promise<void>;
  #stopping?: Promise<void>;

  constructor(options: AgentProcessOptions) {
    const command = launchCommand(options.binaryPath, options.args, options.env);
    this.child = spawnProcess(command.file, command.args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["pipe", "pipe", "pipe"],
      detached: process.platform !== "win32",
      windowsHide: true,
    });
    registerProjectProcess(this.child);
    if (options.processDirectory)
      trackAgentProcess(options.processDirectory, this.child);
    live.add(this);
    this.child.stderr?.setEncoding("utf8");
    this.child.stderr?.on("data", (chunk: string) => {
      this.#stderr = (this.#stderr + chunk).slice(-STDERR_TAIL);
    });
    if (options.onLine && this.child.stdout) {
      readline
        .createInterface({ input: this.child.stdout, crlfDelay: Infinity })
        .on("line", options.onLine);
    }
    // 给一个已经离开的 CLI 的书信通过它的退出来报告，而不是作为一个未处理的错误。
    this.child.stdin?.on("error", () => {});
    this.#exited = new Promise((resolve) => {
      let reported = false;
      const finish = (code: number | null, signal: NodeJS.Signals | null) => {
        if (reported) return;
        reported = true;
        live.delete(this);
        options.onExit?.(code, signal, this.#stderr);
        resolve();
      };
      this.child.once("error", (cause) => {
        this.#stderr += `\n${cause.message}`;
        finish(null, null);
      });
      this.child.once("close", finish);
    });
  }

  get running(): boolean {
    return (
      this.child.exitCode === null &&
      this.child.signalCode === null &&
      !this.child.killed
    );
  }

  get stderr(): string {
    return this.#stderr;
  }

  write(message: unknown): void {
    if (!this.child.stdin || this.child.stdin.destroyed)
      throw new Error("The agent process is not running");
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  /**
   * 回答 CLI 的要求，一旦 CLI 读不出来，它就无处可去，例如，一个工具在轮次中断后就解决了：它的退出报告它会消失。
   */
  answer(message: unknown): void {
    if (!this.running || !this.child.stdin || this.child.stdin.destroyed) return;
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  exited(): Promise<void> {
    return this.#exited;
  }

  stop(): Promise<void> {
    return (this.#stopping ??= (async () => {
      this.child.stdin?.end();
      await terminateProjectProcess(this.child).catch(() => {});
      await Promise.race([
        this.#exited,
        new Promise((resolve) => setTimeout(resolve, 1_000)),
      ]);
    })());
  }
}

/** CLI 的遗言中发出的失败消息，而不包含其全部日志。 */
export function processFailure(
  name: string,
  code: number | null,
  signal: NodeJS.Signals | null,
  stderr: string,
): string {
  const tail = stderr.trim().split("\n").filter(Boolean).slice(-6).join("\n");
  const status = signal
    ? `was stopped (${signal})`
    : `exited with code ${code ?? "unknown"}`;
  return tail ? `${name} ${status}: ${tail}` : `${name} ${status}`;
}
