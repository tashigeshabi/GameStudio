import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";
import {
  isBuiltInAgentRuntimeId,
  type AccountRuntimeId,
  type AgentRuntimeId,
  type BuiltInAgentRuntimeId,
} from "../../shared/agent/agent-runtimes.js";
import { EXTERNAL_MCP_DISABLED_ENV } from "../../shared/contracts/external-mcp.js";

/**
 * 编码智能体 CLI 的变量可能继承。环境是从此列表中构建而不是复制的，因此守护进程符号、 不相关的秘密，以及最重要的是，将 CLI 从个人订阅的计费账户中默默移动的 API 密钥。
 */
const SHARED = new Set([
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "TMPDIR",
  "TEMP",
  "TMP",
  "LANG",
  "LANGUAGE",
  "TZ",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_STATE_HOME",
  "XDG_CACHE_HOME",
  "XDG_RUNTIME_DIR",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "no_proxy",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  // Windows 需要这些来找到剖面图，shell 及其程序。
  "SYSTEMROOT",
  "SYSTEMDRIVE",
  "WINDIR",
  "COMSPEC",
  "PATHEXT",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "PROGRAMDATA",
  "PROGRAMFILES",
  "PROGRAMFILES(X86)",
  "HOMEDRIVE",
  "HOMEPATH",
  "USERNAME",
]);

/**
 * 每个 CLI 的自己登录和配置位置，它需要找到人物的订阅。 `CLAUDE_CONFIG_DIR` 和 `CODEX_HOME` 没有继承：系统默认是 CLI 的默认目录，服务名称是账户的目录本身。
 * 启用了一个值 OhMyGame，只反映终端或账户切换器当时选择的账户。
 */
const RUNTIME_KEEP: Record<BuiltInAgentRuntimeId, readonly string[]> = {
  "claude-code-cli": ["CLAUDE_CODE_OAUTH_TOKEN"],
  "codex-cli": [],
  "opencode-cli": ["OPENCODE_CONFIG_DIR", "OPENCODE_CONFIG"],
};

export function agentEnvironment(
  runtime: AgentRuntimeId,
  binaryPath: string,
  extra: Record<string, string> = {},
  source: NodeJS.ProcessEnv = process.env,
  shellPath?: string,
): Record<string, string> {
  const keep = new Set([
    ...SHARED,
    ...(isBuiltInAgentRuntimeId(runtime) ? RUNTIME_KEEP[runtime] : []),
  ]);
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    if (value === undefined) continue;
    const upper = name.toUpperCase();
    if (keep.has(name) || keep.has(upper) || upper.startsWith("LC_"))
      result[name] = value;
  }
  const pathKey =
    Object.keys(result).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
  // CLI 的自有目录先到：安装在 npm 的 CLI 在旁边的节点下运行。
  result[pathKey] = uniquePath([
    path.dirname(binaryPath),
    ...(shellPath ? [shellPath] : []),
    result[pathKey] ?? "",
    ...commonBinaryDirectories(),
  ]);
  // 该人可能已经将这个 CLI 连接到 OhMyGame；在 OhMyGame 内部，它已经拥有 OhMyGame 的工具。
  return { ...result, [EXTERNAL_MCP_DISABLED_ENV]: "1", ...extra };
}

/** 当没有账户目录命名时， CLI 每个目录都会使用，而系统默认总是使用。 */
export function systemConfigDirectory(
  runtime: AccountRuntimeId,
  home = os.homedir(),
): string {
  return path.join(home, runtime === "claude-code-cli" ? ".claude" : ".codex");
}

