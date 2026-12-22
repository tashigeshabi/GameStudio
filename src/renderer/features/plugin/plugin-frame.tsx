import type { PluginAssistantEvent } from "@/shared/plugins/plugin-assistant.js";
import { PLUGIN_MODEL_IMAGE_MAX_BYTES, PLUGIN_MODEL_LIMITS } from "@/shared/plugins/plugin-models.js";
import { PLUGIN_GENERATION_IMAGE_MAX_BYTES } from "@/shared/plugins/plugin-generation.js";
import { IMAGE_MAX_REFERENCE_IMAGES } from "@/shared/contracts/contracts.js";
import { blobBase64 } from "@/renderer/features/preview/page-capture.js";
import { useEffect, useRef, useState } from "react";
import {
  accentTokens,
  PAGE_TOKENS,
  PLUGIN_ACCENT_MIN_CONTRAST,
  PLUGIN_UI_HANDSHAKE,
  PLUGIN_UI_PROTOCOL_VERSION,
  pageFilePaths,
  pluginUiRefusal,
  readPluginUiRequest,
  readPluginUiToolMessage,
  type PluginAccent,
  type PluginUiCapabilities,
  type PluginUiConfirm,
  type PluginUiEvent,
  type PluginUiRequest,
  type PluginUiToastTone,
  type PluginUiAttachment,
} from "@/shared/plugins/plugin-ui-protocol.js";
import { PLUGIN_BROWSER_LIMIT, PLUGIN_BROWSER_WINDOW_MS } from "@/shared/contracts/browser.js";
import { authorizePluginBrowserOpen, authorizePluginPanelOpen } from "@/renderer/api/api.js";
import { t } from "@/renderer/i18n.js";
import { Button, Dialog } from "@/renderer/ui/index.js";
import "./plugin-frame.css";

export { accentTokens, PAGE_TOKENS, PLUGIN_ACCENT_MIN_CONTRAST };

// 沙盒框中的插件页面。
// 帧只获得 `allow-scripts`：不透明源，不弹出，不导航应用，不表单。
// 一旦加载，主机会用握手方式转移 MessageChannel 的一端；每一个请求都会回到那个端口，并被检查插件的能力。
// 只有帧的第一个负载得到一个端口：通过重新加载或去别处再次加载的页面，被放回面板的 URL 作为新框架，它首先加载并连接。
// 桌面应用还保留了插件框架，使其不在其插件文件外进行导航。

export interface PluginPageContext {
  plugin: { id: string; version: string; panel: string };
  locale: "en" | "zh-CN";
  capabilities: PluginUiCapabilities;
  /** 插件本身的命令ID，是其页面唯一可以运行的。 */
  commands: readonly string[];
  project: () => { name: string; type: string };
  selection?: () => unknown;
  /** 向作曲者填充文本和文件；页面永远无法发送。 */
  fillComposer?: (text: string, files: File[]) => void;
  /** 页面上写着的人正在看，下一条信息所携带的； undefined 澄清了。 */
  setContext?: (value: { label: string; text: string } | undefined) => void;
  storage: {
    get(key: string): Promise<unknown>;
    set(key: string, value: unknown): Promise<void>;
  };
  /** 项目的文件，只要 `capabilities["project.files"]` 允许；守护进程检查也一样。 */
  files: {
    list(options: { path?: string; recursive?: boolean }): Promise<unknown>;
    read(path: string): Promise<Blob>;
    write(path: string, contents: Blob): Promise<string>;
    createFolder(path: string): Promise<string>;
    move(from: string, to: string): Promise<string>;
    delete(path: string): Promise<void>;
  };
  runCommand(command: string, input?: unknown): Promise<unknown>;
  /** 项目最新轮次改变了文件，有 `project.history`。 */
  history(limit?: number): Promise<unknown>;
  /** 与 `project.usage` 的谈话。 */
  usage(): Promise<unknown>;
  /** 人物的语言模型，带有 `models`；守护进程检查并限制每个请求。 */
  models?: {
    list(): Promise<unknown>;
    complete(request: Record<string, unknown>, signal: AbortSignal): Promise<unknown>;
  };
  /** 面板的助手，与 `models` 一起，用于一个已安装的插件面板：守护进程运行它并保持其对话。 */
  assistant?: {
    run(request: Record<string, unknown>, onEvent: (event: PluginAssistantEvent) => void, signal: AbortSignal): Promise<unknown>;
    history(): Promise<unknown>;
    clear(): Promise<void>;
  };
  /** 人物的图像和音频模型，带有 `media`；守护进程检查并限制每个请求。 */
  media?: {
    models(media: "image" | "audio", kind?: string): Promise<unknown>;
    generate(request: Record<string, unknown>, signal: AbortSignal): Promise<{ files: Array<{ data: string; type: string }> }>;
  };
  /** 项目素材，有 `library`：增加一个文件，并注明其位置。 */
  assets?: {
    add(name: string, contents: Blob, prompt?: string): Promise<{ id: string; path: string; name: string; mediaType: string }>;
  };
  /** 是否该人物现在可以看到面板；一个页面只询问一个模型，只有那时。 */
  visible?: () => boolean;
  /** 显示插件中包含其页面听觉的自有面板；在没有此面板时丢弃。 */
  openPanel?: (panel: string, state: unknown) => void | Promise<void>;
  /** 插件的面板显示此项目， `openPanel` 打开的。 */
  panelIds?: readonly string[];
  /** 这张面板打开时还没有听到握手时会听到。 */
  opened?: () => { state: unknown } | undefined;
  /** HTTPS 向主机请求页面的 `capabilities.net` 名称，由守护进程制作。 */
  fetch?(request: { url: string; method?: string; headers?: Record<string, string>; body?: string }): Promise<unknown>;
  /** 插件的品牌颜色，从其显示的。 */
  accent?: PluginAccent;
  /** 显示一个敬酒，应用绘制，在插件的ID下。 */
  toast(message: string, tone?: PluginUiToastTone): void;
  /** 询问对话框中应用绘制的人；页面只学习答案。 */
  confirm(request: PluginUiConfirm): Promise<boolean>;
  /** 在项目浏览器面板的新标签中打开地址并显示；不在桌面应用之外。 */
  openBrowser?(url: string): void | Promise<void>;
  /** 安装的项目插件在守护进程内与本地代码共享其开放限制。 */
  browserQuotaProject?: string;
  /** 听到一个错误，页面没有抓住，因为它的插件日志。 */
  reportError?(message: string): void;
  /** 将插件关闭到任何地方，如从一个停止响应的面板上关闭。 */
  turnOff?(): void;
}

