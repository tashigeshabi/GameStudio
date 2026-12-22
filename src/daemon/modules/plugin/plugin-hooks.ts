import {
  IMAGE_ASPECT_RATIOS,
  IMAGE_RESOLUTIONS,
  IMAGE_SIZES,
  type RunImageToolRequest,
} from "@/shared/contracts/contracts.js";
import {
  HOOK_NOTICE_MAX_CHARS,
  HOOK_PROMPT_MAX_CHARS,
  IMAGE_HOOK_CHANGE_FIELDS,
  manifestHooks,
  type ImageHookChange,
  type ImageHookInput,
  type ImageHookRecord,
  type PluginHook,
  type PluginHookInputs,
  type ToolHookInput,
  type ToolApprovalScope,
} from "@/shared/plugins/plugin-hooks.js";
import { PluginToolApprovals, validScope } from "./plugin-tool-approvals.js";
import type { HostedToolHooks } from "@/daemon/modules/agent/tool-hooks.js";
import type { NativePlugins } from "./native-plugins.js";
import type { PluginIndexEntry } from "./plugin-index.js";
import type { ProjectPlugins } from "@/daemon/modules/project/project-plugins.js";

// 运行一个项目中的插件钩：本地处理器为事件注册的其活动插件的列表。
// 仅能听到自己跑步的钩子；没有什么等待它们，它们返回的东西除了给人一个通知之外，也没有任何变化。
// 图像钩可以改变图像参数；工具门可以允许，否定或询问，而无需改变工具参数。

/** 钩子只有听觉才能用多久。 */
const NOTIFY_TIMEOUT_MS = 30_000;
/** 每个插件需要多长时间才能更改图像的请求。 */
const IMAGE_TIMEOUT_MS = 10_000;

type NotifyHook = Exclude<PluginHook, "image.beforeGenerate" | "tool.beforeCall">;

export interface PluginNotice {
  plugin: string;
  message: string;
  tone: "default" | "danger";
}

export interface PluginHooksOptions {
  resolve: (folder: string) => Promise<ProjectPlugins>;
  native: Pick<NativePlugins, "hook">;
  /** 通知上有个钩子回来了，让那个人看到。 */
  onNotice?: (folder: string, notice: PluginNotice) => void;
  /** 一个失败的钩子，超时或用无法使用的东西回答。 */
  onError?: (plugin: string, event: PluginHook, error: unknown) => void;
  approvals?: PluginToolApprovals;
  timeouts?: { notifyMs?: number; imageMs?: number; toolMs?: number };
}

export class PluginHooks {
  readonly #options: PluginHooksOptions;

  constructor(options: PluginHooksOptions) {
    this.#options = options;
  }

