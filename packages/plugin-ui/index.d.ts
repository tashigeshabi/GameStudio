export type PluginUiMethod =
  | "theme.get"
  | "project.info"
  | "storage.get"
  | "storage.set"
  | "selection.get"
  | "composer.fill"
  | "command.run"
  | "ui.toast"
  | "ui.confirm"
  | "browser.open"
  | "files.list"
  | "files.read"
  | "files.write"
  | "files.createFolder"
  | "files.move"
  | "files.delete"
  | "history.list"
  | "usage.get"
  | "net.fetch"
  | "context.set"
  | "models.list"
  | "models.complete"
  | "models.cancel"
  | "panel.open"
  | "assets.add"
  | "library.add"
  | "assistant.run"
  | "assistant.history"
  | "assistant.clear"
  | "media.models"
  | "media.generate"
  | "media.cancel";

/**
 * 应用向主机的 HTTPS 请求，插件在 `capabilities.network` 中的列表中不随行。一个方向调整会作为答案回来而不是被遵循，它会在30秒后放弃。
 */
export interface PluginUiFetch {
  url: string;
  method?: "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** 最多30岁。 */
  headers?: Record<string, string>;
  body?: string;
}

/** `net.fetch` 答案，其正文为最多 5 MB 的文本。 */
export interface PluginUiFetchResponse {
  status: number;
  statusText: string;
  url: string;
  /** 仅限内容类型，内容长度，etag，最后修改，位置和重试之后。 */
  headers: Record<string, string>;
  body: string;
}

/**
 * 将文本、文件或两者都放在作曲器中，用于具有 `composer` 功能的插件。个人发送它；页面永远无法。文本会跟随已经存在的内容；文件会加入已经附加的文件，限制与个人附加的文件相同。
 */
export interface PluginUiComposerFill {
  /** 最多两万个角色。 */
  text?: string;
  /** 最多10个档案。 */
  attachments?: Array<{ name: string; data: string | Blob; type?: string }>;
}

/** 轮次改变了项目的文件，从 `history.list` 到 `project.history` 能力。 */
export interface PluginHistoryTurn {
  conversation: { id: string; title: string };
  /** 消息发出时，作为 ISO 日期。 */
  at?: string;
  /** 那个人问的，切到2000个字符。 */
  message: string;
  changes: Array<{ path: string; kind: "added" | "modified" | "removed"; lines?: { added: number; removed: number } }>;
  /** 轮次的改变被带回了Undo。 */
  undone?: boolean;
}

/** 一天在项目中使用一个型号，从 `usage.get` 开始具有 `project.usage` 能力。 */
export interface PluginUsageRow {
  /** 当地历日 `YYYY-MM-DD`。 */
  date: string;
  provider: string;
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  turns: number;
  durationMs: number;
}

/** 显示一个在插件的 ID 下绘制的 tory。一个插件在 10 秒内显示最多 5 个。 */
export interface PluginUiToast {
  /** 最多500个角色。 */
  message: string;
  tone?: "default" | "success" | "danger";
}

/**
 * 询问应用绘制的对话框中的人，其内容是插件询问哪个；是否同意。无法显示无法询问的页面，一次一个问题等待，最多五分钟一个插件询问。
 */
export interface PluginUiConfirm {
  /** 最多200个角色。 */
  title: string;
  /** 最多1000个角色。 */
  message?: string;
  /** 同意按钮；最多40个字符。 */
  confirmLabel?: string;
}

/** 项目的文件或目录。 */
export interface PluginFileEntry {
  /** 相对项目，有前锋斜线。 */
  path: string;
  kind: "file" | "folder";
  /** 文件大小以字节表示。 */
  size?: number;
  /** 当它最后一次改变，作为一个 ISO 日期。 */
  modified: string;
  /** 一个媒体文件的类型，例如 `image/png`。 */
  mediaType?: string;
}

/**
 * 项目文件，为一个插件，其运算表要求 `project.files`： `read` 为前四， `write` 为所有人。
 * 路径与项目相对。
 * 隐藏的文件和目录都无法到达，一个页面无法更改项目文件，智能体指令或Canvas文档。
 * 每次对文件的更改都是一个人可以撤销的，所以一个页面只改变项目的快照所保存的（而不是 `.gitignore` 留下的）；一个空目录没有保存。
 * 智能体在项目中工作时拒绝更改，除非在清单的 `projectFiles` 下是 `write` 或 `delete`：即等待、立即读回，一旦智能体完成，就作为不可撤销的更改。
 */
