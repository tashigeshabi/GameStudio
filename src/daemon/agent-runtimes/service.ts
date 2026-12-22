import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, writeFile, stat, realpath, rm } from "node:fs/promises";
import path from "node:path";
import type {
  SessionManager,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { AgentModel, AgentUsageLimit, NativeActivity } from "@/shared/contracts/contracts.js";
import {
  ACCOUNT_RUNTIME_IDS,
  AGENT_RUNTIME_IDS,
  isAccountRuntimeId,
  isBuiltInAgentRuntimeId,
  isAgentRuntimeId,
  type AccountRuntimeId,
  type AccountProfileIds,
  type AgentRuntimeDiagnostic,
  type AgentRuntimeId,
  type AgentRuntimeLoginResponse,
  type AgentRuntimeStatus,
  type ApprovalDecision,
  type ApprovalRequestDetails,
  type UpdateAgentRuntimeRequest,
  type AgentAccountProfile,
  type AgentAccountProfileStatus,
} from "@/shared/agent/agent-runtimes.js";
import type { SkillCatalogItem } from "@/daemon/modules/agent/agent.js";
import type { EffectiveMcpConfig, McpGuard, PluginMcpHost } from "@/daemon/modules/plugin/plugin-mcp-host.js";
import {
  agentRuntimeDefinition,
  agentRuntimeIds,
  findAgentRuntimeDefinition,
} from "./definitions.js";
import { AcpDriver } from "./acp.js";
import {
  AgentRuntimeCompatibilityError,
  checkRuntimeVersionRequirement,
  runtimeStartupError,
} from "./compatibility.js";
import {
  privateFolder,
  isReadableShim,
  probeAuth,
  probeModels,
  probeVersion,
  resolveBinary,
  runCli,
  type AuthProbe,
} from "./discovery.js";
import { agentEnvironment, loginShellPath, systemConfigDirectory } from "./environment.js";
import { AgentProcess, stopAgentProcesses } from "./process.js";
import {
  recoverAgentProcesses,
  recoverAgentDirectories,
} from "./process-recovery.js";
import { bounded, NativeCodingSession, type NativeDriver, type NativeTurnSink, type NativeUsage, type PromptImage } from "./native-session.js";
import type { HostedToolHooks } from "@/daemon/modules/agent/tool-hooks.js";
import { ToolBridge } from "./tool-bridge.js";
import type { DriverContext, HttpBridgeHandlers, SaveGeneratedImage } from "./driver-context.js";
import { AgentRuntimeSettingsStore } from "./settings.js";
import { ClaudeCodeDriver } from "./claude-code.js";
import { CodexAppServer } from "./codex-app-server.js";
import { CodexDriver } from "./codex.js";
import { codexServerIdentity } from "./codex-server-pool.js";
import { OpenCodeDriver } from "./opencode.js";
import type { ProjectSkill } from "./project-skills.js";

/**
 * 客户端名称 Claude 代码报告 OhMyGame 的对话。
 * 使用 `-p` 运行，否则它会报告通用 `sdk-cli`，订阅时与5小时限制相抵，大约是同一项工作（anthropics/claude-code #97074）的两倍。
 * OhMyGame 的自名，而不是另一个客户端的，保持报告准确。
 * 关闭 `sdk-*` 名称 Claude 代码还提供 claude.ai 艺术工具；关闭它们保留会议在 `sdk-cli` 下拥有的工具。
 * 签名和模型检查保留 CLI 的默认：它们不会发送模型请求。
 */
const CLAUDE_CLIENT_ENV = {
  CLAUDE_CODE_ENTRYPOINT: "ohmygame",
  CLAUDE_CODE_DISABLE_ARTIFACT: "1",
};

const STATUS_TTL_MS = 60_000;

/**
 * 编码智能体在 CLI 的 MCP 名称下查看 OhMyGame 的工具； Pi 不需要这样的线条。它们用自己的计划模式来规划。
 */
const NATIVE_INSTRUCTIONS =
  "OhMyGame's own tools (canvas checks, image, video, 3D and audio generation, game playtesting, questionnaire, update_plan and plugin services) come from its ohmygame tool server; your CLI may name them with a prefix such as mcp__ohmygame__ or ohmygame_. Use questionnaire for choices or confirmations in any turn. The Skills your CLI lists are readable where it lists them, even outside the workspace: read a Skill's files directly when a request calls for it.";
/** 编码智能体从 OhMyGame 那里听到的：项目指令，然后如何使用 OhMyGame 的工具。 */
export function nativeAgentInstructions(projectInstructions: string): string {
  return `${projectInstructions}\n\n${NATIVE_INSTRUCTIONS}`;
}
const MODELS_TTL_MS = 10 * 60_000;
const MODELS_WAIT_MS = 6_000;
/** 停止的密封轮次可能需要多长时间才能解决，一旦问及再次，过程就会停止。 */
const RUN_STOP_MS = 1_500;
/**
 * 一个智能体在下一个封存的答案开始前等待了多久， Codex 的应用服务器等待了多久，等待另一个封存的转折。
 */
const WARM_IDLE_MS = 2 * 60_000;
/** 有多少个封存的答案设置让智能体立即启动。 */
const WARM_LIMIT = 3;

/** 目录载荷的结果，或者在 MODELS_WAIT_MS 之后仍在加载时的 undefined。 */
async function withinModelsWait<T>(load: Promise<T>): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    load,
    new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), MODELS_WAIT_MS);
    }),
  ]).finally(() => clearTimeout(timer));
}
const LOGIN_TIMEOUT_MS = 10 * 60_000;
const LIMITS_VERSION = 2;

interface ProbeCache {
  signature: string;
  version?: string;
  auth: AuthProbe;
  diagnostics: AgentRuntimeDiagnostic[];
  checkedAt: number;
  requirementError?: Error;
}

export interface NativeSessionRequest {
  profileId?: string;
  runtime: AgentRuntimeId;
  model: string;
  reasoningLevel?: string;
  fastMode?: boolean;
  contextWindow?: number;
  workspacePath: string;
  sessionManager: SessionManager;
  /** OhMyGame 's 的工具用于项目，因为 Pi 得到了它们。 */
  tools: ToolDefinition[];
  saveGeneratedImage?: SaveGeneratedImage;
  toolHooks?: HostedToolHooks;
  pluginMcp?: {
    config: EffectiveMcpConfig;
    host: PluginMcpHost;
    agentDir: string;
    guard?: McpGuard;
  };
  skillDirectories: string[];
  instructions: string;
  snapshotBeforeMessage?: () => Promise<string>;
  turnNotice?: () => Promise<string | undefined>;
  requestUserInput: NativeTurnSink["requestUserInput"];
  /** 听到智能体运行与其轮次不同的：子智能体，背景命令和他们的批准。 */
  onNativeActivity?: (activity?: NativeActivity) => void;
  requestApproval(
    details: ApprovalRequestDetails,
    toolCallId: string,
    signal?: AbortSignal,
  ): Promise<ApprovalDecision>;
  skills?: () => SkillCatalogItem[];
  /** 该项目在 `skills` 中自有技能，智能体自行加载。 */
  projectSkills?: readonly ProjectSkill[];
}

/** 一个密封的轮次在谈话之外：一个答案，或者只用 `tools` 完成的工作。 */
export interface AgentRunRequest {
  runtime: AgentRuntimeId;
  profileId?: string;
  model: string;
  reasoningLevel?: string;
  /** 替换 CLI 的系统提示。 */
  instructions: string;
  prompt: string;
  images?: PromptImage[];
  /** 智能体可以使用的唯一工具，以他们自己的名义使用；没有一种是简单的答案。 */
  tools?: ToolDefinition[];
  /** 听到智能体给 `tools` 的每通电话，包括拒绝其论点的一次。 */
  onToolCall?(name: string): void;
  /** 早期的本地会议，保留下来，继续，使用相同的 `instructions`。 */
  resume?: string;
  /** 保留本地会话，以 `nativeSession` 形式返回，以便以后继续运行。 */
  keepSession?: boolean;
  signal?: AbortSignal;
  /** 至今为止，每次增加时，答案都会被替换；后来的文本块会取代更早的文本块。 */
  onText?(text: string): void;
}

