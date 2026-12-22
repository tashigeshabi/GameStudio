import type { AgentUsageLimit } from "@/shared/contracts/contracts.js";
/**
 * 编码智能体：本地 CLIs ( Claude 代码， Codex， OpenCode ) 运行一个对话的智能体循环，以代替 OhMyGame 内置的 Pi 智能体。对话使用一个当其模型是智能体模型之一时的智能体；模型的提供者是智能体的 ID，所以同时使用一个模型的参考名称。
 */

// 后缀将这些与同名的模型提供者区分开来： Pi 本身就有一个 `opencode` 提供者。
export const AGENT_RUNTIME_IDS = [
  "claude-code-cli",
  "codex-cli",
  "opencode-cli",
] as const;
export type BuiltInAgentRuntimeId = (typeof AGENT_RUNTIME_IDS)[number];
/**
 * 一个插件添加的编码智能体（`contributes.agents`），在 Agent 客户端协议上发声： `agent.<publisher>.<name>.<id>`。
 */
export type PluginAgentRuntimeId = `agent.${string}`;
export type AgentRuntimeId = BuiltInAgentRuntimeId | PluginAgentRuntimeId;

const PLUGIN_AGENT_ID = /^agent(?:\.[a-z0-9]+(?:-[a-z0-9]+)*){3}$/;

export function pluginAgentRuntimeId(pluginId: string, agentId: string): PluginAgentRuntimeId {
  return `agent.${pluginId.replace("/", ".")}.${agentId}`;
}

export function isPluginAgentRuntimeId(value: unknown): value is PluginAgentRuntimeId {
  return typeof value === "string" && PLUGIN_AGENT_ID.test(value);
}

export function isBuiltInAgentRuntimeId(value: unknown): value is BuiltInAgentRuntimeId {
  return typeof value === "string" && (AGENT_RUNTIME_IDS as readonly string[]).includes(value);
}

export const ACCOUNT_RUNTIME_IDS = ["claude-code-cli", "codex-cli"] as const;
export type AccountRuntimeId = (typeof ACCOUNT_RUNTIME_IDS)[number];
export type AccountProfileIds = Partial<Record<AccountRuntimeId, string>>;

export function isAccountRuntimeId(value: unknown): value is AccountRuntimeId {
  return typeof value === "string" && (ACCOUNT_RUNTIME_IDS as readonly string[]).includes(value);
}

export function isAccountProfileIds(value: unknown): value is AccountProfileIds {
  return !!value && typeof value === "object" && !Array.isArray(value) && Object.entries(value).every(([runtime, id]) =>
    isAccountRuntimeId(runtime) && typeof id === "string" && /^[a-zA-Z0-9_-]{1,80}$/.test(id));
}

export function isAgentRuntimeId(value: unknown): value is AgentRuntimeId {
  return isBuiltInAgentRuntimeId(value) || isPluginAgentRuntimeId(value);
}

/**
 * 一个本土模型的努力：第一个首选的模型提供的价值，换句话说，模型的第一。没有努力就未定义一个模型。
 */
export function nativeEffort(
  model: { nativeReasoningLevels?: readonly string[] } | undefined,
  ...preferred: Array<string | undefined>
): string | undefined {
  const offered = model?.nativeReasoningLevels ?? [];
  return (
    preferred.find((level) => level !== undefined && offered.includes(level)) ??
    offered[0]
  );
}

/** 智能体的模型请求在什么地方开具账单，就 OhMyGame 可以分辨出来。 */
export type AgentRuntimeBilling =
  "subscription" | "api-key" | "provider" | "unknown";

export type AgentRuntimeAuthStatus = "signed-in" | "signed-out" | "unknown";

export type AgentRuntimeDiagnosticCode =
  | "not-installed"
  | "invalid-executable"
  | "runtime-incompatible"
  | "signed-out"
  | "probe-failed"
  | "models-unavailable";

export interface AgentRuntimeDiagnostic {
  code: AgentRuntimeDiagnosticCode;
  /** 日志和错误报告的英文细节；界面显示它自己的代码文本。 */
  message: string;
  /** 已安装的程序缺少的协议字段或 CLI 旗。 */
  capability?: string;
  /** 一个人可以在终端运行以修复它，例如一个登录。 */
  command?: string;
}

/**
 * 编码智能体如何自由工作，在 CLI 的每个自己许可模式中：那些适合在一个项目中工作的，从要求大多数到要求什么。
 * 模式询问的是什么作为批准卡到达了个人。
 * 规划使用 CLI 的只读模式，无论选择什么，所以不列出只读模式。
 * Claude 代码的 `default` 是其新发行的呼号 `manual` 的版本； OpenCode 没有模式，因此 `default` 遵循人物的 OpenCode 规则， `allow` 允许一切。
 */
export const AGENT_PERMISSION_MODES = {
  "claude-code-cli": ["default", "acceptEdits", "auto", "bypassPermissions"],
  "codex-cli": [":workspace", ":danger-full-access"],
  "opencode-cli": ["default", "allow"],
} as const satisfies Record<BuiltInAgentRuntimeId, readonly string[]>;
/** 一个智能体插件添加了询问作为自己的规则（`default`），或者被允许所有的东西。 */
export const PLUGIN_AGENT_PERMISSION_MODES = ["default", "allow"] as const;
export type AgentPermissionMode =
  (typeof AGENT_PERMISSION_MODES)[BuiltInAgentRuntimeId][number];

export function agentPermissionModes(runtime: AgentRuntimeId): readonly AgentPermissionMode[] {
  return isBuiltInAgentRuntimeId(runtime) ? AGENT_PERMISSION_MODES[runtime] : PLUGIN_AGENT_PERMISSION_MODES;
}

