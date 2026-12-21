import { execFile, spawn, type ChildProcess } from "node:child_process";

/** 只有桌面自己的守护进程才能注册处理组进行崩溃清理。 */
export function registerProjectProcess(child: ChildProcess): void {
  if (process.env.OHMYGAME_PROJECT_PROCESS_IPC !== "1" || !process.connected)
    return;
  const send = (action: "started" | "stopped") => {
    if (child.pid && process.connected)
      process.send?.(
        { channel: "ohmygame:project-process", action, pid: child.pid },
        () => {},
      );
  };
  child.once("spawn", () => send("started"));
  child.once("close", () => send("stopped"));
}

/**
 * 当频道关闭时，一个守护进程在 IPC 上停止，所以一个崩溃或被杀死的应用不能让它运行和持有配置文件。 `expected` 说，发射机打开了一个频道，这个频道可能在此运行前关闭。
 * 父母不在后，任何情况都不会造成吊断，所以这在 `deadlineMs` 之后就退出了。
 */
export function stopWhenParentLeaves(
  shutdown: () => unknown,
  { expected = false, deadlineMs = 20_000 } = {},
): void {
  const leave = () => {
    setTimeout(() => process.exit(1), deadlineMs).unref();
    void shutdown();
  };
  if (process.connected) process.once("disconnect", leave);
  else if (expected) leave();
}

/** 后代按过程组，每个都有出生时间用它的 PID 从后期过程来告诉。 */
export type DescendantGroups = Map<
  number,
  Array<{ pid: number; start: string }>
>;

interface ProcessRow {
  pid: number;
  ppid: number;
  pgid: number;
  start: string;
}

/** 每个进程，或 `ps` 失败时的 undefined。 */
function listProcesses(): Promise<ProcessRow[] | undefined> {
  return new Promise((resolve) => {
    try {
      execFile(
        "/bin/ps",
        ["-A", "-o", "pid=,ppid=,pgid=,lstart="],
        { encoding: "utf8", timeout: 2_000, maxBuffer: 16 * 1024 * 1024 },
        (error, stdout) => {
          if (error) return resolve(undefined);
          const rows: ProcessRow[] = [];
          for (const line of stdout.split("\n")) {
            const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
            if (match)
              rows.push({
                pid: Number(match[1]),
                ppid: Number(match[2]),
                pgid: Number(match[3]),
                start: match[4]!,
              });
          }
          resolve(rows);
        },
      ).stdin?.end();
    } catch {
      resolve(undefined);
    }
  });
}

/**
 * 领导或属于另一组的 `pid` 组的后代，作为 PTY 上的终端，所以给组长组的信号都错过了他们。Seaty unless `pid` 仍然领导着他们的组，因为一个 PID 没有被其他的东西重新使用。
 */
function groupsBelow(
  rows: readonly ProcessRow[],
  pid: number,
): DescendantGroups {
  const groups: DescendantGroups = new Map();
  if (rows.find((row) => row.pid === pid)?.pgid !== pid) return groups;
  const children = new Map<number, ProcessRow[]>();
  for (const row of rows)
    children.set(row.ppid, [...(children.get(row.ppid) ?? []), row]);
  const seen = new Set([pid]);
  const queue = [pid];
  for (let parent = queue.pop(); parent !== undefined; parent = queue.pop()) {
    for (const row of children.get(parent) ?? []) {
      if (seen.has(row.pid)) continue;
      seen.add(row.pid);
      queue.push(row.pid);
      if (row.pgid === pid || row.pgid === process.pid) continue;
      groups.set(row.pgid, [
        ...(groups.get(row.pgid) ?? []),
        { pid: row.pid, start: row.start },
      ]);
    }
  }
  return groups;
}

/** 见 `groupsBelow`； Windows 上的空或 `ps` 失败时空。 */
export async function descendantGroups(pid: number): Promise<DescendantGroups> {
  if (process.platform === "win32") return new Map();
  return groupsBelow((await listProcesses()) ?? [], pid);
}

/**
 * 只有当 Windows 拒绝请求而未报告成功信号时才有假。
 * 在其他平台上，强制停止也会杀死领导人后代的团体，而优雅的停止则让进程本身决定。 `earlier` 名称组在领导人可以离开之前就已经发现，并且成为孤儿；每个组只在同一个进程还在过程中时才被杀死。
 */
export async function signalProcessTree(
  pid: number,
  force: boolean,
  {
    earlier,
    leaderRunning = true,
  }: { earlier?: DescendantGroups; leaderRunning?: boolean } = {},
): Promise<boolean> {
  if (process.platform === "win32") {
    return new Promise<boolean>((resolve, reject) => {
      const killer = spawn(
        "taskkill",
        ["/pid", String(pid), "/t", ...(force ? ["/f"] : [])],
        { stdio: ["ignore", "pipe", "ignore"], windowsHide: true },
      );
      // 无法终止控制台进程时返回退出码 128，错误写入标准错误流。
      // 使用 /T 时，其他子进程的成功信息也可能出现在标准输出中。
      let reportedSuccess = false;
      killer.stdout.on("data", () => {
        reportedSuccess = true;
      });
      killer.once("error", reject);
      killer.once("close", (code) => resolve(code !== 128 || reportedSuccess));
    });
  }
  const targets = new Set([pid]);
  if (force && (leaderRunning || earlier?.size)) {
    const rows = (await listProcesses()) ?? [];
    if (leaderRunning)
      for (const group of groupsBelow(rows, pid).keys()) targets.add(group);
    for (const [group, members] of earlier ?? []) {
      const alive = members.some((member) =>
        rows.some(
          (row) =>
            row.pid === member.pid &&
            row.pgid === group &&
            row.start === member.start,
        ),
      );
      if (alive) targets.add(group);
    }
  }
  for (const group of targets) {
    try {
      process.kill(-group, force ? "SIGKILL" : "SIGTERM");
    } catch (error) {
      // EPERM：一个后代的组可能以另一个用户的身份持有运行的过程。
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ESRCH" && (group === pid || code !== "EPERM")) throw error;
    }
  }
  return true;
}

export async function terminateProjectProcess(
  child: ChildProcess,
): Promise<void> {
  if (!child.pid) return; // 失败的产卵体会近距离释放但永远不能离开。
  const exited = () => child.exitCode !== null || child.signalCode !== null;
  // 即使该团体领袖退出，其后代也可能仍在运行，其 PID 可能现在属于另一个进程，因此从中找不到任何东西。
  if (exited()) {
    await signalProcessTree(child.pid, true, { leaderRunning: false });
    return;
  }
  const closed = new Promise<void>((resolve) =>
    child.once("close", () => resolve()),
  );
  // 一旦首领退出，其后代属于内地，无法从中找到。
  const earlier = await descendantGroups(child.pid);
  const requested = await signalProcessTree(child.pid, false);
  const closedGracefully = requested && (await waitForClose(closed, 3_000));
  // 接近只描述了领袖及其流派，而不是每个后代。
  await signalProcessTree(child.pid, true, {
    earlier,
    leaderRunning: !exited(),
  });
  if (!closedGracefully) await waitForClose(closed, 500);
}

async function waitForClose(
  closed: Promise<void>,
  timeoutMs: number,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      closed.then(() => true),
      new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
