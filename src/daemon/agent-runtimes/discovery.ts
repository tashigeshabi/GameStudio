import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  access,
  constants,
  mkdir,
  readdir,
  realpath,
  rm,
  stat,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AgentModel, AgentUsageLimit } from "../../shared/contracts/contracts.js";
import type {
  AgentRuntimeAuthStatus,
  AgentRuntimeBilling,
  AgentRuntimeBinarySource,
  AgentRuntimeId,
} from "../../shared/agent/agent-runtimes.js";
import {
  agentRuntimeDefinition,
  parseVersion,
  compareVersions,
} from "./definitions.js";
import {
  agentEnvironment,
  commonBinaryDirectories,
  loginShellPath,
  windowsStorePackageRoots,
} from "./environment.js";
import { leaseAgentDirectory } from "./process-recovery.js";
import { AgentProcess } from "./process.js";
import { probeAcpModels } from "./acp.js";
import {
  CODEX_FAST_TIER,
  CodexAppServer,
  codexLimits,
  checkCodexCompatibility,
} from "./codex-app-server.js";
import {
  AgentRuntimeCompatibilityError,
  cliProbeError,
} from "./compatibility.js";
import { OpenCodeDriver } from "./opencode.js";
import { launchCommand, npmShimTarget } from "./npm-shim.js";

const PROBE_TIMEOUT_MS = 15_000;
/** 启动一个 ACP 会话可以先启动智能体自己的 MCP 服务器。 */
const ACP_PROBE_TIMEOUT_MS = 45_000;

export interface ResolvedBinary {
  path: string;
  /** 当前文件系统目标，在检查候选人时解决。 */
  realPath: string;
  source: AgentRuntimeBinarySource;
  /** CLI 更新到位后会有所改变，因此缓存的探针不会被信任通过它。 */
  signature: string;
}

/** 只有这些 Windows npm shims可以不执行脚本而解决。 */
export function isCodexNpmShim(binaryPath: string): boolean {
  return (
    process.platform === "win32" &&
    /^codex\.(?:cmd|ps1)$/i.test(path.basename(binaryPath))
  );
}

/** 一个可以选择为 CLI 的脚本： Codex， Claude 代码， OpenCode 的 npm shim 或 ACP 智能体，它被读取而不是运行。 */
export function isReadableShim(id: AgentRuntimeId, binaryPath: string): boolean {
  if (id === "codex-cli") return isCodexNpmShim(binaryPath);
  return (
    process.platform === "win32" &&
    (id === "claude-code-cli" || id === "opencode-cli" || Boolean(agentRuntimeDefinition(id).acp)) &&
    npmShimTarget(binaryPath) !== undefined
  );
}

/**
 * 查找 CLI 的可执行文件：被人们选择的，或者在 PATH 上找到的最新文件，登录 shell 的 PATH，通常安装目录和复制的其他应用捆绑。
 * 一台计算机往往有几种，例如 ChatGPT 应用中 Codex 旁边安装的旧Global npm，最古老的一台先发现的可能不知道该账户的当前模型。
 * 结果既包括选定的绝对路径，也包括其当前文件系统目标。
 */
