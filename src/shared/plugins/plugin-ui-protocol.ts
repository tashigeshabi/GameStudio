// 插件的沙箱页面与应用之间的桥。
// 页面加载在一个只有 `allow-scripts` 的帧中，因此其来源不透明：没有饼干，没有储存自己的，没有访问应用或守护进程。
// 一旦加载，主机会将 MessageChannel 的一端转移给它；每一个请求都会回到那个端口，所以只有这个框才能制造，并且每个端口在运行前都会根据插件的能力进行检查。
import { isSlug, THEME_TOKENS } from "./plugin-manifest.js";
import { panelStateIssue } from "./plugin-panel-state.js";
import { AUDIO_KINDS } from "@/shared/media/audio.js";
import { isBrowserUrl } from "@/shared/contracts/browser.js";
import { LIBRARY_UPLOAD_MAX_BYTES } from "@/shared/media/media-files.js";
import type { PluginAssistantEvent } from "./plugin-assistant.js";
import { PROJECT_MEDIA_DIRECTORY } from "@/shared/project/project-layout.js";

export const PLUGIN_UI_PROTOCOL_VERSION = 1;

/**
 * 设计符使一页在它的 `:root` 上获得，而该应用现在的值是：一个主题集的颜色，然后是应用自己使用组件（`src/renderer/ui/tokens.css`）的角色，类型，形状，空间和运动。
 * 页面和 `plugin-ui.css` 使用这些名称，因此发布会添加符号，但从不重命名或删除一个。
 */
export const PAGE_TOKENS = [
  ...THEME_TOKENS,
  ...[
    "app",
    "stage",
    "surface",
    "surface-raised",
    "hover",
    "selected",
    "border",
    "border-strong",
    "text",
    "text-secondary",
    "text-tertiary",
    "ink",
    "on-ink",
    "focus",
    "control-thumb",
    "success",
    "danger",
    "warning",
  ].map((role) => `--color-${role}`),
  "--shadow-hairline",
  "--shadow-float",
  "--font-sans",
  "--font-mono",
  ...["xs", "sm", "md", "lg", "xl"].map((size) => `--text-${size}`),
  ...["regular", "medium", "semibold"].map((weight) => `--weight-${weight}`),
  ...["sm", "md", "lg", "pill"].map((size) => `--radius-${size}`),
  ...[1, 2, 3, 4, 6].map((step) => `--space-${step}`),
  "--ease-out",
  "--duration-fast",
  "--duration-base",
] as const;

/** 握手将主机站点向帧，以端口为唯一转机。 */
export const PLUGIN_UI_HANDSHAKE = "ohmygame-plugin-ui";

/** 请求或数值大于此值被拒绝。 */
export const PLUGIN_UI_MESSAGE_MAX_BYTES = 256 * 1024;
/** 每个插件在一个项目中的存储，所有键一起。 */
export const PLUGIN_UI_STORAGE_MAX_BYTES = 1024 * 1024;

export const PLUGIN_UI_METHODS = [
  "theme.get",
  "project.info",
  "storage.get",
  "storage.set",
  "selection.get",
  "composer.fill",
  "command.run",
  "ui.toast",
  "ui.confirm",
  "files.list",
  "files.read",
  "files.write",
  "files.createFolder",
  "files.move",
  "files.delete",
  "history.list",
  "usage.get",
  "net.fetch",
  "browser.open",
  "context.set",
  "models.list",
  "models.complete",
  "models.cancel",
  "panel.open",
  "assets.add",
  // compat：在 API 2.38.0中贬值，在 API 3.0.0中去掉。 assets.add 以其旧名命名。
  "library.add",
  "assistant.run",
  "assistant.history",
  "assistant.clear",
  "media.models",
  "media.generate",
  "media.cancel",
] as const;

export type PluginUiMethod = (typeof PLUGIN_UI_METHODS)[number];