export interface AgentRunResult {
  /** 轮次的最后一个文本块：在调用工具前所作的评论被忽略。 */
  text: string;
  /** 被智能体报告时轮次了。 */
  usage?: NativeUsage;
  stopReason: "stop" | "aborted";
  nativeSession?: string;
}

/** 被封住的轮次的智能体开始。 */
interface SealedSetup {
  runtime: AgentRuntimeId;
  binaryPath: string;
  env: Record<string, string>;
  instructions: string;
  model: string;
  reasoningLevel?: string;
  resume?: string;
  keepSession: boolean;
  tools: ToolDefinition[];
  onToolCall?(name: string): void;
}

interface SealedDriver {
  driver: NativeDriver;
  /** 停止智能体并删除其私人目录；一次，但无论它经常被调用。 */
  dispose(): Promise<void>;
}

/** 一个智能体开始准备下一个密封的答案。 */
interface WarmAgent {
  runtime: AgentRuntimeId;
  /** 智能体，开始前； undefined 时其目录无法制作。 */
  made: Promise<SealedDriver | undefined>;
  /** 是否开始；还没有停止。 */
  ready: Promise<boolean>;
  dropped: boolean;
  timer: NodeJS.Timeout;
}

/** `work` 与什么和解，或者 `signal` 中止后立即解决 undefined。 */
function unlessAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T | undefined> {
  if (signal.aborted) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const stop = () => resolve(undefined);
    signal.addEventListener("abort", stop, { once: true });
    void work.then((value) => {
      signal.removeEventListener("abort", stop);
      resolve(value);
    });
  });
}

/** 智能体能否运行封存：内置的 CLIs 能够，插件智能体在声明如何运行时会显示。 */
export function standaloneRuntime(runtime: AgentRuntimeId): boolean {
  if (isBuiltInAgentRuntimeId(runtime)) return true;
  return Boolean(agentRuntimeDefinition(runtime).acp?.sealed);
}

/** 智能体的协议适配器。密封的轮次启动一个插件智能体，并宣布启动。 */
function driverFor(runtime: AgentRuntimeId, context: DriverContext): NativeDriver {
  if (runtime === "claude-code-cli") return new ClaudeCodeDriver(context);
  if (runtime === "codex-cli") return new CodexDriver(context);
  if (runtime === "opencode-cli") return new OpenCodeDriver(context);
  const definition = agentRuntimeDefinition(runtime);
  if (!definition.acp) throw new Error(`${definition.name} has no protocol adapter`);
  const sealed = context.sealed ? definition.acp.sealed : undefined;
  if (context.sealed && !sealed)
    throw new Error(`${definition.name} cannot run without its own tools`);
  return new AcpDriver(
    sealed ? { ...context, env: { ...context.env, ...sealed.env } } : context,
    {
      name: definition.name,
      args: sealed?.args ?? definition.acp.args,
      ...(definition.loginCommand ? { loginCommand: definition.loginCommand } : {}),
    },
  );
}

/**
 * 编码智能体 OhMyGame 可以运行对话。在此不运行到有询问。对话模型发现时只能启用智能体；图像目录可以独立检测 Codex 供媒体使用。慢速或破损的 CLI 只会延迟自己的状态和模型。
 */
export class AgentRuntimeService {
  readonly settings: AgentRuntimeSettingsStore;
  #revisions = new Map<string, number>();
  #probes = new Map<string, ProbeCache>();
  #probing = new Map<string, Promise<ProbeCache | undefined>>();
  #models = new Map<
    string,
    { signature?: string; models: AgentModel[]; at: number }
  >();
  #modelLoads = new Map<string, Promise<AgentModel[]>>();
  #bridges = new Map<
    string,
    { bridge: ToolBridge; handlers: HttpBridgeHandlers }
  >();
  /** 智能体们开始寻找密封的答案由他们开始的设置。 */
  #warm = new Map<string, WarmAgent>();
  #closed = false;
  #modelErrors = new Map<
    string,
    {
      signature: string;
      at: number;
      diagnostic: AgentRuntimeDiagnostic;
      cause?: Error;
    }
  >();
  onLimitsReported?: () => void;
  /** 每一个账户的配额窗口，如上一个报告；它们比报告它们的对话活得更久。 */
  #limits = new Map<string, AgentUsageLimit[]>();
  #changing = new Set<string>();
  #logins = new Map<string, () => Promise<void>>();
  #limitWrites: Promise<void> = Promise.resolve();
  #pluginAgents: Promise<void> = Promise.resolve();
  readonly #root: string;

  constructor(
    dataDirectory: string,
    private readonly bridgeUrl: () => string | undefined,
  ) {
    this.settings = new AgentRuntimeSettingsStore(dataDirectory);
    this.#root = path.join(dataDirectory, "agent-runtimes");
  }

