import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";
import { EvalFlags, JSException, QuickJS, type JSValueHandle } from "quickjs-wasi";

// 运行一个插件在 QuickJS 中编译为 WebAssembly 的介质适配器（docs/media-provider-plugins.md）。
// 脚本没有自己的文件系统，进程，定时器，模块或网络：它唯一的出路是 `host` 对象，呼叫者制造的 `fetch`，在脚本问的地方添加提供者的键。
// 每次通话都会启动 VM，所以请求之间没有东西会结转。

/** 适应器 `host.fetch` 要求的是什么。 */
export interface MediaFetchRequest {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  /** 以 JSON 号发件，与 `content-type: application/json` 号发件。 */
  json?: unknown;
  /** 寄如是处。 */
  body?: string;
  /** 主机拥有的文件处理和文本字段；主机设置多段边界。 */
  multipart?: unknown;
  /** 添加提供者的键作为其显示内容。 */
  auth?: boolean;
  /** API 2.19：保持付费音频响应作为主机自备文件。 */
  responseType?: "file";
  /** API 2.23：解码 JSON/JSON-lines Base64； API 2.26增加巢田和六角形，2.39事件型线。 */
  decode?: unknown;
  /** 在实际发送边界，在付费步骤指纹之外生成一个 UUID。 */
  requestIdHeader?: string;
  /** host.submit 型机车内部桥：稳定付费步号身份。 */
  submission?: string;
  /** 内部桥梁是共同的先决条件。 */
  reuse?: string;
}

export interface MediaFetchResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
  file?: string;
  requestId?: string;
  metadata?: Record<string, unknown>;
}

export interface MediaSandboxCall {
  /** 适者源头。 */
  source: string;
  /** 包里有一条路，因为错误。 */
  file: string;
  kind: string;
  step: string;
  /** 将该步骤在 `host` 之前的值作为 JSON。 */
  args: unknown[];
  fetch(request: MediaFetchRequest, signal: AbortSignal): Promise<MediaFetchResponse>;
  log?(message: string): void;
  signal?: AbortSignal;
  /** 剧本自有运行时间， `MEDIA_SANDBOX_CPU_MS` 被忽略后。 */
  cpuMs?: number;
  /** 整个呼叫， `MEDIA_SANDBOX_CALL_MS` 被忽略时。 */
  callMs?: number;
}

export class MediaSandboxError extends Error {}

export const MEDIA_SANDBOX_MEMORY_BYTES = 64 * 1024 * 1024;
/** 剧本本身的运行时间每通电话；等待 `host.fetch` 并不算。 */
export const MEDIA_SANDBOX_CPU_MS = 2_000;
/** 整个电话，包括等待。 */
export const MEDIA_SANDBOX_CALL_MS = 120_000;
/** `host.fetch` 请求一个呼叫可能马上打开：答案在app中等待，在脚本的内存之外。 */
export const MEDIA_SANDBOX_FETCHES = 4;

let wasm: Promise<WebAssembly.Module> | undefined;
function quickjsModule(): Promise<WebAssembly.Module> {
  wasm ??= readFile(createRequire(import.meta.url).resolve("quickjs-wasi/quickjs.wasm"))
    .then((bytes) => WebAssembly.compile(bytes))
    .catch((cause) => {
      wasm = undefined;
      throw cause;
    });
  return wasm;
}