export interface PluginUiRequest {
  id: number;
  method: PluginUiMethod;
  params?: Record<string, unknown>;
}

/** 主持人不问就说出一个页面。 */
export type PluginUiEvent =
  | { event: "theme"; tokens: Record<string, string>; appearance: "dark" | "light" }
  | { event: "visibility"; visible: boolean }
  /** 某事可能改变了项目的文件； `paths` 在应用知道时就命名了它们， `truncated` 说还有更多的。 */
  | { event: "files"; paths?: string[]; truncated?: boolean }
  /** 插件运行时，其名称在显示器中，其命令会如何。 */
  | { event: "progress"; command: string; message: string }
  /** 命令从面板工具栏中运行完成；如果失败，它有 `error`。 */
  | { event: "command"; command: string; result?: unknown; error?: string }
  /** 询问页面是否仍然回答；桥本身就回答 `pong`。 */
  | { event: "ping" }
  /** 面板在加载页面时再次用 `state` 打开；在加载之前，一个打开，在握手时以 `opened` 的形式得到。 */
  | { event: "open"; state: unknown }
  /** 页面的 `assistant.run` 呼叫进展如何，由它给出的名字。 */
  | ({ event: "assistant"; call: string } & PluginAssistantEvent);

export const PLUGIN_UI_TOAST_TONES = ["default", "success", "danger"] as const;
export type PluginUiToastTone = (typeof PLUGIN_UI_TOAST_TONES)[number];

/** 写着 `ui.confirm` 的人问的是什么？ */
export interface PluginUiConfirm {
  title: string;
  message?: string;
  confirmLabel?: string;
}

/** 插件的品牌颜色，或每次外观都有一个。 */
export type PluginAccent = string | { light?: string; dark?: string };

export interface PluginUiCapabilities {
  "project.selection"?: boolean;
  composer?: boolean;
  "project.files"?: "read" | "write";
  "project.history"?: boolean;
  "project.usage"?: boolean;
  /** 以 `models.list` 和 `models.complete` 问人的语言模型。 */
  models?: boolean;
  /** 将其制作的文件添加到项目媒体上，并使用 `assets.add`。 */
  library?: boolean;
  /** 与人物模型， `media.models` 和 `media.generate` 一起制作图像和音频。 */
  media?: boolean;
  /** 页面主机可能与 `net.fetch` 连接到 HTTPS 上方：列表的 `capabilities.network`。 */
  net?: string[];
}

/** `net.fetch` 寄来的，和它带回来的最多。 */
export const PLUGIN_UI_FETCH_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"] as const;
export const PLUGIN_UI_FETCH_RESPONSE_MAX_BYTES = 5 * 1024 * 1024;
export const PLUGIN_UI_FETCH_TIMEOUT_MS = 30_000;

/** `net.fetch` 答：正文为文字，只有页头可以使用。 */
export interface PluginUiFetchResponse {
  status: number;
  statusText: string;
  url: string;
  headers: Record<string, string>;
  body: string;
}

/** `https:` 地址的宿主，或用于其他任何的 undefined。 */
export function fetchHost(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 2000) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.port ? url.hostname : undefined;
  } catch {
    return undefined;
  }
}

/** 一种方法需要的能力超过每一页。 */
const NEEDS: Partial<Record<PluginUiMethod, "project.selection" | "composer" | "project.history" | "project.usage" | "models" | "library" | "media">> = {
  "selection.get": "project.selection",
  "composer.fill": "composer",
  "context.set": "composer",
  "history.list": "project.history",
  "usage.get": "project.usage",
  "models.list": "models",
  "models.complete": "models",
  "models.cancel": "models",
  "assets.add": "library",
  "library.add": "library",
  "assistant.run": "models",
  "assistant.history": "models",
  "assistant.clear": "models",
  "media.models": "media",
  "media.generate": "media",
  "media.cancel": "media",
};