/** 每个智能体模式，不需要任何要求，如 OhMyGame 的智能体。 */
export const FULL_ACCESS_PERMISSION_MODES = {
  "claude-code-cli": "bypassPermissions",
  "codex-cli": ":danger-full-access",
  "opencode-cli": "allow",
} as const satisfies Record<BuiltInAgentRuntimeId, AgentPermissionMode>;

export function fullAccessPermissionMode(runtime: AgentRuntimeId): AgentPermissionMode {
  return isBuiltInAgentRuntimeId(runtime) ? FULL_ACCESS_PERMISSION_MODES[runtime] : "allow";
}

export function isAgentPermissionMode(
  runtime: AgentRuntimeId,
  value: unknown,
): value is AgentPermissionMode {
  return (agentPermissionModes(runtime) as readonly unknown[]).includes(value);
}

export type AgentRuntimeBinarySource =
  | "manual"
  | "path"
  | "login-shell"
  | "common-directory"
  | "codex-app"
  | "chatgpt-app";

/** CLI - 拥有的配置目录；证书从不存储在应用设置中。 */
export interface AgentAccountProfile {
  id: string;
  name: string;
  /** 现有系统 CLI 配置不到位。 */
  configDirectory?: string;
  /** 只有应用创建的目录才能随配置文件一同删除。 */
  managed?: boolean;
}

export interface AgentAccountProfileStatus extends AgentAccountProfile {
  /** 此账户的 CLI 用途目录，包含系统默认值。 */
  directory: string;
  auth: { status: AgentRuntimeAuthStatus; account?: string; billing: AgentRuntimeBilling };
  limits?: AgentUsageLimit[];
}

/** 只有被连接者可以更改目录；应用保留它自己放的地方。 */
export interface UpdateAgentAccountProfileRequest {
  name?: string;
  configDirectory?: string;
}

export interface AgentRuntimeStatus {
  id: AgentRuntimeId;
  name: string;
  enabled: boolean;
  /** 发送一个消息，一旦使用限制重排时，将继续。 */
  autoContinue: boolean;
  /** Claude 代码：对话报告 OhMyGame，而非通用 `sdk-cli`，作为客户端。 */
  identifyAsOhMyGame?: boolean;
  installed: boolean;
  /** 运行的可执行文件，解决到绝对路径。 */
  binaryPath?: string;
  /** 人的控制器，即使无法解决，也要保存。空的意味着自动发现。 */
  configuredBinaryPath?: string;
  /** 此 CLI 上的新对话的默认账户配置。 */
  defaultProfileId?: string;
  binarySource?: AgentRuntimeBinarySource;
  version?: string;
  /** 用于真正接受的版本；它不是一个兼容性底。 */
  testedVersion?: string;
  /** 添加此智能体的插件，用于来自插件的智能体。 */
  plugin?: string;
  /** 当它的智能体拥有自己的标志（`/plugin-agents/:id/icon`）时，会随插件的软件包而改变。 */
  iconRevision?: string;
  /** 插件智能体开始的命令行，在打开前显示。 */
  launch?: string;
  auth: {
    status: AgentRuntimeAuthStatus;
    /** 账户或计划文本 CLI 报告，例如电子邮件地址。 */
    account?: string;
    billing: AgentRuntimeBilling;
  };
  permissionMode: AgentPermissionMode;
  /** 账户的配额窗口，如上一个报告，通过谈话或检查 CLI。 */
  limits?: AgentUsageLimit[];
  diagnostics: AgentRuntimeDiagnostic[];
  checkedAt?: string;
}

export interface UpdateAgentRuntimeRequest {
  defaultProfileId?: string;
  enabled?: boolean;
  autoContinue?: boolean;
  identifyAsOhMyGame?: boolean;
  permissionMode?: AgentPermissionMode;
  /** 用于替换 PATH 上找到的可执行文件；空的可以清除它。 */
  binaryPath?: string;
}

export interface AgentRuntimeLoginResponse {
  /** 一个完成登录的浏览器页面，当 CLI 将一个打开时。 */
  url?: string;
  /** 当 CLI 只在交互中签名时，要在一个终端中运行的命令。 */
  command?: string;
}

/** 智能体要求允许他做什么。 */
export type ApprovalKind = "command" | "file" | "tool" | "other";

export type ApprovalDecision = "allow" | "allow-always" | "deny";

/** 在"一直保持"之前存储的决定取代了 OhMyGame 自己的对话授权。 */
export type StoredApprovalDecision = ApprovalDecision | "allow-session";

export interface ApprovalRequestDetails {
  kind: ApprovalKind;
  /** 智能体工具的自有名称。 */
  tool: string;
  title?: string;
  command?: string;
  path?: string;
  paths?: Array<{ path: string; access: "read" | "write" }>;
  network?: boolean;
  reason?: string;
  /** 精确的串行式参数用于主机插件门；以纯文本显示。 */
  input?: string;
  /** 主机管理的插件目标同意；只有允许总是坚持。 */
  pluginAccess?: { plugin: string; label: string };
  /**
   * `asset_use` 增加了一个源的结果：它是什么，对于人物语言中的字词窗口。 `title` 和 `reason` 在英语中也是这么说的，对于一个不读这个的窗口。
   */
  libraryAdd?: { name: string; source: string; author?: string; license?: string; url?: string };
  /**
   * 智能体本身在它再次询问时给出的：对于它的会话的剩余时间，或者保存在自己的场合。规则是智能体自己对它所覆盖的内容的描述。
   */
  always?: { scope: "session" | "saved"; rules: string[] };
}

export interface AnswerApprovalRequest {
  decision: ApprovalDecision;
}