/** 应用软件目前的设计标志和外观，一页一页地看到它们。 */
export function currentTheme(accent?: PluginAccent): Extract<PluginUiEvent, { event: "theme" }> {
  const root = document.documentElement;
  const style = getComputedStyle(root);
  const tokens: Record<string, string> = {};
  for (const token of PAGE_TOKENS) {
    const value = style.getPropertyValue(token).trim();
    if (value) tokens[token] = value;
  }
  const appearance = root.dataset.appearance === "light" ? "light" : "dark";
  return {
    event: "theme",
    tokens: { ...tokens, ...accentTokens(accent, appearance, tokens) },
    appearance,
  };
}

/** 允许 `limit` 在任意 `windowMs` 中调用；返回此是否继续。 */
export function rateLimit(limit: number, windowMs: number, now: () => number = Date.now): () => boolean {
  const calls: number[] = [];
  return () => {
    const time = now();
    while (calls.length && time - calls[0]! >= windowMs) calls.shift();
    if (calls.length >= limit) return false;
    calls.push(time);
    return true;
  };
}

/** `PLUGIN_TOAST_WINDOW_MS` 中显示的插件有多少土司，在 `PLUGIN_CONFIRM_WINDOW_MS` 中询问问题，所以不能将应用埋藏其中。 */
export const PLUGIN_TOAST_LIMIT = 5;
export const PLUGIN_TOAST_WINDOW_MS = 10_000;
export const PLUGIN_CONFIRM_LIMIT = 5;
export const PLUGIN_CONFIRM_WINDOW_MS = 60_000;

export { PLUGIN_BROWSER_LIMIT, PLUGIN_BROWSER_WINDOW_MS };

const pluginLimits = new Map<string, { toast: () => boolean; confirm: () => boolean; browser: () => boolean }>();

/** 插件的限定，它的所有面板共享并重新加载一个页面不会重新开始。 */
function limitsOf(plugin: string) {
  let limits = pluginLimits.get(plugin);
  if (!limits) {
    limits = { toast: rateLimit(PLUGIN_TOAST_LIMIT, PLUGIN_TOAST_WINDOW_MS), confirm: rateLimit(PLUGIN_CONFIRM_LIMIT, PLUGIN_CONFIRM_WINDOW_MS), browser: rateLimit(PLUGIN_BROWSER_LIMIT, PLUGIN_BROWSER_WINDOW_MS) };
    pluginLimits.set(plugin, limits);
  }
  return limits;
}

