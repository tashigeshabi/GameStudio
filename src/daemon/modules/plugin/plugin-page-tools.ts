import type { RuntimeEventData } from "@/shared/contracts/contracts.js";
import { WindowClaims } from "@/daemon/modules/project/window-claims.js";

/** 项目的窗口需要多长时间才能接通电话，其中一个是声称要接。 */
export const PAGE_TOOL_START_MS = 15_000;
/** 页面在接到呼叫后需要回答多久，当工具设置为无 `timeoutSeconds` 时。 */
export const PAGE_TOOL_DEFAULT_MS = 60_000;

export interface PageToolCall {
  projectId: string;
  /** `publisher/name`. */
  plugin: string;
  version: string;
  panel: string;
  tool: string;
  input: unknown;
  signal?: AbortSignal;
  /** 页面有多久有电话。 */
  timeoutMs?: number;
  onProgress?: (message: string) => void;
}

/** 页面工具呼叫为何失败，状态为路由解答。 */
export class PageToolError extends Error {
  constructor(message: string, readonly statusCode: 409 | 502 | 504) {
    super(message);
  }
}

/**
 * 一个窗口的回答： `started` 在其页面听到之前声称呼叫，只有声称它的窗口在之后回答； `declined` 说一个窗口为什么不能接，比如被隐藏在那里的面板。
 */
export type PageToolAnswer = { started: true } | { declined: string } | { progress: string } | { result: unknown } | { error: string };

export interface PluginPageToolsOptions {
  publish<T extends "plugin.page.tool" | "plugin.page.tool.cancel">(projectId: string, type: T, data: RuntimeEventData[T]): void;
  /** 应用软件有多少个窗口可以打开项目，每个窗口可能都接到一个电话。 */
  windows(projectId: string): number;
}

/**
 * 工具一个插件的面板页面答案（`contributes.tools[].panel`）。
 * 守护进程没有自己的页面，所以一个呼叫会作为事件到项目开放窗口。
 * 一个窗口用 `answer` 声称，然后显示面板，将呼叫和回答与结果一起按住其页面；其他窗口则放任。
 * 在呼叫运行期间，面板自己的文件更改属于谁发出呼叫（智能体，外部智能体或命令），就像本地工具的写作一样。
 */
export class PluginPageTools {
  readonly #claims: WindowClaims<unknown, PageToolCall>;

  constructor(private readonly options: PluginPageToolsOptions) {
    this.#claims = new WindowClaims({
      windows: options.windows,
      cancel: (projectId, request) => options.publish(projectId, "plugin.page.tool.cancel", { request }),
      error: (kind, message) => new PageToolError(message, kind === "failed" ? 502 : kind === "unclaimed" || kind === "timeout" ? 504 : 409),
    });
  }

  call(call: PageToolCall): Promise<unknown> {
    if (call.signal?.aborted) return Promise.reject(new PageToolError("Cancelled", 409));
    if (!this.options.windows(call.projectId))
      return Promise.reject(new PageToolError(`${call.plugin}'s ${call.tool} runs in its panel, so the project must be open in OhMyGame. Ask the person to open it.`, 409));
    return this.#claims.request(call.projectId, call, {
      startMs: PAGE_TOOL_START_MS,
      unclaimed: `No window of OhMyGame took ${call.plugin}'s ${call.tool}. The project may not be showing there.`,
      ...(call.signal ? { signal: call.signal } : {}),
      publish: (request, expires) => this.options.publish(call.projectId, "plugin.page.tool", {
        request,
        plugin: call.plugin,
        version: call.version,
        panel: call.panel,
        tool: call.tool,
        input: call.input,
        expires,
      }),
    });
  }

  /**
   * 窗口是给一个电话的答案。当项目下没有东西等待时，如取消或超时后，错误。
   */
  answer(projectId: string, request: string, answer: PageToolAnswer): boolean {
    if ("started" in answer) {
      const call = this.#claims.detail(projectId, request);
      const ms = call?.timeoutMs ?? PAGE_TOOL_DEFAULT_MS;
      return !!call && this.#claims.claim(projectId, request, ms, `${call.plugin}'s ${call.tool} didn't answer in ${Math.round(ms / 1000)} seconds`);
    }
    if ("declined" in answer) return this.#claims.decline(projectId, request, answer.declined);
    if ("progress" in answer) {
      const call = this.#claims.detail(projectId, request);
      call?.onProgress?.(answer.progress);
      return !!call;
    }
    if ("error" in answer) return this.#claims.fail(projectId, request, answer.error);
    return this.#claims.resolve(projectId, request, answer.result);
  }

  /** 一个面板的工具之一是否在项目中运行，所以面板的文件更改是呼叫者的。 */
  running(projectId: string, plugin: string, panel: string): boolean {
    for (const call of this.#claims.claimed(projectId)) if (call.plugin === plugin && call.panel === panel) return true;
    return false;
  }
}