/** 网页上增加的网页是用什么做的，它写在地址里，所以很短。 */
export const PLUGIN_UI_LIBRARY_PROMPT_MAX = 1_000;

/** `models.complete` 请求可能包含长文本；其图像最好作为Blobs发送，这不算。 */
export const PLUGIN_UI_MODEL_MESSAGE_MAX_BYTES = 2 * 1024 * 1024;
/** 命名一个 `models.complete`， `assistant.run` 或 `media.generate` 呼叫，这样它可以停止它。 */
const CALL_ID = /^[A-Za-z0-9_-]{1,100}$/;

/** 下一消息最多一个页面的上下文。 */
export const PLUGIN_UI_CONTEXT_LABEL_MAX = 120;
export const PLUGIN_UI_CONTEXT_TEXT_MAX = 8_000;

/**
 * 页面处理工具（`contributes.tools[].panel`）的专用消息。应用发送 `{ toolCall, name, input }`，也可发送 `{ toolCall, cancel: true }`。页面找到处理函数后回复 `{ toolCall, accepted: true }`，可多次发送 `{ toolCall, progress }`，最终返回 `{ toolCall, result }` 或 `{ toolCall, error }`。
 */
export type PluginUiToolMessage =
  | { toolCall: number; accepted: true }
  | { toolCall: number; progress: string }
  | { toolCall: number; result: unknown }
  | { toolCall: number; error: string };

/** 读取页面中关于工具调用的信息，或者在不是一个时读取 undefined。 */
export function readPluginUiToolMessage(value: unknown): PluginUiToolMessage | undefined {
  if (!value || typeof value !== "object") return undefined;
  const message = value as Record<string, unknown>;
  if (!Number.isSafeInteger(message.toolCall)) return undefined;
  const toolCall = message.toolCall as number;
  if (message.accepted === true) return { toolCall, accepted: true };
  if (typeof message.progress === "string") return { toolCall, progress: message.progress.slice(0, 2000) };
  if (typeof message.error === "string") return { toolCall, error: message.error.slice(0, 4000) || "The page's tool failed" };
  if ("result" in message) return { toolCall, result: message.result };
  return undefined;
}

/** 大多数附件都加上一个 `composer.fill`。 */
export const PLUGIN_UI_COMPOSER_ATTACHMENTS_MAX = 10;
/** 多数转 `history.list` 返回。 */
export const PLUGIN_UI_HISTORY_MAX = 100;

/** 写作家的页面。 */
export interface PluginUiAttachment {
  name: string;
  data: string | Blob;
  /** 它的媒体类型，如 `image/png`；从 `data` 读取或忽略时的名称。 */
  type?: string;
}

/** 给页的文件名：一个名字，而不是路径。 */
const attachmentName = (value: unknown) => typeof value === "string" && value.trim().length > 0 && value.length <= 200 && !/[\\/\0]/.test(value);

/** 一种方法需要多少 `project.files`；写作覆盖读取。 */
const FILE_NEEDS: Partial<Record<PluginUiMethod, "read" | "write">> = {
  "files.list": "read",
  "files.read": "read",
  "files.write": "write",
  "files.createFolder": "write",
  "files.move": "write",
  "files.delete": "write",
};

/** 所给的页面路径，正常长度；守护进程决定它是否可以使用。 */
const filePath = (value: unknown) => typeof value === "string" && value.length > 0 && value.length <= 1000 && !value.includes("\0");

const STORAGE_KEY = /^[A-Za-z0-9._-]{1,100}$/;

/** 文字，有读到的东西，最多是 `max` 字符。 */
const text = (value: unknown, max: number) => typeof value === "string" && value.trim().length > 0 && value.length <= max;

/**
 * 检查页面中的消息：其形状、 大小和参数。返回请求，或拒绝的原因。带有可用 id 的被拒绝的消息会得到错误回复；丢弃一个没有的。
 */