// 构建 `host` 超过脚本无法保存的两个功能，以及应用调用的功能。
// 请求，答案和结果交叉作为 JSON 文本，所以应用的任何对象都无法到达脚本，而应用只读到脚本的字符串：任何可以运行脚本代码（一个获取器，一个替换的 JSON.stringify）的，都在 VM 中运行，在其限制范围内。
// 每个请求都等待着对剧本自己的承诺，而应用的ID解决了这一点。
// 评估以[拨打、安顿、描述]。
const PRELUDE = `(() => {
  const rawFetch = globalThis.__ohmygameFetch;
  const rawLog = globalThis.__ohmygameLog;
  delete globalThis.__ohmygameFetch;
  delete globalThis.__ohmygameLog;
  const { stringify, parse } = JSON;
  const NativePromise = Promise;
  const pending = new Map();
  let next = 0;
  const host = Object.freeze({
    async reuse(id) {
      if (typeof id !== "string") throw new TypeError("host.reuse needs a stable prerequisite id");
      return (await host.fetch("", { reuse: id })).json();
    },
    async submit(id, url, init) {
      if (typeof id !== "string") throw new TypeError("host.submit needs a stable submission id");
      return host.fetch(url, { ...(init ?? {}), submission: id });
    },
    async fetch(url, init) {
      const id = String(++next);
      const text = await new NativePromise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        try {
          rawFetch(id, stringify({ ...(init ?? {}), url: String(url) }));
        } catch (error) {
          pending.delete(id);
          reject(error);
        }
      });
      const answer = parse(text);
      const body = answer.body;
      return Object.freeze({
        status: answer.status,
        ok: answer.status >= 200 && answer.status < 300,
        headers: Object.freeze(answer.headers),
        ...(answer.requestId !== undefined ? { requestId: answer.requestId } : {}),
        ...(answer.metadata !== undefined ? { metadata: Object.freeze(answer.metadata) } : {}),
        async text() { if (answer.file !== undefined) throw new Error("This response is a host-owned file"); return body; },
        async json() { if (answer.file !== undefined) throw new Error("This response is a host-owned file"); return parse(body); },
        async file() {
          if (typeof answer.file !== "string") throw new Error("This response has no host-owned file");
          return { file: answer.file };
        },
      });
    },
    log(message) { rawLog(String(message)); },
  });
  const call = async (exports, kind, step, args) => {
    const section = exports.default && exports.default[kind];
    const run = section && section[step];
    if (typeof run !== "function") throw new TypeError("it has no " + kind + "." + step);
    const value = await run.call(section, ...parse(args), host);
    return value === undefined ? "null" : stringify(value);
  };
  const settle = (id, ok, text) => {
    const request = pending.get(id);
    pending.delete(id);
    if (request) ok ? request.resolve(text) : request.reject(new Error(text));
  };
  const describe = (error) => {
    try {
      const message = typeof error === "string" ? error : error && error.message;
      return typeof message === "string" ? message.slice(0, 1000) : "an error";
    } catch {
      return "an error";
    }
  };
  return [call, settle, describe];
})()`;

/** 步骤最多时可能返回，如 JSON。 */
const RESULT_MAX_CHARACTERS = 48 * 1024 * 1024;

