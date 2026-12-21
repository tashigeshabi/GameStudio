import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  ACCOUNT_RUNTIME_IDS,
  isAccountRuntimeId,
  type AccountRuntimeId,
  isAgentPermissionMode,
  isAgentRuntimeId,
  fullAccessPermissionMode,
  isBuiltInAgentRuntimeId,
  type AgentPermissionMode,
  type AgentRuntimeId,
  type AgentAccountProfile,
  type BuiltInAgentRuntimeId,
} from "../../shared/agent/agent-runtimes.js";

/** 对话默认值在此存在； Pi 的默认值也服务于一次性生成。 */
export interface AgentRuntimeDefault {
  model: { provider: AgentRuntimeId; id: string };
  nativeReasoningLevel?: string;
}

export interface AgentRuntimeSettings {
  enabled: boolean;
  autoContinue: boolean;
  /** Claude 代码；参见服务中的 `CLAUDE_CLIENT_ENV`。 */
  identifyAsOhMyGame: boolean;
  permissionMode: AgentPermissionMode;
  binaryPath?: string;
  defaultProfileId?: string;
}

/** 每次运行时间都会关闭直到启用，一旦关闭就一无所有，就像 OhMyGame 自己的智能体一样。 */
function defaults(id: AgentRuntimeId): AgentRuntimeSettings {
  return { enabled: false, autoContinue: true, identifyAsOhMyGame: true, permissionMode: fullAccessPermissionMode(id) };
}

/**
 * CLI 的 OhMyGame 前“ 标准” 模式，每个智能体按其通常模式运行。“ 完整” 是每个智能体模式，不需要任何要求。
 */
const STANDARD_PERMISSION_MODES = {
  "claude-code-cli": "acceptEdits",
  "codex-cli": ":workspace",
  "opencode-cli": "default",
} as const satisfies Record<BuiltInAgentRuntimeId, AgentPermissionMode>;

/**
 * 版本 1 保存了以前的默认，“ 标准 ”，当任何设置被保存时，它无法从默认中分辨选择。当智能体自己的权限模式取代 OhMyGame 时，询问无谓成为默认时，这些文件会移动到它；后期选择会保留。
 */
// compat：自β.5.0起，从β.7和2026-11-28。版本1使用 OhMyGame 自己的两种许可模式。
const SETTINGS_VERSION = 2;

/** CLI 中保存的模式本身的单词； OhMyGame 的前两个模式成为 CLI 模式。 */
function storedPermissionMode(
  id: AgentRuntimeId,
  value: unknown,
  legacy: boolean,
): AgentPermissionMode {
  if (isAgentPermissionMode(id, value)) return value;
  if (value === "standard" && !legacy && isBuiltInAgentRuntimeId(id))
    return STANDARD_PERMISSION_MODES[id];
  return fullAccessPermissionMode(id);
}

/**
 * 人物对每个编码智能体的选择，在 `agent-runtimes.json` 中。缺少或损坏的文件意味着默认：每次运行时间关闭直到启用。每次运行时间会加载自己的 CLI 配置。
 */
export class AgentRuntimeSettingsStore {
  readonly #filePath: string;
  #settings = new Map<AgentRuntimeId, AgentRuntimeSettings>();
  #writes: Promise<unknown> = Promise.resolve();
  #default?: AgentRuntimeDefault;
  #profiles = new Map<AccountRuntimeId, AgentAccountProfile[]>();

  constructor(dataDirectory: string) {
    this.#filePath = path.join(dataDirectory, "agent-runtimes.json");
  }