  async load(): Promise<void> {
    await this.settings.load();
    await recoverAgentProcesses(path.join(this.#root, "processes"));
    await recoverAgentDirectories(path.join(this.#root, "sessions"));
    await recoverAgentDirectories(path.join(this.#root, "probes"));
    try {
      const stored = JSON.parse(
        await readFile(path.join(this.#root, "limits.json"), "utf8"),
      ) as Record<string, unknown>;
      const current = stored.version === LIMITS_VERSION;
      const reports = current && stored.limits && typeof stored.limits === "object" ? stored.limits as Record<string, unknown> : stored;
      for (const [id, limits] of Object.entries(reports)) {
        const known = isAgentRuntimeId(id) || ACCOUNT_RUNTIME_IDS.some((runtime) => id.startsWith(`${runtime}:`));
        // 在第二版之前，系统默认报告，以任何使用 OhMyGame 目录的版本为单位。
        if (known && Array.isArray(limits) && (current || !isAccountRuntimeId(id)))
          this.#limits.set(id, limits.filter(isUsageLimit));
      }
    } catch {
      // 尚未报告限制，或文件损坏：它们随下一份报告而到达。
    }
  }

  /** 保留最新的配额窗口，以覆盖重启，因为 Claude 代码只在对话中报告它们。 */
  #recordLimits(id: string, limits: AgentUsageLimit[]): void {
    this.#limits.set(id, limits);
    this.#recordLimitsCache();
    this.onLimitsReported?.();
  }

  #recordLimitsCache(): void {
    this.#limitWrites = this.#limitWrites
      .then(async () => {
        await mkdir(this.#root, { recursive: true, mode: 0o700 });
        await writeFile(
          path.join(this.#root, "limits.json"),
          `${JSON.stringify({ version: LIMITS_VERSION, limits: Object.fromEntries(this.#limits) })}\n`,
        );
      })
      .catch(() => {});
  }

  async statuses(recheck = false): Promise<AgentRuntimeStatus[]> {
    // 内建智能体现在开始，固定账户；插件智能体一旦知道。
    const builtIn = AGENT_RUNTIME_IDS.map((id) => this.status(id, recheck));
    await this.#pluginAgents;
    const plugins = agentRuntimeIds()
      .filter((id) => !isBuiltInAgentRuntimeId(id))
      .map((id) => this.status(id, recheck));
    return Promise.all([...builtIn, ...plugins]);
  }

  /** 智能体器在此结算后读取插件的智能体器，如启动后或插件更改后。 */
  pluginAgentsChanging(work: Promise<void>): void {
    this.#pluginAgents = work;
  }

  /** 智能体是否存在，一旦知道插件的智能体。 */
  async known(id: AgentRuntimeId): Promise<boolean> {
    await this.#pluginAgents;
    return this.has(id);
  }

  /** 忘记检查过的智能体，如其插件会改变其启动方式。 */
  forget(id: AgentRuntimeId): void {
    this.#invalidate(id);
    this.#dropWarmOf(id);
  }

  /** 智能体是建在，还是由安装和运行的插件添加。 */
  has(id: AgentRuntimeId): boolean {
    return !!findAgentRuntimeDefinition(id);
  }

  /** 媒体可以使用 Codex 的登录，而无需允许它作为对话智能体。 */
  async codexImageConnection(recheck = false) {
    const binary = await resolveBinary("codex-cli", this.settings.get("codex-cli").binaryPath, recheck);
    if (!binary) return undefined;
    const probe = await this.#probe("codex-cli", binary, recheck, "system");
    return {
      ...binary,
      env: await this.#environment("codex-cli", binary.path, "system"),
      auth: probe?.auth,
      error: probe?.requirementError?.message,
    };
  }

  async status(
    id: AgentRuntimeId,
    recheck = false,
    profileId?: string,
  ): Promise<AgentRuntimeStatus> {
    profileId = isAccountRuntimeId(id) ? this.#profileId(id, profileId) : undefined;
    const cacheKey = this.#key(id, profileId);
    if (recheck) this.#invalidate(id);
    const revision = this.#revisions.get(cacheKey);
    const definition = agentRuntimeDefinition(id);
    const settings = this.settings.get(id);
    const binary = await resolveBinary(id, settings.binaryPath, recheck);
    if (this.#revisions.get(cacheKey) !== revision) return this.status(id, false, profileId);
    const limits = this.#limits.get(cacheKey);
    const base = {
      id,
      name: definition.name,
      ...(definition.testedVersion
        ? { testedVersion: definition.testedVersion }
        : {}),
      ...(definition.acp ? { plugin: definition.acp.plugin, launch: commandLine([settings.binaryPath ?? definition.binaries[0]!, ...definition.acp.args]) } : {}),
      ...(definition.iconRevision ? { iconRevision: definition.iconRevision } : {}),
      enabled: settings.enabled,
      autoContinue: settings.autoContinue,
      ...(id === "claude-code-cli" ? { identifyAsOhMyGame: settings.identifyAsOhMyGame } : {}),
      permissionMode: settings.permissionMode,
      ...(isAccountRuntimeId(id) ? { defaultProfileId: settings.defaultProfileId ?? "system" } : {}),
      ...(settings.binaryPath
        ? { configuredBinaryPath: settings.binaryPath }
        : {}),
      ...(limits?.length ? { limits } : {}),
    };
    if (!binary) {
      return {
        ...base,
        installed: false,
        auth: { status: "unknown", billing: "unknown" },
        diagnostics: [
          {
            code: settings.binaryPath ? "invalid-executable" : "not-installed",
            message: settings.binaryPath
              ? `The configured executable is missing or not executable: ${settings.binaryPath}`
              : `${definition.name} was not found on PATH or in the usual install folders`,
            ...(!settings.binaryPath && definition.installUrl
              ? { command: definition.installUrl }
              : {}),
          },
        ],
      };
    }
    const probe = await this.#probe(id, binary, recheck, profileId);
    if (this.#revisions.get(cacheKey) !== revision) return this.status(id, false, profileId);
    // 允许或重新检查 CLI 检查模型发现所用的相同协议。超时仍然是 probe/catalog 失败，而不是不兼容。
    if (settings.enabled) await this.#loadModels(id, profileId).catch(() => {});
    if (this.#revisions.get(cacheKey) !== revision) return this.status(id, false, profileId);
    return {
      ...base,
      installed: true,
      binaryPath: binary.path,
      binarySource: binary.source,
      ...(probe?.version ? { version: probe.version } : {}),
      auth: probe
        ? {
            status: probe.auth.status,
            billing: probe.auth.billing,
            ...(probe.auth.account ? { account: probe.auth.account } : {}),
          }
        : { status: "unknown", billing: "unknown" },
      diagnostics: [
        ...(probe?.diagnostics ?? [
          {
            code: "probe-failed",
            message: `${definition.name} did not answer`,
          },
        ]),
        ...(this.#modelErrors.has(cacheKey)
          ? [this.#modelErrors.get(cacheKey)!.diagnostic]
          : []),
      ],
      ...(probe ? { checkedAt: new Date(probe.checkedAt).toISOString() } : {}),
    };
  }

  async update(
    id: AgentRuntimeId,
    request: UpdateAgentRuntimeRequest,
  ): Promise<AgentRuntimeStatus> {
    if (
      request.binaryPath !== undefined &&
      request.binaryPath !== "" &&
      !path.isAbsolute(request.binaryPath)
    )
      throw new Error("The executable path must be absolute");
    this.#dropWarmOf(id);
    // 支援的 npm shims 决心达到他们的发射目标。
    if (
      request.binaryPath &&
      /\.(?:cmd|bat|ps1)$/i.test(request.binaryPath) &&
      !isReadableShim(id, request.binaryPath)
    )
      throw new Error(
        "Choose the program itself (.exe); Windows command scripts cannot be started directly",
      );
    if (request.identifyAsOhMyGame !== undefined && id !== "claude-code-cli")
      throw new Error("This setting is only available for Claude Code");
    if (request.defaultProfileId !== undefined && (!isAccountRuntimeId(id) || !this.settings.profiles(id).some((profile) => profile.id === request.defaultProfileId)))
      throw new Error("Choose an existing account configuration");
    await this.settings.update(id, {
      ...(request.defaultProfileId !== undefined ? { defaultProfileId: request.defaultProfileId } : {}),
      ...(request.enabled !== undefined ? { enabled: request.enabled } : {}),
      ...(request.autoContinue !== undefined ? { autoContinue: request.autoContinue } : {}),
      ...(request.identifyAsOhMyGame !== undefined ? { identifyAsOhMyGame: request.identifyAsOhMyGame } : {}),
      ...(request.permissionMode !== undefined
        ? { permissionMode: request.permissionMode }
        : {}),
      ...(request.binaryPath !== undefined
        ? { binaryPath: request.binaryPath }
        : {}),
    });
    if (request.enabled !== undefined || request.permissionMode !== undefined || request.binaryPath !== undefined) this.#invalidate(id);
    return this.status(id, request.binaryPath !== undefined);
  }

  /** 列表启用智能体。Pickers 可以在后台加载 CLIs 时抓取快照。 */
  async models(profileIds: AccountProfileIds = {}, { background = false } = {}): Promise<{ models: AgentModel[]; loading: AgentRuntimeId[] }> {
    const loading: AgentRuntimeId[] = [];
    const load = async (id: AgentRuntimeId) => {
      if (!this.settings.get(id).enabled) return [];
      const profileId = isAccountRuntimeId(id) ? profileIds[id] : undefined;
      if (background) {
        const cached = this.#models.get(this.#key(id, profileId));
        const ttl = cached?.signature ? MODELS_TTL_MS : STATUS_TTL_MS;
        if (cached && Date.now() - cached.at < ttl) return cached.models;
        void this.#loadModels(id, profileId).catch(() => {});
        loading.push(id);
        return cached?.models ?? [];
      }
      const result = await withinModelsWait(this.#loadModels(id, profileId).catch(() => [] as AgentModel[]));
      if (result) return result;
      loading.push(id);
      return [];
    };
    // 内建智能体现在开始，固定账户；插件智能体一旦知道。
    const builtIn = AGENT_RUNTIME_IDS.map(load);
    await this.#pluginAgents;
    const lists = await Promise.all([
      ...builtIn,
      ...agentRuntimeIds().filter((id) => !isBuiltInAgentRuntimeId(id)).map(load),
    ]);
    return { models: lists.flat(), loading };
  }

  /** 用品显示保存的模型的元数据，而不等待 CLI。 */
  cachedModel(id: AgentRuntimeId, modelId: string, profileId?: string): AgentModel | undefined {
    const settings = this.settings.get(id);
    if (!settings.enabled) return undefined;
    const selected = isAccountRuntimeId(id)
      ? this.settings.resolveProfileId(id, profileId ?? settings.defaultProfileId ?? "system")
      : "system";
    if (this.#changing.has(`${id}:${selected}`)) return undefined;
    return this.#models.get(this.#key(id, selected))?.models.find((model) => model.id === modelId);
  }

  async model(
    id: AgentRuntimeId,
    modelId: string,
    profileId?: string,
  ): Promise<AgentModel | undefined> {
    if (!this.settings.get(id).enabled) return undefined;
    const models = await this.#loadModels(id, profileId).catch(() => []);
    return models.find((model) => model.id === modelId);
  }

  /**
   * 账户提供模式，或者在它的目录无法及时读取（签名出，慢或失败）时， undefined，所以呼叫者不会通过它判断一个模式。
   */
  async offeredModels(
    id: AgentRuntimeId,
    profileId?: string,
  ): Promise<AgentModel[] | undefined> {
    if (!this.settings.get(id).enabled) return undefined;
    const models = await withinModelsWait(this.#loadModels(id, profileId).catch(() => undefined));
    return models?.length ? models : undefined;
  }

  /** 启动 CLI 的签名。 CLI 将一个签名递出后，浏览器页面会返回；否则运行的命令。 */
  async login(id: AgentRuntimeId, profileId?: string): Promise<AgentRuntimeLoginResponse> {
    const definition = agentRuntimeDefinition(id);
    const binary = await resolveBinary(id, this.settings.get(id).binaryPath);
    if (!binary) throw new Error(`${definition.name} is not installed`);
    const loginProfileId = isAccountRuntimeId(id) ? this.#profileId(id, profileId) : undefined;
    const env = await this.#environment(id, binary.path, loginProfileId);
    await mkdir(this.#root, { recursive: true, mode: 0o700 });
    const cacheKey = this.#key(id, loginProfileId);
    await this.#logins.get(cacheKey)?.();
    if (this.#changing.has(`${id}:${loginProfileId}`)) throw new Error("Account configuration is being changed");
    const forget = () => {
      if (!this.#changing.has(`${id}:${loginProfileId}`)) this.#invalidate(id, loginProfileId);
      this.#logins.delete(cacheKey);
    };
    const loginCommand = signInCommand(id, binary.path, env);
    if (id === "codex-cli") {
      const server = new CodexAppServer(binary.path, this.#root, env, {
        notification: (method) => {
          if (method !== "account/login/completed") return;
          forget();
          void server.stop();
        },
      });
      const stopLogin = () => server.stop();
      this.#logins.set(cacheKey, stopLogin);
      setTimeout(() => {
        if (this.#logins.get(cacheKey) === stopLogin) { forget(); void server.stop(); }
      }, LOGIN_TIMEOUT_MS).unref();
      try {
        await server.initialize();
        const started = await server.request<{ authUrl?: unknown }>(
          "account/login/start",
          { type: "chatgpt" },
        );
        return typeof started.authUrl === "string"
          ? { url: started.authUrl }
          : { command: loginCommand };
      } catch (cause) {
        forget();
        await server.stop();
        throw cause;
      }
    }
    if (id === "claude-code-cli") {
      return new Promise((resolve) => {
        let found = false;
        const child = new AgentProcess({
          binaryPath: binary.path,
          args: ["auth", "login", "--claudeai"],
          cwd: this.#root,
          env,
          onLine: (line) => {
            const url = line.match(/https:\/\/\S+/)?.[0];
            if (!url || found) return;
            found = true;
            resolve({ url });
          },
          onExit: () => {
            forget();
            if (!found) resolve({ command: loginCommand });
          },
        });
        this.#logins.set(cacheKey, () => child.stop());
        setTimeout(() => {
          if (!found) {
            found = true;
            resolve({ command: loginCommand });
          }
        }, 15_000).unref();
        setTimeout(() => {
          void child.stop();
        }, LOGIN_TIMEOUT_MS).unref();
      });
    }
    return { command: loginCommand };
  }

  async createSession(
    request: NativeSessionRequest,
  ): Promise<NativeCodingSession> {
    request = { ...request, profileId: isAccountRuntimeId(request.runtime) ? this.#profileId(request.runtime, request.profileId) : undefined };
    if (!isBuiltInAgentRuntimeId(request.runtime)) await this.#pluginAgents;
    const settings = this.settings.get(request.runtime);
    const cacheKey = this.#key(request.runtime, request.profileId);
    const definition = agentRuntimeDefinition(request.runtime);
    if (!settings.enabled)
      throw new Error(
        `${definition.name} is turned off. Turn it on in Settings → Agents to continue.`,
      );
    const binary = await resolveBinary(request.runtime, settings.binaryPath);
    if (!binary)
      throw new Error(
        `${definition.name} is not installed. Install it, then check again in Settings → Agents.`,
      );
    const probe = await this.#probe(request.runtime, binary, false, request.profileId);
    if (probe?.requirementError) throw probe.requirementError;
    // 在设置期间不要提供目录，然后仅在第一个消息后拒绝相同的 CLI。这使用发现缓存，并且不发送模式转折。
    try {
      await this.#loadModels(request.runtime, request.profileId);
    } catch (cause) {
      throw runtimeStartupError(cause);
    }
    await mkdir(path.join(this.#root, "sessions"), {
      recursive: true,
      mode: 0o700,
    });
    const folder = await privateFolder(
      path.join(this.#root, "sessions"),
      request.runtime,
    );
    let pluginTool:
      { tool: ToolDefinition; close: () => Promise<void> } | undefined;
    try {
      if (
        request.pluginMcp &&
        Object.keys(request.pluginMcp.config.mcpServers).length
      ) {
        pluginTool = await request.pluginMcp.host.tool(
          request.pluginMcp.config,
          request.pluginMcp.agentDir,
          request.pluginMcp.guard,
          request.toolHooks,
        );
      }
    } catch {
      // 无法启动代理服务器的插件服务器没有它们，正如 MCP 服务器在 Pi 中失败时所做的那样。
      pluginTool = undefined;
    }
    const bridge = new ToolBridge([
      ...request.tools,
      ...(pluginTool ? [pluginTool.tool] : []),
    ], request.toolHooks);
    const env = await this.#environment(request.runtime, binary.path, request.profileId);
    if (request.runtime === "claude-code-cli" && settings.identifyAsOhMyGame)
      Object.assign(env, CLAUDE_CLIENT_ENV);
    // Codex 与同一可执行器的对讲，环境和技能共享一个应用服务器。
    const codexServer =
      request.runtime === "codex-cli"
        ? await codexServerIdentity(
            this.#root,
            binary.path,
            env,
            request.skillDirectories,
          )
        : undefined;
    const revoke = new Set<() => void>();
    const context = (
      resume: string | undefined,
      model: string,
      reasoningLevel: string | undefined,
    ): DriverContext => ({
      binaryPath: binary.path,
      workspacePath: request.workspacePath,
      env,
      ...(request.onNativeActivity ? { onNativeActivity: request.onNativeActivity } : {}),
      privateDirectory: folder.path,
      processDirectory: path.join(this.#root, "processes"),
      instructions: nativeAgentInstructions(request.instructions),
      bridge,
      saveGeneratedImage: request.saveGeneratedImage,
      permissionMode: settings.permissionMode,
      ...(codexServer ? { codexServer } : {}),
      skillDirectories: request.skillDirectories,
      httpBridge: async (handlers) => {
        const registered = this.#registerBridge(bridge, handlers);
        const stop = () => {
          registered.revoke();
          revoke.delete(stop);
        };
        revoke.add(stop);
        handlers.signal.addEventListener("abort", () => revoke.delete(stop), {
          once: true,
        });
        return { ...registered, revoke: stop };
      },
      model,
      ...(request.contextWindow
        ? { contextWindow: request.contextWindow }
        : {}),
      ...(reasoningLevel ? { reasoningLevel } : {}),
      ...(request.fastMode ? { fastMode: true } : {}),
      ...(resume ? { resume } : {}),
    });
    const createDriver = (
      resume: string | undefined,
      current: { model: string; reasoningLevel?: string },
    ): NativeDriver => {
      return driverFor(request.runtime, context(
        resume,
        current.model,
        current.reasoningLevel,
      ));
    };
    return new NativeCodingSession({
      runtime: request.runtime,
      ...(isAccountRuntimeId(request.runtime) ? { profileId: this.#profileId(request.runtime, request.profileId) } : {}),
      model: request.model,
      ...(request.reasoningLevel
        ? { nativeReasoningLevel: request.reasoningLevel }
        : {}),
      sessionManager: request.sessionManager,
      createDriver,
      ...(request.snapshotBeforeMessage
        ? { snapshotBeforeMessage: request.snapshotBeforeMessage }
        : {}),
      ...(request.turnNotice ? { turnNotice: request.turnNotice } : {}),
      requestUserInput: request.requestUserInput,
      requestApproval: request.requestApproval,
      toolNames: bridge.names,
      setActiveTools: (names) => bridge.setActive(names),
      onLimits: (limits) => this.#recordLimits(cacheKey, limits),
      accountLimits: () => this.#limits.get(cacheKey),
      ...(request.skills ? { skills: request.skills } : {}),
      ...(request.projectSkills?.length ? { projectSkills: request.projectSkills } : {}),
      dispose: async () => {
        for (const stop of revoke) stop();
        await pluginTool?.close().catch(() => {});
        await folder.remove();
      },
    });
  }

  /**
   * 运行一个密封的轮次：智能体只看到 `instructions` 、 `prompt` 和 `tools`，在一个空目录中工作，无法使用自己的工具、 MCP 服务器、 钩子、 技能或配置指令。拒绝批准和取消提问，因为没有人在看。失败会丢弃。
   */
  async run(request: AgentRunRequest): Promise<AgentRunResult> {
    const runtime = request.runtime;
    if (!isBuiltInAgentRuntimeId(runtime)) await this.#pluginAgents;
    const profileId = isAccountRuntimeId(runtime) ? this.#profileId(runtime, request.profileId) : undefined;
    const settings = this.settings.get(runtime);
    const definition = agentRuntimeDefinition(runtime);
    if (!settings.enabled)
      throw new Error(`${definition.name} is turned off. Turn it on in Settings → Agents to continue.`);
    if (!standaloneRuntime(runtime))
      throw new Error(`${definition.name} can only be used in conversations`);
    const binary = await resolveBinary(runtime, settings.binaryPath);
    if (!binary)
      throw new Error(`${definition.name} is not installed. Install it, then check again in Settings → Agents.`);
    const probe = await this.#probe(runtime, binary, false, profileId);
    if (probe?.requirementError) throw probe.requirementError;
    const controller = new AbortController();
    let sealed: SealedDriver | undefined;
    let driver: NativeDriver | undefined;
    let settled = false;
    let turn: Promise<unknown> | undefined;
    // 停止像谈话一样：问经纪人，然后停止其过程。
    const abort = () => {
      controller.abort();
      const running = driver;
      if (!running || !turn) return;
      void (async () => {
        await bounded(running.interrupt().catch(() => {}), RUN_STOP_MS);
        if (!settled && !(await bounded(turn, RUN_STOP_MS)))
          await Promise.resolve(running.dispose()).catch(() => {});
      })();
    };
    request.signal?.addEventListener("abort", abort, { once: true });
    let answered = false;
    try {
      request.signal?.throwIfAborted();
      const env = await this.#environment(runtime, binary.path, profileId);
      if (runtime === "claude-code-cli" && settings.identifyAsOhMyGame)
        Object.assign(env, CLAUDE_CLIENT_ENV);
      const setup: SealedSetup = {
        runtime,
        binaryPath: binary.path,
        env,
        instructions: request.instructions,
        model: request.model,
        ...(request.reasoningLevel ? { reasoningLevel: request.reasoningLevel } : {}),
        ...(request.resume ? { resume: request.resume } : {}),
        keepSession: Boolean(request.keepSession),
        tools: request.tools ?? [],
        ...(request.onToolCall ? { onToolCall: request.onToolCall } : {}),
      };
      // 一个简单的答案从一个智能体开始，在同一设置开始，当有一个，然后开始下一个。
      const warm = !setup.tools.length && !setup.resume && runtime !== "codex-cli"
        ? createHash("sha256").update(JSON.stringify([definition, profileId, binary.path, env, request.model, request.reasoningLevel, request.instructions, setup.keepSession])).digest("hex")
        : undefined;
      const taken = warm ? this.#takeWarm(warm) : undefined;
      if (warm) this.#startWarm(warm, setup);
      if (taken) {
        // 停止不等待它结束开始：停止智能体结束它的开始。
        sealed = await taken.made;
        if (sealed && (await unlessAborted(taken.ready, controller.signal)) === false) sealed = undefined;
      }
      request.signal?.throwIfAborted();
      sealed ??= await this.#sealedDriver(setup);
      request.signal?.throwIfAborted();
      driver = sealed.driver;
      const blocks = new Map<string, string>();
      let last: string | undefined;
      let usage: NativeUsage | undefined;
      let nativeSession: string | undefined;
      const cacheKey = this.#key(runtime, profileId);
      const update = (key: string, text: string) => {
        blocks.set(key, text);
        if (!text) return;
        last = key;
        request.onText?.(text);
      };
      const sink: NativeTurnSink = {
        limits: (limits) => this.#recordLimits(cacheKey, limits),
        text: (key, delta) => update(key, (blocks.get(key) ?? "") + delta),
        textDone: (key, text) => {
          if (text !== undefined && text !== blocks.get(key)) update(key, text);
        },
        thinking: () => {},
        thinkingDone: () => {},
        toolCall: () => {},
        toolStarted: () => {},
        toolUpdate: () => {},
        toolResult: () => {},
        proposedPlan: () => {},
        usage: () => {},
        spent: (spent) => {
          usage = {
            input: (usage?.input ?? 0) + spent.input,
            output: (usage?.output ?? 0) + spent.output,
            cacheRead: (usage?.cacheRead ?? 0) + spent.cacheRead,
            cacheWrite: (usage?.cacheWrite ?? 0) + spent.cacheWrite,
          };
        },
        compaction: () => {},
        nativeSession: (sessionId) => {
          nativeSession = sessionId;
        },
        requestUserInput: async () => ({ answers: [], cancelled: true }),
        requestApproval: async () => "deny",
      };
      const running = driver.runTurn(
        { text: request.prompt, images: request.images ?? [], readOnly: false },
        sink,
        controller.signal,
      );
      turn = running.catch(() => {});
      const outcome = await running;
      settled = true;
      if (outcome.status === "failed") throw new Error(outcome.error);
      answered = outcome.status === "completed";
      return {
        text: last === undefined ? "" : blocks.get(last)!,
        ...(usage ? { usage } : {}),
        stopReason: outcome.status === "aborted" ? "aborted" : "stop",
        ...(request.keepSession && nativeSession ? { nativeSession } : {}),
      };
    } finally {
      settled = true;
      request.signal?.removeEventListener("abort", abort);
      // 答案不等待智能体停止；一个保持的会话，一个停止或失败都会发生，所以下一转发现它已经解决了。
      const closing = sealed?.dispose().catch(() => {});
      if (!answered || request.keepSession) await closing;
    }
  }

  /** 一个密封轮次的智能体，在智能体的空目录中，只有 `tools`。 */
  async #sealedDriver(setup: SealedSetup): Promise<SealedDriver> {
    const { runtime } = setup;
    // 每个智能体一个空目录，所以一个保存的会话恢复它制作的地方。
    const workspace = path.join(this.#root, "sealed", runtime);
    await mkdir(workspace, { recursive: true, mode: 0o700 });
    await mkdir(path.join(this.#root, "sessions"), { recursive: true, mode: 0o700 });
    const folder = await privateFolder(path.join(this.#root, "sessions"), runtime);
    const revoke = new Set<() => void>();
    try {
      const bridge = new ToolBridge(setup.tools, undefined, "agent", { ...(setup.onToolCall ? { onCall: setup.onToolCall } : {}) });
      const codexServer = runtime === "codex-cli"
        ? { ...(await codexServerIdentity(this.#root, setup.binaryPath, setup.env, [])), idleMs: WARM_IDLE_MS }
        : undefined;
      const driver = driverFor(runtime, {
        binaryPath: setup.binaryPath,
        workspacePath: workspace,
        env: setup.env,
        privateDirectory: folder.path,
        processDirectory: path.join(this.#root, "processes"),
        instructions: setup.instructions,
        bridge,
        permissionMode: "default",
        skillDirectories: [],
        ...(codexServer ? { codexServer } : {}),
        httpBridge: async (handlers) => {
          const registered = this.#registerBridge(bridge, handlers);
          revoke.add(registered.revoke);
          return registered;
        },
        model: setup.model,
        ...(setup.reasoningLevel ? { reasoningLevel: setup.reasoningLevel } : {}),
        ...(setup.resume ? { resume: setup.resume } : {}),
        sealed: { ephemeral: !setup.keepSession },
      });
      let closed: Promise<void> | undefined;
      return {
        driver,
        dispose: () => (closed ??= (async () => {
          for (const stop of revoke) stop();
          await Promise.resolve(driver.dispose()).catch(() => {});
          await folder.remove();
        })()),
      };
    } catch (cause) {
      for (const stop of revoke) stop();
      await folder.remove();
      throw cause;
    }
  }

  /** 使智能体程序在设置中提前启动。 */
  #takeWarm(key: string): WarmAgent | undefined {
    const entry = this.#warm.get(key);
    if (!entry) return undefined;
    this.#warm.delete(key);
    clearTimeout(entry.timer);
    return entry;
  }

  /** 启动智能体程序，以这些设置为下一个封存的答案，在一个未使用的时间后停止。 */
  #startWarm(key: string, setup: SealedSetup): void {
    if (this.#closed || this.#warm.has(key)) return;
    for (const [oldest, entry] of this.#warm) {
      if (this.#warm.size < WARM_LIMIT) break;
      void this.#dropWarm(oldest, entry);
    }
    const made = this.#sealedDriver(setup).catch(() => undefined);
    const entry: WarmAgent = {
      runtime: setup.runtime,
      made,
      // 在一个被丢弃的目录永远无法启动之前。
      ready: made.then(async (agent) => {
        if (!agent) return false;
        try {
          if (entry.dropped) throw new Error("dropped");
          await agent.driver.warm?.();
          return true;
        } catch {
          await agent.dispose();
          return false;
        }
      }),
      dropped: false,
      timer: setTimeout(() => {
        if (this.#warm.get(key) === entry) void this.#dropWarm(key, entry);
      }, WARM_IDLE_MS),
    };
    entry.timer.unref?.();
    this.#warm.set(key, entry);
  }

  /** 停止了智能体开始前，甚至一个仍然开始。 */
  #dropWarm(key: string, entry: WarmAgent): Promise<void> {
    if (this.#warm.get(key) === entry) this.#warm.delete(key);
    clearTimeout(entry.timer);
    entry.dropped = true;
    return entry.made.then((agent) => agent?.dispose());
  }

  /** 一种以旧设置开始的智能体程序不再使用。 */
  #dropWarmOf(runtime: AgentRuntimeId): void {
    for (const [key, entry] of this.#warm) if (entry.runtime === runtime) void this.#dropWarm(key, entry);
  }

  /**
   * 以会话符号回答 HTTP 发出的 MCP 请求。将该符号按常时比较，只在对话轮次时有效；在一次对话之外，每一次通话都被拒绝。
   */
  async handleBridgeRequest(
    authorization: string | undefined,
    body: unknown,
  ): Promise<{ status: number; body?: unknown }> {
    const token = authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
    const entry = token ? this.#bridgeFor(token) : undefined;
    if (!entry)
      return {
        status: 401,
        body: { error: "Unknown or revoked bridge token" },
      };
    const messages = Array.isArray(body) ? body : [body];
    const answers: unknown[] = [];
    for (const message of messages) {
      const method =
        message && typeof message === "object"
          ? (message as { method?: unknown }).method
          : undefined;
      if (
        method === "tools/call" &&
        (!entry.handlers.active() || entry.handlers.signal.aborted)
      ) {
        const id = (message as { id?: unknown }).id;
        answers.push({
          jsonrpc: "2.0",
          id,
          error: {
            code: -32001,
            message: "No turn of this conversation is running",
          },
        });
        continue;
      }
      const answer = await entry.bridge.handle(
        message,
        (call, outcome) => {
          if (!entry.handlers.signal.aborted && entry.handlers.active())
            entry.handlers.observe(call, outcome);
        },
        entry.handlers.callSignal?.() ?? entry.handlers.signal,
        entry.handlers.listAll ? "all" : "active",
        (call) => {
          if (!entry.handlers.signal.aborted && entry.handlers.active())
            entry.handlers.onStart?.(call);
        },
      );
      if (answer) answers.push(answer);
    }
    if (!answers.length) return { status: 202 };
    return { status: 200, body: Array.isArray(body) ? answers : answers[0] };
  }

  /** 停止每 CLI 仍然运行：会话不等待就放走他们的，签注可能仍然开放。 */
  async close(): Promise<void> {
    this.#closed = true;
    await Promise.all([...this.#warm].map(([key, entry]) => this.#dropWarm(key, entry)));
    this.#bridges.clear();
    await stopAgentProcesses();
  }

  #registerBridge(
    bridge: ToolBridge,
    handlers: HttpBridgeHandlers,
  ): { url: string; token: string; revoke: () => void } {
    const base = this.bridgeUrl();
    if (!base) throw new Error("The daemon address is not known yet");
    const token = randomBytes(32).toString("base64url");
    this.#bridges.set(token, { bridge, handlers });
    const revoke = () => {
      this.#bridges.delete(token);
      handlers.signal.removeEventListener("abort", revoke);
    };
    if (handlers.signal.aborted) revoke();
    else handlers.signal.addEventListener("abort", revoke, { once: true });
    return {
      url: `${base}/agent-runtime-bridge/mcp`,
      token,
      revoke,
    };
  }

  #bridgeFor(
    token: string,
  ): { bridge: ToolBridge; handlers: HttpBridgeHandlers } | undefined {
    const presented = Buffer.from(token);
    for (const [candidate, entry] of this.#bridges) {
      const expected = Buffer.from(candidate);
      if (
        expected.length === presented.length &&
        timingSafeEqual(expected, presented)
      )
        return entry;
    }
    return undefined;
  }

  #profileId(runtime: AccountRuntimeId, profileId?: string): string {
    const selected = profileId ?? this.settings.get(runtime).defaultProfileId ?? "system";
    if (this.#changing.has(`${runtime}:${selected}`)) throw new Error("Account configuration is being changed");
    if (!this.settings.profiles(runtime).some((profile) => profile.id === selected)) throw new Error("Account configuration not found");
    return selected;
  }

  #key(id: AgentRuntimeId, profileId?: string): string {
    const selected = isAccountRuntimeId(id) ? this.#profileId(id, profileId) : "system";
    return selected === "system" ? id : `${id}:${selected}`;
  }

  /** 阅读上一配额报告而不启动 CLI 或刷新认证。 */
  cachedLimits(runtime: AgentRuntimeId, profileId?: string): AgentUsageLimit[] | undefined {
    return this.#limits.get(this.#key(runtime, profileId));
  }

  accountDirectory(runtime: AccountRuntimeId, profileId: string): string {
    return this.settings.profiles(runtime).find((profile) => profile.id === profileId)?.configDirectory ?? systemConfigDirectory(runtime);
  }

  async accountProfiles(runtime: AccountRuntimeId, recheck = false): Promise<AgentAccountProfileStatus[]> {
    if (recheck) this.#invalidate(runtime);
    return Promise.all(this.settings.profiles(runtime).map(async (profile) => {
      const status = await this.status(runtime, false, profile.id);
      return { ...profile, directory: this.accountDirectory(runtime, profile.id), auth: status.auth, ...(status.limits ? { limits: status.limits } : {}) };
    }));
  }

  async addAccountProfile(runtime: AccountRuntimeId, name: string, configDirectory?: string) {
    if (!name.trim() || name.trim().length > 80) throw new Error("Choose an account configuration name (1–80 characters)");
    let directory = configDirectory ?? path.join(this.#root, "account-profiles", runtime, randomBytes(12).toString("hex"));
    if (!path.isAbsolute(directory)) throw new Error("The configuration directory must be absolute");
    if (configDirectory) directory = await this.#connectableDirectory(runtime, directory);
    try {
      if (!configDirectory) {
        await mkdir(directory, { recursive: true, mode: 0o700 });
        // 一个管理好的 Codex 家获得自己的文件备份的签名；不编辑导入的配置。
        if (runtime === "codex-cli") await writeFile(path.join(directory, "config.toml"), 'cli_auth_credentials_store = "file"\n', { mode: 0o600, flag: "wx" });
      }
      return await this.settings.addProfile(runtime, name, directory, !configDirectory);
    } catch (cause) {
      if (!configDirectory) await rm(directory, { recursive: true, force: true });
      throw cause;
    }
  }

  /** 一个账户可能连接到的目录：它存在，既不属于应用，也不属于系统默认。 */
  async #connectableDirectory(runtime: AccountRuntimeId, configDirectory: string): Promise<string> {
    const info = await stat(configDirectory).catch(() => undefined);
    if (!info?.isDirectory()) throw new Error("Choose an existing configuration directory");
    const directory = await realpath(configDirectory);
    const managedRoot = await realpath(path.join(this.#root, "account-profiles")).catch(() => path.join(this.#root, "account-profiles"));
    if (directory === managedRoot || directory.startsWith(`${managedRoot}${path.sep}`))
      throw new Error("Managed account directories cannot be imported");
    // 命名系统默认目录明确给予 Claude 另一个键链条目和全局配置文件。
    const system = systemConfigDirectory(runtime);
    if (directory === await realpath(system).catch(() => path.resolve(system)))
      throw new Error("System default already uses this configuration directory");
    return directory;
  }

  /**
   * 重命名账户或将其指向另一个目录。它的 id 保留，所以它的对话会保留它；一个在新目录中未存在本地会话的人发现该会话过期，并用历史交接继续。
   */
  async updateAccountProfile(
    runtime: AccountRuntimeId,
    profileId: string,
    change: { name?: string; configDirectory?: string },
    releaseSessions: () => Promise<void>,
  ): Promise<AgentAccountProfile> {
    if (profileId === "system") throw new Error("System default cannot be changed");
    const profile = this.settings.profiles(runtime).find((profile) => profile.id === profileId);
    if (!profile) throw new Error("Account configuration not found");
    const name = change.name?.trim();
    if (change.name !== undefined && (!name || name.length > 80)) throw new Error("Choose an account configuration name (1–80 characters)");
    const named = name !== undefined ? { name } : {};
    if (change.configDirectory !== undefined) {
      if (profile.managed) throw new Error("A managed account's directory cannot be changed");
      const configDirectory = await this.#connectableDirectory(runtime, change.configDirectory);
      if (configDirectory !== profile.configDirectory)
        return this.#whileProfileStopped(runtime, profileId, releaseSessions, () =>
          this.settings.updateProfile(runtime, profileId, { ...named, configDirectory }));
    }
    return this.settings.updateProfile(runtime, profileId, named);
  }

  async removeAccountProfile(runtime: AccountRuntimeId, profileId: string, releaseSessions: () => Promise<void>): Promise<void> {
    if (profileId === "system") throw new Error("System default cannot be deleted");
    const profile = this.settings.profiles(runtime).find((profile) => profile.id === profileId);
    if (!profile) throw new Error("Account configuration not found");
    await this.#whileProfileStopped(runtime, profileId, releaseSessions, async () => {
      if (profile.managed) {
        const managedRoot = path.join(this.#root, "account-profiles", runtime);
        if (!profile.configDirectory || path.dirname(profile.configDirectory) !== managedRoot)
          throw new Error("Managed account directory is outside its reserved folder");
        await this.#signOut(runtime, profile.configDirectory);
        await rm(profile.configDirectory, { recursive: true, force: true });
      }
      await this.settings.removeProfile(runtime, profileId);
    });
  }

  /** 使用账户目录停止所有内容，并删除从中读取的内容，然后运行 `work`。 */
  async #whileProfileStopped<T>(
    runtime: AccountRuntimeId,
    profileId: string,
    releaseSessions: () => Promise<void>,
    work: () => Promise<T>,
  ): Promise<T> {
    const cacheKey = this.#key(runtime, profileId);
    const changingKey = `${runtime}:${profileId}`;
    const pending = [this.#probing.get(cacheKey), this.#modelLoads.get(cacheKey)];
    const stopLogin = this.#logins.get(cacheKey);
    this.#changing.add(changingKey);
    try {
      await releaseSessions();
      await stopLogin?.();
      this.#logins.delete(cacheKey);
      await Promise.allSettled(pending);
      // 在注册更改前无效；后期的探测器无法重排其缓存。
      this.#invalidate(runtime, profileId);
      const result = await work();
      this.#limits.delete(cacheKey);
      this.#recordLimitsCache();
      return result;
    } finally {
      this.#changing.delete(changingKey);
    }
  }

  #invalidate(id: AgentRuntimeId, profileId?: string): void {
    const key = (profile: string) => profile === "system" ? id : `${id}:${profile}`;
    const keys = profileId !== undefined ? [key(profileId)]
      : isAccountRuntimeId(id) ? this.settings.profiles(id).map((profile) => key(profile.id)) : [id];
    for (const key of keys) {
      this.#revisions.set(key, (this.#revisions.get(key) ?? 0) + 1);
      this.#probes.delete(key);
      this.#models.delete(key);
      this.#modelErrors.delete(key);
      this.#probing.delete(key);
      this.#modelLoads.delete(key);
    }
  }

  /** CLI 的可执行性和环境，它的命令运行在其中，或者在未安装时运行在 undefined。 */
  async cli(
    id: AgentRuntimeId,
  ): Promise<{ path: string; env: Record<string, string> } | undefined> {
    const binary = await resolveBinary(id, this.settings.get(id).binaryPath);
    return binary
      ? { path: binary.path, env: await this.#environment(id, binary.path, "system") }
      : undefined;
  }

  async #environment(
    id: AgentRuntimeId,
    binaryPath: string,
    profileId?: string,
  ): Promise<Record<string, string>> {
    const configDirectory = isAccountRuntimeId(id)
      ? this.settings.profiles(id).find((profile) => profile.id === this.#profileId(id, profileId))!.configDirectory
      : undefined;
    return this.#profileEnvironment(id, binaryPath, configDirectory);
  }

  async #profileEnvironment(
    id: AgentRuntimeId,
    binaryPath: string,
    configDirectory?: string,
  ): Promise<Record<string, string>> {
    const env = agentEnvironment(
      id,
      binaryPath,
      {},
      process.env,
      await loginShellPath(),
    );
    if (configDirectory) {
      if (id === "claude-code-cli") {
        delete env.CLAUDE_CODE_OAUTH_TOKEN;
        env.CLAUDE_CONFIG_DIR = configDirectory;
      } else if (id === "codex-cli") env.CODEX_HOME = configDirectory;
    }
    return env;
  }

  /**
   * 在目录开始前用 CLI 签名管理配置。 Claude 在按键键键入目录的键链条目中保留一个 macOS 签名，将删除目录会留下。丢失的 CLI 或失败的签名退出不会保存目录。
   */
  async #signOut(id: AccountRuntimeId, configDirectory: string): Promise<void> {
    const binary = await resolveBinary(id, this.settings.get(id).binaryPath).catch(() => undefined);
    if (!binary) return;
    const env = await this.#profileEnvironment(id, binary.path, configDirectory);
    await runCli(binary.path, id === "claude-code-cli" ? ["auth", "logout"] : ["logout"], env, this.#root).catch(() => undefined);
  }

  async #probe(
    id: AgentRuntimeId,
    binary: { path: string; signature: string },
    recheck: boolean,
    profileId?: string,
  ): Promise<ProbeCache | undefined> {
    profileId = isAccountRuntimeId(id) ? this.#profileId(id, profileId) : undefined;
    const cacheKey = this.#key(id, profileId);
    const cached = this.#probes.get(cacheKey);
    if (
      !recheck &&
      cached?.signature === binary.signature &&
      Date.now() - cached.checkedAt < STATUS_TTL_MS
    )
      return cached;
    const running = this.#probing.get(cacheKey);
    if (running) return running;
    const revision = this.#revisions.get(cacheKey);
    const work = (async () => {
      const definition = agentRuntimeDefinition(id);
      const env = await this.#environment(id, binary.path, profileId);
      const diagnostics: AgentRuntimeDiagnostic[] = [];
      let version: string | undefined;
      let auth: AuthProbe = { status: "unknown", billing: "unknown" };
      try {
        [version, auth] = await Promise.all([
          probeVersion(binary.path, id, env),
          probeAuth(binary.path, id, env),
        ]);
      } catch (cause) {
        diagnostics.push({
          code: "probe-failed",
          message: cause instanceof Error ? cause.message : String(cause),
        });
      }
      let requirementError: Error | undefined;
      try {
        checkRuntimeVersionRequirement(id, version);
      } catch (cause) {
        requirementError =
          cause instanceof Error ? cause : new Error(String(cause));
        diagnostics.push({
          code:
            cause instanceof AgentRuntimeCompatibilityError
              ? "runtime-incompatible"
              : "probe-failed",
          message: requirementError.message,
          ...(cause instanceof AgentRuntimeCompatibilityError &&
          cause.capability
            ? { capability: cause.capability }
            : {}),
        });
      }
      if (!version && !diagnostics.some((item) => item.code === "probe-failed"))
        diagnostics.push({
          code: "probe-failed",
          message: `${definition.name} did not return a readable version`,
        });
      if (auth.status === "signed-out")
        diagnostics.push({
          code: "signed-out",
          message: `${definition.name} is not signed in`,
          command: signInCommand(id, binary.path, env),
        });
      const result: ProbeCache = {
        signature: binary.signature,
        ...(version ? { version } : {}),
        auth,
        diagnostics,
        checkedAt: Date.now(),
        ...(requirementError ? { requirementError } : {}),
      };
      if (this.#revisions.get(cacheKey) === revision) this.#probes.set(cacheKey, result);
      return result;
    })().finally(() => {
      if (this.#probing.get(cacheKey) === work) this.#probing.delete(cacheKey);
    });
    this.#probing.set(cacheKey, work);
    return work;
  }

  #loadModels(id: AgentRuntimeId, profileId?: string): Promise<AgentModel[]> {
    profileId = isAccountRuntimeId(id) ? this.#profileId(id, profileId) : undefined;
    const cacheKey = this.#key(id, profileId);
    const running = this.#modelLoads.get(cacheKey);
    if (running) return running;
    const revision = this.#revisions.get(cacheKey);
    const work = (async () => {
      const settings = this.settings.get(id);
      const binary = await resolveBinary(id, settings.binaryPath);
      if (!binary) {
        if (this.#revisions.get(cacheKey) === revision) this.#models.set(cacheKey, { models: [], at: Date.now() });
        return [];
      }
      const cached = this.#models.get(cacheKey);
      if (
        cached?.signature === binary.signature &&
        Date.now() - cached.at < MODELS_TTL_MS
      )
        return cached.models;
      const probe = await this.#probe(id, binary, false, profileId);
      if (probe?.requirementError) throw probe.requirementError;
      const failed = this.#modelErrors.get(cacheKey);
      if (
        failed?.signature === binary.signature &&
        failed.cause &&
        Date.now() - failed.at < STATUS_TTL_MS
      )
        throw failed.cause;
      const env = await this.#environment(id, binary.path, profileId);
      const folder = await privateFolder(path.join(this.#root, "probes"), id);
      try {
        const probed = await probeModels(binary.path, id, env, folder.path);
        const { account, limits, signedOut } = probed;
        const models = standaloneRuntime(id)
          ? probed.models.map((model) => ({ ...model, standalone: true }))
          : probed.models;
        if (this.#revisions.get(cacheKey) !== revision) return [];
        this.#models.set(cacheKey, {
          signature: binary.signature,
          models,
          at: Date.now(),
        });
        this.#modelErrors.delete(cacheKey);
        const name = agentRuntimeDefinition(id).name;
        if (signedOut) {
          const probe = this.#probes.get(cacheKey);
          if (probe) probe.auth = { status: "signed-out", billing: probe.auth.billing };
          this.#modelErrors.set(cacheKey, {
            signature: binary.signature,
            at: Date.now(),
            diagnostic: {
              code: "signed-out",
              message: `${name} is not signed in`,
              command: signInCommand(id, binary.path, env),
            },
          });
        } else if (!models.length)
          this.#modelErrors.set(cacheKey, {
            signature: binary.signature,
            at: Date.now(),
            diagnostic: {
              code: "models-unavailable",
              message: `${name} returned an empty model catalog. Check sign-in and CLI protocol support.`,
            },
          });
        if (limits) this.#recordLimits(cacheKey, limits);
        const probe = this.#probes.get(cacheKey);
        if (account && probe && !probe.auth.account)
          probe.auth = { ...probe.auth, account };
        return models;
      } catch (cause) {
        if (this.#revisions.get(cacheKey) === revision)
          this.#modelErrors.set(cacheKey, {
            signature: binary.signature,
            at: Date.now(),
            cause: cause instanceof Error ? cause : new Error(String(cause)),
            diagnostic: {
              code:
                cause instanceof AgentRuntimeCompatibilityError
                  ? "runtime-incompatible"
                  : "models-unavailable",
              message: cause instanceof Error ? cause.message : String(cause),
              ...(cause instanceof AgentRuntimeCompatibilityError &&
              cause.capability
                ? { capability: cause.capability }
                : {}),
            },
          });
        throw cause;
      } finally {
        // 清理必须保存探测器的结果或原错误。
        await folder.remove().catch((cause: unknown) => {
          console.warn("Could not remove the model probe folder", id, cause);
        });
      }
    })().catch((cause: unknown) => {
      // CLI 失败或缺失也会解决快照。在发现状态新鲜时，下一次采摘者投票不会重新开始相同的发现。
      if (this.#revisions.get(cacheKey) === revision) {
        const at = this.#modelErrors.get(cacheKey)?.at ?? Date.now();
        this.#models.set(cacheKey, { models: [], at });
      }
      throw cause;
    }).finally(() => {
      if (this.#modelLoads.get(cacheKey) === work) this.#modelLoads.delete(cacheKey);
    });
    this.#modelLoads.set(cacheKey, work);
    return work;
  }
}

/**
 * 个人可以运行账户的签名命令。配置文件名是其目录。系统默认清除变量，即使 OhMyGame 启动时，个人终端也可能设置该变量。
 */
/** 用于人物读取的命令行：引用了非平坦的部分，所以空格和换行符显示。 */
function commandLine(parts: readonly string[]): string {
  return parts.map((part) => /^[\w@%+=:,./-]+$/.test(part) ? part : JSON.stringify(part)).join(" ");
}

function signInCommand(id: AgentRuntimeId, binaryPath: string, env: Record<string, string>): string {
  const variable = id === "claude-code-cli" ? "CLAUDE_CONFIG_DIR" : id === "codex-cli" ? "CODEX_HOME" : undefined;
  if (!variable) {
    const definition = agentRuntimeDefinition(id);
    // 一个智能体，当它运行时，没有命名的登录命令标志。
    return (
      definition.loginCommand ??
      (process.platform === "win32"
        ? `& '${binaryPath.replaceAll("'", "''")}'`
        : `'${binaryPath.replaceAll("'", "'\\''")}'`)
    );
  }
  const directory = env[variable];
  const args = id === "codex-cli" ? "login" : "auth login";
  if (process.platform === "win32") {
    const run = `& '${binaryPath.replaceAll("'", "''")}' ${args}`;
    // 指定 $ null 将删除变量，缺时不会出错。
    return `$env:${variable} = ${directory ? `'${directory.replaceAll("'", "''")}'` : "$null"}; ${run}`;
  }
  const run = `'${binaryPath.replaceAll("'", "'\\''")}' ${args}`;
  return directory ? `${variable}='${directory.replaceAll("'", "'\\''")}' ${run}` : `env -u ${variable} ${run}`;
}

function isUsageLimit(value: unknown): value is AgentUsageLimit {
  const limit = value as AgentUsageLimit | null;
  return (
    !!limit &&
    typeof limit.id === "string" &&
    typeof limit.usedPercent === "number" &&
    (limit.windowMinutes === undefined ||
      typeof limit.windowMinutes === "number") &&
    (limit.resetsAt === undefined || typeof limit.resetsAt === "number")
  );
}
