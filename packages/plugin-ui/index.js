// 插件页面用来与 OhMyGame 交谈的桥接。应用服务于 / _ohmygame/plugin-ui.js 的每个插件页面旁边的这个文件：
//
//   <link rel="stylesheet" href="/_ohmygame/plugin-ui.css">
//   <script type="module" src="./main.js"></script>
//
// 由于页面政策不允许内置脚本，所以在自己的文件中包含页面脚本：
//
//   import { connect } from "/_ohmygame/plugin-ui.js";
//   const host = await connect();
//   const project = await host.request("project.info");
//
// 该页面运行在一个不透明的源头的沙盒框中。应用一旦加载就会发送它 MessageChannel 的一端；一切都会经过它。

const HANDSHAKE = "ohmygame-plugin-ui";
// 多久的呼叫其中一个页面的工具等待页面处理。
const TOOL_HANDLER_WAIT_MS = 10_000;
// 何以让页面导入其项目模块，如应用将其放入页面地址；读作此文件载数，然后再让页面更改。
const modulesToken = /^[A-Za-z0-9_-]{16,64}$/.exec(new URL(location.href).searchParams.get("modules") ?? "")?.[0];

let connecting;

/** 等待应用的端口；解决一次，无论它经常被叫。 */
export function connect() {
  connecting ??= new Promise((resolve) => {
    const onMessage = (event) => {
      if (event.source !== window.parent || event.data?.type !== HANDSHAKE || !event.ports?.[0]) return;
      window.removeEventListener("message", onMessage);
      resolve(bridge(event.ports[0], event.data));
    };
    window.addEventListener("message", onMessage);
  });
  return connecting;
}