/** 运行 `default[kind][step](...args, host)` 并解析它返回的内容，如 JSON。 */
export async function runMediaAdapter(call: MediaSandboxCall): Promise<unknown> {
  const controller = new AbortController();
  const cpuMs = call.cpuMs ?? MEDIA_SANDBOX_CPU_MS;
  const callMs = call.callMs ?? MEDIA_SANDBOX_CALL_MS;
  const timeout = setTimeout(() => controller.abort(new MediaSandboxError(`${call.file} took longer than ${callMs / 1000} seconds`)), callMs);
  const stop = () => controller.abort(call.signal?.reason);
  call.signal?.addEventListener("abort", stop, { once: true });
  if (call.signal?.aborted) stop();
  let used = 0;
  let since: number | undefined;
  let closed = false;
  const vm = await QuickJS.create({
    wasm: await quickjsModule(),
    memoryLimit: MEDIA_SANDBOX_MEMORY_BYTES,
    interruptHandler: () => since !== undefined && (used + performance.now() - since > cpuMs || controller.signal.aborted),
  });
  const tooLong = () => new MediaSandboxError(`${call.file} ran for more than ${cpuMs / 1000} seconds`);
  // VM 的每个条目都以剧本自己的时间为重。
  const inside = <T>(run: () => T): T => {
    since = performance.now();
    try {
      return run();
    } catch (cause) {
      if (cause instanceof JSException) cause.handle.dispose();
      throw used + performance.now() - since > cpuMs ? tooLong() : cause;
    } finally {
      used += performance.now() - since;
      since = undefined;
    }
  };
  const drain = () => inside(() => vm.executePendingJobs());
  /** 调用前奏的函数，并用字符串和布尔来读取它返回的字符串。 */
  const invoke = (fn: JSValueHandle, ...args: Array<string | boolean | JSValueHandle>): string | undefined => {
    const values = args.map((arg) => typeof arg === "string" ? vm.newString(arg) : typeof arg === "boolean" ? (arg ? vm.true : vm.false) : arg);
    try {
      const result = inside(() => vm.callFunction(fn, vm.undefined, ...values));
      try {
        return vm.typeof(result) === "string" ? result.toString() : undefined;
      } finally {
        result.dispose();
      }
    } finally {
      values.forEach((value, index) => { if (typeof args[index] === "string") value.dispose(); });
    }
  };
  const handles: JSValueHandle[] = [];
  const keep = (handle: JSValueHandle) => {
    handles.push(handle);
    return handle;
  };
  let open = 0;
  try {
    const fetchFunction = keep(vm.newFunction("__ohmygameFetch", (id, text) => {
      if (vm.typeof(id) !== "string" || vm.typeof(text) !== "string") throw new TypeError("host.fetch takes a URL and an object");
      const request = id.toString();
      if (open >= MEDIA_SANDBOX_FETCHES) throw new TypeError(`host.fetch allows ${MEDIA_SANDBOX_FETCHES} requests at a time`);
      let parsed: MediaFetchRequest;
      try {
        parsed = JSON.parse(text.toString()) as MediaFetchRequest;
      } catch {
        throw new TypeError("host.fetch takes a URL and an object");
      }
      const deliver = (ok: boolean, answer: string) => {
        // 电话已经打完了，或者停止了：没什么可说的了。
        if (closed || controller.signal.aborted) return;
        try {
          invoke(settle, request, ok, answer);
          drain();
        } catch (cause) {
          controller.abort(cause instanceof MediaSandboxError ? cause : new MediaSandboxError(`${call.file}: ${cause instanceof Error ? cause.message : String(cause)}`));
        }
      };
      open += 1;
      call.fetch(parsed, controller.signal).finally(() => { open -= 1; }).then(
        (answer) => deliver(true, JSON.stringify(answer)),
        (cause: unknown) => deliver(false, cause instanceof Error ? cause.message : String(cause)),
      );
      return vm.undefined;
    }));
    vm.setProp(vm.global, "__ohmygameFetch", fetchFunction);
    const logFunction = keep(vm.newFunction("__ohmygameLog", (text) => {
      if (vm.typeof(text) === "string") call.log?.(text.toString().slice(0, 2000));
      return vm.undefined;
    }));
    vm.setProp(vm.global, "__ohmygameLog", logFunction);
    const prelude = keep(inside(() => vm.evalCode(PRELUDE, "<ohmygame>")));
    const [run, settle, describeFunction] = ["0", "1", "2"].map((index) => keep(prelude.getProp(index))) as [JSValueHandle, JSValueHandle, JSValueHandle];
    const describe = (error: JSValueHandle) => invoke(describeFunction, keep(error)) ?? "an error";

    const loading = keep(inside(() => vm.evalCode(call.source, call.file, EvalFlags.TYPE_MODULE)));
    drain();
    const loaded = await waitFor(vm.resolvePromise(loading), controller.signal);
    if ("error" in loaded) throw new MediaSandboxError(`${call.file} failed to load: ${describe(loaded.error)}`);
    const exports = keep(loaded.value);
    const args = [call.kind, call.step, JSON.stringify(call.args)].map((value) => keep(vm.newString(value)));
    const calling = keep(inside(() => vm.callFunction(run, vm.undefined, exports, ...args)));
    drain();
    const result = await waitFor(vm.resolvePromise(calling), controller.signal);
    if ("error" in result) throw new MediaSandboxError(`${call.file} ${call.kind}.${call.step} failed: ${describe(result.error)}`);
    const value = keep(result.value);
    const json = vm.typeof(value) === "string" ? value.toString() : undefined;
    if (json === undefined) throw new MediaSandboxError(`${call.file} ${call.kind}.${call.step} returned what isn't data`);
    if (json.length > RESULT_MAX_CHARACTERS) throw new MediaSandboxError(`${call.file} ${call.kind}.${call.step} returned more than ${RESULT_MAX_CHARACTERS / 1024 / 1024} MB`);
    return JSON.parse(json) as unknown;
  } catch (cause) {
    if (controller.signal.aborted) throw controller.signal.reason instanceof Error ? controller.signal.reason : new MediaSandboxError(`${call.file} was stopped`);
    if (cause instanceof MediaSandboxError) throw cause;
    if (used > cpuMs) throw tooLong();
    throw new MediaSandboxError(`${call.file}: ${cause instanceof Error ? cause.message : String(cause)}`);
  } finally {
    closed = true;
    clearTimeout(timeout);
    call.signal?.removeEventListener("abort", stop);
    // 请求也停止了。
    controller.abort(new MediaSandboxError(`${call.file} finished`));
    for (const handle of handles.reverse()) {
      try { handle.dispose(); } catch { /* 已经随其 VM 一同消失 */ }
    }
    vm.dispose();
  }
}

/** 等待剧本，除非电话先停止。 */
function waitFor<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}