export interface PluginFiles {
  /** 一个目录的条目，项目的根没有路径； `recursive` 跳过生成的目录，如 `node_modules`。 `truncated` 表示它停止了 10，000。 */
  list(path?: string, options?: { recursive?: boolean }): Promise<{ entries: PluginFileEntry[]; truncated: boolean }>;
  read(path: string): Promise<Blob>;
  text(path: string): Promise<string>;
  /** `<img>`， `<audio>` 或 `<video>` 的地址；完成后交给 `URL.revokeObjectURL`。 */
  url(path: string): Promise<string>;
  /** 创建或替换文件，并需要目录；最多200 MB。决定路径。 */
  write(path: string, contents: string | Blob | ArrayBuffer | ArrayBufferView): Promise<string>;
  /** 创建目录和它所需要的目录；解决其路径。 */
  createFolder(path: string): Promise<string>;
  /** 移动或重命名文件或目录，并拒绝替换任何内容。决定使用它的新路径。 */
  move(from: string, to: string): Promise<string>;
  /** 删除一个文件，或一个目录和其中的所有内容。 */
  delete(path: string): Promise<null>;
}

/** 工具的操作器除了输入之外，还能有什么效果呢？ */
export interface PluginToolCall {
  /** 呼叫者放弃时中止，如当人员停止智能体时中止。 */
  signal: AbortSignal;
  /** 显示呼叫的进行情况；最多每个2，000个字符。 */
  progress(message: string): void;
}

/**
 * 列表中的工具说这个面板答案（`contributes.tools[].panel`， API 2.3.5。）。智能体和插件的命令会调用它们；应用显示面板并按下它的页面，输入其计数符检查。
 */
export interface PluginTools {
  /**
   * 回答一个工具；处理器返回的，如 JSON，是它的结果，它扔出的是工具的错误。在页面处理前发出的一个呼叫，最多等待10秒。返回一个停止的函数。
   */
  handle(name: string, handler: (input: any, call: PluginToolCall) => unknown | Promise<unknown>): () => void;
}

/**
 * 人物在面板中看到的，对于一个具有 `composer` 能力的插件（API 2.35.0）：它在作曲中显示，在面板显示时，下一个消息会随身携带，除非被人物移除。
 */
export interface PluginContext {
  /** `label` 最多120个字符， `text` 最多8000个字符；一个新的替换最后一个字符。 */
  set(value: { label: string; text: string }): Promise<null>;
  clear(): Promise<null>;
}

/** 一个模型的人设置，从 `host.models.list()`。 */
export interface PluginModel {
  provider: string;
  id: string;
  name: string;
  /** 是否读取图像。 */
  images: boolean;
  /** 一个没有 `model` 的请求使用。 */
  default?: true;
}

export interface PluginModelMessage {
  role: "user" | "assistant";
  text: string;
  /**
   * 在用户信息中，对于一个 `images` 是 true 的模型： PNG， JPEG， WebP 或 GIF，最多在请求中为8，每个为5 MB。Send Blobs：base64文本需要它的 `type`，并且算入请求的2 MB 为 JSON。
   */
  images?: Array<{ data: Blob; type?: string } | { data: string; type: string }>;
}

/**
 * 一个对模型的要求（API 2.35.0），文本总共最多有20万个字符，最多有40个信息，是用户的最后一批。
 */
export interface PluginModelRequest {
  system?: string;
  messages: PluginModelMessage[];
  /** 询问 JSON，并将答案读为 `json`；如果不是 JSON，请求失败。 */
  json?: boolean;
  /** 1至8，192；2，048被忽略后，一个编码智能体的模型会自行设定。 */
  maxTokens?: number;
  /** `list()` 中的一个；被忽略时的默认模型。 */
  model?: { provider: string; id: string };
}

export interface PluginModelResult {
  text: string;
  json?: unknown;
  model: { provider: string; id: string };
  /** 手提箱读写，算在个人的用法上；0当一个编码智能体不说时。 */
  usage: { input: number; output: number };
  stopReason: "stop" | "length";
}

/**
 * 人物语言模型，用于具有 `models` 能力的插件（API 2.35.0）。
 * 每个请求都算在它们的使用上，并写在插件的日志中。
 * 请求只从面板显示时开始；隐藏它不会阻止运行的。
 * 一个插件最多有3个运行一次，每分钟30个，每个有2分钟。
 */
export interface PluginModels {
  list(): Promise<PluginModel[]>;
  /** `signal` 停止；页面关闭或重新加载也停止； */
  complete(request: PluginModelRequest, options?: { signal?: AbortSignal }): Promise<PluginModelResult>;
}

