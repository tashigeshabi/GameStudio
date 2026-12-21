// Hooks：事件插件的本地代码在一个项目中听到，在 `contributes.hooks` 中宣布，并在 `context.registerHook` 注册。除了 `image.beforeGenerate` 和 `tool.beforeCall` 之外，每个钩子只听到：应用不等待，任何结果都无法返回。

export const PLUGIN_HOOKS = [
  "asset.added",
  "turn.completed",
  "build.started",
  "build.completed",
  "files.changed",
  "image.beforeGenerate",
  "tool.beforeCall",
  "tool.afterCall",
] as const;

export type PluginHook = (typeof PLUGIN_HOOKS)[number];

export const isPluginHook = (value: unknown): value is PluginHook =>
  (PLUGIN_HOOKS as readonly unknown[]).includes(value);

/** 钩子会显示一个清单；schema的字形结合读作 TypeScript 中的 `never`。 */
export const manifestHooks = (manifest: { contributes?: { hooks?: unknown } }): readonly PluginHook[] =>
  Array.isArray(manifest.contributes?.hooks) ? manifest.contributes.hooks.filter(isPluginHook) : [];

/** 文件轮次时，相对于项目目录，带有向前斜线。 */
export interface HookFileChange {
  path: string;
  kind: "added" | "modified" | "removed";
}

/** 钩子的手柄收到什么。 */
export interface PluginHookInputs {
  /** 项目中保存了生成的素材，或者增加了一个来自库室的素材。 */
  "asset.added": {
    path: string;
    origin: "generated" | "imported";
    prompt?: string;
  };
  /** 轮次结束，但结束，文档也改变了。 */
  "turn.completed": {
    conversationId: string;
    status: "completed" | "failed" | "cancelled";
    changes: HookFileChange[];
  };
  /** 该项目即将包装出口或出版。 */
  "build.started": { purpose: "export" | "publish" };
  "build.completed": {
    purpose: "export" | "publish";
    status: "succeeded" | "failed";
    /** 包的大小，当作制作时。 */
    bytes?: number;
    error?: string;
  };
  /** 项目中的文件有变化，从 OhMyGame 或外的。 */
  "files.changed": { paths: string[]; truncated?: boolean };
  /** 图像即将生成；处理器可能返回更改。 */
  "image.beforeGenerate": ImageHookInput;
  "tool.beforeCall": ToolHookInput;
  "tool.afterCall": ToolHookResult;
}

/** 一个主机工具呼叫。 MCP 呼叫识别服务器及其原始工具名称。 */
export interface ToolHookInput {
  callId: string;
  tool: string;
  args: Record<string, unknown>;
  source: "agent" | "mcp" | "external";
  server?: string;
}

/** 插件定义的目标，由插件执行。主机拥有记忆中的同意。 */
export interface ToolApprovalScope {
  key: string;
  label: string;
}

export interface SavedToolApproval extends ToolApprovalScope {
  plugin: string;
  digest: string;
}

/** 仅读结果；文本是受约束的，并且从未包含二进制内容。 */
export interface ToolHookResult extends ToolHookInput {
  status: "succeeded" | "failed";
  text: string;
  truncated?: boolean;
}

export const TOOL_HOOK_TEXT_MAX_CHARS = 8_000;
export const PLUGIN_INSTRUCTIONS_MAX_CHARS = 8_000;

/** 插件在生成图像前可能更改的提示和参数。 */
export interface ImageHookInput {
  prompt: string;
  /** 要求的图像模型，当请求命名一个时。 */
  imageModel?: { provider: string; id: string };
  /** 设定请求名称像素大小；然后 `resolution` 和 `aspectRatio` 是不在的。 */
  size?: string;
  resolution?: string;
  aspectRatio?: string;
  transparentBackground?: boolean;
  /** 请求中有多少参考图像；插件无法更改。 */
  references: number;
}

export type ImageHookChange = Partial<Omit<ImageHookInput, "references">>;

/** `image.beforeGenerate` 字段可能会改变，顺序按检查。 */
export const IMAGE_HOOK_CHANGE_FIELDS = ["prompt", "imageModel", "size", "resolution", "aspectRatio", "transparentBackground"] as const satisfies ReadonlyArray<keyof ImageHookChange>;

/** 应用显示的长通知；更长的显示被剪切。 */
export const HOOK_NOTICE_MAX_CHARS = 300;
/** 大部分路径一个 `files.changed` 携带。 */
export const HOOK_FILES_MAX = 200;
/** 大多数更改的文件是一 `turn.completed` 载的。 */
export const HOOK_CHANGES_MAX = 500;
/** 最长的快速 `image.beforeGenerate` 可能返回。 */
export const HOOK_PROMPT_MAX_CHARS = 8_000;

/** 谁在图像生成之前就改变了它的要求。 */
export interface ImageHookRecord {
  plugin: string;
  version: string;
  fields: Array<keyof ImageHookChange>;
}

/** 存储的图像钩记录列表是否很好地形成。 */
export function isImageHookRecords(value: unknown): value is ImageHookRecord[] {
  return Array.isArray(value) && value.every((item) => {
    if (!item || typeof item !== "object") return false;
    const record = item as Partial<ImageHookRecord>;
    return typeof record.plugin === "string" && typeof record.version === "string" &&
      Array.isArray(record.fields) && record.fields.every((field) => (IMAGE_HOOK_CHANGE_FIELDS as readonly unknown[]).includes(field));
  });
}