export async function resolveBinary(
  id: AgentRuntimeId,
  override?: string,
  recheck = false,
): Promise<ResolvedBinary | undefined> {
  if (override && /\.(?:cmd|bat|ps1)$/i.test(override) && !isReadableShim(id, override))
    return undefined;
  if (recheck) await loginShellPath(true);
  if (recheck)
    for (const key of versionCache.keys())
      if (key.startsWith(`${id}:`)) versionCache.delete(key);
  const definition = agentRuntimeDefinition(id);
  const candidates = override
    ? [{ path: override, source: "manual" as const }]
    : [
        ...(await searchCandidates(
          definition.binaries,
          Boolean(definition.acp) || id === "claude-code-cli",
        )),
        ...(definition.bundledPaths?.[process.platform] ?? []).map(
          (candidate) => ({
            ...candidate,
            path: candidate.path.startsWith("~/")
              ? path.join(os.homedir(), candidate.path.slice(2))
              : candidate.path,
          }),
        ),
      ];
  // Windows 上 npm 提供 shell 启动脚本，实际的原生 CLI 位于包内。按已知目录结构定位，无需通过 cmd 运行脚本。
  if (id === "codex-cli" && process.platform === "win32") {
    if (override && isCodexNpmShim(override)) {
      if (!(await stat(override).catch(() => undefined))?.isFile())
        return undefined;
      candidates.splice(
        0,
        candidates.length,
        ...windowsNpmCodexCandidates(path.dirname(override), "manual"),
      );
    } else if (!override) {
      const directories = new Map(
        candidates.map((candidate) => [
          path.dirname(candidate.path),
          candidate.source,
        ]),
      );
      for (const [directory, source] of directories)
        candidates.push(...windowsNpmCodexCandidates(directory, source));
      const local = process.env.LOCALAPPDATA;
      if (local) {
        const bin = path.join(local, "OpenAI", "Codex", "bin");
        const entries = await readdir(bin, { withFileTypes: true }).catch(
          () => [],
        );
        for (const entry of entries)
          if (entry.isDirectory())
            candidates.push({
              path: path.join(bin, entry.name, "codex.exe"),
              source: "codex-app",
            });
      }
      // 存储包内复制的是 Codex 应用运行的版本。
      for (const directory of await windowsStorePackageRoots(
        "OpenAI.Codex_",
        recheck,
      ))
        candidates.push({
          path: path.join(directory, "app", "resources", "codex.exe"),
          source: "codex-app",
        });
    }
  }
  // OpenCode 的 npm 套件同样将其原生的 CLI 保存在套件内，以当前 @opencode/cli 名称和前开码-ai 1为主。
  if (id === "opencode-cli" && process.platform === "win32") {
    if (override) {
      if (/\.cmd$/i.test(override) && isReadableShim(id, override)) {
        const target = npmShimTarget(override);
        // 节点条目保留shim，所以 launchCommand 保留了他们的解释器。
        if (target && target.args.length === 0)
          candidates.splice(0, candidates.length, {
            path: target.file,
            source: "manual",
          });
      }
    } else {
      const directories = new Map(
        candidates.map((candidate) => [
          path.dirname(candidate.path),
          candidate.source,
        ]),
      );
      for (const [directory, source] of directories)
        candidates.push(
          ...["@opencode/cli", "opencode-ai"].map((pkg) => ({
            path: path.join(directory, "node_modules", pkg, "bin", "opencode.exe"),
            source,
          })),
        );
    }
  }
  const found: ResolvedBinary[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    try {
      await access(
        candidate.path,
        process.platform === "win32" ? constants.F_OK : constants.X_OK,
      );
      // 一条shim在更新中保持不变，所以它运行的文件说，当 CLI 改变时。
      const script = /\.cmd$/i.test(candidate.path);
      const shim = script ? npmShimTarget(candidate.path) : undefined;
      if (script && !shim) continue;
      const info = await stat(shim ? (shim.args[0] ?? shim.file) : candidate.path);
      if (!info.isFile()) continue;
      // 一个安装往往可以通过几个链接到达。
      const target = await realpath(candidate.path);
      if (seen.has(target)) continue;
      seen.add(target);
      found.push({
        ...candidate,
        realPath: target,
        signature: `${candidate.path}:${info.size}:${info.mtimeMs}`,
      });
    } catch {
      continue;
    }
  }
  if (found.length <= 1) return found[0];
  const versions = await Promise.all(
    found.map((binary) => cachedVersion(binary, id)),
  );
  // 最新得分者获胜；在平等或不可读版本中，按照 PATH 命令，先找到的版本。
  let best = 0;
  for (let index = 1; index < found.length; index++) {
    const version = versions[index];
    const current = versions[best];
    if (version && (!current || compareVersions(version, current) > 0))
      best = index;
  }
  return found[best];
}