/** 助理使用的插件工具之一，以及它所回答的内容。 */
export interface PluginAssistantToolUse {
  id: string;
  name: string;
  input: unknown;
  result: string;
  error?: true;
}

/** 一个小组的助理谈话：人物的留言，以及每个助理的台阶。 */
export type PluginAssistantEntry =
  | { role: "user"; text: string; /** 有多少图像随它而来，它们没有保存。 */ images?: number; at: string }
  | { role: "assistant"; text: string; tools?: PluginAssistantToolUse[]; at: string };

/** 运行的进行方式：助手的文字一步步，然后是每一个它使用的工具和答案。 */
export type PluginAssistantEvent =
  | { type: "text"; text: string }
  | { type: "tool"; id: string; name: string; input: unknown }
  | { type: "tool.result"; id: string; name: string; result: string; error?: true };

export interface PluginAssistant {
  /**
   * 向助手表示 `text`，带有一个读取它们的模型的图像，一旦完成，就用它的最后文本解决。
   * 它使用插件的工具以它们显示的名称，最多每跑8步；每个工具调用是个人可以取消的改变，在项目智能体工作期间被拒绝。
   * 只在页面显示时才开始，一次在面板中运行一次。
   */
  run(
    request: { text: string; images?: Array<{ data: Blob | string; type?: string }>; system?: string; model?: { provider: string; id: string }; maxTokens?: number },
    options?: { signal?: AbortSignal; onEvent?: (event: PluginAssistantEvent) => void },
  ): Promise<{ text: string; model: { provider: string; id: string }; usage: { input: number; output: number }; steps: number; stopped?: "steps" | "length" }>;
  /** 谈话至今，最古老的第一。 */
  history(): Promise<PluginAssistantEntry[]>;
  /** 忘记了谈话，重新开始。 */
  clear(): Promise<null>;
  /**
   * 对话作为页面绘制（API 2.3。8.0）：拨打 `load()`，然后在每个更改上绘制 `state`。 `system` 可能是函数，调用每个消息，告诉助理小组显示什么。
   */
  session(options?: { system?: string | (() => string); maxTokens?: number }): PluginAssistantSession;
}

/** 助手的一步：它所说的，或者它所使用的工具，一旦 `done`，它的答案。 */
export type PluginAssistantItem =
  | { kind: "text"; text: string }
  | {
      kind: "tool";
      id: string;
      name: string;
      input: unknown;
      result?: string;
      error?: true;
      done: boolean;
      /** 运行在工具回复前就停止了。 */
      stopped?: true;
    };

/** 一人之信息，或助手之继之。 */
export type PluginAssistantTurn =
  | { role: "user"; text: string; /** 有多少影像随身而来。 */ images?: number }
  | {
      role: "assistant";
      items: PluginAssistantItem[];
      /** 为什么它早结束：页面停止了它，它采取了8步，或者模型撞到了它的长度。 */
      stopped?: "user" | "steps" | "length";
      /** 为什么跑步失败了？ */
      error?: string;
    };

export interface PluginAssistantSessionState {
  /**
   * `loading` 读了模型和对话，或澄清了它； `ready` 取了一个消息； `running` 回答一个； `no-model` 没有设置模型，虽然对话仍然显示（`load()` 又看）； `error` 读不出来，说 `error` 中为什么， `load()` 再次尝试，或者 `canClear` 时 `clear()`。
   */
  status: "loading" | "ready" | "running" | "no-model" | "error";
  /** 完成的轮次，最古老的第一。 */
  turns: PluginAssistantTurn[];
  /** 助手在跑的时候轮到他。 */
  live?: Extract<PluginAssistantTurn, { role: "assistant" }>;
  /** 那个人所设置的模型。 */
  models: PluginModel[];
  /** 被人选择的，保存在页面存储中作为 `assistant.model`；被忽略时的默认。 */
  model?: { provider: string; id: string };
  /** 模式中一个消息会去，在每一个请求中命名：选择的，否则默认为最后一个 `load()`。图像只在它的 `images` 是 true 时才会去。 */
  using?: PluginModel;
  /** 为什么它不能继续，或者为什么最后的清晰失败。 */
  error: string;
  /** `clear()` 是否有东西要忘记：轮次，或者一个无法阅读的谈话。 */
  canClear: boolean;
}