/** 回答一个已检查的请求；扔出错误消息的页面。 */
export async function handlePluginUiRequest(
  request: PluginUiRequest,
  context: PluginPageContext,
  /** 页面的 `models.complete` 和 `assistant.run` 的通话正在运行，用它给他们的名字，关闭了。 */
  modelCalls: Map<string, AbortController> = new Map(),
  /** 发送一个事件，因为它的助手正在如何进行。 */
  send: (event: PluginUiEvent) => void = () => {},
): Promise<unknown> {
  const refusal = pluginUiRefusal(request.method, context.capabilities);
  if (refusal) throw new Error(refusal);
  const params = request.params ?? {};
  switch (request.method) {
    case "theme.get": {
      const { tokens, appearance } = currentTheme(context.accent);
      return { tokens, appearance };
    }
    case "project.info":
      return context.project();
    case "storage.get":
      return context.storage.get(params.key as string);
    case "storage.set":
      await context.storage.set(params.key as string, params.value);
      return null;
    case "selection.get":
      return context.selection?.() ?? null;
    case "composer.fill": {
      if (!context.fillComposer) throw new Error("There is no composer here");
      const attachments = (params.attachments ?? []) as PluginUiAttachment[];
      context.fillComposer(
        (params.text as string | undefined) ?? "",
        attachments.map(({ name, data, type }) => new File([data], name, { type: type ?? (data instanceof Blob ? data.type : "") })),
      );
      return null;
    }
    case "panel.open":
      if (!context.openPanel) throw new Error("This page can't open panels here");
      await context.openPanel(params.panel as string, params.state);
      return null;
    case "context.set":
      if (!context.setContext) throw new Error("There is no conversation here");
      context.setContext(params.label === undefined ? undefined : { label: (params.label as string).trim(), text: params.text as string });
      return null;
    case "history.list":
      return context.history(params.limit as number | undefined);
    case "usage.get":
      return context.usage();
    case "command.run":
      if (!context.commands.includes(params.command as string))
        throw new Error(`${context.plugin.id} has no command ${String(params.command)}`);
      return context.runCommand(params.command as string, params.input);
    case "ui.toast":
      context.toast(params.message as string, params.tone as PluginUiToastTone | undefined);
      return null;
    case "ui.confirm":
      return context.confirm({
        title: params.title as string,
        ...(params.message === undefined ? {} : { message: params.message as string }),
        ...(params.confirmLabel === undefined ? {} : { confirmLabel: params.confirmLabel as string }),
      });
    case "files.list":
      return context.files.list({
        ...(params.path === undefined ? {} : { path: params.path as string }),
        ...(params.recursive === undefined ? {} : { recursive: params.recursive as boolean }),
      });
    case "files.read":
      return context.files.read(params.path as string);
    case "files.write": {
      const { data } = params;
      return context.files.write(params.path as string, data instanceof Blob ? data : new Blob([data as string]));
    }
    case "files.createFolder":
      return context.files.createFolder(params.path as string);
    case "files.move":
      return context.files.move(params.from as string, params.to as string);
    case "files.delete":
      await context.files.delete(params.path as string);
      return null;
    case "browser.open":
      if (!context.openBrowser) throw new Error("The browser is only in the desktop app");
      await context.openBrowser(params.url as string);
      return null;
    case "assets.add":
    case "library.add": {
      if (!context.assets) throw new Error("This page can't add to the project's assets here");
      // 和问一个模型一样：人看到页面在做的时候会添加什么。
      if (context.visible && !context.visible()) throw new Error("This page isn't showing, so it can't add to the project's assets");
      const { id, path, name, mediaType } = await context.assets.add((params.name as string).trim(), params.data as Blob, params.prompt as string | undefined);
      return request.method === "assets.add" ? { path, name, mediaType } : { id, name, mediaType };
    }
    case "models.list":
      if (!context.models) throw new Error("There are no AI models here");
      return context.models.list();
    case "models.complete": {
      if (!context.models) throw new Error("There are no AI models here");
      // 一个人看不到的一页并不花掉他们的使用。
      if (context.visible && !context.visible()) throw new Error("The panel is hidden. Ask a model while the person can see it.");
      const { call, ...body } = params;
      // 任何图像在此读取前已检查过，因此一页无法加载应用的窗口。
      const images = (body.messages as Array<{ images?: Array<{ data: string | Blob }> }>).flatMap((message) => message.images ?? []);
      if (images.length > PLUGIN_MODEL_LIMITS.images) throw new Error(`A request has at most ${PLUGIN_MODEL_LIMITS.images} images`);
      if (images.some((image) => image.data instanceof Blob && image.data.size > PLUGIN_MODEL_IMAGE_MAX_BYTES))
        throw new Error(`An image is at most ${Math.floor(PLUGIN_MODEL_IMAGE_MAX_BYTES / 1024 / 1024)} MB`);
      const controller = new AbortController();
      if (typeof call === "string") {
        modelCalls.get(call)?.abort();
        modelCalls.set(call, controller);
      }
      try {
        const messages = await Promise.all((body.messages as unknown[]).map(readModelImages));
        // 读取其图像时已取消。
        if (controller.signal.aborted) throw new Error("Cancelled");
        return await context.models.complete({ ...body, messages }, controller.signal);
      } finally {
        if (typeof call === "string" && modelCalls.get(call) === controller) modelCalls.delete(call);
      }
    }
    case "models.cancel":
      modelCalls.get(params.call as string)?.abort();
      return null;
    case "assistant.run": {
      if (!context.assistant) throw new Error("This panel has no assistant. A plugin's installed panels do, with the models capability.");
      // 一个人看不到的一页并不花掉他们的使用。
      if (context.visible && !context.visible()) throw new Error("The panel is hidden. Run the assistant while the person can see it.");
      const { call, ...body } = params as { call: string } & Record<string, unknown>;
      const images = (body.images as Array<{ data: string | Blob }> | undefined) ?? [];
      if (images.length > PLUGIN_MODEL_LIMITS.images) throw new Error(`A request has at most ${PLUGIN_MODEL_LIMITS.images} images`);
      if (images.some((image) => image.data instanceof Blob && image.data.size > PLUGIN_MODEL_IMAGE_MAX_BYTES))
        throw new Error(`An image is at most ${Math.floor(PLUGIN_MODEL_IMAGE_MAX_BYTES / 1024 / 1024)} MB`);
      const controller = new AbortController();
      modelCalls.get(call)?.abort();
      modelCalls.set(call, controller);
      try {
        const read = await readModelImages(body) as Record<string, unknown>;
        if (controller.signal.aborted) throw new Error("Cancelled");
        return await context.assistant.run(read, (event) => send({ event: "assistant", call, ...event }), controller.signal);
      } finally {
        if (modelCalls.get(call) === controller) modelCalls.delete(call);
      }
    }
    case "media.models":
      if (!context.media) throw new Error("There are no image or audio models here");
      return context.media.models(params.media as "image" | "audio", params.kind as string | undefined);
    case "media.generate": {
      if (!context.media) throw new Error("There are no image or audio models here");
      // 就像问一个模特儿：一个人看不到的一页，不会花掉他们的钱。
      if (context.visible && !context.visible()) throw new Error("The panel is hidden. Make things while the person can see it.");
      const { call, ...body } = params as { call: string } & Record<string, unknown>;
      const images = (body.images as Blob[] | undefined) ?? [];
      if (images.length > IMAGE_MAX_REFERENCE_IMAGES) throw new Error(`A request has at most ${IMAGE_MAX_REFERENCE_IMAGES} images`);
      if (images.some((image) => image.size > PLUGIN_GENERATION_IMAGE_MAX_BYTES))
        throw new Error(`An image is at most ${Math.floor(PLUGIN_GENERATION_IMAGE_MAX_BYTES / 1024 / 1024)} MB`);
      const controller = new AbortController();
      modelCalls.get(call)?.abort();
      modelCalls.set(call, controller);
      try {
        const read = images.length ? { ...body, images: await Promise.all(images.map(async (image) => ({ data: await blobBase64(image), type: image.type }))) } : body;
        if (controller.signal.aborted) throw new Error("Cancelled");
        const result = await context.media.generate(read, controller.signal);
        // 页面以 Blob 的形式听到每个文件，因为它给 library.add 或 files.write。
        return { ...result, files: result.files.map((file) => ({ ...file, data: base64Blob(file.data, file.type) })) };
      } finally {
        if (modelCalls.get(call) === controller) modelCalls.delete(call);
      }
    }
    case "media.cancel":
      modelCalls.get(params.call as string)?.abort();
      return null;
    case "assistant.history":
      if (!context.assistant) throw new Error("This panel has no assistant. A plugin's installed panels do, with the models capability.");
      return context.assistant.history();
    case "assistant.clear":
      if (!context.assistant) throw new Error("This panel has no assistant. A plugin's installed panels do, with the models capability.");
      await context.assistant.clear();
      return null;
    case "net.fetch":
      if (!context.fetch) throw new Error("This page can't reach the network");
      return context.fetch({
        url: params.url as string,
        ...(params.method === undefined ? {} : { method: params.method as string }),
        ...(params.headers === undefined ? {} : { headers: params.headers as Record<string, string> }),
        ...(params.body === undefined ? {} : { body: params.body as string }),
      });
  }
}

