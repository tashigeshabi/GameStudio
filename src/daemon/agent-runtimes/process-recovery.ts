import { execFile, type ChildProcess } from "node:child_process";
import { unlinkSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { signalProcessTree } from "@/daemon/utils/process-lifecycle.js";

interface ProcessRecord {
  version: 1;
  pid: number;
  identity: string;
  owner: number;
  ownerIdentity: string;
}

const pendingIdentities = new Map<number, Promise<string | undefined>>();
let identityQueue: Promise<unknown> = Promise.resolve();

/**
 * 出生时间和可执行性，永远不要命令参数（其中可能包含证书）。
 * PowerShell 可以花几秒钟从繁忙的 Windows 机上开始，因此望风会跑掉事件循环，还有空间完成，一次一次：同时冷开始互相减慢。
 * 一个 PID 已经被查过了和我们分享了查证。
 */
export function processIdentity(pid: number): Promise<string | undefined> {
  if (!Number.isSafeInteger(pid) || pid <= 0) return Promise.resolve(undefined);
  let identity = pendingIdentities.get(pid);
  if (!identity) {
    // 失败的产卵不能拒绝队列，并且禁用所有以后的浏览。
    identity = identityQueue
      .then(() => lookUpIdentity(pid))
      .catch(() => undefined);
    identityQueue = identity;
    pendingIdentities.set(pid, identity);
    void identity.then(() => pendingIdentities.delete(pid));
  }
  return identity;
}

function lookUpIdentity(pid: number): Promise<string | undefined> {
  const [command, args]: [string, string[]] =
    process.platform === "win32"
      ? [
          "powershell.exe",
          [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            `$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if ($p) { $p.StartTime.ToUniversalTime().Ticks; $p.Path }`,
          ],
        ]
      : ["/bin/ps", ["-p", String(pid), "-o", "lstart=", "-o", "comm="]];
  return new Promise((resolve) => {
    execFile(
      command,
      args,
      // 冷的 PowerShell 启动可以在繁忙的 Windows 主机上超过十秒。
      { encoding: "utf8", timeout: process.platform === "win32" ? 30_000 : 10_000, windowsHide: true },
      (error, stdout) => resolve((!error && stdout.trim()) || undefined),
    ).stdin?.end();
  });
}

/** 在恢复证内每个所有者一个查询；剩余者通常共用一个。 */
function ownerLookups(): (pid: number) => Promise<string | undefined> {
  const known = new Map<number, Promise<string | undefined>>();
  return (pid) => {
    let identity = known.get(pid);
    if (!identity) known.set(pid, (identity = processIdentity(pid)));
    return identity;
  };
}

/** 只有在检查证明原程序不再拥有 PID 时才属虚伪。 */
async function originalProcessLives(
  pid: number,
  identity: string,
  lookup: (pid: number) => Promise<string | undefined>,
): Promise<boolean> {
  const current = await lookup(pid);
  if (current) return current === identity;
  try {
    process.kill(pid, 0);
    return true;
  } catch (cause) {
    return (cause as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

let ownIdentity: Promise<string | undefined> | undefined;

/**
 * 守护进程自身的身份在运行时无法改变，因此每次租赁和日记都会有一个成功的搜索服务。任何等待都没有，因此下一次检查失败会被再次尝试。
 */
function daemonIdentity(): Promise<string | undefined> {
  return (ownIdentity ??= processIdentity(process.pid).then((identity) => {
    if (!identity) ownIdentity = undefined;
    return identity;
  }));
}

export interface AgentDirectoryLease {
  /** 一旦租约被写成或放弃，就解决；它永远不会拒绝。 */
  readonly written: Promise<void>;
  /** 放弃尚未写好的租约，等待写成。 */
  release(): Promise<void>;
}

/**
 * 属于守护进程而非下一个守护进程。租赁是写在目录的作品旁边的，永远不要等待身份查询；直到它降落，恢复时，目录将单独保存。
 */
export function leaseAgentDirectory(directory: string): AgentDirectoryLease {
  let released = false;
  let writing: Promise<void> | undefined;
  const written = daemonIdentity().then((identity) => {
    if (!identity || released) return;
    writing = writeFile(
      path.join(directory, ".owner.json"),
      JSON.stringify({ version: 1, pid: process.pid, identity }),
      { mode: 0o600 },
    ).catch(() => {});
    return writing;
  });
  return {
    written,
    async release() {
      released = true;
      await writing;
    },
  };
}

export async function recoverAgentDirectories(root: string): Promise<void> {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const lookup = ownerLookups();
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const directory = path.join(root, entry.name);
    const lease = await readFile(path.join(directory, ".owner.json"), "utf8")
      .then(
        (text) =>
          JSON.parse(text) as {
            version?: unknown;
            pid?: unknown;
            identity?: unknown;
          },
      )
      .catch(() => undefined);
    if (
      !lease ||
      lease.version !== 1 ||
      typeof lease.pid !== "number" ||
      !Number.isSafeInteger(lease.pid) ||
      lease.pid <= 0 ||
      typeof lease.identity !== "string" ||
      !lease.identity
    )
      continue;
    if (!(await originalProcessLives(lease.pid, lease.identity, lookup)))
      await rm(directory, { recursive: true, force: true });
  }
}

/** 独立守护进程失事恢复的持久所有权记录。 */
export function trackAgentProcess(
  directory: string,
  child: ChildProcess,
): void {
  let file: string | undefined;
  let closed = false;
  child.once("spawn", async () => {
    const pid = child.pid;
    if (!pid) return;
    const [identity, ownerIdentity] = await Promise.all([
      processIdentity(pid),
      daemonIdentity(),
    ]);
    if (!identity || !ownerIdentity || closed) return; // 没有证据，就永远不要收回 PID。
    const record = path.join(directory, `${process.pid}-${pid}.json`);
    try {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await writeFile(
        record,
        JSON.stringify({
          version: 1,
          pid,
          identity,
          owner: process.pid,
          ownerIdentity,
        } satisfies ProcessRecord),
        { mode: 0o600 },
      );
    } catch {
      return; /* 桌面 IPC 和正常关闭仍然拥有此进程。 */
    }
    file = record;
    // 这一过程可能在记录被写入时退出。
    if (closed) await rm(record, { force: true }).catch(() => {});
  });
  child.once("close", () => {
    closed = true;
    if (file) {
      try {
        unlinkSync(file);
      } catch {
        /* 已经恢复了。 */
      }
    }
  });
}

/** 只要求一个被记录的孩子，其原始守护进程已不复存在。 */
export async function recoverAgentProcesses(directory: string): Promise<void> {
  const files = await readdir(directory).catch(() => []);
  const lookup = ownerLookups();
  for (const name of files) {
    if (!/^\d+-\d+\.json$/.test(name)) continue;
    const file = path.join(directory, name);
    let record: ProcessRecord;
    try {
      record = JSON.parse(await readFile(file, "utf8"));
    } catch {
      await rm(file, { force: true });
      continue;
    }
    if (
      !record ||
      record.version !== 1 ||
      !Number.isSafeInteger(record.owner) ||
      record.owner <= 0 ||
      !Number.isSafeInteger(record.pid) ||
      record.pid <= 0 ||
      typeof record.identity !== "string" ||
      typeof record.ownerIdentity !== "string"
    ) {
      await rm(file, { force: true });
      continue;
    }
    if (await originalProcessLives(record.owner, record.ownerIdentity, lookup))
      continue;
    if ((await processIdentity(record.pid)) === record.identity) {
      await signalProcessTree(record.pid, true);
    }
    await rm(file, { force: true });
  }
}