  /** 活门：记忆中的目标访问从不绕过当前钩子。 */
  tools(folder: string, approve?: (plugin: string, call: ToolHookInput, reason: string, signal?: AbortSignal, remember?: ToolApprovalScope) => Promise<boolean | "allow-always">): HostedToolHooks {
    return {
      before: async (call, signal) => {
        signal?.throwIfAborted();
        const listeners = await this.listeners(folder, "tool.beforeCall", true);
        const scopes: Array<{ entry: PluginIndexEntry; scope: ToolApprovalScope; revision: number; save: boolean }> = [];
        for (const entry of listeners) {
          try {
            const value = await this.#options.native.hook(entry.id, "tool.beforeCall", {
              folder, input: structuredClone(call), version: entry.version, signal,
              timeoutMs: this.#options.timeouts?.toolMs ?? IMAGE_TIMEOUT_MS,
            });
            signal?.throwIfAborted();
            const answer = value as Record<string, unknown> | null;
            if (!answer || typeof answer !== "object" || Array.isArray(answer) ||
              Object.keys(answer).some((key) => key !== "decision" && key !== "reason" && key !== "remember") ||
              typeof answer.decision !== "string" || !["allow", "deny", "ask"].includes(answer.decision) ||
              (answer.reason !== undefined && (typeof answer.reason !== "string" || answer.reason.length > HOOK_NOTICE_MAX_CHARS)) ||
              (answer.decision !== "allow" && (typeof answer.reason !== "string" || !answer.reason.trim())))
              throw new Error("tool.beforeCall must return allow, deny or ask, with a reason for deny/ask; it cannot change arguments");
            if (answer.remember !== undefined && (answer.decision !== "ask" || !validScope(answer.remember) ||
              Object.keys(answer.remember as object).some((key) => key !== "key" && key !== "label")))
              throw new Error("remember must be an explicit key and label on an ask decision");
            if (answer.decision === "deny") throw new Error(String(answer.reason));
            if (answer.decision === "ask") {
              if (!approve) throw new Error("Approval requires an active conversation in OhMyGame");
              const scope = answer.remember as ToolApprovalScope | undefined;
              const store = this.#options.approvals;
              if (scope && !store) throw new Error("Remembered plugin access is unavailable in this host");
              const revision = store?.revision(entry.id) ?? 0;
              let save = false;
              if (!scope || !await store!.has(entry.id, entry.digest, scope)) {
                const decision = scope
                  ? await approve(entry.id, structuredClone(call), String(answer.reason), signal, scope)
                  : await approve(entry.id, structuredClone(call), String(answer.reason), signal);
                if (!decision) throw new Error("The person did not approve this call");
                save = decision === "allow-always";
              }
              if (scope) scopes.push({ entry, scope, revision, save });
            }
          } catch (cause) {
            this.#options.onError?.(entry.id, "tool.beforeCall", cause);
            throw new Error(`${entry.id}: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
          }
        }
        signal?.throwIfAborted();
        // 批准可能需要几分钟换个门就得看到新电话。
        const current = await this.listeners(folder, "tool.beforeCall", true);
        const identity = (entries: PluginIndexEntry[]) => entries.map((entry) => `${entry.id}:${entry.version}:${entry.digest}`).join("\n");
        if (identity(current) !== identity(listeners)) throw new Error("The project's tool hooks changed; retry the call");
        signal?.throwIfAborted();
        for (const { entry, scope, revision, save } of scopes) {
          if (this.#options.approvals!.revision(entry.id) !== revision) throw new Error("Plugin access changed; retry the call");
          if (save) await this.#options.approvals!.grant(entry.id, entry.digest, scope, revision, signal);
        }
        if (scopes.some(({ save }) => save) && identity(await this.listeners(folder, "tool.beforeCall", true)) !== identity(listeners))
          throw new Error("The project's tool hooks changed; retry the call");
        // 撤销可能会与磁盘写作或另一个钩子的认可竞争。
        if (scopes.some(({ entry, revision }) => this.#options.approvals!.revision(entry.id) !== revision))
          throw new Error("Plugin access changed; retry the call");
        signal?.throwIfAborted();
      },
      after: (result) => this.notify(folder, "tool.afterCall", structuredClone(result)),
    };
  }

  /** 项目的主动插件，有原生代码，能听到 `event`，按项目顺序排列。 */
  async listeners(folder: string, event: PluginHook, strict = false): Promise<PluginIndexEntry[]> {
    const resolved = await this.#options.resolve(folder).catch((cause) => {
      if (strict) throw cause;
      return undefined;
    });
    if (strict && !resolved?.ok) throw new Error("Cannot resolve the project's tool hooks");
    if (!resolved?.ok) return [];
    return resolved.plugins.flatMap((plugin) =>
      plugin.status === "active" &&
      plugin.entry?.manifest.entrypoints?.native &&
      manifestHooks(plugin.entry.manifest).includes(event)
        ? [plugin.entry]
        : [],
    );
  }

  /** 项目中一个插件是否想知道其文件何时发生变化：通过钩子，或者用读取它们的页面。 */
  async wantsFiles(folder: string): Promise<boolean> {
    const resolved = await this.#options.resolve(folder).catch(() => undefined);
    return Boolean(resolved?.ok && resolved.plugins.some((plugin) => {
      const manifest = plugin.status === "active" ? plugin.entry?.manifest : undefined;
      return Boolean(manifest && (
        (manifest.entrypoints?.native && manifestHooks(manifest).includes("files.changed")) ||
        (manifest.capabilities?.["project.files"] && manifest.contributes?.panels?.length)
      ));
    }));
  }

  /** 告诉每个听到 `event` 的插件；当它们都回答完毕，并且永远不会失败时解决。 */
  async notify<E extends NotifyHook>(folder: string, event: E, input: PluginHookInputs[E]): Promise<void> {
    const listeners = await this.listeners(folder, event);
    await Promise.all(
      listeners.map(async (entry) => {
        try {
          const value = await this.#options.native.hook(entry.id, event, {
            folder,
            input,
            version: entry.version,
            timeoutMs: this.#options.timeouts?.notifyMs ?? NOTIFY_TIMEOUT_MS,
          });
          const notice = readNotice(value);
          if (notice) this.#options.onNotice?.(folder, { plugin: entry.id, ...notice });
        } catch (error) {
          this.#options.onError?.(entry.id, event, error);
        }
      }),
    );
  }

  /**
   * 允许每个听到 `image.beforeGenerate` 的插件依次更改请求，并记录更改什么。失败的插件，或用它可能设置的值回答，则改变什么。
   */
  async beforeImage(folder: string, request: RunImageToolRequest): Promise<RunImageToolRequest> {
    const listeners = await this.listeners(folder, "image.beforeGenerate");
    if (!listeners.length) return request;
    let current = request;
    const records: ImageHookRecord[] = [];
    for (const entry of listeners) {
      try {
        const value = await this.#options.native.hook(entry.id, "image.beforeGenerate", {
          folder,
          input: hookInput(current),
          version: entry.version,
          timeoutMs: this.#options.timeouts?.imageMs ?? IMAGE_TIMEOUT_MS,
        });
        const { request: next, fields } = applyImageChange(current, value);
        if (fields.length) {
          current = next;
          records.push({ plugin: entry.id, version: entry.version, fields });
        }
      } catch (error) {
        this.#options.onError?.(entry.id, "image.beforeGenerate", error);
      }
    }
    return records.length ? { ...current, requestedPrompt: request.prompt, pluginChanges: records } : current;
  }
}

/** 钩子只听人说，剪得长。 */
function readNotice(value: unknown): Omit<PluginNotice, "plugin"> | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { notice, tone } = value as Record<string, unknown>;
  if (typeof notice !== "string" || !notice.trim()) return undefined;
  const text = notice.trim();
  return {
    message: text.length > HOOK_NOTICE_MAX_CHARS ? `${text.slice(0, HOOK_NOTICE_MAX_CHARS - 1)}…` : text,
    tone: tone === "danger" ? "danger" : "default",
  };
}

/** 请求是否命名了一个像素大小而不是分辨率和宽度比。 */
const sized = (request: RunImageToolRequest) =>
  request.resolution === undefined && request.aspectRatio === undefined;

function hookInput(request: RunImageToolRequest): ImageHookInput {
  return {
    prompt: request.prompt,
    ...(request.imageModel ? { imageModel: { provider: request.imageModel.provider, id: request.imageModel.id } } : {}),
    ...(request.size !== undefined ? { size: request.size } : {}),
    ...(request.resolution !== undefined ? { resolution: request.resolution } : {}),
    ...(request.aspectRatio !== undefined ? { aspectRatio: request.aspectRatio } : {}),
    ...(request.transparentBackground !== undefined ? { transparentBackground: request.transparentBackground } : {}),
    references: "images" in request ? request.images?.length ?? 0 : 0,
  };
}

/** 为什么一个插件的值不能用于 `field`，或者在可以时不能用于 undefined。 */
function refusal(request: RunImageToolRequest, field: keyof ImageHookChange, value: unknown): string | undefined {
  switch (field) {
    case "prompt":
      return typeof value === "string" && value.trim() && value.length <= HOOK_PROMPT_MAX_CHARS
        ? undefined
        : `prompt must be text of at most ${HOOK_PROMPT_MAX_CHARS} characters`;
    case "imageModel": {
      const model = value as Record<string, unknown> | null;
      return model && typeof model === "object" && typeof model.provider === "string" && model.provider &&
        typeof model.id === "string" && model.id && model.provider.length <= 200 && model.id.length <= 200
        ? undefined
        : "imageModel must be { provider, id }";
    }
    case "size":
      if (!sized(request)) return "this request uses resolution and aspectRatio, not size";
      return (IMAGE_SIZES as readonly unknown[]).includes(value) ? undefined : `size must be one of ${IMAGE_SIZES.join(", ")}`;
    case "resolution":
      if (sized(request)) return "this request uses size, not resolution";
      return (IMAGE_RESOLUTIONS as readonly unknown[]).includes(value) ? undefined : `resolution must be one of ${IMAGE_RESOLUTIONS.join(", ")}`;
    case "aspectRatio":
      if (sized(request)) return "this request uses size, not aspectRatio";
      return (IMAGE_ASPECT_RATIOS as readonly unknown[]).includes(value) ? undefined : `aspectRatio must be one of ${IMAGE_ASPECT_RATIOS.join(", ")}`;
    case "transparentBackground":
      return typeof value === "boolean" ? undefined : "transparentBackground must be true or false";
  }
}

/**
 * 请求带有插件的更改，以及它们更改的字段。一个无任何变化的解答插件；一个设置它可能不会使用的字段，或者一个不能使用的值，其整个解答被拒绝。
 */
export function applyImageChange(
  request: RunImageToolRequest,
  value: unknown,
): { request: RunImageToolRequest; fields: Array<keyof ImageHookChange> } {
  if (value === undefined || value === null) return { request, fields: [] };
  if (typeof value !== "object" || Array.isArray(value))
    throw new Error("image.beforeGenerate must return an object of changes, or nothing");
  const change = value as Record<string, unknown>;
  const unknown = Object.keys(change).filter((key) => !(IMAGE_HOOK_CHANGE_FIELDS as readonly string[]).includes(key));
  if (unknown.length) throw new Error(`image.beforeGenerate can't change ${unknown.join(", ")}`);
  const next: Record<string, unknown> = { ...request };
  const fields: Array<keyof ImageHookChange> = [];
  for (const field of IMAGE_HOOK_CHANGE_FIELDS) {
    if (!(field in change) || change[field] === undefined) continue;
    const problem = refusal(request, field, change[field]);
    if (problem) throw new Error(`image.beforeGenerate: ${problem}`);
    const wanted = field === "imageModel"
      ? { provider: (change.imageModel as { provider: string }).provider, id: (change.imageModel as { id: string }).id }
      : change[field];
    if (JSON.stringify(wanted) === JSON.stringify(next[field])) continue;
    next[field] = wanted;
    fields.push(field);
  }
  // 设置属于他们被选择的模型；另一个模型运行时会存在自己的默认。
  if (fields.includes("imageModel")) delete next.params;
  return { request: next as unknown as RunImageToolRequest, fields };
}