export function readPluginUiRequest(
  value: unknown,
): { ok: true; request: PluginUiRequest } | { ok: false; id?: number; error: string } {
  if (!value || typeof value !== "object") return { ok: false, error: "not a request" };
  const { id, method, params } = value as Record<string, unknown>;
  if (!Number.isSafeInteger(id) || (id as number) < 0) return { ok: false, error: "no id" };
  const fail = (error: string) => ({ ok: false as const, id: id as number, error });
  if (!(PLUGIN_UI_METHODS as readonly unknown[]).includes(method)) return fail(`unknown method ${String(method)}`);
  if (params !== undefined && (typeof params !== "object" || params === null || Array.isArray(params)))
    return fail("params must be an object");
  let size: number;
  try {
    size = new TextEncoder().encode(JSON.stringify(value)).length;
  } catch {
    return fail("the request can't be sent as JSON");
  }
  if (size > (method === "models.complete" || method === "assistant.run" || method === "media.generate" ? PLUGIN_UI_MODEL_MESSAGE_MAX_BYTES : PLUGIN_UI_MESSAGE_MAX_BYTES)) return fail("the request is too large");
  const p = (params ?? {}) as Record<string, unknown>;
  switch (method as PluginUiMethod) {
    case "storage.get":
      if (typeof p.key !== "string" || !STORAGE_KEY.test(p.key)) return fail("storage keys are 1-100 letters, digits, dots, dashes or underscores");
      break;
    case "storage.set":
      if (typeof p.key !== "string" || !STORAGE_KEY.test(p.key)) return fail("storage keys are 1-100 letters, digits, dots, dashes or underscores");
      if (!("value" in p)) return fail("storage.set needs a value; null removes the key");
      break;
    case "composer.fill": {
      if (p.text !== undefined && (typeof p.text !== "string" || p.text.length > 20_000)) return fail("composer.fill's text is at most 20,000 characters");
      const attachments = p.attachments;
      if (attachments !== undefined) {
        if (!Array.isArray(attachments) || attachments.length > PLUGIN_UI_COMPOSER_ATTACHMENTS_MAX)
          return fail(`composer.fill's attachments are a list of at most ${PLUGIN_UI_COMPOSER_ATTACHMENTS_MAX} files`);
        for (const item of attachments as unknown[]) {
          const file = item as Record<string, unknown> | null;
          if (!file || typeof file !== "object" || !attachmentName(file.name)) return fail("each attachment needs a file name, without slashes, of at most 200 characters");
          if (typeof file.data !== "string" && !(typeof Blob !== "undefined" && file.data instanceof Blob)) return fail("each attachment's data is a string or a Blob");
          if (file.type !== undefined && (typeof file.type !== "string" || !/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(file.type))) return fail("an attachment's type is a media type, such as image/png");
        }
      }
      if (!(typeof p.text === "string" && p.text.length) && !(Array.isArray(attachments) && attachments.length)) return fail("composer.fill needs text, attachments, or both");
      break;
    }
    case "history.list":
      if (p.limit !== undefined && (!Number.isInteger(p.limit) || (p.limit as number) < 1 || (p.limit as number) > PLUGIN_UI_HISTORY_MAX))
        return fail(`history.list's limit is a whole number from 1 to ${PLUGIN_UI_HISTORY_MAX}`);
      break;
    case "command.run":
      if (typeof p.command !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(p.command)) return fail("command.run needs one of the plugin's command ids");
      break;
    case "ui.toast":
      if (!text(p.message, 500)) return fail("ui.toast needs a message of at most 500 characters");
      if (p.tone !== undefined && !(PLUGIN_UI_TOAST_TONES as readonly unknown[]).includes(p.tone)) return fail(`ui.toast's tone is one of ${PLUGIN_UI_TOAST_TONES.join(", ")}`);
      break;
    case "ui.confirm":
      if (!text(p.title, 200)) return fail("ui.confirm needs a title of at most 200 characters");
      if (p.message !== undefined && !text(p.message, 1000)) return fail("ui.confirm's message is at most 1,000 characters");
      if (p.confirmLabel !== undefined && !text(p.confirmLabel, 40)) return fail("ui.confirm's confirmLabel is at most 40 characters");
      break;
    case "files.list":
      if (p.path !== undefined && !filePath(p.path)) return fail("files.list's path is a path in the project");
      if (p.recursive !== undefined && typeof p.recursive !== "boolean") return fail("files.list's recursive is true or false");
      break;
    case "files.read":
    case "files.createFolder":
    case "files.delete":
      if (!filePath(p.path)) return fail(`${String(method)} needs a path in the project`);
      break;
    case "files.write":
      if (!filePath(p.path)) return fail("files.write needs a path in the project");
      // 上面的大小不是blob：它是发送一个的点。
      if (typeof p.data !== "string" && !(typeof Blob !== "undefined" && p.data instanceof Blob)) return fail("files.write's data is a string or a Blob");
      break;
    case "files.move":
      if (!filePath(p.from) || !filePath(p.to)) return fail("files.move needs from and to, paths in the project");
      break;
    case "net.fetch":
      if (!fetchHost(p.url)) return fail("net.fetch needs an https: address of at most 2,000 characters, without a port or user name");
      if (p.method !== undefined && !(PLUGIN_UI_FETCH_METHODS as readonly unknown[]).includes(p.method)) return fail(`net.fetch's method is one of ${PLUGIN_UI_FETCH_METHODS.join(", ")}`);
      if (p.headers !== undefined && (!p.headers || typeof p.headers !== "object" || Array.isArray(p.headers) || Object.keys(p.headers).length > 30
        || !Object.entries(p.headers).every(([name, value]) => /^[A-Za-z0-9-]{1,100}$/.test(name) && typeof value === "string" && value.length <= 4000 && !/[\r\n]/.test(value))))
        return fail("net.fetch's headers are at most 30 names with text values");
      if (p.body !== undefined && typeof p.body !== "string") return fail("net.fetch's body is text");
      break;
    case "browser.open":
      if (typeof p.url !== "string" || !isBrowserUrl(p.url)) return fail("browser.open needs an http: or https: address of at most 4,000 characters, without a user name");
      break;
    case "models.complete": {
      // 守护进程检查其他的，一旦看到图像。
      if (!Array.isArray(p.messages) || !p.messages.length) return fail("models.complete needs messages");
      for (const message of p.messages as unknown[]) {
        const images = (message as { images?: unknown } | null)?.images;
        if (images === undefined) continue;
        if (!Array.isArray(images)) return fail("a message's images is a list");
        for (const image of images as unknown[]) {
          const data = (image as { data?: unknown } | null)?.data;
          if (typeof data !== "string" && !(typeof Blob !== "undefined" && data instanceof Blob)) return fail("an image's data is a Blob or base64 text");
        }
      }
      if (p.call !== undefined && (typeof p.call !== "string" || !CALL_ID.test(p.call))) return fail("models.complete's call is 1-100 letters, digits, dashes or underscores");
      break;
    }
    case "models.cancel":
      if (typeof p.call !== "string" || !CALL_ID.test(p.call)) return fail("models.cancel needs the call it stops");
      break;
    case "assistant.run": {
      // 守护进程检查其他的，一旦看到图像。
      if (typeof p.text !== "string") return fail("assistant.run needs the person's text");
      if (p.images !== undefined) {
        if (!Array.isArray(p.images)) return fail("assistant.run's images is a list");
        for (const image of p.images as unknown[]) {
          const data = (image as { data?: unknown } | null)?.data;
          if (typeof data !== "string" && !(typeof Blob !== "undefined" && data instanceof Blob)) return fail("an image's data is a Blob or base64 text");
        }
      }
      if (typeof p.call !== "string" || !CALL_ID.test(p.call)) return fail("assistant.run's call is 1-100 letters, digits, dashes or underscores");
      break;
    }
    case "media.models":
      if (p.media !== "image" && p.media !== "audio") return fail("media.models needs media: image or audio");
      if (p.kind !== undefined && (p.media !== "audio" || !(AUDIO_KINDS as readonly unknown[]).includes(p.kind))) return fail(`media.models' kind is for audio: ${AUDIO_KINDS.join(", ")}`);
      break;
    case "media.generate": {
      // 守护进程检查其他的，一旦看到图像。
      if (p.images !== undefined) {
        if (!Array.isArray(p.images)) return fail("media.generate's images is a list");
        if (!(p.images as unknown[]).every((image) => typeof Blob !== "undefined" && image instanceof Blob)) return fail("media.generate's images are Blobs");
      }
      if (typeof p.call !== "string" || !CALL_ID.test(p.call)) return fail("media.generate's call is 1-100 letters, digits, dashes or underscores");
      break;
    }
    case "media.cancel":
      if (typeof p.call !== "string" || !CALL_ID.test(p.call)) return fail("media.cancel needs the call it stops");
      break;
    case "panel.open":
      if (!isSlug(p.panel)) return fail("panel.open needs the id of one of the plugin's panels");
      if (p.state !== undefined) {
        const issue = panelStateIssue(p.state);
        if (issue) return fail(issue);
      }
      break;
    case "assets.add":
    case "library.add":
      if (!(typeof Blob !== "undefined" && p.data instanceof Blob) || !p.data.size) return fail(`${method} needs the file, as a Blob`);
      if (p.data.size > LIBRARY_UPLOAD_MAX_BYTES) return fail(`${method} takes files of at most 200 MB`);
      if (!attachmentName(p.name)) return fail(`${method} needs a file name, without slashes, of at most 200 characters, such as ricochet.png`);
      if (p.prompt !== undefined && (typeof p.prompt !== "string" || p.prompt.length > PLUGIN_UI_LIBRARY_PROMPT_MAX))
        return fail(`${method}'s prompt is text of at most ${PLUGIN_UI_LIBRARY_PROMPT_MAX.toLocaleString("en")} characters`);
      break;
    case "context.set":
      // 没有标签和文本可以清除它。
      if (p.label === undefined && p.text === undefined) break;
      if (!text(p.label, PLUGIN_UI_CONTEXT_LABEL_MAX)) return fail(`context.set needs a label of at most ${PLUGIN_UI_CONTEXT_LABEL_MAX} characters, or nothing to clear it`);
      if (!text(p.text, PLUGIN_UI_CONTEXT_TEXT_MAX)) return fail(`context.set needs text of at most ${PLUGIN_UI_CONTEXT_TEXT_MAX.toLocaleString("en")} characters`);
      break;
  }
  return { ok: true, request: { id: id as number, method: method as PluginUiMethod, ...(params ? { params: p } : {}) } };
}