export interface PluginAssistantSession {
  readonly state: PluginAssistantSessionState;
  /** 在每个更改上调用状态的 `listener`；返回一个停止它的函数。 */
  subscribe(listener: (state: PluginAssistantSessionState) => void): () => void;
  /** 读模型和对话；后来再次看到模型自此建立或再次尝试。 */
  load(): Promise<void>;
  /**
   * 当 `status` 是 `ready` 时，向助手说 `text`，如果模型读取了 `images`；图像单独发出消息。解决运行结果，或者 undefined 不运行时，被停止或失败；轮次后说出哪个。
   */
  send(
    text: string,
    options?: { images?: Array<{ data: Blob | string; type?: string }> },
  ): Promise<Awaited<ReturnType<PluginAssistant["run"]>> | undefined>;
  /** 停止运行。 */
  stop(): void;
  /** 忘记了谈话，在无法阅读时又读了一遍。 */
  clear(): Promise<void>;
  /** 为后面的消息选择一个 `state.models`，或者默认没有模型；页面存储保存它。 */
  setModel(model?: { provider: string; id: string }): Promise<void>;
}

/**
 * 人物设置的图像或音频模型，从 `host.media.models()` 开始，需要什么：图像模型的 `aspectRatiosByResolution` (或 `resolutions`， `aspectRatios` )和 `supportsReferenceImage`；音频模型的 `produces`， `readsText`， `maxDurationSeconds` 等。
 */
export interface PluginMediaModel {
  provider: string;
  id: string;
  name: string;
  [option: string]: unknown;
}

export type PluginMediaRequest =
  | {
    media: "image";
    prompt: string;
    /** `media.models("image")` 中的一个；被忽略时的默认模型。 */
    model?: { provider: string; id: string };
    /** 要么一个人就够了另一个是模特儿最近的。 */
    resolution?: "512" | "1K" | "2K" | "4K";
    aspectRatio?: "1:1" | "2:3" | "3:2" | "3:4" | "4:3" | "4:5" | "5:4" | "9:16" | "16:9" | "21:9";
    /** 有多少图像，1 至 4；带有 `outputs` 或 `images`，给出分辨率或宽比。 */
    outputs?: 1 | 2 | 3 | 4;
    transparentBackground?: boolean;
    /** 最多16 PNG， JPEG 或 WebP 图像从，每个最多5 MB 的Blob，用于一个取用它们的模型。 */
    images?: Blob[];
    /** 模型的自身设置，因为它在 `media.models("image")` 中的 `params` 列出它们；被忽略，每个都取其默认值。 */
    params?: Record<string, string | number | boolean>;
  }
  | {
    media: "audio";
    /** 语音模型所讲的词，或对音效或音乐的描述。 */
    prompt: string;
    /** `media.models("audio")` 之一；被忽略时，为 `kind` 默认。 */
    model?: { provider: string; id: string };
    kind?: "speech" | "sound-effect" | "music";
    durationSeconds?: number;
    loop?: boolean;
    instrumental?: boolean;
    voiceId?: string;
  };

export interface PluginMedia {
  /** 人物的连接图像或音频模型，一个是没有 `model` 的要求使用。 */
  models(media: "image" | "audio", options?: { kind?: "speech" | "sound-effect" | "music" }): Promise<{ default?: { provider: string; id: string }; models: PluginMediaModel[] }>;
  /**
   * 制作图像或音频，可能花费人的费用；文件没有保存，所以 `assets.add` 之一保存它。仅在页面显示时，而不是插件构建器预览中；插件最多发出两次请求，最多10分钟。
   */
  generate(request: PluginMediaRequest, options?: { signal?: AbortSignal }): Promise<{
    model?: { provider: string; id: string };
    files: Array<{ name: string; type: string; data: Blob }>;
  }>;
}

