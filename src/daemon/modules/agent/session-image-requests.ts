import path from "node:path";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { convertResponsesMessages } from "@earendil-works/pi-ai/api/openai-responses-shared";
import { createGrammarToolInputProperties } from "@earendil-works/pi-ai/api/constrained-sampling";
import { getDeclaredTools, normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { coalesceHandoffUsers } from "@/daemon/agent-runtimes/replay.js";
import { isDeepSeekFileModel } from "@/daemon/providers/deepseek-image-files.js";
import { isOfficialOpenAIResponses, prefersResponsesWebSocket, OpenAISessionTransport } from "@/daemon/providers/openai/openai-session-transport.js";
import type { ResponsesTransportMode } from "@/shared/contracts/contracts.js";
import { OpenAISessionFiles } from "@/daemon/providers/openai/openai-session-files.js";
import { SessionImages, localImageError, ImageBudgetError, MODEL_REQUEST_HIGH_BYTES } from "./session-images.js";

// 这些 Pi 适配器通过 options.fetch 发送。其他 SDKs 需要 onPayload 的守护；Google的适配器明确拒绝一个自定义的获取，贝德罗克忽略了它。
const FETCH_APIS = new Set([
  "openai-responses", "openai-completions", "openai-codex-responses", "azure-openai-responses",
  "anthropic-messages", "pi-messages", "mistral-conversations",
]);
const ASSISTANT_PROVIDERS = new Set(["openai", "openai-codex", "opencode"]);

/** 重新应用关于 HTTP 重试的决定，并缩水最多一次413次。 */
function wrapInlineImageFetch(delegate: typeof fetch, images: SessionImages): typeof fetch {
  return async (input, init) => {
    let request = new Request(input, init);
    if (request.method !== "POST" || !request.headers.get("content-type")?.includes("application/json")) return delegate(request);
    if (request.headers.has("content-encoding")) {
      const body = await request.clone().arrayBuffer();
      return body.byteLength > MODEL_REQUEST_HIGH_BYTES ? localImageError(new ImageBudgetError()) : delegate(request);
    }
    const body = await request.clone().text();
    const payload: unknown = JSON.parse(body);
    try { images.budget(payload, "inline"); }
    catch (error) { if (error instanceof ImageBudgetError) return localImageError(error); throw error; }
    const headers = new Headers(request.headers); headers.delete("content-length");
    request = new Request(request, { headers, body: JSON.stringify(payload) });
    const response = await delegate(request);
    if (response.status !== 413) return response;
    request.signal.throwIfAborted();
    try {
      images.budget(payload, "inline", true);
      await response.body?.cancel();
      const reduced = await delegate(new Request(request, { body: JSON.stringify(payload), redirect: "error" }));
      if (reduced.status !== 413) return reduced;
      const finalHeaders = new Headers(reduced.headers); finalHeaders.set("x-should-retry", "false");
      return new Response(reduced.body, { status: reduced.status, statusText: reduced.statusText, headers: finalHeaders });
    } catch (error) {
      request.signal.throwIfAborted();
      if (!(error instanceof ImageBudgetError)) throw error;
      await response.body?.cancel(); return localImageError(error);
    }
  };
}

/** 在 Pi 扩展长程之外安装：准备失败必须停止提供者请求。 */
export function installSessionImageRequests(session: AgentSession, images: SessionImages, agentDir: string,
  options: { transport?: OpenAISessionTransport; transportMode?: (provider: string) => ResponsesTransportMode; hasCliHistory?: boolean } = {}): void {
  const hasCliHistory = options.hasCliHistory;
  const transport = options.transport ?? new OpenAISessionTransport(images, new OpenAISessionFiles(path.join(agentDir, "openai-image-files")));
  const transportMode = options.transportMode ?? (() => "auto");
  const lifetime = new AbortController();
  const stream = session.agent.streamFunction;
  const dispose = session.dispose.bind(session);
  session.dispose = () => { lifetime.abort(new Error("Session disposed")); transport.dispose(); dispose(); };
  const warmingMode = session.settingsManager.getCacheWarmingMode.bind(session.settingsManager);
  // 升温反应会推动连接- 本地的分系独立于智能体。 WS 已经保留了请求状态；压制全历史背景在此路径上的重播。
  session.settingsManager.getCacheWarmingMode = () => session.model?.api === "openai-responses"
    && prefersResponsesWebSocket(`${session.model.baseUrl.replace(/\/$/, "")}/responses`, { mode: transportMode(session.model.provider), transport: session.agent.transport }) ? "off" : warmingMode();
  session.agent.streamFunction = async (model, context, options) => {
    options = { ...options, signal: options?.signal ? AbortSignal.any([options.signal, lifetime.signal]) : lifetime.signal };
    const openai = model.api === "openai-responses";
    const endpoint = `${model.baseUrl.replace(/\/$/, "")}/responses`;
    const mode = transportMode(model.provider);
    const useTransport = openai && (isOfficialOpenAIResponses(endpoint)
      || prefersResponsesWebSocket(endpoint, { mode, transport: options?.transport }));
    // 中继 SSE 保留了 Pi 现有的重定向和编码的机身处理。
    if (openai && !useTransport) transport.dispose();
    const coalesce = hasCliHistory && (model.api === "openai-completions" || model.api === "bedrock-converse-stream");
    const keepSystemUpdates = !!model.compat && model.api === "openai-completions" && "supportsMidConvoSystemMessages" in model.compat && model.compat.supportsMidConvoSystemMessages === true;
    if (isDeepSeekFileModel(model)) return stream(model, coalesce ? coalesceHandoffUsers(context, keepSystemUpdates) : context, options);
    const withImages = await images.prepare(context, model, session.settingsManager.getImageAutoResize());
    const prepared = coalesce ? coalesceHandoffUsers(withImages, keepSystemUpdates) : withImages;
    const delegate = options?.fetch ?? globalThis.fetch;
    const fetch = useTransport ? transport.wrapFetch(delegate, {
      endpoint, mode,
      transport: options?.transport,
      cacheRetention: options?.cacheRetention,
      connectTimeoutMs: options?.websocketConnectTimeoutMs ?? session.settingsManager.getWebSocketConnectTimeoutMs(),
      timeoutMs: options?.timeoutMs ?? session.settingsManager.getProviderRetrySettings().timeoutMs ?? session.settingsManager.getHttpIdleTimeoutMs(),
    }) : FETCH_APIS.has(model.api) ? wrapInlineImageFetch(delegate, images) : options?.fetch;
    // 遗留 Codex 可能不用抓取就使用本地的 WebSocket。保留其保守的全输入检查；普通 HTTP 适配器仅在最后边界上的预算。
    const onPayload = !openai && (!FETCH_APIS.has(model.api) || model.api === "openai-codex-responses")
      ? async (payload: unknown, requestModel: typeof model) => {
        const replacement = await options?.onPayload?.(payload, requestModel);
        const final = replacement ?? payload;
        images.budget(final, "inline"); return final;
      } : options?.onPayload;
    const events = await stream(model, prepared, {
      ...options, fetch, onPayload,
    });
    if (useTransport) {
      // 使用 Pi 的助手序列化，包括签名、 IDs 和语法工具。只有成功解析的终端消息才成为延续基线。
      void events.result().then((message) => {
        if (message.stopReason === "error" || message.stopReason === "aborted") { transport.dispose(); return; }
        const output = convertResponsesMessages(model, normalizeContext({ messages: [message] }), ASSISTANT_PROVIDERS, {
          includeSystemPrompt: false,
          grammarToolInputProperties: createGrammarToolInputProperties(getDeclaredTools(prepared.messages), model.compat && "supportsOpenAIGrammarTools" in model.compat ? model.compat.supportsOpenAIGrammarTools ?? false : false),
        });
        transport.complete(message.responseId, output);
      }).catch(() => transport.dispose());
    }
    return events;
  };
}