function windowsNpmCodexCandidates(
  directory: string,
  source: AgentRuntimeBinarySource,
): Array<{ path: string; source: AgentRuntimeBinarySource }> {
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  const target = `${arch === "arm64" ? "aarch64" : "x86_64"}-pc-windows-msvc`;
  const root = path.join(directory, "node_modules", "@openai", "codex");
  const platformPackage = `codex-win32-${arch}`;
  // compat：当最老支持的 Codex CLI 船在平台包中时，供应商/ 和代码x/ 路径会走。 npm 可能会巢或挂起可选平台包。旧版本将供应商/ 保存在主包中，并且使用代码x/ 而不是 bin/.。
  return [
    path.join(root, "node_modules", "@openai", platformPackage),
    path.join(directory, "node_modules", "@openai", platformPackage),
    root,
  ].flatMap((packageRoot) =>
    ["bin", "codex"].map((folder) => ({
      path: path.join(packageRoot, "vendor", target, folder, "codex.exe"),
      source,
    })),
  );
}

const versionCache = new Map<
  string,
  { at: number; promise: Promise<string | undefined> }
>();
const VERSION_TTL_MS = 5 * 60_000;

/** 并联探测器；在下一次检查时重复测试故障。 */
function cachedVersion(
  binary: ResolvedBinary,
  id: AgentRuntimeId,
): Promise<string | undefined> {
  const key = `${id}:${binary.signature}`;
  const cached = versionCache.get(key);
  if (cached && Date.now() - cached.at < VERSION_TTL_MS) return cached.promise;
  const entry = {
    at: Date.now(),
    promise: probeVersion(
      binary.path,
      id,
      agentEnvironment(id, binary.path),
    ).catch(() => undefined),
  };
  versionCache.set(key, entry);
  void entry.promise.then((version) => {
    if (!version && versionCache.get(key) === entry) versionCache.delete(key);
  });
  if (versionCache.size > 128)
    versionCache.delete(versionCache.keys().next().value!);
  return entry.promise;
}

async function searchCandidates(
  names: readonly string[],
  npmShims = false,
): Promise<Array<{ path: string; source: AgentRuntimeBinarySource }>> {
  const shell = await loginShellPath();
  const directories = new Map<string, AgentRuntimeBinarySource>();
  for (const [folders, source] of [
    [(process.env.PATH ?? "").split(path.delimiter), "path"],
    [(shell ?? "").split(path.delimiter), "login-shell"],
    [commonBinaryDirectories(), "common-directory"],
  ] as const)
    for (const folder of folders)
      if (folder && !directories.has(folder)) directories.set(folder, source);
  // 节点无法启动一个 .cmd 或.bat 脚本，如 npm shim，没有壳， CLIs ' 长的 JSON 参数不能安全通过一个。对于支持的 npm 安装，请找到 shim 并读取其发射目标。
  const extensions = process.platform === "win32" ? (npmShims ? [".exe", ".cmd"] : [".exe"]) : [""];
  return [...directories].flatMap(([directory, source]) =>
    names.flatMap((name) =>
      extensions.map((extension) => ({
        path: path.join(directory, `${name}${extension}`),
        source,
      })),
    ),
  );
}

export function runCli(
  binaryPath: string,
  args: readonly string[],
  env: Record<string, string>,
  cwd?: string,
  timeout = PROBE_TIMEOUT_MS,
): Promise<{ stdout: string; stderr: string; code: number | null }> {
  const command = launchCommand(binaryPath, args, env);
  return new Promise((resolve) => {
    execFile(
      command.file,
      command.args,
      {
        env,
        timeout,
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
        encoding: "utf8",
        ...(cwd ? { cwd } : {}),
      },
      (error, stdout, stderr) => {
        const code = error
          ? typeof (error as NodeJS.ErrnoException & { code?: unknown })
              .code === "number"
            ? (error as unknown as { code: number }).code
            : 1
          : 0;
        resolve({ stdout: stdout ?? "", stderr: stderr ?? "", code });
      },
    );
  });
}

