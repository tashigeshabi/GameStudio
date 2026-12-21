import type { AgentPermissionMode } from "../../shared/agent/agent-runtimes.js";
import type { NativeToolResult } from "./native-session.js";
import type { NativeActivity } from "../../shared/contracts/contracts.js";
import type { ToolBridge } from "./tool-bridge.js";

/** 为什么一个规划回合拒绝了请求，所以智能体可以调整而不是停止。 */
/**
 * 谈话中如何保留一个本地智能体提出的计划：作为这个名字的呼唤，其 `plan` 的论据持有计划的马克当。
 */
export const PROPOSED_PLAN_TOOL = "proposed_plan";

export const PLANNING_DENIAL =
  "This is a planning turn: do not change anything. Read files and run only commands that need no approval.";

/** 通过项目的现有生成-素材管道导入本地图像。 */
export type SaveGeneratedImage = (
  fileName: string,
  bytes: Uint8Array,
  prompt?: string,
) => Promise<string>;

/** 每个协议适配器都用来运行一个对话。 */
export interface DriverContext {
  binaryPath: string;
  /** 听到智能体运行与其轮次不同的，如子智能体和背景指令。 */
  onNativeActivity?: (activity?: NativeActivity) => void;
  workspacePath: string;
  env: Record<string, string>;
  /** 用于此会话生成的文件的守护进程目录，在工作区外，并随会话一起删除。 */
  privateDirectory: string;
  processDirectory?: string;
  /** OhMyGame 的项目说明，添加到智能体的自己。 */
  instructions: string;
  bridge: ToolBridge;
  saveGeneratedImage?: SaveGeneratedImage;
  /** 人物的选择： CLI 的通常许可模式，或者根本不问。 */
  permissionMode: AgentPermissionMode;
  /** 目录，每个目录都持有 SKILL.md：插件技能与 OhMyGame 的自有。 */
  skillDirectories: readonly string[];
  /**
   * 智能体的回转 MCP 端点只能通过 HTTP 到达工具。它的符号属于一个轮次，当轮次结束时会被撤销，只有 `active` 表示这个轮次正在运行时才能回答。
   */
  httpBridge?: (
    handlers: HttpBridgeHandlers,
  ) => Promise<{ url: string; token: string; revoke: () => void }>;
  model: string;
  reasoningLevel?: string;
  /** 在智能体快模式中运行模型；只设定为提供它的模型。 */
  fastMode?: boolean;
  contextWindow?: number;
  /** 如果对话有的话，土著会议要继续。 */
  resume?: string;
  /**
   * 集合 Codex app服务器此对话与其它同构配置共享； `idleMs` 保留了在上一个之后很长一段时间。
   */
  codexServer?: { key: string; directory: string; idleMs?: number };
  /**
   * 对话外的转动，如画布解答或面板助手： CLI 运行时没有自己的工具， MCP 服务器，钩子，技能，命令或配置指令，只有 `bridge` 的工具， `instructions` 替换其系统提示。 `ephemeral` 保持没有会话恢复。
   */
  sealed?: { ephemeral?: boolean };
}

export interface HttpBridgeHandlers {
  signal: AbortSignal;
  /** 列出每个工具，对于每次会话读取列表一次的智能体；呼叫仍然遵循当前模式。 */
  listAll?: boolean;
  /** 工具调用在下面，当它比 `signal` 短时，如当前轮次时。 */
  callSignal?(): AbortSignal | undefined;
  active(): boolean;
  /** 工具调用开始； `observe` 结束时随即出现。 */
  onStart?(call: { name: string; args: unknown; callId: string }): void;
  observe(
    call: { name: string; args: unknown; callId: string },
    outcome: { result: NativeToolResult; isError: boolean },
  ): void;
}

/** 存储一个桥接 OhMyGame 工具返回的内容，所以其记录保存了文物，而不仅仅是 MCP 的文本。 */
export class BridgeResults {
  #results = new Map<string, { result: NativeToolResult; isError: boolean }>();

  record(
    callId: string,
    outcome: { result: NativeToolResult; isError: boolean },
  ): void {
    this.#results.set(callId, outcome);
    if (this.#results.size > 200)
      this.#results.delete(this.#results.keys().next().value!);
  }

  take(
    callId: string,
  ): { result: NativeToolResult; isError: boolean } | undefined {
    const outcome = this.#results.get(callId);
    this.#results.delete(callId);
    return outcome;
  }
}

/** CLI 文本返回工具，作为 OhMyGame 工具的结果。 */
export function textResult(value: unknown): NativeToolResult {
  if (typeof value === "string")
    return { content: [{ type: "text", text: value }] };
  if (Array.isArray(value)) {
    const content: NativeToolResult["content"] = [];
    for (const part of value) {
      if (!part || typeof part !== "object") continue;
      const block = part as Record<string, unknown>;
      if (block.type === "text" && typeof block.text === "string")
        content.push({ type: "text", text: block.text });
      else if (block.type === "image") {
        const source = block.source as Record<string, unknown> | undefined;
        const data =
          typeof block.data === "string"
            ? block.data
            : typeof source?.data === "string"
              ? source.data
              : undefined;
        const mimeType =
          typeof block.mimeType === "string"
            ? block.mimeType
            : typeof source?.media_type === "string"
              ? source.media_type
              : undefined;
        if (data && mimeType) content.push({ type: "image", data, mimeType });
      }
    }
    return { content };
  }
  if (value === undefined || value === null) return { content: [] };
  return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

/** Pi 的名是文件名和每个智能体的 shell 工具，所以他们的卡看起来和运行它们的人一样。 */
export function piToolCall(
  name: string,
  args: Record<string, unknown>,
): { name: string; args: Record<string, unknown> } {
  const file =
    stringValue(args.file_path) ??
    stringValue(args.filePath) ??
    stringValue(args.path);
  switch (name.toLowerCase()) {
    case "bash":
    case "shell":
      return {
        name: "bash",
        args: {
          command: stringValue(args.command) ?? "",
          ...(args.timeout !== undefined ? { timeout: args.timeout } : {}),
          ...(stringValue(args.description)
            ? { description: args.description }
            : {}),
        },
      };
    case "read":
      return {
        name: "read",
        args: {
          ...(file ? { path: file } : {}),
          ...(args.offset !== undefined ? { offset: args.offset } : {}),
          ...(args.limit !== undefined ? { limit: args.limit } : {}),
        },
      };
    case "write":
      return { name: "write", args: { ...(file ? { path: file } : {}) } };
    case "edit":
    case "multiedit":
    case "apply_patch":
    case "patch":
      return { name: "edit", args: { ...(file ? { path: file } : {}) } };
    case "glob":
    case "find":
      return {
        name: "find",
        args: {
          ...(stringValue(args.pattern) ? { pattern: args.pattern } : {}),
          ...(file ? { path: file } : {}),
        },
      };
    case "grep":
      return {
        name: "grep",
        args: {
          ...(stringValue(args.pattern) ? { pattern: args.pattern } : {}),
          ...(file ? { path: file } : {}),
        },
      };
    case "ls":
    case "list":
      return { name: "ls", args: { ...(file ? { path: file } : {}) } };
    default:
      return { name, args };
  }
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

/** 本地协议消息的对象字段，如果是的话。 */
export function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** 表示一个本地协议，或0。 */
export function number(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}