function bridge(port, hello) {
  let next = 0;
  const pending = new Map();
  // 页面本身的项目模块地址：每个负载的新，以及文件的每次更改后。
  const sessionRevision = Date.now().toString(36);
  let moduleRevision = 0;
  const listeners = new Map();
  const emit = (name, value) => listeners.get(name)?.forEach((listener) => listener(value));
  // 工具页面对其面板的答案，因为显示的 `tools[].panel` 对它们命名。
  const handlers = new Map();
  const handlerWaits = new Map();
  const toolCalls = new Map();
  const answerTool = (toolCall, message) => {
    try {
      port.postMessage({ toolCall, ...message });
    } catch (error) {
      // 无法复制的结果，例如一个持有一个函数或一个元素，就是工具的错误；一个关闭的端口也没有地方可以发送。
      try {
        port.postMessage({ toolCall, error: `The tool's answer can't be sent: ${String(error?.message ?? error).slice(0, 500)}. Return JSON.` });
      } catch {
        // 已关闭。
      }
    }
  };
  const handlerFor = (name) => {
    const handler = handlers.get(name);
    if (handler) return Promise.resolve(handler);
    // 页面只有在加载了它们需要的工具后，才能开始处理。
    return new Promise((resolve) => {
      const waiting = { resolve, timer: setTimeout(() => {
        handlerWaits.get(name)?.delete(waiting);
        resolve(undefined);
      }, TOOL_HANDLER_WAIT_MS) };
      if (!handlerWaits.has(name)) handlerWaits.set(name, new Set());
      handlerWaits.get(name).add(waiting);
    });
  };
  const runTool = async (toolCall, name, input) => {
    const controller = new AbortController();
    toolCalls.set(toolCall, controller);
    try {
      const handler = await handlerFor(name);
      if (controller.signal.aborted) return;
      if (!handler) {
        answerTool(toolCall, { error: `This page doesn't handle the tool ${name}. Call host.tools.handle("${name}", …) when it loads.` });
        return;
      }
      answerTool(toolCall, { accepted: true });
      const progress = (message) => {
        if (!controller.signal.aborted) answerTool(toolCall, { progress: String(message).slice(0, 2000) });
      };
      const result = await handler(input, { signal: controller.signal, progress });
      if (!controller.signal.aborted) answerTool(toolCall, { result: result === undefined ? null : result });
    } catch (error) {
      if (!controller.signal.aborted) answerTool(toolCall, { error: String(error?.message ?? error).slice(0, 4000) || "The tool failed" });
    } finally {
      toolCalls.delete(toolCall);
    }
  };
  port.onmessage = ({ data }) => {
    if (data && Number.isSafeInteger(data.toolCall)) {
      if (data.cancel === true) toolCalls.get(data.toolCall)?.abort();
      else if (typeof data.name === "string") void runTool(data.toolCall, data.name, data.input);
      return;
    }
    if (data && typeof data.event === "string") {
      // 应用检查页面仍然回答；一个页面卡在一个循环中不能，所以可以提供重新加载。
      if (data.event === "ping") {
        port.postMessage({ event: "pong" });
        return;
      }
      if (data.event === "theme") applyTheme(data);
      // 当一个模块可能已经改变时，项目模块会从这里再次导入；只有这样，因为每次导入新地址都会在页面中保存另一个副本。
      if (data.event === "files" && (!Array.isArray(data.paths) || data.truncated || data.paths.some((path) => /\.m?js$/i.test(path))))
        moduleRevision += 1;
      emit(data.event, data);
      return;
    }
    const call = pending.get(data?.id);
    if (!call) return;
    pending.delete(data.id);
    if ("error" in data) call.reject(new Error(data.error));
    else call.resolve(data.result);
  };
  port.start();
  // 错误页面不抓取到它插件在应用中的日志。
  const report = (error) => {
    try {
      port.postMessage({ event: "error", message: String(error?.stack ?? error?.message ?? error).slice(0, 4000) });
    } catch {
      // 关闭的港口没有地方可以寄出。
    }
  };
  window.addEventListener("error", (event) => report(event.error ?? event.message));
  window.addEventListener("unhandledrejection", (event) => report(event.reason));
  if (hello.theme) applyTheme(hello.theme);
  // 应用将框架隐藏到页面有其主题为止。
  port.postMessage({ event: "ready" });
  const api = {
    /** 页面的哪个插件和投影。 */
    plugin: hello.plugin,
    locale: hello.locale,
    /** 说明面板在加载页面之前打开；后面的面板是 `open` 事件。 */
    opened: hello.opened ? hello.opened.state : undefined,
    /** 显示插件的自有面板之一；其页面可听到 `state`。 */
    panels: {
      open(panel, options = {}) {
        return api.request("panel.open", { panel, ...(options.state !== undefined ? { state: options.state } : {}) });
      },
    },
    /** 项目的素材，拥有 `library` 能力。 */
    assets: {
      /** 添加一个已制作的页面，以类型（`ricochet.png`） 命名的文件；一个文件保留自己的名称，除非给定它的名称。 */
      add(file, options = {}) {
        const name = options.name ?? file?.name;
        return api.request("assets.add", { data: file, name, ...(options.prompt ? { prompt: options.prompt } : {}) });
      },
    },
    /** @deprecated 自 API 2.38.0起：使用 `assets`。删除于 API 3.0.0。 */
    library: {
      add(file, options = {}) {
        const name = options.name ?? file?.name;
        return api.request("library.add", { data: file, name, ...(options.prompt ? { prompt: options.prompt } : {}) });
      },
    },
    /** 调用应用；拒绝时以应用的理由拒绝。 */
    request(method, params) {
      const id = next++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        port.postMessage(params === undefined ? { id, method } : { id, method, params });
      });
    },
    /**
     * 处理清单中声明由该面板响应的工具（`contributes.tools[].panel`），供智能体和命令调用。处理函数接收通过架构校验的输入及 `{ signal, progress }`，其 JSON 返回值即为工具结果。返回一个用于注销处理函数的函数。
     */
    tools: {
      handle(name, handler) {
        if (typeof handler !== "function") throw new TypeError("A tool's handler is a function");
        handlers.set(name, handler);
        for (const waiting of handlerWaits.get(name) ?? []) {
          clearTimeout(waiting.timer);
          waiting.resolve(handler);
        }
        handlerWaits.delete(name);
        return () => {
          if (handlers.get(name) === handler) handlers.delete(name);
        };
      },
    },
    /**
     * 个人在这个面板中查看的，是具有 `composer` 功能的插件。应用在作曲中显示，然后在下一封信中随附，而面板显示； `clear` 将其带回。
     */
    context: {
      set(value) {
        return api.request("context.set", { label: value?.label, text: value?.text });
      },
      clear() {
        return api.request("context.set", {});
      },
    },
    /**
     * 个人为 `models` 功能的插件设置的语言模型。每个请求都运行在提供者身上，并算入他们的使用，所以只询问个人要求什么，而面板显示。
     */
    models: {
      list() {
        return api.request("models.list");
      },
      async complete(request, { signal } = {}) {
        signal?.throwIfAborted();
        const call = `call-${next}-${Math.random().toString(36).slice(2, 10)}`;
        const stop = () => void api.request("models.cancel", { call }).catch(() => {});
        signal?.addEventListener("abort", stop, { once: true });
        try {
          return await api.request("models.complete", { ...request, call });
        } catch (error) {
          // 被页面所阻止，它会像中止一样失败，而不是与应用的消息一起失败。
          if (signal?.aborted) throw signal.reason;
          throw error;
        } finally {
          signal?.removeEventListener("abort", stop);
        }
      },
    },
    /**
     * 面板的助手，具有 `models` 能力：人物模型，由应用运行，插件自己的工具，其对话在本项目中为这个面板保留，页画它。
     */
    assistant: {
      async run(request, { signal, onEvent } = {}) {
        signal?.throwIfAborted();
        const call = `assistant-${next}-${Math.random().toString(36).slice(2, 10)}`;
        const stop = () => void api.request("models.cancel", { call }).catch(() => {});
        const heard = (data) => {
          if (data.call !== call || !onEvent) return;
          const { event: _event, call: _call, ...event } = data;
          onEvent(event);
        };
        if (!listeners.has("assistant")) listeners.set("assistant", new Set());
        listeners.get("assistant").add(heard);
        signal?.addEventListener("abort", stop, { once: true });
        try {
          return await api.request("assistant.run", { ...request, call });
        } catch (error) {
          // 被页面所阻止，它会像中止一样失败，而不是与应用的消息一起失败。
          if (signal?.aborted) throw signal.reason;
          throw error;
        } finally {
          signal?.removeEventListener("abort", stop);
          listeners.get("assistant")?.delete(heard);
        }
      },
      history() {
        return api.request("assistant.history");
      },
      clear() {
        return api.request("assistant.clear");
      },
      /**
       * 对话作为页面绘制：它的轮次，运行进行，选择的模型和选择的模型，保存在页面的存储中作为 `assistant.model`。页面根据每个变化来绘制。
       */
      session(options) {
        return assistantSession(api, options);
      },
    },
    /**
     * 人物设置的图像和音频模型，用于具有 `media` 功能的插件。每个请求可能要花费成本，所以只按人物要求制作，而面板显示； `assets.add` 保存一个文件。
     */
    media: {
      models(media, { kind } = {}) {
        return api.request("media.models", { media, ...(kind ? { kind } : {}) });
      },
      async generate(request, { signal } = {}) {
        signal?.throwIfAborted();
        const call = `media-${next}-${Math.random().toString(36).slice(2, 10)}`;
        const stop = () => void api.request("media.cancel", { call }).catch(() => {});
        signal?.addEventListener("abort", stop, { once: true });
        try {
          return await api.request("media.generate", { ...request, call });
        } catch (error) {
          // 被页面所阻止，它会像中止一样失败，而不是与应用的消息一起失败。
          if (signal?.aborted) throw signal.reason;
          throw error;
        } finally {
          signal?.removeEventListener("abort", stop);
        }
      },
    },
    /**
     * 从目录导入项目的一个模块，包括 `pixelfx/effects/ricochet.js` 等 `ui.projectModules` 名称。在项目模块更改后，下一个导入加载，以及它现在导入的。
     */
    modules: {
      import(path) {
        if (!modulesToken) return Promise.reject(new Error("This page imports no project modules; list their folders in ui.projectModules"));
        if (typeof path !== "string" || !/^[^/\\.][^\\]*\.m?js$/i.test(path) || path.split("/").some((part) => !part || part.startsWith(".")))
          return Promise.reject(new TypeError("A module is a .js or .mjs path in the project, such as fx/burst.js"));
        const base = `/_modules/${modulesToken}/${sessionRevision}-${moduleRevision}/`;
        return import(new URL(base + path.split("/").map(encodeURIComponent).join("/"), location.href).href);
      },
    },
    /** `theme`， `visibility`， `progress`， `command` 和 `files` 事件；返回停止监听的函数。 */
    on(name, listener) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(listener);
      return () => listeners.get(name)?.delete(listener);
    },
    /** 项目文件，用于具有 `project.files` 能力的插件。 */
    files: {
      list(path, options = {}) {
        return api.request("files.list", { ...(path ? { path } : {}), ...options });
      },
      /** 以Blob为单位的文件内容。 */
      read(path) {
        return api.request("files.read", { path });
      },
      async text(path) {
        return (await api.request("files.read", { path })).text();
      },
      /** `<img>`， `<audio>` 或 `<video>` 的地址；完成后交给 `URL.revokeObjectURL`。 */
      async url(path) {
        return URL.createObjectURL(await api.request("files.read", { path }));
      },
      write(path, contents) {
        return api.request("files.write", { path, data: contents instanceof Blob ? contents : new Blob([contents]) });
      },
      createFolder(path) {
        return api.request("files.createFolder", { path });
      },
      move(from, to) {
        return api.request("files.move", { from, to });
      },
      delete(path) {
        return api.request("files.delete", { path });
      },
    },
  };
  return api;
}