export async function probeVersion(
  binaryPath: string,
  id: AgentRuntimeId,
  env: Record<string, string>,
): Promise<string | undefined> {
  const { stdout, stderr, code } = await runCli(
    binaryPath,
    agentRuntimeDefinition(id).versionArgs,
    env,
  );
  return code === 0 ? parseVersion(`${stdout}\n${stderr}`) : undefined;
}

export interface AuthProbe {
  status: AgentRuntimeAuthStatus;
  account?: string;
  billing: AgentRuntimeBilling;
}

/** 询问 CLI 签名为。 OhMyGame 从未读取 CLI 的证书文件。 */
export async function probeAuth(
  binaryPath: string,
  id: AgentRuntimeId,
  env: Record<string, string>,
): Promise<AuthProbe> {
  if (id === "claude-code-cli") {
    const { stdout } = await runCli(binaryPath, ["auth", "status"], env);
    try {
      const status = JSON.parse(stdout) as {
        loggedIn?: unknown;
        authMethod?: unknown;
        email?: unknown;
        apiProvider?: unknown;
      };
      if (status.loggedIn !== true)
        return { status: "signed-out", billing: "unknown" };
      const billing: AgentRuntimeBilling =
        status.apiProvider && status.apiProvider !== "firstParty"
          ? "provider"
          : status.authMethod === "claude.ai" ||
              status.authMethod === "oauth_token"
            ? "subscription"
            : "api-key";
      return {
        status: "signed-in",
        billing,
        ...(typeof status.email === "string" ? { account: status.email } : {}),
      };
    } catch {
      return { status: "unknown", billing: "unknown" };
    }
  }
  if (id === "codex-cli") {
    const { stdout, stderr } = await runCli(
      binaryPath,
      ["login", "status"],
      env,
    );
    const text = `${stdout}\n${stderr}`;
    if (/not logged in/i.test(text))
      return { status: "signed-out", billing: "unknown" };
    if (/logged in using chatgpt/i.test(text))
      return { status: "signed-in", billing: "subscription" };
    if (/logged in using an api key/i.test(text))
      return { status: "signed-in", billing: "api-key" };
    return { status: "unknown", billing: "unknown" };
  }
  // 插件智能体表示，它需要只在会话开始时签名。
  if (agentRuntimeDefinition(id).acp)
    return { status: "unknown", billing: "unknown" };
  // OpenCode 在每一个模型提供者中标注；一个对话选择的模型说是谁开的帐。
  return { status: "unknown", billing: "provider" };
}