/** 人们通常安装这些 CLIs，对于一个应用，始于只有系统 PATH 的Dock。 */
export function commonBinaryDirectories(home = os.homedir()): string[] {
  if (process.platform === "win32") {
    const appData = process.env.APPDATA;
    const local = process.env.LOCALAPPDATA;
    return [
      ...(appData ? [path.join(appData, "npm")] : []),
      ...(local
        ? [
            path.join(local, "Programs", "claude"),
            path.join(local, "Microsoft", "WinGet", "Links"),
          ]
        : []),
      path.join(home, ".local", "bin"),
      path.join(home, ".bun", "bin"),
      path.join(home, ".opencode", "bin"),
    ];
  }
  return [
    path.join(home, ".local", "bin"),
    path.join(home, ".claude", "local"),
    path.join(home, ".opencode", "bin"),
    path.join(home, ".bun", "bin"),
    path.join(home, ".npm-global", "bin"),
    path.join(home, ".volta", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
}

let shellPath: Promise<string | undefined> | undefined;
let readingShellPath = false;

/**
 * 登录 shell 设置的 PATH，一个应用从 Dock 开始是不会得到的。缓存直到重新扫描，并且有短的限度，在标记之间，所以不管 shell 的启动文件打印到什么，都会被忽略。
 */
export function loginShellPath(recheck = false): Promise<string | undefined> {
  if (process.platform === "win32") return Promise.resolve(undefined);
  // 同步重扫描共享一个读数；完成的读数会按要求刷新。
  if (recheck && !readingShellPath) shellPath = undefined;
  if (shellPath) return shellPath;
  readingShellPath = true;
  shellPath = new Promise<string | undefined>((resolve) => {
    const shell = process.env.SHELL || "/bin/zsh";
    const marker = "__OHMYGAME_PATH__";
    execFile(
      shell,
      ["-ilc", `printf '%s%s%s' '${marker}' "$PATH" '${marker}'`],
      {
        timeout: 4_000,
        encoding: "utf8",
        env: { HOME: os.homedir(), SHELL: shell, TERM: "dumb" },
      },
      (error, stdout) => {
        const match =
          !error || stdout
            ? stdout.match(new RegExp(`${marker}(.*)${marker}`))
            : null;
        resolve(match?.[1] || undefined);
      },
    );
  }).then((value) => {
    readingShellPath = false;
    // 瞬间启动失败，在重新启动之前不得毒害发现。
    if (!value) shellPath = undefined;
    return value;
  });
  return shellPath;
}

const PACKAGE_REGISTRY =
  "HKCU\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\Repository\\Packages";
const packageRoots = new Map<string, Promise<string[]>>();

/**
 * 安装签名人的 Microsoft Store 包的目录，其名称以前缀开头，如 " OpenAI.Codex_ "。普通进程无法列出 WindowsApps 目录，因此目录是从注册处读取的。缓存到重新扫描为止。
 */
export function windowsStorePackageRoots(
  prefix: string,
  recheck = false,
): Promise<string[]> {
  if (process.platform !== "win32") return Promise.resolve([]);
  if (!recheck && packageRoots.has(prefix)) return packageRoots.get(prefix)!;
  const roots = readWindowsStorePackageRoots(prefix).catch(() => []);
  packageRoots.set(prefix, roots);
  void roots.then((value) => {
    // 失败的读取在重新启动前不得有毒物发现。
    if (!value.length) packageRoots.delete(prefix);
  });
  return roots;
}

async function readWindowsStorePackageRoots(
  prefix: string,
): Promise<string[]> {
  const keys = await registryQuery([PACKAGE_REGISTRY]);
  const values = await Promise.all(
    keys
      .filter((key) => key.split(path.sep).at(-1)!.startsWith(prefix))
      .map((key) => registryQuery([key, "/v", "PackageRootFolder"], true)),
  );
  return values.flat();
}

/** `reg query` 列表的键名称，或它找到的字符串值的文本。缺少键时为空。 */
function registryQuery(args: string[], values = false): Promise<string[]> {
  return new Promise((resolve) => {
    execFile(
      "reg.exe",
      ["query", ...args],
      { timeout: 10_000, encoding: "utf8", windowsHide: true },
      (error, stdout) => {
        if (error) return resolve([]);
        const lines = stdout.split(/\r?\n/).map((line) => line.trim());
        resolve(
          values
            ? lines.flatMap(
                (line) =>
                  line.match(/\bREG_(?:EXPAND_)?SZ\s+(.*)$/)?.slice(1) ?? [],
              )
            : lines.filter((line) => /^HKEY_/i.test(line)),
        );
      },
    );
  });
}

function uniquePath(parts: string[]): string {
  return [
    ...new Set(
      parts.flatMap((part) => part.split(path.delimiter)).filter(Boolean),
    ),
  ].join(path.delimiter);
}