// ---------------------------------------------------------------------------
// 助理的谈话，作为轮次一张页面绘制。

const MODEL_KEY = "assistant.model";
const sameModel = (a, b) => !!a && !!b && a.provider === b.provider && a.id === b.id;
const reason = (error) => (error instanceof Error ? error.message : String(error));

/** `history()` 的轮次：每个人物的留言，助手的步法作为一个轮次。 */
function turnsOf(entries) {
  const turns = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (entry?.role === "user") turns.push({ role: "user", text: String(entry.text ?? ""), ...(entry.images ? { images: entry.images } : {}) });
    else if (entry?.role === "assistant") {
      let turn = turns.at(-1);
      if (turn?.role !== "assistant") turns.push((turn = { role: "assistant", items: [] }));
      if (entry.text) turn.items.push({ kind: "text", text: String(entry.text) });
      for (const tool of entry.tools ?? [])
        turn.items.push({ kind: "tool", id: tool.id, name: tool.name, input: tool.input, result: tool.result, ...(tool.error ? { error: true } : {}), done: true });
    }
  }
  return turns;
}

/** 一次跑步后，助理轮到他。 */
function withEvent(turn, event) {
  const items = [...turn.items];
  if (event?.type === "text" && event.text) items.push({ kind: "text", text: String(event.text) });
  else if (event?.type === "tool") items.push({ kind: "tool", id: event.id, name: event.name, input: event.input, done: false });
  else if (event?.type === "tool.result") {
    const index = items.findIndex((item) => item.kind === "tool" && item.id === event.id);
    const step = { kind: "tool", id: event.id, name: event.name, input: index >= 0 ? items[index].input : undefined, result: event.result, ...(event.error ? { error: true } : {}), done: true };
    if (index >= 0) items[index] = step;
    else items.push(step);
  }
  return { ...turn, items };
}