  async load(): Promise<void> {
    let value: unknown;
    try {
      value = JSON.parse(await readFile(this.#filePath, "utf8"));
    } catch (cause) {
      if (
        (cause as NodeJS.ErrnoException).code === "ENOENT" ||
        cause instanceof SyntaxError
      )
        return;
      throw cause;
    }
    const runtimes =
      value && typeof value === "object"
        ? (value as { runtimes?: unknown }).runtimes
        : undefined;
    const stored =
      value && typeof value === "object"
        ? (value as Record<string, unknown>)
        : {};
    this.#default = parseDefault(stored.defaultModel);
    const legacy =
      typeof stored.version !== "number" || stored.version < SETTINGS_VERSION;
    const profiles = stored.accountProfiles && typeof stored.accountProfiles === "object" ? stored.accountProfiles as Record<string, unknown> : {};
    for (const runtime of ACCOUNT_RUNTIME_IDS) {
      const saved = profiles[runtime];
      const ids = new Set<string>();
      this.#profiles.set(runtime, Array.isArray(saved) ? saved.flatMap((profile) => {
        if (!profile || typeof profile !== "object" || typeof profile.id !== "string" ||
          !/^[a-zA-Z0-9_-]{1,80}$/.test(profile.id) || profile.id === "system" || ids.has(profile.id) ||
          typeof profile.name !== "string" || !profile.name.trim() ||
          typeof profile.configDirectory !== "string" || !path.isAbsolute(profile.configDirectory)) return [];
        ids.add(profile.id);
        const directory = path.resolve(profile.configDirectory);
        const managedRoot = path.join(path.dirname(this.#filePath), "agent-runtimes", "account-profiles", runtime);
        // 只有直接在其保留根内创建的应用目录，才随其配置图被删除。
        const managed = profile.managed === true && path.dirname(directory) === managedRoot;
        return [{ id: profile.id, name: profile.name, configDirectory: directory, managed }];
      }) : []);
    }
    if (!runtimes || typeof runtimes !== "object") return;
    for (const [id, entry] of Object.entries(runtimes)) {
      if (!isAgentRuntimeId(id) || !entry || typeof entry !== "object")
        continue;
      const stored = entry as Record<string, unknown>;
      this.#settings.set(id, {
        enabled:
          typeof stored.enabled === "boolean"
            ? stored.enabled
            : defaults(id).enabled,
        autoContinue: stored.autoContinue !== false,
        identifyAsOhMyGame: stored.identifyAsOhMyGame !== false,
        ...(isAccountRuntimeId(id) && typeof stored.defaultProfileId === "string" && this.profiles(id).some((profile) => profile.id === stored.defaultProfileId) ? { defaultProfileId: stored.defaultProfileId } : {}),
        permissionMode: storedPermissionMode(
          id,
          stored.permissionMode,
          legacy,
        ),
        ...(typeof stored.binaryPath === "string" &&
        path.isAbsolute(stored.binaryPath)
          ? { binaryPath: stored.binaryPath }
          : {}),
      });
    }
  }

  get(id: AgentRuntimeId): AgentRuntimeSettings {
    return { ...defaults(id), ...this.#settings.get(id) };
  }

  profiles(runtime: AccountRuntimeId): AgentAccountProfile[] {
    return [{ id: "system", name: "System default" }, ...(this.#profiles.get(runtime) ?? [])].map((profile) => ({ ...profile }));
  }

  async addProfile(runtime: AccountRuntimeId, name: string, configDirectory: string, managed = false): Promise<AgentAccountProfile> {
    if (!name.trim() || name.trim().length > 80) throw new Error("Choose an account configuration name (1–80 characters)");
    if (!path.isAbsolute(configDirectory)) throw new Error("The configuration directory must be absolute");
    const directory = path.resolve(configDirectory);
    if ((this.#profiles.get(runtime) ?? []).some((profile) => profile.configDirectory === directory)) throw new Error("This configuration directory is already connected");
    const profile = { id: randomUUID(), name: name.trim(), configDirectory: directory, managed };
    this.#profiles.set(runtime, [...(this.#profiles.get(runtime) ?? []), profile]);
    await this.#persist();
    return profile;
  }

  async updateProfile(runtime: AccountRuntimeId, profileId: string, change: { name?: string; configDirectory?: string }): Promise<AgentAccountProfile> {
    const profiles = this.#profiles.get(runtime) ?? [];
    const current = profiles.find((profile) => profile.id === profileId);
    if (!current) throw new Error("Account configuration not found");
    if (profiles.some((profile) => profile.id !== profileId && profile.configDirectory === change.configDirectory)) throw new Error("This configuration directory is already connected");
    const updated = { ...current, ...change };
    this.#profiles.set(runtime, profiles.map((profile) => profile.id === profileId ? updated : profile));
    await this.#persist();
    return { ...updated };
  }

  /** 与邻邻交换账户；系统默认保留先，本列表之外。 */
  async moveProfile(runtime: AccountRuntimeId, profileId: string, direction: -1 | 1): Promise<void> {
    const profiles = [...(this.#profiles.get(runtime) ?? [])];
    const index = profiles.findIndex((profile) => profile.id === profileId);
    if (index < 0) throw new Error("Account configuration not found");
    const target = index + direction;
    if (target < 0 || target >= profiles.length) return;
    [profiles[index], profiles[target]] = [profiles[target]!, profiles[index]!];
    this.#profiles.set(runtime, profiles);
    await this.#persist();
  }

  resolveProfileId(runtime: AccountRuntimeId, profileId: string): string {
    return this.profiles(runtime).some((profile) => profile.id === profileId) ? profileId : "system";
  }

  async removeProfile(runtime: AccountRuntimeId, profileId: string): Promise<void> {
    if (profileId === "system") throw new Error("System default cannot be deleted");
    const profiles = this.#profiles.get(runtime) ?? [];
    if (!profiles.some((profile) => profile.id === profileId)) throw new Error("Account configuration not found");
    this.#profiles.set(runtime, profiles.filter((profile) => profile.id !== profileId));
    if (this.get(runtime).defaultProfileId === profileId)
      this.#settings.set(runtime, { ...this.get(runtime), defaultProfileId: "system" });
    await this.#persist();
  }

  defaultModel(): AgentRuntimeDefault | undefined {
    return this.#default
      ? { ...this.#default, model: { ...this.#default.model } }
      : undefined;
  }

  setDefaultModel(defaults: AgentRuntimeDefault | undefined): Promise<void> {
    this.#default = defaults;
    return this.#persist();
  }

  update(
    id: AgentRuntimeId,
    change: Partial<AgentRuntimeSettings>,
  ): Promise<AgentRuntimeSettings> {
    if (
      change.permissionMode !== undefined &&
      !isAgentPermissionMode(id, change.permissionMode)
    )
      return Promise.reject(
        new Error(`${change.permissionMode} is not a permission mode of this coding agent`),
      );
    const next: AgentRuntimeSettings = { ...this.get(id), ...change };
    if (!next.binaryPath) delete next.binaryPath;
    this.#settings.set(id, next);
    return this.#persist().then(() => this.get(id));
  }

  #persist(): Promise<void> {
    const snapshot = Object.fromEntries(
      // 插件智能体在插件不可用时保留其设置。
      this.#settings,
    );
    const defaults = this.#default;
    const accountProfiles = Object.fromEntries(this.#profiles);
    const write = this.#writes.then(async () => {
      await mkdir(path.dirname(this.#filePath), { recursive: true });
      const temporary = `${this.#filePath}.${randomUUID()}.tmp`;
      try {
        await writeFile(
          temporary,
          `${JSON.stringify({ version: SETTINGS_VERSION, runtimes: snapshot, accountProfiles, ...(defaults ? { defaultModel: defaults } : {}) }, null, 2)}\n`,
        );
        await rename(temporary, this.#filePath);
      } catch (cause) {
        await rm(temporary, { force: true });
        throw cause;
      }
    });
    this.#writes = write.catch(() => {});
    return write;
  }
}

function parseDefault(value: unknown): AgentRuntimeDefault | undefined {
  if (!value || typeof value !== "object") return undefined;
  const stored = value as {
    model?: { provider?: unknown; id?: unknown };
    nativeReasoningLevel?: unknown;
  };
  if (
    !isAgentRuntimeId(stored.model?.provider) ||
    typeof stored.model?.id !== "string" ||
    !stored.model.id
  )
    return undefined;
  const level = stored.nativeReasoningLevel;
  return {
    model: { provider: stored.model.provider, id: stored.model.id },
    ...(typeof level === "string" && level
      ? { nativeReasoningLevel: level }
      : {}),
  };
}