/** CLI 的模型提供了这些模型，因为 OhMyGame 的模型采摘者列出了这些模型。 */
export async function probeModels(
  binaryPath: string,
  id: AgentRuntimeId,
  env: Record<string, string>,
  privateDirectory: string,
): Promise<{
  models: AgentModel[];
  account?: string;
  limits?: AgentUsageLimit[];
  /** 智能体拒绝启动一个会话，直到它被签名。 */
  signedOut?: true;
}> {
  const definition = agentRuntimeDefinition(id);
  const name = definition.name;
  const model = (
    modelId: string,
    label: string,
    levels: readonly string[],
    fastMode = false,
  ): AgentModel => ({
    provider: id,
    id: modelId,
    name: label,
    providerName: name,
    reasoningLevels: [],
    nativeReasoningLevels: [...new Set(levels)],
    ...(fastMode ? { fastMode } : {}),
  });
  if (definition.acp) {
    const listed = await probeAcpModels(
      binaryPath,
      { name, args: definition.acp.args },
      env,
      privateDirectory,
      ACP_PROBE_TIMEOUT_MS,
    );
    return {
      models: listed.models.map((entry) =>
        model(entry.id, entry.name, entry.levels),
      ),
      ...(listed.signedOut ? { signedOut: true as const } : {}),
    };
  }
  if (id === "claude-code-cli") {
    const listed = await claudeModels(binaryPath, env, privateDirectory);
    return {
      models: listed.map((entry) =>
        model(
          entry.value,
          entry.displayName,
          entry.supportsEffort ? (entry.supportedEffortLevels ?? []) : [],
          entry.supportsFastMode === true,
        ),
      ),
    };
  }
  if (id === "codex-cli") {
    const server = new CodexAppServer(binaryPath, privateDirectory, env);
    try {
      await server.initialize(PROBE_TIMEOUT_MS);
      await checkCodexCompatibility(server, privateDirectory, PROBE_TIMEOUT_MS);
      const [list, account, limits] = await Promise.all([
        codexModels(server),
        server
          .request<{ account?: { email?: unknown } | null }>(
            "account/read",
            { refreshToken: false },
            PROBE_TIMEOUT_MS,
          )
          .catch(() => undefined),
        server
          .request("account/rateLimits/read", {}, PROBE_TIMEOUT_MS)
          .then(codexLimits)
          .catch(() => undefined),
      ]);
      const models = list
        .filter(
          (entry) => entry.hidden !== true && typeof entry.id === "string",
        )
        .map((entry) =>
          model(
            String(entry.id),
            typeof entry.displayName === "string"
              ? entry.displayName
              : String(entry.id),
            Array.isArray(entry.supportedReasoningEfforts)
              ? entry.supportedReasoningEfforts.map((effort) =>
                  String(
                    (effort as { reasoningEffort?: unknown }).reasoningEffort,
                  ),
                )
              : [],
            // Codex 作为"优先级"服务等级提供快速模式。
            Array.isArray(entry.serviceTiers) &&
              entry.serviceTiers.some(
                (tier) => (tier as { id?: unknown } | null)?.id === CODEX_FAST_TIER,
              ),
          ),
        );
      return {
        models,
        ...(typeof account?.account?.email === "string"
          ? { account: account.account.email }
          : {}),
        ...(limits?.length ? { limits } : {}),
      };
    } catch (cause) {
      if (cause instanceof AgentRuntimeCompatibilityError) throw cause;
      throw cliProbeError(
        "Codex",
        cause instanceof Error ? cause.message : String(cause),
      );
    } finally {
      await server.stop();
    }
  }
  const output = await OpenCodeDriver.discover({
    binaryPath,
    env,
    privateDirectory,
  });
  return {
    models: parseOpenCodeModels(output).map((entry) => ({
      ...model(entry.id, entry.name, entry.variants),
      ...(entry.contextWindow ? { contextWindow: entry.contextWindow } : {}),
    })),
  };
}

async function codexModels(
  server: CodexAppServer,
): Promise<Array<Record<string, unknown>>> {
  const models: Array<Record<string, unknown>> = [];
  let cursor: string | undefined;
  const seen = new Set<string>();
  do {
    const page = await server.request<{
      data?: Array<Record<string, unknown>>;
      nextCursor?: string | null;
    }>(
      "model/list",
      { ...(cursor ? { cursor } : {}), limit: 100 },
      PROBE_TIMEOUT_MS,
    );
    models.push(...(page.data ?? []));
    cursor =
      typeof page.nextCursor === "string" && page.nextCursor
        ? page.nextCursor
        : undefined;
    if (cursor && seen.has(cursor))
      throw new Error("Codex returned a repeated model catalog cursor");
    if (cursor) seen.add(cursor);
  } while (cursor);
  return models;
}

interface ClaudeModel {
  value: string;
  displayName: string;
  supportsEffort?: boolean;
  supportedEffortLevels?: string[];
  supportsFastMode?: boolean;
}

