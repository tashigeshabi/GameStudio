import { subscribeRuntimeConnection, runtimeConnection } from "@/renderer/features/desktop/runtime-connection.js";
import { t } from "@/renderer/i18n.js";
import { apiUrl, runtimeHeaders } from "@/renderer/api/core/runtime.js";
import { ApiError } from "@/renderer/api/core/errors.js";
import { type ConversationDetail, type RuntimeEvent, type ModelAuthEvent, RUNTIME_EVENT_TYPES } from "@/shared/contracts/contracts.js";

export async function streamSnapshots<T>(path: string, signal: AbortSignal, onSnapshot: (value: T) => void): Promise<void> {
  while (!signal.aborted) {
    const connection = new AbortController();
    const unsubscribe = subscribeRuntimeConnection(() => connection.abort());
    const connectionSignal = AbortSignal.any([signal, connection.signal]);
    try {
      if (runtimeConnection().status !== "ready") throw new Error(t("api.serviceUnavailable"));
      const response = await fetch(apiUrl(path), {
        headers: { accept: "text/event-stream", ...runtimeHeaders() },
        signal: connectionSignal,
      });
      if (!response.ok || !response.body) throw new ApiError(`Snapshot stream failed with ${response.status}`, response.status);
      await readEventBlocks(response.body, (block) => {
        const data = eventData(block);
        if (data) onSnapshot(JSON.parse(data) as T);
      }, connectionSignal);
    } catch {
      // 在临时运行时断开时保留最后一个状态。
    } finally {
      unsubscribe();
    }
    if (signal.aborted) return;
    await reconnectDelay(signal);
  }
}

type ProjectEventPosition = Pick<ConversationDetail, "cursor" | "eventEpoch">;

type ProjectEventHandlers = {
  onEvent: (event: RuntimeEvent) => void;
  onOpen: () => void;
  onError: () => void;
  onReset?: () => Promise<ProjectEventPosition>;
};

export function subscribeToProject(
  projectId: string,
  position: ProjectEventPosition,
  handlers: ProjectEventHandlers,
): () => void {
  const controller = new AbortController();
  void streamProjectEvents(projectId, position, controller.signal, handlers);
  return () => controller.abort();
}

async function streamProjectEvents(
  projectId: string,
  position: ProjectEventPosition,
  signal: AbortSignal,
  handlers: ProjectEventHandlers,
): Promise<void> {
  let { cursor, eventEpoch } = position;
  let generation = runtimeConnection().generation;
  while (!signal.aborted) {
    const connection = new AbortController();
    const unsubscribe = subscribeRuntimeConnection(() => connection.abort());
    const connectionSignal = AbortSignal.any([signal, connection.signal]);
    try {
      const current = runtimeConnection();
      if (current.status !== "ready") throw new Error(t("api.serviceUnavailable"));
      if (current.generation !== generation) {
        generation = current.generation;
        ({ cursor, eventEpoch } = handlers.onReset ? await handlers.onReset() : { cursor: 0 });
      }
      const query = new URLSearchParams({ cursor: String(cursor) });
      if (eventEpoch) query.set("epoch", eventEpoch);
      const response = await fetch(apiUrl(`/projects/${projectId}/events?${query}`), {
        headers: { accept: "text/event-stream", ...runtimeHeaders() },
        signal: connectionSignal,
      });
      if (response.status === 409 && handlers.onReset) {
        ({ cursor, eventEpoch } = await handlers.onReset());
        continue;
      }
      if (!response.ok || !response.body) {
        throw new ApiError(`Event stream failed with ${response.status}`, response.status);
      }
      handlers.onOpen();
      await readEventBlocks(response.body, (block) => {
        const event = parseRuntimeEvent(block);
        if (!event || event.id <= cursor) return;
        cursor = event.id;
        handlers.onEvent(event);
      }, connectionSignal);
      if (!signal.aborted) handlers.onError();
    } catch {
      if (signal.aborted) return;
      handlers.onError();
    }
    finally { unsubscribe(); }
    await reconnectDelay(signal);
  }
}

export async function streamModelAuthEvents(
  operationId: string,
  signal: AbortSignal,
  handlers: { onEvent: (event: ModelAuthEvent) => void; onError: () => void },
): Promise<void> {
  let cursor = 0;
  while (!signal.aborted) {
    try {
      const response = await fetch(apiUrl(`/settings/model-auth/${encodeURIComponent(operationId)}/events?cursor=${cursor}`), {
        headers: { accept: "text/event-stream", ...runtimeHeaders() },
        signal,
      });
      if (!response.ok || !response.body) throw new ApiError(`Authentication stream failed with ${response.status}`, response.status);
      let finished = false;
      await readEventBlocks(response.body, (block) => {
        const event = parseModelAuthEvent(block);
        if (!event) return;
        if (event.type === "completed" || event.type === "cancelled" || event.type === "error") finished = true;
        if (event.id <= cursor) return;
        cursor = Math.max(cursor, event.id);
        handlers.onEvent(event);
      }, signal);
      if (finished || signal.aborted) return;
    } catch {
      if (signal.aborted) return;
      handlers.onError();
    }
    await reconnectDelay(signal);
  }
}

/** 传递服务器发送事件流的每个完整事件，直到结束或信号中止。 */
async function readEventBlocks(body: ReadableStream<Uint8Array>, onBlock: (block: string) => void, signal: AbortSignal): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() ?? "";
      for (const block of blocks) {
        if (signal.aborted) return;
        onBlock(block);
      }
    }
  } finally {
    reader.releaseLock();
  }
}

function eventData(block: string): string {
  return block.split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart())
    .join("\n");
}

function parseRuntimeEvent(block: string): RuntimeEvent | undefined {
  const fields = new Map<string, string[]>();
  for (const line of block.split(/\r?\n/)) {
    if (!line || line.startsWith(":")) continue;
    const separator = line.indexOf(":");
    const key = separator < 0 ? line : line.slice(0, separator);
    const value = separator < 0 ? "" : line.slice(separator + 1).trimStart();
    fields.set(key, [...(fields.get(key) ?? []), value]);
  }
  const type = fields.get("event")?.[0];
  const data = fields.get("data")?.join("\n");
  if (!type || !data || !RUNTIME_EVENT_TYPES.includes(type as (typeof RUNTIME_EVENT_TYPES)[number])) {
    return undefined;
  }
  try {
    return JSON.parse(data) as RuntimeEvent;
  } catch {
    return undefined;
  }
}

function parseModelAuthEvent(block: string): ModelAuthEvent | undefined {
  const data = eventData(block);
  if (!data) return undefined;
  try {
    return JSON.parse(data) as ModelAuthEvent;
  } catch {
    return undefined;
  }
}

function reconnectDelay(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const onAbort = () => {
      window.clearTimeout(timer);
      resolve();
    };
    const timer = window.setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, 500);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
