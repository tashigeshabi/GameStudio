import { notifyToolResult, toolHookResult, type HostedToolHooks } from "@/daemon/modules/agent/tool-hooks.js";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Check, Errors } from "typebox/value";
import type { NativeToolResult } from "./native-session.js";

/** MCP 服务器将智能体称为知道 OhMyGame 下方的工具。 */
export const BRIDGE_SERVER_NAME = "ohmygame";

/** Pi 自己的文件和 shell 工具：每个编码智能体都带自己的，所以这些都从未提供。 */
const AGENT_OWN_TOOLS = new Set([
  "read",
  "write",
  "edit",
  "bash",
  "grep",
  "find",
  "ls",
  "recall_image",
]);

export interface BridgeTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** 对于结果带有 `structuredContent` 的工具，如插件工具。 */
  outputSchema?: Record<string, unknown>;
  _meta?: Record<string, unknown>;
}

const MCP_PROTOCOL_VERSION = "2025-06-18";

/**
 * OhMyGame 的编码智能体工具：画布，媒体生成，游戏检查，播放测试，提问和插件 MCP 服务器（通过相同的 `mcp` 工具 Pi 使用，所以插件证书留在守护进程）。处理者是 Pi 运行的操作者；这只回答 MCP 并运行它们。
 */
export class ToolBridge {
  #tools: Map<string, ToolDefinition>;
  #active?: Set<string>;

  readonly #onCall?: (name: string) => void;