/** 一个消息的图像作为基数64，守护进程如何对待它们；一个Blob的类型是它自己的，除非一个被给出。 */
async function readModelImages(message: unknown): Promise<unknown> {
  const images = (message as { images?: unknown } | null)?.images;
  if (!Array.isArray(images)) return message;
  return {
    ...(message as object),
    images: await Promise.all(images.map(async (image: { data: string | Blob; type?: string }) => image.data instanceof Blob
      ? { data: await blobBase64(image.data), type: image.type ?? image.data.type }
      : image)),
  };
}

function base64Blob(data: string, type: string): Blob {
  const text = atob(data);
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index++) bytes[index] = text.charCodeAt(index);
  return new Blob([bytes], { type });
}

/** `plugin.command.progress` 更新；每个新对象。 */
export interface CommandProgress {
  command: string;
  message: string;
}

/** 完成的 `panel.toolbar` 命令。 */
export interface PluginToolbarRun {
  command: string;
  result?: unknown;
  error?: string;
}

/** 将一个呼叫页交给其面板回答的工具。 */
export interface PageToolHost {
  /**
   * 决定页面的结果，或用错误拒绝。 `onAccepted` 运行于页面有工具处理器时；在此之前，什么都没有运行。
   */
  call(name: string, input: unknown, hooks: { onAccepted(): void; onProgress(message: string): void }, signal: AbortSignal): Promise<unknown>;
}