/** 为什么插件可能不会调用一个方法，或者在可能调用时调用 undefined。 */
export function pluginUiRefusal(
  method: PluginUiMethod,
  capabilities: PluginUiCapabilities,
): string | undefined {
  const files = FILE_NEEDS[method];
  if (files) {
    const allowed = capabilities["project.files"];
    return allowed === "write" || allowed === files ? undefined : `${method} needs the project.files capability set to ${files}`;
  }
  if (method === "net.fetch") {
    // 再次检查，并附有地址，请求所在。
    return capabilities.net?.length ? undefined : "net.fetch needs the net capability";
  }
  const needed = NEEDS[method];
  return needed && capabilities[needed] !== true
    ? `${method} needs the ${needed} capability`
    : undefined;
}

/**
 * 显示插件页面的帧是否可能去 `to`：只到同一插件版本的另一文件，所以一个页面不能在政策之外交换一个，或者将它读到的放在 URL 中。不显示插件页面的帧不是这个规则所关心的问题。
 */
export function pluginFrameNavigationAllowed(from: string, to: string, pluginUiOrigin: string): boolean {
  let source: URL;
  try {
    source = new URL(from);
  } catch {
    return true;
  }
  if (source.origin !== pluginUiOrigin) return true;
  const prefix = source.pathname.split("/").slice(0, 4).join("/");
  try {
    const target = new URL(to);
    return target.origin === pluginUiOrigin && prefix.split("/").length === 4 && target.pathname.startsWith(`${prefix}/`);
  } catch {
    return false;
  }
}