  /**
   * `sealed`：工具都是密封的轮次，它的呼叫者自己，所以没有留下任何一个用于它的名字； `onCall` 听到每个呼叫，拒绝的呼声也一样。
   */
  constructor(tools: readonly ToolDefinition[], private readonly hooks?: HostedToolHooks, private readonly source: "agent" | "external" = "agent", sealed?: { onCall?: (name: string) => void }) {
    this.#tools = new Map(
      tools
        .filter((tool) => sealed || !AGENT_OWN_TOOLS.has(tool.name))
        .map((tool) => [tool.name, tool]),
    );
    this.#onCall = sealed?.onCall;
  }

  get names(): string[] {
    return [...this.#tools.keys()];
  }

  /** 将工具限制在这些 OhMyGame 模式允许的情况下，例如规划的只读集。 */
  setActive(names: readonly string[]): void {
    this.#active = new Set(names);
  }

  /**
   * 当前模式允许的工具。 `all` 列出每个本地会话注册一次的智能体工具； `call` 仍然拒绝当前模式不允许的工具。
   */
  list(scope: "active" | "all" = "active"): BridgeTool[] {
    return [...this.#tools.values()]
      .filter(
        (tool) =>
          scope === "all" || !this.#active || this.#active.has(tool.name),
      )
      .map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: jsonSchema(tool.parameters),
        ...(tool.outputSchema
          ? { outputSchema: jsonSchema(tool.outputSchema) }
          : {}),
        // Claude 代码否则会推迟 MCP 工具在工具搜索后，其中模型可能永远找不到 update_plan 或媒体工具。
        _meta: { "anthropic/alwaysLoad": true },
      }));
  }

  async call(
    name: string,
    args: unknown,
    callId: string,
    signal?: AbortSignal,
  ): Promise<{ result: NativeToolResult; isError: boolean }> {
    this.#onCall?.(name);
    if (signal?.aborted) return failure("The turn was cancelled");
    const tool = this.#tools.get(name);
    if (!tool || (this.#active && !this.#active.has(name)))
      return failure(`Tool ${name} is not available`);
    const input =
      args && typeof args === "object" && !Array.isArray(args) ? args : {};
    if (!Check(tool.parameters, input)) {
      const problems = [...Errors(tool.parameters, input)]
        .slice(0, 5)
        .map((error) => `${error.instancePath || "/"} ${error.message}`)
        .join("; ");
      return failure(`Invalid arguments for ${name}: ${problems}`);
    }
    const call = { callId, tool: name, args: structuredClone(input) as Record<string, unknown>, source: this.source };
    // MCP 的自有边界门每个实际的呼叫，包括脚本内部的呼叫。
    const hooks = name === "mcp" ? undefined : this.hooks;
    let started = false;
    try {
      await hooks?.before(call, signal);
      signal?.throwIfAborted();
      started = true;
      const output = await tool.execute(
        callId,
        input as never,
        signal ?? new AbortController().signal,
        undefined,
        undefined as never,
      );
      notifyToolResult(hooks, toolHookResult(call, false, output.content));
      return {
        result: {
          content: output.content as NativeToolResult["content"],
          ...(output.details !== undefined ? { details: output.details } : {}),
          ...(output.structuredContent !== undefined
            ? { structuredContent: output.structuredContent }
            : {}),
        },
        isError: false,
      };
    } catch (cause) {
      const result = failure(cause instanceof Error ? cause.message : String(cause));
      if (started) notifyToolResult(hooks, toolHookResult(call, true, result.result.content));
      return result;
    }
  }

  /**
   * 回答一个 MCP JSON - RPC 消息。一个通知没有得到答案。每个工具调用报告通过 `observe`，它记录在对话中，其结果是返回的工具，而不是文本 MCP 带回； `onStart` 听到它开始的时候。
   */
  async handle(
    message: unknown,
    observe?: (
      call: { name: string; args: unknown; callId: string },
      outcome: { result: NativeToolResult; isError: boolean },
    ) => void,
    signal?: AbortSignal,
    scope: "active" | "all" = "active",
    onStart?: (call: { name: string; args: unknown; callId: string }) => void,
  ): Promise<Record<string, unknown> | undefined> {
    const request =
      message && typeof message === "object"
        ? (message as { id?: unknown; method?: unknown; params?: unknown })
        : {};
    if (request.id === undefined || request.id === null) return undefined;
    const id = request.id;
    const params =
      request.params && typeof request.params === "object"
        ? (request.params as Record<string, unknown>)
        : {};
    switch (request.method) {
      case "initialize":
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion:
              typeof params.protocolVersion === "string"
                ? params.protocolVersion
                : MCP_PROTOCOL_VERSION,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: BRIDGE_SERVER_NAME, version: "1" },
            instructions:
              "OhMyGame's tools for this game project: canvas checks, image, video, 3D and audio generation, game playtesting and plugin services. Use them instead of writing your own replacements.",
          },
        };
      case "ping":
        return { jsonrpc: "2.0", id, result: {} };
      case "tools/list":
        return { jsonrpc: "2.0", id, result: { tools: this.list(scope) } };
      case "tools/call": {
        const name = typeof params.name === "string" ? params.name : "";
        const meta =
          params._meta && typeof params._meta === "object"
            ? (params._meta as Record<string, unknown>)
            : {};
        const callId =
          typeof meta["claudecode/toolUseId"] === "string"
            ? meta["claudecode/toolUseId"]
            : `${name}:${String(id)}`;
        onStart?.({ name, args: params.arguments, callId });
        const outcome = await this.call(name, params.arguments, callId, signal);
        observe?.({ name, args: params.arguments, callId }, outcome);
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: outcome.result.content,
            ...(outcome.result.structuredContent !== undefined
              ? { structuredContent: outcome.result.structuredContent }
              : {}),
            ...(outcome.isError ? { isError: true } : {}),
          },
        };
      }
      case "resources/list":
        return { jsonrpc: "2.0", id, result: { resources: [] } };
      case "prompts/list":
        return { jsonrpc: "2.0", id, result: { prompts: [] } };
      default:
        return {
          jsonrpc: "2.0",
          id,
          error: {
            code: -32601,
            message: `Method not found: ${String(request.method)}`,
          },
        };
    }
  }
}

function failure(text: string): { result: NativeToolResult; isError: boolean } {
  return { result: { content: [{ type: "text", text }] }, isError: true };
}

/** TypeBox 计划已经是 JSON Schema；这可以让 TypeBox 保持符号。 */
function jsonSchema(schema: unknown): Record<string, unknown> {
  const value = JSON.parse(JSON.stringify(schema ?? {})) as Record<
    string,
    unknown
  >;
  return value.type ? value : { type: "object", properties: {}, ...value };
}
