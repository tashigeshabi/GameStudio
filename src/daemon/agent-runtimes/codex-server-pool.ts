import { createHash } from "node:crypto";
import { mkdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import type { AgentContextUsage } from "../../shared/contracts/contracts.js";
import { CodexAppServer } from "./codex-app-server.js";
import { record } from "./driver-context.js";
import {
  leaseAgentDirectory,
  type AgentDirectoryLease,
} from "./process-recovery.js";
import { stageSkills, stagedSkillsRoot } from "./skills.js";

type Limits = NonNullable<AgentContextUsage["limits"]>;

/** 一个对话的驱动程序在共享的应用服务器上自己对线程的答案是什么。 */
export interface CodexThreadHandlers {
  notification(method: string, params: Record<string, unknown>): void;
  request(method: string, params: Record<string, unknown>, requestId: string | number): Promise<unknown>;
  exit(failure: string): void;
}

export interface CodexServerOptions {
  /** 与同一键的交谈共享一个应用服务器。 */
  key: string;
  /** 服务器的工作目录，Swills的舞台；一个共享的目录被与服务器一起删除。 */
  directory: string;
  shared: boolean;
  binaryPath: string;
  env: Record<string, string>;
  processDirectory?: string;
  skillDirectories: readonly string[];
  /** 服务器在最后一次对话之后等待了多久，因为密封的轮次会接连出现。 */
  idleMs?: number;
}

/** 一次谈话是使用集合应用服务器。 */
export interface CodexServerLease {
  readonly server: CodexAppServer;
  /** 服务器的技巧是在哪里上演的，什么时候有。 */
  readonly skillsRoot?: string;
  /** 服务器启动时账户报告的配额窗口。 */
  readonly limits: Limits;
  /** 将线程通知和请求都排到这个对话中。 */
  bind(threadId: string): void;
  release(): Promise<void>;
}

interface Lease {
  handlers: CodexThreadHandlers;
  threads: Set<string>;
}

interface Pooled {
  ready: Promise<{ server: CodexAppServer; skillsRoot?: string }>;
  server?: CodexAppServer;
  leases: Set<Lease>;
  threads: Map<string, Lease>;
  limits: Limits;
  /** 共享目录的所有权记录，写在后台。 */
  lease?: AgentDirectoryLease;
  /** 服务器等待 `idleMs` 时停止，并且没有对话。 */
  idle?: NodeJS.Timeout;
}

const pool = new Map<string, Pooled>();
const stopping = new Map<string, Promise<void>>();

/**
 * 一个 Codex 应用服务器服务于所有对话的线程，共享其可执行性，环境和舞台技能；技能根是一个全服务器的设置。
 * 线程配置，权限配置，动态工具和转折都是每个线程，因此每个消息通过线程的路由使对话保持了分离。
 * 服务器会用它最后的谈话停止，或者在它之后的 `idleMs` 停止。
 */
export async function acquireCodexServer(
  options: CodexServerOptions,
  handlers: CodexThreadHandlers,
  limitsFrom: (value: unknown) => Limits,
): Promise<CodexServerLease> {
  await stopping.get(options.key);
  let pooled = pool.get(options.key);
  if (pooled?.server && !pooled.server.process.running) {
    clearTimeout(pooled.idle);
    pool.delete(options.key);
    pooled = undefined;
  }
  if (pooled?.idle) {
    clearTimeout(pooled.idle);
    pooled.idle = undefined;
  }
  if (!pooled) {
    const created = {
      leases: new Set<Lease>(),
      threads: new Map<string, Lease>(),
      limits: [] as Limits,
    } as Pooled;
    created.ready = start(options, created, limitsFrom);
    pool.set(options.key, created);
    created.ready.catch(() => {
      if (pool.get(options.key) === created) pool.delete(options.key);
    });
    pooled = created;
  }
  const lease: Lease = { handlers, threads: new Set() };
  pooled.leases.add(lease);
  let ready: { server: CodexAppServer; skillsRoot?: string };
  try {
    ready = await pooled.ready;
  } catch (cause) {
    pooled.leases.delete(lease);
    throw cause;
  }
  const entry = pooled;
  let released = false;
  return {
    server: ready.server,
    ...(ready.skillsRoot ? { skillsRoot: ready.skillsRoot } : {}),
    get limits() {
      return entry.limits;
    },
    bind(threadId) {
      lease.threads.add(threadId);
      entry.threads.set(threadId, lease);
    },
    async release() {
      if (released) return;
      released = true;
      entry.leases.delete(lease);
      const threads = [...lease.threads].filter((threadId) => entry.threads.get(threadId) === lease);
      for (const threadId of threads) entry.threads.delete(threadId);
      if (pool.get(options.key) !== entry) return;
      // 一个保存在密封轮次上的服务器会让每个轮次的线程消失，因为它可能会运行一段时间。
      if (options.idleMs)
        for (const threadId of threads)
          void ready.server.request("thread/unsubscribe", { threadId }, 5_000).catch(() => {});
      if (entry.leases.size) return;
      if (options.idleMs) {
        clearTimeout(entry.idle);
        entry.idle = setTimeout(() => {
          if (pool.get(options.key) === entry && !entry.leases.size) void stopEntry(options, entry, ready.server);
        }, options.idleMs);
        entry.idle.unref?.();
        return;
      }
      await stopEntry(options, entry, ready.server);
    },
  };
}

/** 停止一个没有对话的集合服务器，删除其共享目录。 */
async function stopEntry(options: CodexServerOptions, entry: Pooled, server: CodexAppServer): Promise<void> {
  clearTimeout(entry.idle);
  entry.idle = undefined;
  if (pool.get(options.key) === entry) pool.delete(options.key);
  const stop = (async () => {
    await server.stop();
    if (options.shared) {
      await entry.lease?.release();
      await rm(options.directory, { recursive: true, force: true });
    }
  })().finally(() => stopping.delete(options.key));
  stopping.set(options.key, stop);
  await stop;
}

async function start(
  options: CodexServerOptions,
  pooled: Pooled,
  limitsFrom: (value: unknown) => Limits,
): Promise<{ server: CodexAppServer; skillsRoot?: string }> {
  await mkdir(options.directory, { recursive: true, mode: 0o700 });
  if (options.shared) pooled.lease = leaseAgentDirectory(options.directory);
  const server = new CodexAppServer(
    options.binaryPath,
    options.directory,
    options.env,
    {
      processDirectory: options.processDirectory,
      notification: (method, params) => {
        if (method === "account/rateLimits/updated")
          pooled.limits = limitsFrom(params);
        const threadId = threadOf(params);
        if (threadId) {
          pooled.threads.get(threadId)?.handlers.notification(method, params);
          return;
        }
        for (const lease of pooled.leases)
          lease.handlers.notification(method, params);
      },
      request: (method, params, requestId) => {
        const threadId = threadOf(params);
        const lease = threadId
          ? pooled.threads.get(threadId)
          : pooled.leases.size === 1
            ? [...pooled.leases][0]
            : undefined;
        return lease
          ? lease.handlers.request(method, params, requestId)
          : Promise.reject(
              new Error(`No conversation is waiting for ${method}`),
            );
      },
      exit: (failure) => {
        // 等待下次谈话的一位没有留下任何租约可以删除其目录。
        if (pooled.idle) void stopEntry(options, pooled, server);
        if (pool.get(options.key) === pooled) pool.delete(options.key);
        for (const lease of pooled.leases) lease.handlers.exit(failure);
      },
    },
  );
  pooled.server = server;
  try {
    await server.initialize();
    pooled.limits = await server
      .request("account/rateLimits/read", {}, 5_000)
      .then(limitsFrom)
      .catch(() => []);
    let skillsRoot: string | undefined;
    if (options.skillDirectories.length) {
      const root = stagedSkillsRoot("codex-cli", options.directory);
      if ((await stageSkills(options.skillDirectories, root)).length) {
        skillsRoot = root;
        await server
          .request("skills/extraRoots/set", { extraRoots: [root] })
          .catch(() => {});
      }
    }
    return { server, ...(skillsRoot ? { skillsRoot } : {}) };
  } catch (cause) {
    await server.stop();
    throw cause;
  }
}

function threadOf(params: Record<string, unknown>): string | undefined {
  for (const value of [
    params.threadId,
    record(params.thread)?.id,
    // compat：当最老支持的 Codex CLI 将每个批准请求中的线程命名时删除。遗留批准请求将线程命名为对话。
    params.conversationId,
  ])
    if (typeof value === "string" && value) return value;
  return undefined;
}

/**
 * Codex 对话使用哪一个集合服务器，并且保留其已上演的技巧。对话在工作区、 模式和权限方面都有所不同，每一个线程都不同；必须匹配的是可执行性、 环境和技能，其内容是键的一部分，因此更新的插件开始新鲜。
 */
export async function codexServerIdentity(
  root: string,
  binaryPath: string,
  env: Record<string, string>,
  skillDirectories: readonly string[],
): Promise<{ key: string; directory: string }> {
  const skills = await Promise.all(
    skillDirectories.map(async (directory) => {
      const info = await stat(path.join(directory, "SKILL.md")).catch(
        () => undefined,
      );
      return [directory, info?.mtimeMs ?? 0, info?.size ?? 0];
    }),
  );
  const key = createHash("sha256")
    .update(JSON.stringify([binaryPath, env, skills]))
    .digest("hex")
    .slice(0, 24);
  return {
    key,
    directory: path.join(root, "sessions", `codex-shared-${key}`),
  };
}