/** 连接一个已加载的框架；返回如何发送事件，调用其工具并断开连接。 */
export function connectPluginFrame(
  frame: Window,
  context: PluginPageContext,
  /** 页面桥应用了该应用的主题后调用。 */
  onReady?: () => void,
  /** 桥接 `ping`，页没有接上一个错误。 */
  hooks: { onPong?: () => void; onError?: (message: string) => void } = {},
): { send(event: PluginUiEvent): void; close(): void; tools: PageToolHost } {
  const channel = new MessageChannel();
  const port = channel.port1;
  let nextCall = 0;
  const calls = new Map<number, { accepted: boolean; onAccepted(): void; onProgress(message: string): void; resolve(value: unknown): void; reject(error: Error): void }>();
  const modelCalls = new Map<string, AbortController>();
  port.onmessage = ({ data }) => {
    const tool = readPluginUiToolMessage(data);
    if (tool) {
      const call = calls.get(tool.toolCall);
      if (!call) return;
      if ("accepted" in tool) {
        if (!call.accepted) {
          call.accepted = true;
          call.onAccepted();
        }
      } else if ("progress" in tool) {
        if (call.accepted) call.onProgress(tool.progress);
      } else if ("error" in tool) call.reject(new Error(tool.error));
      else call.resolve(tool.result);
      return;
    }
    const event = (data as { event?: unknown; message?: unknown } | null)?.event;
    if (event === "ready") {
      onReady?.();
      return;
    }
    if (event === "pong") {
      hooks.onPong?.();
      return;
    }
    if (event === "error") {
      const message = (data as { message?: unknown }).message;
      hooks.onError?.(typeof message === "string" ? message.slice(0, 4000) : "Error");
      return;
    }
    const read = readPluginUiRequest(data);
    if (!read.ok) {
      if (read.id !== undefined) port.postMessage({ id: read.id, error: read.error });
      return;
    }
    handlePluginUiRequest(read.request, context, modelCalls, (event) => port.postMessage(event)).then(
      (result) => port.postMessage({ id: read.request.id, result: result ?? null }),
      (error: unknown) =>
        port.postMessage({
          id: read.request.id,
          error: error instanceof Error ? error.message : String(error),
        }),
    );
  };
  // 帧的起源不透明，因此握手不能命名；它只到这个帧的窗口，里面什么也没有秘密。
  frame.postMessage(
    {
      type: PLUGIN_UI_HANDSHAKE,
      protocol: PLUGIN_UI_PROTOCOL_VERSION,
      plugin: context.plugin,
      locale: context.locale,
      theme: currentTheme(context.accent),
      ...((opened) => (opened ? { opened } : {}))(context.opened?.()),
    },
    "*",
    [channel.port2],
  );
  return {
    send: (event) => port.postMessage(event),
    close: () => {
      port.close();
      for (const call of [...calls.values()]) call.reject(new Error("The panel's page closed or reloaded before it answered"));
      // 问模特儿或他的助手的是什么页面不再被通缉了。
      for (const controller of modelCalls.values()) controller.abort();
      modelCalls.clear();
    },
    tools: {
      call: (name, input, hooks, signal) => new Promise<unknown>((resolve, reject) => {
        if (signal.aborted) {
          reject(new Error("Cancelled"));
          return;
        }
        const id = nextCall++;
        const settle = () => {
          calls.delete(id);
          signal.removeEventListener("abort", abort);
        };
        const abort = () => {
          settle();
          port.postMessage({ toolCall: id, cancel: true });
          reject(new Error("Cancelled"));
        };
        calls.set(id, {
          accepted: false,
          onAccepted: hooks.onAccepted,
          onProgress: hooks.onProgress,
          resolve: (value) => { settle(); resolve(value); },
          reject: (error) => { settle(); reject(error); },
        });
        signal.addEventListener("abort", abort, { once: true });
        port.postMessage({ toolCall: id, name, input });
      }),
    },
  };
}