/** 轮次一旦结束：如果没有步骤，它的答复就停止了，工具步骤则停止了等待。 */
function ended(turn, { text, stopped, error }) {
  const items = turn.items.map((item) => (item.kind === "tool" && !item.done ? { ...item, done: true, error: true, stopped: true } : item));
  if (text && !items.some((item) => item.kind === "text" && item.text === text)) items.push({ kind: "text", text });
  return { ...turn, items, ...(stopped ? { stopped } : {}), ...(error ? { error } : {}) };
}

function assistantSession(api, { system, maxTokens } = {}) {
  const listeners = new Set();
  let controller;
  // 每个负载或清除都取下一个数字；其数字不再是最新数字的负载会降低它读到的。
  let epoch = 0;
  let loading;
  // 这个人在这里选择的模型，它胜过一个负载开始时存储所说的话。
  let picked;
  // 保存的东西是否无法读取，所以清理是前进的道路。
  let unreadable = false;
  let state = { status: "loading", turns: [], live: undefined, models: [], model: undefined, using: undefined, error: "", canClear: false };
  const update = (patch) => {
    const next = { ...state, ...patch };
    // 运行所用的模型：在设置时选择的，否则默认。
    const chosen = next.models.find((model) => sameModel(model, next.model));
    next.using = chosen ?? next.models.find((model) => model.default) ?? next.models[0];
    next.canClear = next.status !== "running" && next.status !== "loading" && (unreadable || next.turns.length > 0);
    state = next;
    // 一个扔出不能离开会话半段的页面的听器会更改；其错误仍然会到达插件的日志。
    for (const listener of listeners)
      try {
        listener(state);
      } catch (error) {
        queueMicrotask(() => {
          throw error;
        });
      }
  };

  function load() {
    if (state.status === "running") return loading ?? Promise.resolve();
    if (state.status === "loading" && loading) return loading;
    const mine = ++epoch;
    loading = (async () => {
      update({ status: "loading", error: "" });
      let models;
      let saved;
      try {
        [models, saved] = await Promise.all([api.models.list(), api.request("storage.get", { key: MODEL_KEY }).catch(() => undefined)]);
      } catch (error) {
        if (mine === epoch) update({ status: "error", error: reason(error) });
        return;
      }
      let turns;
      let failure;
      // 谈话即使没有模型也能读到，所以仍然显示，并且可以被清除。
      try {
        turns = turnsOf(await api.assistant.history());
      } catch (error) {
        failure = error;
      }
      if (mine !== epoch) return;
      const wanted = picked !== undefined ? picked.model : saved;
      const model = models.some((item) => sameModel(item, wanted)) ? { provider: wanted.provider, id: wanted.id } : undefined;
      unreadable = !!failure;
      if (failure) update({ status: "error", error: reason(failure), turns: [], models, model });
      else update({ status: models.length ? "ready" : "no-model", turns, models, model });
    })();
    return loading;
  }

  async function send(text, { images } = {}) {
    if (state.status !== "ready") return undefined;
    const said = String(text ?? "").trim();
    // 这个消息的模型，在请求中命名，所以对照它检查的图像是它得到的。
    const model = state.using;
    const sent = model?.images && images?.length ? images : undefined;
    if (!said && !sent) return undefined;
    const prompt = typeof system === "function" ? system() : system;
    const run = (controller = new AbortController());
    let live = { role: "assistant", items: [] };
    update({ status: "running", error: "", turns: [...state.turns, { role: "user", text: said, ...(sent ? { images: sent.length } : {}) }], live });
    try {
      const result = await api.assistant.run(
        {
          text: said,
          ...(sent ? { images: sent } : {}),
          ...(prompt ? { system: String(prompt) } : {}),
          ...(model ? { model: { provider: model.provider, id: model.id } } : {}),
          ...(maxTokens ? { maxTokens } : {}),
        },
        {
          signal: run.signal,
          onEvent: (event) => {
            live = withEvent(live, event);
            update({ live });
          },
        },
      );
      live = ended(live, { text: result.text, stopped: result.stopped });
      return result;
    } catch (error) {
      live = ended(live, run.signal.aborted ? { stopped: "user" } : { error: reason(error) });
      return undefined;
    } finally {
      controller = undefined;
      update({ status: "ready", live: undefined, turns: [...state.turns, live] });
    }
  }

  return {
    get state() {
      return state;
    },
    /** 每次更改时都呼叫 `listener(state)`；返回一个停止它的函数。 */
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    load,
    send,
    stop() {
      controller?.abort();
    },
    async clear() {
      if (state.status === "running" || state.status === "loading") return;
      const before = state.status;
      // 清空时没有寄出任何东西，一载读还掉下读到的东西。
      const mine = ++epoch;
      update({ status: "loading" });
      try {
        await api.assistant.clear();
      } catch (error) {
        // 谈话还在，所以页面可以继续或再次清场。
        if (mine === epoch) update({ status: before, error: reason(error) });
        return;
      }
      if (mine !== epoch) return;
      if (unreadable || before === "error") {
        unreadable = false;
        update({ status: before, turns: [] });
        return load();
      }
      update({ status: before, turns: [], error: "" });
    },
    async setModel(model) {
      const chosen = model ? state.models.find((item) => sameModel(item, model)) : undefined;
      if (model && !chosen) throw new Error(`${model.provider}/${model.id} isn't one of the models set up`);
      picked = { model: chosen ? { provider: chosen.provider, id: chosen.id } : undefined };
      update({ model: picked.model });
      await api.request("storage.set", { key: MODEL_KEY, value: chosen ? { provider: chosen.provider, id: chosen.id } : null });
    },
  };
}

/** 应用的颜色符号，所以 `plugin-ui.css` 和页面与应用匹配。 */
function applyTheme({ tokens, appearance }) {
  const root = document.documentElement;
  for (const [name, value] of Object.entries(tokens ?? {}))
    if (/^--[a-z0-9-]{1,40}$/.test(name)) root.style.setProperty(name, value);
  if (appearance === "dark" || appearance === "light") root.dataset.appearance = appearance;
}