export interface PluginUiHost {
  plugin: { id: string; version: string; panel: string };
  locale: "en" | "zh-CN";
  files: PluginFiles;
  tools: PluginTools;
  context: PluginContext;
  models: PluginModels;
  /**
   * 面板助手，与 `capabilities.models` ( API 2.35.0)：人物的模型，由应用在与这个插件自己的工具的循环中运行，它在这个计划中为这个面板保留的对话除了项目聊天之外。
   * 页面绘制；每一步都数到插件的模型限制。
   * 只有一个已安装的插件面板有一块。
   */
  assistant: PluginAssistant;
  /**
   * 人物形象和音频模型，与 `capabilities.media` ( API 2.38.0)一起，制作出应用自己一代人制作的方式。
   */
  media: PluginMedia;
  /**
   * 从一个目录导入项目中的 `.js` 或 `.mjs` 模块，如 `pixelfx/effects/ricochet.js`，即清单中的 `ui.projectModules` 名称（API 2.3.5。）。项目的 `.js` 或 `.mjs` 文件一旦更改，下一个导入负载，以及它现在导入的。
   */
  modules: { import<T = any>(path: string): Promise<T> };
  /**
   * 状态此面板在加载页面（API 2。3。3.5。） 之前打开，如要去哪儿； undefined 当它没有被赋予时。以后的打开会作为 `open` 事件来。
   */
  opened: unknown;
  panels: {
    /**
     * 显示插件自己的一个面板，这个面板包含，而这个页面显示（API 2。3.5。0）。最多有 16，000个字符的 `state` 、 JSON，它的页面会听到它：当它加载时为 `opened`，或者当它已经加载时为 `open` 事件。
     */
    open(panel: string, options?: { state?: unknown }): Promise<null>;
  };
  /**
   * 项目的素材，包括 `capabilities.library` ( API 2。3。3。8 )，页面放出它制作的东西而不是下载。每个文件都会像生成的那样进入项目媒体，并且看到一个祝酒词。
   */
  assets: {
    /**
     * 添加一个 PNG， JPEG 或 WebP 图像，声音，视频或3D 模型，最多为 200 MB，并按其类型命名，如 `ricochet.png`：文件保留自己的名称，除非给定一个。 `prompt`，最多为 1000 个字符，表示它来自什么。
     * 仅在页面显示时；一个插件最多一次添加2个，每分钟增加20个。
     * 解决项目中文件路径的问题。
     */
    add(file: Blob | File, options?: { name?: string; prompt?: string }): Promise<{ path: string; name: string; mediaType: "image" | "video" | "audio" | "model" }>;
  };
  /**
   * @deprecated 自 API 2.38.0起，当图书馆成为项目的素材时：使用 `assets`。被删除于 API 3.0.0。 `library.add` 以同样的方式增加了项目的素材，用 `id` 解决。
   */
  library: {
    /**
     * @deprecated 使用 `assets.add` 键。
     */
    add(file: Blob | File, options?: { name?: string; prompt?: string }): Promise<{ id: string; name: string; mediaType: "image" | "video" | "audio" | "model" }>;
  };
  request(method: "ui.toast", params: PluginUiToast): Promise<null>;
  request(method: "ui.confirm", params: PluginUiConfirm): Promise<boolean>;
  /** 在新的浏览器标签中打开一个 HTTP (S) 地址并显示面板。桌面项目页面；可见页面最多可在10秒内询问5次。不允许访问页面。 */
  request(method: "browser.open", params: { url: string }): Promise<null>;
  request(method: "composer.fill", params: PluginUiComposerFill): Promise<null>;
  /** 项目最新轮次，改变了文件，最新第一； `limit` 为1到100，被忽略后为20。 */
  request(method: "history.list", params?: { limit?: number }): Promise<{ turns: PluginHistoryTurn[] }>;
  request(method: "usage.get"): Promise<{ rows: PluginUsageRow[] }>;
  request(method: "net.fetch", params: PluginUiFetch): Promise<PluginUiFetchResponse>;
  request<T = unknown>(method: PluginUiMethod, params?: Record<string, unknown>): Promise<T>;
  /** 该应用的设计代号（`--color-surface`， `--text-md` ...），已经设置在 `:root` 上，并且外观也不错。 */
  on(event: "theme", listener: (theme: { tokens: Record<string, string>; appearance: "dark" | "light" }) => void): () => void;
  on(event: "visibility", listener: (value: { visible: boolean }) => void): () => void;
  /**
   * 某事改变了项目的文件，例如智能体，页面本身，或者在 OhMyGame。 `paths` 外的编辑器上，当应用知道时，它们就命名了它们，而 `truncated` 时，它发送的超过一次。
   */
  on(event: "files", listener: (value: { paths?: string[]; truncated?: boolean }) => void): () => void;
  /** 插件的其中一项命令，以其显示的 ID 运行时如何进行。 */
  on(event: "progress", listener: (value: { command: string; message: string }) => void): () => void;
  /** 命令从面板工具栏中运行完成；如果失败，它有 `error`。 */
  on(event: "command", listener: (value: { command: string; result?: unknown; error?: string }) => void): () => void;
  /** 面板在页面被加载时再次以状态打开，由命令，页面或插件的本地代码组成。 */
  on(event: "open", listener: (value: { state: unknown }) => void): () => void;
}

export function connect(): Promise<PluginUiHost>;