/** 显示页的桥被问及是否仍然答题时，会有多少次。 */
export const PLUGIN_FRAME_PING_MS = 5_000;
/** 这么长时间没有回复的显示页据说已经停止回复了。 */
export const PLUGIN_FRAME_HANG_MS = 15_000;
/** 页面的未发现错误最多能达到它的日志，所以一个循环中的一个无法淹没它。 */
export const PLUGIN_FRAME_ERROR_INTERVAL_MS = 2_000;

/** 其页面加载帧显示后多久，当页面桥没有说已经准备好了。 */
export const PLUGIN_FRAME_REVEAL_AFTER_LOAD_MS = 500;
/** 最长的帧会隐藏，加载或不加载。 */
export const PLUGIN_FRAME_REVEAL_LATEST_MS = 3000;

export function PluginFrame({
  url,
  title,
  context,
  visible = true,
  progress,
  filesRevision,
  fileChange,
  onToolbarRun,
  onTools,
  open,
  onOpenHeard,
}: {
  url: string;
  title: string;
  context: PluginPageContext;
  visible?: boolean;
  /** 插件命令的最新进展；页面听到自己的插件。 */
  progress?: CommandProgress;
  /** 项目文件可能改变时会增长；一个可以使用它们的页面会听到它。 */
  filesRevision?: number;
  /** 应用的最新文件看到了项目的变化，每个项目都有一个新的对象；一个可以使用它们听到的页面。 */
  fileChange?: { paths: string[]; truncated?: boolean };
  /** 命令从面板工具栏中运行的听觉；页面会听到自己的插件。每个都被告知一次，不管它们是否接近一起完成。 */
  onToolbarRun?: (listener: (run: PluginToolbarRun) => void) => () => void;
  /** 学会在连接时调用页面的工具，而 undefined 一旦没有调用。 */
  onTools?: (host: PageToolHost | undefined) => void;
  /** 面板最近一次打开时有一个状态，每个对象都有一个新对象；其页面每听到一次。 */
  open?: { state: unknown };
  /** 它的页面听到了 `open`，所以应用可以忘记它：一个后来再次制造的帧不会再次听到。 */
  onOpenHeard?: (open: { state: unknown }) => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [mount, setMount] = useState(0);
  const connection = useRef<ReturnType<typeof connectPluginFrame> | undefined>(undefined);
  const latest = useRef(context);
  latest.current = context;
  const toolsListener = useRef(onTools);
  toolsListener.current = onTools;
  const shown = useRef(visible);
  shown.current = visible;
  // 页面会听到每次打开一次，在握手或作为活动，在重新装弹时永不复发。
  const opening = useRef(open);
  opening.current = open;
  const heardOpen = useRef<{ state: unknown } | undefined>(undefined);
  const onOpenHeardRef = useRef(onOpenHeard);
  onOpenHeardRef.current = onOpenHeard;
  // 带有桥接的页面，一个停止的页面，则提供重新加载。
  const bridged = useRef(false);
  const lastPong = useRef(0);
  const lastError = useRef(0);
  const [hung, setHung] = useState(false);
  // 上下文会改变每个参数；请求读取最新参数。
  const stable: PluginPageContext = {
    get plugin() { return latest.current.plugin; },
    get locale() { return latest.current.locale; },
    get capabilities() { return latest.current.capabilities; },
    get commands() { return latest.current.commands; },
    project: () => latest.current.project(),
    selection: () => latest.current.selection?.(),
    fillComposer: (text, files) => {
      if (!latest.current.fillComposer) throw new Error("There is no composer here");
      latest.current.fillComposer(text, files);
    },
    get setContext() { return latest.current.setContext; },
    history: (limit) => latest.current.history(limit),
    usage: () => latest.current.usage(),
    get models() { return latest.current.models; },
    get assistant() { return latest.current.assistant; },
    get media() { return latest.current.media; },
    get openPanel() {
      if (!latest.current.openPanel) return undefined;
      return async (panel: string, state: unknown) => {
        // 如同浏览器面板中的一页，隐藏的一页无法改变人物所看到的。
        const showing = () => shown.current && !document.hidden;
        const { plugin, browserQuotaProject, panelIds } = latest.current;
        const connectedPage = connection.current;
        if (!showing()) throw new Error("This page isn't showing, so it can't open a panel");
        // 检查过之后，它数到极限，所以一个打错了的面板不会用它。
        if (panelIds && !panelIds.includes(panel)) throw new Error(`${plugin.id} has no panel named ${panel} in this project`);
        // 安装的插件打开了它本地代码的计数。
        if (browserQuotaProject) {
          await authorizePluginPanelOpen(browserQuotaProject, plugin.id, panel);
          if (!showing() || connection.current !== connectedPage || latest.current.plugin.id !== plugin.id)
            throw new Error("This page isn't showing, so it can't open a panel");
        } else if (!limitsOf(plugin.id).browser()) {
          throw new Error("This plugin is opening too many panels");
        }
        await latest.current.openPanel?.(panel, state);
      };
    },
    opened: () => {
      const latestOpen = opening.current;
      if (!latestOpen || latestOpen === heardOpen.current) return undefined;
      heardOpen.current = latestOpen;
      onOpenHeardRef.current?.(latestOpen);
      return { state: latestOpen.state };
    },
    // 守护进程限制插件的添加频率。
    get assets() { return latest.current.assets; },
    // 框架知道它是否显示，不管上下文怎么说；最小化的窗口不会显示。
    visible: () => shown.current && !document.hidden,
    get fetch() { return latest.current.fetch; },
    storage: {
      get: (key) => latest.current.storage.get(key),
      set: (key, value) => latest.current.storage.set(key, value),
    },
    files: {
      list: (options) => latest.current.files.list(options),
      read: (path) => latest.current.files.read(path),
      write: (path, contents) => latest.current.files.write(path, contents),
      createFolder: (path) => latest.current.files.createFolder(path),
      move: (from, to) => latest.current.files.move(from, to),
      delete: (path) => latest.current.files.delete(path),
    },
    runCommand: (command, input) => latest.current.runCommand(command, input),
    get accent() { return latest.current.accent; },
    toast: (message, tone) => {
      if (!limitsOf(latest.current.plugin.id).toast()) throw new Error("This plugin is showing too many toasts");
      latest.current.toast(message, tone);
    },
    get openBrowser() {
      const open = latest.current.openBrowser;
      if (!open) return undefined;
      return async (url: string) => {
        // 隐藏的页面不能带人去他们没有选择去的地方。
        const { plugin, browserQuotaProject } = latest.current;
        const connectedPage = connection.current;
        if (!shown.current) throw new Error("This page isn't showing, so it can't open a page");
        if (browserQuotaProject) {
          await authorizePluginBrowserOpen(browserQuotaProject, plugin.id);
          if (!shown.current || connection.current !== connectedPage || latest.current.browserQuotaProject !== browserQuotaProject || latest.current.plugin.id !== plugin.id)
            throw new Error("This page isn't showing, so it can't open a page");
        } else if (!limitsOf(plugin.id).browser()) {
          throw new Error("This plugin is opening too many pages");
        }
        await open(url);
      };
    },
    confirm: (request) => {
      // 隐藏的一页不能问：这个人不知道问题是什么。
      if (!shown.current) return Promise.reject(new Error("This page isn't showing, so it can't ask"));
      if (!limitsOf(latest.current.plugin.id).confirm()) return Promise.reject(new Error("This plugin is asking too often"));
      return latest.current.confirm(request);
    },
  };

  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    let loaded = false;
    // 帧显示一旦其页面有app的主题，所以页面本身的默认不会闪烁：当页面的桥面如此表示时，一个页面的片刻没有负载，而且无论如何在几秒钟之后，所以一个从未完成加载的页面仍然显示。
    const reveal = () => {
      element.dataset.ready = "";
    };
    bridged.current = false;
    const hooks = {
      onPong: () => {
        lastPong.current = Date.now();
        setHung(false);
      },
      onError: (message: string) => {
        const now = Date.now();
        if (now - lastError.current < PLUGIN_FRAME_ERROR_INTERVAL_MS) return;
        lastError.current = now;
        latest.current.reportError?.(message);
      },
    };
    const ready = () => {
      bridged.current = true;
      lastPong.current = Date.now();
      reveal();
    };
    const timers = [setTimeout(reveal, PLUGIN_FRAME_REVEAL_LATEST_MS)];
    const disconnect = () => {
      if (!connection.current) return;
      connection.current.close();
      connection.current = undefined;
      // 上面说的人正在看的都随它而去。
      latest.current.setContext?.(undefined);
      toolsListener.current?.(undefined);
    };
    const onLoad = () => {
      if (loaded) {
        disconnect();
        setMount((value) => value + 1);
        return;
      }
      loaded = true;
      timers.push(setTimeout(reveal, PLUGIN_FRAME_REVEAL_AFTER_LOAD_MS));
      if (element.contentWindow) {
        connection.current = connectPluginFrame(element.contentWindow, stable, ready, hooks);
        toolsListener.current?.(connection.current.tools);
      }
    };
    element.addEventListener("load", onLoad);
    // 主题更改会随其发生而到达页面。
    const observer = new MutationObserver(() => connection.current?.send(currentTheme(stable.accent)));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-appearance", "style", "class"] });
    return () => {
      timers.forEach(clearTimeout);
      element.removeEventListener("load", onLoad);
      observer.disconnect();
      disconnect();
    };
  }, [url, mount]);

  useEffect(() => {
    connection.current?.send({ event: "visibility", visible });
  }, [visible]);

  // 只有在它显示的时候：隐藏的页面可能被抽动，没有人在它上等待。
  useEffect(() => {
    const timer = setInterval(() => {
      if (!bridged.current || !shown.current || document.hidden) {
        lastPong.current = Date.now();
        return;
      }
      if (Date.now() - lastPong.current > PLUGIN_FRAME_HANG_MS) setHung(true);
      connection.current?.send({ event: "ping" });
    }, PLUGIN_FRAME_PING_MS);
    return () => clearInterval(timer);
  }, []);

  const reload = () => {
    setHung(false);
    // 效果是当帧再次挂载时，清除断开页面。
    setMount((value) => value + 1);
  };

  useEffect(() => {
    const prefix = `${latest.current.plugin.id}:`;
    if (progress?.command.startsWith(prefix))
      connection.current?.send({ event: "progress", command: progress.command.slice(prefix.length), message: progress.message });
  }, [progress]);

  useEffect(() => {
    if (!open || open === heardOpen.current || !connection.current) return;
    heardOpen.current = open;
    connection.current.send({ event: "open", state: open.state });
    onOpenHeardRef.current?.(open);
  }, [open]);

  const heardFiles = useRef(filesRevision);
  useEffect(() => {
    if (heardFiles.current === filesRevision) return;
    heardFiles.current = filesRevision;
    if (latest.current.capabilities["project.files"]) connection.current?.send({ event: "files" });
  }, [filesRevision]);

  const heardChange = useRef(fileChange);
  useEffect(() => {
    if (heardChange.current === fileChange || !fileChange) return;
    heardChange.current = fileChange;
    if (!latest.current.capabilities["project.files"]) return;
    const paths = pageFilePaths(fileChange.paths);
    if (paths.length || fileChange.truncated) connection.current?.send({ event: "files", paths, ...(fileChange.truncated ? { truncated: true } : {}) });
  }, [fileChange]);

  useEffect(() => onToolbarRun?.(({ command, ...outcome }) => {
    const prefix = `${latest.current.plugin.id}:`;
    if (command.startsWith(prefix)) connection.current?.send({ event: "command", command: command.slice(prefix.length), ...outcome });
  }), [onToolbarRun]);

  return (
    <>
      <iframe
        key={`${url}#${mount}`}
        ref={frame}
        className="plugin-frame"
        src={url}
        title={title}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        allow=""
      />
      {hung && visible ? <Dialog open size="sm" title={t("pluginFrame.notRespondingTitle", { name: title })} onClose={() => {
        lastPong.current = Date.now();
        setHung(false);
      }} footer={<>
        {context.turnOff ? <Button variant="ghost" onClick={() => { setHung(false); context.turnOff?.(); }}>{t("pluginFrame.turnOff")}</Button> : null}
        <Button onClick={() => { lastPong.current = Date.now(); setHung(false); }}>{t("pluginFrame.wait")}</Button>
        <Button variant="primary" onClick={reload}>{t("pluginFrame.reload")}</Button>
      </>}>
        <p>{t("pluginFrame.notRespondingHint")}</p>
      </Dialog> : null}
    </>
  );
}
