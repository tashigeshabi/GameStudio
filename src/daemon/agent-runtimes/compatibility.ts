import type { AgentRuntimeId } from "../../shared/agent/agent-runtimes.js";
import { versionAtLeast } from "./definitions.js";

/** 前缀在原生的转折记录和会话重放中存活下来，而重放则存储错误文本。 */
export class AgentRuntimeCompatibilityError extends Error {
  readonly code = "AGENT_RUNTIME_INCOMPATIBLE";

  constructor(
    detail: string,
    readonly capability?: string,
  ) {
    super(
      detail.startsWith("Local CLI compatibility: ")
        ? detail
        : `Local CLI compatibility: ${detail}`,
    );
    this.name = "AgentRuntimeCompatibilityError";
  }
}

export class AgentRuntimeProbeError extends Error {
  readonly code = "AGENT_RUNTIME_PROBE_FAILED";

  constructor(detail: string) {
    super(`Local CLI check failed: ${detail}`);
    this.name = "AgentRuntimeProbeError";
  }
}

/** 模式转机前发生了启动失败；保持其本地源头的重播。 */
export function runtimeStartupError(cause: unknown): Error {
  if (
    cause instanceof AgentRuntimeCompatibilityError ||
    cause instanceof AgentRuntimeProbeError
  )
    return cause;
  return new AgentRuntimeProbeError(
    cause instanceof Error ? cause.message : String(cause),
  );
}

/**
 * 仅在不能从 CLI 读回需要的行为时使用版本规则。保留其源码在规则之外。
 */
export function checkRuntimeVersionRequirement(
  id: AgentRuntimeId,
  version: string | undefined,
): void {
  if (id !== "opencode-cli") return;
  // V2故意取代服务器合同；V1不再被支持。
  // https://opencode.ai/v2/docs/migrate-v1/
  if (!version)
    throw new AgentRuntimeProbeError(
      "OpenCode did not report its v2 API version. Check the CLI and retry.",
    );
  if (!versionAtLeast(version, "2.1.0") || versionAtLeast(version, "3.0.0-0"))
    throw new AgentRuntimeCompatibilityError(
      `OpenCode ${version} is unsupported. Install OpenCode 2.1.0 or a newer 2.x version and check again.`,
      "OpenCode HTTP API v2 (>=2.1.0 <3)",
    );
}

/** 除非 CLI 拒绝命令，否则失败的发射不能成为不兼容的证据。 */
export function cliProbeError(name: string, detail: string): Error {
  return /unknown (?:argument|option|command)|unrecognized (?:argument|option|command)|unexpected argument|method not found|unsupported (?:method|control request)/i.test(
    detail,
  )
    ? new AgentRuntimeCompatibilityError(`${name}: ${detail}`)
    : new Error(detail);
}