/** Claude 代码列出其模型，凌驾于其控制协议之上，没有模型请求。 */
async function claudeModels(
  binaryPath: string,
  env: Record<string, string>,
  cwd: string,
): Promise<ClaudeModel[]> {
  let child: AgentProcess | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const catalog = new Promise<ClaudeModel[]>((resolve, reject) => {
    const id = `models-${randomUUID()}`;
    const cli = new AgentProcess({
      binaryPath,
      args: [
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
        // 对话读取人物的设置，其模型列表也必须： API 键或网关设置在 ~/。 claude/settings.json 的内嵌中是某些人唯一的签名。项目设置不适用；探测器运行在一个私人目录中。
        "--setting-sources",
        "user",
        "--strict-mcp-config",
        "--permission-prompt-tool",
        "stdio",
      ],
      cwd,
      env,
      onLine: (line) => {
        try {
          const message = JSON.parse(line) as {
            type?: string;
            response?: {
              request_id?: string;
              subtype?: string;
              response?: { models?: ClaudeModel[] };
              error?: string;
            };
          };
          if (message.type !== "control_response" || !message.response) return;
          const isInitialize = message.response?.request_id === `init-${id}`;
          if (!isInitialize && message.response?.request_id !== id) return;
          if (message.response.subtype === "error")
            reject(
              cliProbeError(
                "Claude Code",
                message.response.error ??
                  "Claude Code could not list its models",
              ),
            );
          else {
            const models = (message.response?.response?.models ?? []).filter(
              (model) =>
                typeof model.value === "string" &&
                typeof model.displayName === "string",
            );
            // 旧的 CLIs 在初始化时返回目录；更新的 CLIs 曝光 list_models。操作都未发送模型请求。
            if (models.length || !isInitialize) resolve(models);
            else
              cli.write({
                type: "control_request",
                request_id: id,
                request: { subtype: "list_models" },
              });
          }
        } catch {
          /* 没有任何信息。 */
        }
      },
      onExit: (_code, _signal, stderr) =>
        reject(
          cliProbeError(
            "Claude Code",
            stderr.trim().split("\n").at(-1) ||
              "Claude Code exited before listing its models",
          ),
        ),
    });
    child = cli;
    timer = setTimeout(
      () => reject(new Error("Claude Code did not list its models in time")),
      PROBE_TIMEOUT_MS,
    );
    cli.write({
      type: "control_request",
      request_id: `init-${id}`,
      request: {
        subtype: "initialize",
        sdkMcpServers: ["ohmygame"],
        hooks: { PreToolUse: [{ hookCallbackIds: ["ohmygame-policy"] }] },
      },
    });
  });
  return catalog.finally(() => {
    clearTimeout(timer);
    // Windows 可以在 CLI 关闭时保持探测器目录的开放。
    return child?.stop().catch((cause: unknown) => {
      console.warn("Could not stop the Claude Code model probe", cause);
    });
  });
}

/** OpenCode v2的结构 / api/model 目录。 */
export function parseOpenCodeModels(output: unknown): Array<{
  id: string;
  name: string;
  variants: string[];
  contextWindow?: number;
}> {
  if (!Array.isArray(output))
    throw new Error("OpenCode did not return a readable model catalog");
  return output.flatMap((value) => {
    if (!value || typeof value !== "object") return [];
    const item = value as Record<string, unknown>;
    const capabilities = item.capabilities as { tools?: unknown } | undefined;
    if (
      typeof item.id !== "string" ||
      typeof item.providerID !== "string" ||
      item.enabled !== true ||
      capabilities?.tools !== true ||
      item.status === "deprecated"
    )
      return [];
    const context = (item.limit as { context?: unknown } | undefined)?.context;
    return [
      {
        id: `${item.providerID}/${item.id}`,
        name: typeof item.name === "string" ? item.name : item.id,
        variants: Array.isArray(item.variants)
          ? item.variants.flatMap((v) =>
              v && typeof v === "object" && typeof v.id === "string"
                ? [v.id]
                : [],
            )
          : [],
        ...(typeof context === "number" && context > 0
          ? { contextWindow: context }
          : {}),
      },
    ];
  });
}

/** 一个探测器或会话的私人目录，随它一起删除。 */
export async function privateFolder(
  root: string,
  name: string,
): Promise<{ path: string; remove: () => Promise<void> }> {
  const folder = path.join(root, `${name}-${randomUUID()}`);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const lease = leaseAgentDirectory(folder);
  return {
    path: folder,
    remove: async () => {
      await lease.release();
      await rm(folder, { recursive: true, force: true });
    },
  };
}