/** 品牌颜色需要与面板表面对比，任何控制都一样（WCAG 1.4.11）。 */
export const PLUGIN_ACCENT_MIN_CONTRAST = 3;

/** 一种 `#rgb`， `#rrggbb` 或 `rgb()` 色彩的频道，0到255，其他形式不读。 */
function channels(color: string): [number, number, number] | undefined {
  const value = color.trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value)?.[1];
  if (hex) {
    const full = hex.length === 3 ? [...hex].map((digit) => digit + digit).join("") : hex;
    return [0, 2, 4].map((at) => Number.parseInt(full.slice(at, at + 2), 16)) as [number, number, number];
  }
  const rgb = /^rgba?\(\s*(\d+(?:\.\d+)?)[\s,]+(\d+(?:\.\d+)?)[\s,]+(\d+(?:\.\d+)?)\s*(?:[,/]\s*1(?:\.0+)?\s*|[,/]\s*100%\s*)?\)$/i.exec(value);
  return rgb ? [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])] : undefined;
}

/** WCAG 的对比度介于两个颜色之间，从1到21。 */
function contrast(a: [number, number, number], b: [number, number, number]): number {
  const luminance = (color: [number, number, number]) => {
    const [red, green, blue] = color.map((channel) => {
      const value = channel / 255;
      return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  };
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

const WHITE: [number, number, number] = [255, 255, 255];
const BLACK: [number, number, number] = [0, 0, 0];

/**
 * `--omg-accent` 和它上传的文字，对于这个外观中的一页：插件如果从表面突出出来，则其品牌颜色，否则应用的口音，所以没有插件的颜色使得它的进步难以看到，一个表面它不能读取不站出来算数。
 */
export function accentTokens(
  accent: PluginAccent | undefined,
  appearance: "dark" | "light",
  tokens: Record<string, string>,
): Record<string, string> {
  const wanted = typeof accent === "string" ? accent : accent?.[appearance];
  const brand = wanted ? channels(wanted) : undefined;
  const surface = channels(tokens["--color-surface"] ?? "");
  if (wanted && brand && surface && contrast(brand, surface) >= PLUGIN_ACCENT_MIN_CONTRAST)
    return { "--omg-accent": wanted, "--omg-on-accent": contrast(brand, WHITE) >= contrast(brand, BLACK) ? "#ffffff" : "#000000" };
  return { "--omg-accent": tokens["--color-accent"] ?? "", "--omg-on-accent": tokens["--color-on-accent"] ?? "" };
}

/**
 * 页面是否读取路径：不是隐藏路径，只有 OhMyGame 的媒体目录，隐藏时只为构建它而忽略它。
 */
export const pageCanRead = (path: string): boolean =>
  path === PROJECT_MEDIA_DIRECTORY || path.startsWith(`${PROJECT_MEDIA_DIRECTORY}/`)
    ? !path.slice(PROJECT_MEDIA_DIRECTORY.length).split("/").some((part) => part.startsWith("."))
    : !path.split("/").some((part) => part.startsWith("."));

/** 页面所听到的改变路径：它能读到的路径。 */
export const pageFilePaths = (paths: readonly string[]): string[] => paths.filter(pageCanRead);
