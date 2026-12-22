import { parsePluginJson } from "./plugin-json.js";
import { isBrowserUrl } from "@/shared/contracts/browser.js";
import { Type, type Static } from "typebox";
import { Check, Errors } from "typebox/value";
import { AUDIO_KINDS, AUDIO_OUTPUT_FORMATS, AUDIO_SAMPLE_RATES, AUDIO_PROMPT_MAX_LENGTH } from "@/shared/media/audio.js";
import { MODEL_3D_MIN_POLYCOUNT, CUSTOM_MODEL_APIS, IMAGE_ASPECT_RATIOS, IMAGE_RESOLUTIONS, VIDEO_ASPECT_RATIOS, VIDEO_REFERENCE_MODES, VIDEO_RESOLUTIONS } from "@/shared/contracts/contracts.js";
import { MAX_CAPTURE_FRAME, PLUGIN_GAME_USE_INPUT, PLUGIN_GAME_USE_OPERATIONS, type PluginGameUseInput, type PluginGameUseOperation, type PluginGameUseSpec } from "@/shared/preview/playtest.js";
import { isNewerPluginVersion, isPluginVersion } from "./plugins.js";
import { IMAGE_NODE_PARAM_NAMES } from "@/shared/canvas/canvas-node-params.js";
import { hasSettingsStatusCommand } from "./plugin-settings.js";
import { PREVIEW_FILTER_COLOR_SPACES, PREVIEW_FILTER_MAX_COEFFICIENT } from "@/shared/preview/preview-filter.js";
import { GAMEPAD_BUTTONS, GAMEPAD_STICKS, KEY_CODE_PATTERN, STICK_DIRECTIONS } from "@/shared/preview/preview-input.js";
import { PLUGIN_UI_MAJORS, PLUGIN_UI_PREVIEW_MAJORS } from "./plugin-ui-versions.js";
import { compileWhen } from "./plugin-when.js";
import { PLUGIN_HOOKS, PLUGIN_INSTRUCTIONS_MAX_CHARS } from "./plugin-hooks.js";
import { panelStateIssue } from "./plugin-panel-state.js";

// `.ohmygame-plugin/plugin.json` 显示的插件，安装时不运行任何插件代码而读取。下面的 TypeBox 计划是已发布的 JSON Schema( `schemas/plugin-2.json` )的来源， `validatePluginManifest` 添加了一个计划不能表达的规则。

/** 在网站中，从寄存器的 `main` 分支服务 `schemas/`，因此发布更新。 */
export const PLUGIN_MANIFEST_SCHEMA_URL =
  "https://www.ohmygame.ai/schema/plugin-2.json";
/** 插件 API 此主机工具；显示它们所需要的范围。 */
export const PLUGIN_HOST_API_VERSION = "2.39.0";

/** 包内有 `./path`，没有 `..` 段或背鞭。 */
const RelativePath = (pattern = "") =>
  Type.String({
    pattern: `^\\./(?!\\.\\.(?:/|$))(?!.*/\\.\\.(?:/|$))[^\\\\]+${pattern}$`,
    minLength: 3,
    maxLength: 500,
  });
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const Slug = Type.String({
  pattern: SLUG.source,
  maxLength: 64,
});
/** 值是否是一个id 是一个表，给出它的面板，命令和类似。 */
export function isSlug(value: unknown): value is string {
  return typeof value === "string" && value.length <= 64 && SLUG.test(value);
}
const CamelId = Type.String({
  pattern: "^[a-z][a-zA-Z0-9]*$",
  maxLength: 64,
});
const SnakeId = Type.String({
  pattern: "^[a-z][a-z0-9_]*$",
  maxLength: 64,
});
const PLUGIN_DISPLAY_NAME_MAX = 80;
export function pluginDisplayNameIssue(name: string): string | undefined {
  if (!name || name.trim() !== name || /[\r\n\u0085\u2028\u2029]/u.test(name) || [...name].length > PLUGIN_DISPLAY_NAME_MAX)
    return "displayName must be a single line of 1 to " + PLUGIN_DISPLAY_NAME_MAX + " characters without surrounding whitespace";
  return undefined;
}

/** 在 UI 中显示：字面文本，或插件的本地端的 `%key%`。 */
const Text = (maxLength = 200) => Type.String({ minLength: 1, maxLength });
const HttpsUrl = Type.String({ pattern: "^https://[^\\s]+$", maxLength: 500 });
const Icon = RelativePath("\\.(?:svg|png|webp)");
const VersionRange = Type.String({
  pattern: "^(?:\\^|~|>=)?(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)$",
  description: "An exact version, or ^x.y.z, ~x.y.z or >=x.y.z",
});
const When = Type.String({ minLength: 1, maxLength: 300 });
/**
 * 项目相对路径的一个段：没有 `.` 或 `..`，没有驱动字母，背鞭，通配符或控制字符。
 */
const PROJECT_PATH_SEGMENT =
  "(?!\\.\\.?(?:/|$))[A-Za-z0-9._@+-][A-Za-z0-9._@+ -]*";

/**
 * 插件帮助什么，按插件页面的顺序列出它们。应用会留下一个它不知道的类别，因此新程序不会阻止一个旧的应用添加插件。
 */
export const PLUGIN_CATEGORIES = [
  // 开始游戏，智能体及其模型，创造素材，塑造游戏，建造和测试游戏，运输游戏，以及其它游戏。
  "engine",
  "templates",
  "agent",
  "provider",
  "gateway",
  "art",
  "3d",
  "audio",
  "video",
  "design",
  "story",
  "workflow",
  "testing",
  "publishing",
  "online",
  "integration",
  "theme",
  "learning",
] as const;
export type PluginCategory = (typeof PLUGIN_CATEGORIES)[number];

/** 最大媒体适配器脚本一个提供者可能拥有。 */
export const PLUGIN_MEDIA_ADAPTER_MAX_BYTES = 512 * 1024;

/** 插件可能命名多少个关键字，以及每个关键字可能要多长时间。 */
export const PLUGIN_KEYWORDS_MAX = 8;
export const PLUGIN_KEYWORD_MAX_LENGTH = 30;

/** 插件可以显示多少截图，以及每个文件可能有多大。 */
export const PLUGIN_SCREENSHOTS_MAX = 6;
export const PLUGIN_SCREENSHOT_MAX_BYTES = 1024 * 1024;

export const PLUGIN_SLOTS = [
  "home.starters",
  "project.menu",
  "project.toolbar",
  "project.publish",
  "project.layout",
  "panel.toolbar",
  "composer.add",
  "composer.slash",
  "canvas.add",
  "canvas.node",
  "game.more",
  "game.start",
] as const;

/** 主题可能设置的颜色符号；其他所有符号都来自它们。Name。 */
export const THEME_TOKENS = [
  ...Array.from({ length: 13 }, (_, index) => `--gray-${index}`),
  "--color-accent",
  "--color-on-accent",
  "--color-grid-dot",
  ...[
    "audio",
    "code",
    "data",
    "doc",
    "image",
    "model",
    "video",
    "danger",
    "success",
    "warning",
  ].map((hue) => `--hue-${hue}`),
  ...["comment", "keyword", "number", "string"].map(
    (token) => `--syntax-${token}`,
  ),
] as const;

const Literals = <const T extends string>(values: readonly T[]) =>
  Type.Union(values.map((value) => Type.Literal(value)));

const ConfigurationField = Type.Object(
  {
    type: Type.Union([Type.Literal("text"), Type.Literal("secret"), Type.Literal("path"), Type.Literal("boolean"), Type.Literal("select"), Type.Literal("json")]),
    title: Text(),
    description: Type.Optional(Text(500)),
    required: Type.Optional(Type.Boolean()),
    default: Type.Optional(Type.Union([Type.String(), Type.Boolean()])),
    options: Type.Optional(
      Type.Array(Type.String({ minLength: 1 }), {
        minItems: 1,
        uniqueItems: true,
      }),
    ),
  },
  { additionalProperties: false },
);

const Capabilities = Type.Object(
  {
    native: Type.Optional(Type.Boolean()),
    "project.selection": Type.Optional(Type.Boolean()),
    "project.files": Type.Optional(Literals(["read", "write"])),
    composer: Type.Optional(Type.Boolean()),
    /** 页面读取了项目的转折，从而更改了文件。 */
    "project.history": Type.Optional(Type.Boolean()),
    /** 页面阅读了项目的对话内容。 */
    "project.usage": Type.Optional(Type.Boolean()),
    agent: Type.Optional(Type.Boolean()),
    /**
     * 原生代码可以像智能体的 game_use 那样玩项目游戏（API 2.3.0），原生代码是信任的；这询问了人物，它并不包含忽略它的插件。
     */
    game: Type.Optional(Type.Boolean()),
    /** 全应用本地会话访问和持续激活（API 2.5.0）。 */
    sessions: Type.Optional(Type.Boolean()),
    /**
     * 页面和本地代码询问所设置的人的语言模型，这算他们使用每个提供者（API 2.35.0）。
     */
    models: Type.Optional(Type.Boolean()),
    /**
     * 页面用所设置的模型制作图像和音频，这可能花费它们（API 2.3.8.0）。
     */
    media: Type.Optional(Type.Boolean()),
    /** 页面添加了它们制作的文件到项目的媒体上（API 2.3.5。 */
    library: Type.Optional(Type.Boolean()),
    network: Type.Optional(
      Type.Array(
        Type.String({ pattern: "^[a-z0-9.-]+(?::\\d+)?$", maxLength: 253 }),
        { minItems: 1, maxItems: 30, uniqueItems: true },
      ),
    ),
    secrets: Type.Optional(Type.Boolean()),
    processes: Type.Optional(
      Type.Array(
        Type.String({
          pattern: "^[a-zA-Z0-9][a-zA-Z0-9._-]*$",
          maxLength: 100,
        }),
        { minItems: 1, maxItems: 30, uniqueItems: true },
      ),
    ),
  },
  { additionalProperties: false },
);

const ProjectType = Type.Object(
  {
    id: Slug,
    title: Text(),
    description: Type.Optional(Text(500)),
    icon: Type.Optional(Icon),
    /**
     * 该类型在其Home卡和新项目对话框的横幅（API 2.3。8）：一条 PNG， JPEG 或 WebP，最高显示截图大小限制，显示为 2：1，并裁剪为填充。如果没有一个，插件的图标就站在那里。
     */
    cover: Type.Optional(RelativePath("\\.(?:png|jpe?g|webp)")),
    template: Type.Optional(RelativePath("/?")),
    recognize: Type.Optional(
      Type.Object(
        {
          files: Type.Array(
            Type.String({
              pattern: `^${PROJECT_PATH_SEGMENT}(?:/${PROJECT_PATH_SEGMENT})*$`,
              maxLength: 200,
              description: "A file path relative to the project root",
            }),
            { minItems: 1, maxItems: 10, uniqueItems: true },
          ),
        },
        { additionalProperties: false },
      ),
    ),
    preview: Literals(["web", "web-build", "native"]),
    playtest: Type.Optional(Literals(["web"])),
    gameUse: Type.Optional(
      Type.Object(
        {
          operations: Type.Array(Literals<PluginGameUseOperation>(PLUGIN_GAME_USE_OPERATIONS), {
            minItems: 1,
            uniqueItems: true,
          }),
          input: Type.Optional(
            Type.Array(Literals<PluginGameUseInput>(PLUGIN_GAME_USE_INPUT), {
              minItems: 1,
              uniqueItems: true,
            }),
          ),
          maxFrame: Type.Optional(
            Type.Integer({ minimum: 1, maximum: MAX_CAPTURE_FRAME }),
          ),
        },
        {
          additionalProperties: false,
          description:
            "A \"native\" type's game that game_use can open through the plugin's gameUse hook: the operations besides open and close it supports, the input act takes, and the highest frame captureFrame may ask for",
        },
      ),
    ),
    ready: Type.Optional(
      Type.Object(
        {
          command: Slug,
          panel: Slug,
        },
        {
          additionalProperties: false,
          description:
            "Before a prompt is sent in a project of this type, the app runs this native command (no input), which returns { ready, message? }; when not ready, the prompt waits and the panel opens. A message of the form %key% is looked up in the plugin's locale files",
        },
      ),
    ),
    panels: Type.Optional(
      Type.Array(Type.String({ minLength: 1, maxLength: 100 }), {
        minItems: 1,
        uniqueItems: true,
      }),
    ),
  },
  { additionalProperties: false },
);

/** 本地呼叫或 MCP 请求在取消前可能运行多长时间；未设定时为60秒。 */
const TimeoutSeconds = Type.Integer({ minimum: 1, maximum: 3600 });

const Tool = Type.Object(
  {
    name: SnakeId,
    description: Type.String({ minLength: 1, maxLength: 1000 }),
    input: RelativePath("\\.json"),
    output: Type.Optional(RelativePath("\\.json")),
    timeoutSeconds: Type.Optional(TimeoutSeconds),
    /**
     * 页面回答此工具的面板，而不是本地条目（API 2.3.5。）。应用在页面回答时显示面板。
     */
    panel: Type.Optional(Slug),
  },
  { additionalProperties: false },
);

const HexColor = Type.String({ pattern: "^#[0-9a-fA-F]{6}$" });

const CommandRun = Type.Union([
  Type.Object(
    {
      prompt: Type.String({ minLength: 1, maxLength: 4000 }),
      skill: Type.Optional(Slug),
      insert: Type.Optional(Type.Boolean()),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    { tool: SnakeId, input: Type.Optional(Type.Unknown()) },
    { additionalProperties: false },
  ),
  Type.Object(
    // `state` 是其页面所听到的以（API 2.35.0）打开的。
    { openPanel: Slug, state: Type.Optional(Type.Unknown()) },
    { additionalProperties: false },
  ),
  Type.Object(
    { openSettings: Type.Literal(true) },
    { additionalProperties: false },
  ),
  Type.Object({ url: HttpsUrl }, { additionalProperties: false }),
  Type.Object(
    {
      native: CamelId,
      input: Type.Optional(RelativePath("\\.json")),
      timeoutSeconds: Type.Optional(TimeoutSeconds),
      changesFiles: Type.Optional(
        Type.Boolean({
          description:
            "false when the command never changes project files, such as a status check: it then runs during a turn and keeps no Undo",
        }),
      ),
      build: Type.Optional(
        Type.Literal("web", {
          description:
            "The app builds the game's web package first and gives the command its folder, as for Export web build",
        }),
      ),
    },
    { additionalProperties: false },
  ),
]);

const Command = Type.Object(
  {
    id: Slug,
    title: Text(),
    icon: Type.Optional(Icon),
    slash: Type.Optional(Slug),
    run: CommandRun,
    slots: Type.Optional(
      Type.Array(
        Type.Object(
          { slot: Literals(PLUGIN_SLOTS), when: Type.Optional(When) },
          { additionalProperties: false },
        ),
        { minItems: 1, maxItems: 10 },
      ),
    ),
  },
  { additionalProperties: false },
);

/** 画布节点的输入接受什么，或者它的输出会是什么。 */
export const CANVAS_NODE_MEDIA = ["image", "text", "audio", "video", "model"] as const;
export const CANVAS_NODE_MAX_INPUTS = 8;
/** 大多数设置显示屏节点或媒体模式声明。 */
export const PLUGIN_MAX_PARAMS = 16;
const ParamOptionValue = Type.String({ minLength: 1, maxLength: 200 });
/**
 * 画布节点或媒体模型展示的设置项，可以是文本、数字、开关或选项。选项可以直接使用值，也可以使用 API 2.38 支持的 `{ value, title }`，展示标题并提交对应值。
 */
const PluginParam = Type.Object(
  {
    type: Literals(["text", "number", "boolean", "select"]),
    title: Text(),
    description: Type.Optional(Text(500)),
    default: Type.Optional(
      Type.Union([Type.String({ maxLength: 4000 }), Type.Number(), Type.Boolean()]),
    ),
    options: Type.Optional(
      Type.Array(
        Type.Union([
          ParamOptionValue,
          Type.Object({ value: ParamOptionValue, title: Text() }, { additionalProperties: false }),
        ]),
        { minItems: 1, maxItems: 50 },
      ),
    ),
    minimum: Type.Optional(Type.Number()),
    maximum: Type.Optional(Type.Number()),
  },
  { additionalProperties: false },
);
export type PluginParamDefinition = Static<typeof PluginParam>;
const PluginParams = Type.Record(
  Type.String({ pattern: "^[a-z][a-zA-Z0-9]{0,63}$" }),
  PluginParam,
  { additionalProperties: false },
);

/** 选项的值：选项本身，或其 `value`。 */
export function pluginParamOptionValue(option: string | { value: string }): string {
  return typeof option === "string" ? option : option.value;
}

/** 设置有什么不对超越他们的计划，作为[路径在设置，消息]。 */
export function pluginParamIssues(params: Record<string, PluginParamDefinition>): Array<[string, string]> {
  const issues: Array<[string, string]> = [];
  const entries = Object.entries(params);
  if (entries.length > PLUGIN_MAX_PARAMS) issues.push(["", `at most ${PLUGIN_MAX_PARAMS} settings`]);
  for (const [key, param] of entries) {
    // 棋盘会保存在普通对象中的设置，因为这些名称已经被取走了。
    if (key in Object.prototype) issues.push([`/${key}`, `${key} is a reserved name`]);
    const at = `/${key}`;
    if (param.type === "select") {
      const values = param.options?.map(pluginParamOptionValue);
      if (!values) issues.push([`${at}/options`, "a select needs options"]);
      else {
        if (new Set(values).size !== values.length) issues.push([`${at}/options`, "has an option twice"]);
        if (param.default !== undefined && !values.includes(String(param.default)))
          issues.push([`${at}/default`, "must be one of the options"]);
      }
    } else if (param.options) issues.push([`${at}/options`, "only a select has options"]);
    if ((param.minimum !== undefined || param.maximum !== undefined) && param.type !== "number")
      issues.push([at, "only a number has a minimum or maximum"]);
    if (param.minimum !== undefined && param.maximum !== undefined && param.minimum > param.maximum)
      issues.push([`${at}/minimum`, "must not be more than the maximum"]);
    const expected = param.type === "boolean" ? "boolean" : param.type === "number" ? "number" : "string";
    if (param.default !== undefined && typeof param.default !== expected)
      issues.push([`${at}/default`, `must be a ${expected}`]);
    else if (typeof param.default === "number" && ((param.minimum !== undefined && param.default < param.minimum) || (param.maximum !== undefined && param.default > param.maximum)))
      issues.push([`${at}/default`, "must be within the minimum and maximum"]);
  }
  return issues;
}

/**
 * 一个节点插件添加到“素材控制”中：它需要什么，它显示的设置，以及它的原生代码从中产生什么。
 */
const CanvasNode = Type.Object(
  {
    id: Slug,
    title: Text(),
    description: Type.Optional(Text(500)),
    inputs: Type.Optional(
      Type.Array(
        Type.Object(
          {
            id: CamelId,
            title: Text(),
            accepts: Literals(CANVAS_NODE_MEDIA),
            multiple: Type.Optional(Type.Boolean()),
            optional: Type.Optional(Type.Boolean()),
          },
          { additionalProperties: false },
        ),
        { maxItems: CANVAS_NODE_MAX_INPUTS },
      ),
    ),
    params: Type.Optional(PluginParams),
    output: Literals(CANVAS_NODE_MEDIA),
    run: Type.Object(
      { native: CamelId, timeoutSeconds: Type.Optional(TimeoutSeconds) },
      { additionalProperties: false },
    ),
  },
  { additionalProperties: false },
);

export const ASSET_SOURCE_MEDIA = ["image", "video", "audio", "model"] as const;

/**
 * 素材面板浏览媒体的地方，如自由素材站点，显示为此项目旁边的标签。它的 `search` 和 `fetch` 是本地命令处理器（API 2.5。0）。
 */
const AssetSource = Type.Object(
  {
    id: Slug,
    title: Text(60),
    description: Type.Optional(Text(500)),
    media: Type.Array(Literals(ASSET_SOURCE_MEDIA), { minItems: 1, uniqueItems: true }),
    search: CamelId,
    fetch: CamelId,
    timeoutSeconds: Type.Optional(TimeoutSeconds),
    /**
     * 面板会再次显示浏览时间（没有搜索字词，按类型） 多久而不询问插件；0 永远不要。当被忽略时，十分钟（无搜索字词）。 API 2.35.0）。
     */
    cacheSeconds: Type.Optional(Type.Integer({ minimum: 0, maximum: 86_400 })),
    /**
     * 它自己浏览的方法，在这个顺序中显示为一行选择，以代替媒体种类；第一组是首先选择的， `search` 得到的是被选为 `collection` ( API 2.35.0.)的。
     */
    collections: Type.Optional(Type.Array(
      Type.Object({ id: Slug, title: Text(40) }, { additionalProperties: false }),
      { minItems: 2, maxItems: 12 },
    )),
  },
  { additionalProperties: false },
);

/** 浏览器面板的新tab页面上的一个站点，以插件名称命名（API 2.5.0）。 */
const BrowserShortcut = Type.Object(
  {
    id: Slug,
    title: Text(60),
    url: HttpsUrl,
  },
  { additionalProperties: false },
);

const SettingsRow = Type.Union([
  Type.Object({ field: CamelId }, { additionalProperties: false }),
  Type.Object(
    {
      title: Text(),
      description: Type.Optional(Text(500)),
      action: Type.Object({ command: Slug }, { additionalProperties: false }),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    { widget: Literals(["status", "accounts", "quota"]) },
    { additionalProperties: false },
  ),
]);

const Settings = Type.Object(
  {
    section: Type.Optional(Literals(["agents", "providers"])),
    groups: Type.Array(
      Type.Object(
        {
          title: Type.Optional(Text()),
          rows: Type.Array(SettingsRow, { minItems: 1, maxItems: 30 }),
        },
        { additionalProperties: false },
      ),
      { minItems: 1, maxItems: 10 },
    ),
  },
  { additionalProperties: false },
);

const ThemeValues = Type.Record(
  Type.String({ pattern: "^--[a-z0-9-]{1,40}$" }),
  Type.String({ minLength: 1, maxLength: 100 }),
  { additionalProperties: false },
);

const Theme = Type.Object(
  {
    id: Slug,
    title: Text(),
    dark: Type.Optional(ThemeValues),
    light: Type.Optional(ThemeValues),
  },
  { additionalProperties: false },
);

/**
 * 应用如何在请求中添加提供者的键，其媒体适配器标记为 `auth: true`：在信头中，带有像 `Bearer` 这样的方案，或者作为查询参数。适配器从未看到键。
 */
const MediaAuth = Type.Union([
  Type.Object(
    {
      header: Type.String({ pattern: "^[A-Za-z][A-Za-z0-9-]{0,63}$" }),
      scheme: Type.Optional(Type.String({ pattern: "^[A-Za-z][A-Za-z0-9-]{0,31}$" })),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    { query: Type.String({ pattern: "^[A-Za-z][A-Za-z0-9_-]{0,63}$" }) },
    { additionalProperties: false },
  ),
]);

/**
 * 每个媒体模型都有：它的ID和标题，对于一个适配器列表（`discoverModels`）一个简短的描述来找到它。 `data` 是适配器自己的，最多4 KB 作为 JSON，还给 `input.modelData`，比如该模型需要的供应商的哪些字段（API 2.5.0）。
 */
const MEDIA_MODEL_COMMON = {
  id: Type.String({ minLength: 1, maxLength: 200 }),
  title: Type.Optional(Text()),
  description: Type.Optional(Text(500)),
  data: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
};
/** 模型的 `data` 最多可能持有，作为 JSON。 */
export const PLUGIN_MEDIA_MODEL_DATA_MAX_CHARACTERS = 4096;

/** API 2.27：返回源大小的 PNG α，用于主机拥有的背景清除。 */
const MediaImageBackgroundRemoval = Type.Object(MEDIA_MODEL_COMMON, { additionalProperties: false });
export type PluginImageBackgroundRemoval = Static<typeof MediaImageBackgroundRemoval>;

const MediaImageModel = Type.Object(
  {
    ...MEDIA_MODEL_COMMON,
    resolutions: Type.Array(Literals(IMAGE_RESOLUTIONS), { uniqueItems: true }),
    aspectRatios: Type.Array(Literals(IMAGE_ASPECT_RATIOS), { uniqueItems: true }),
    /** API 2.31：当工作流程拥有此维时， false；其选择必须是空的。 */
    supportsResolution: Type.Optional(Type.Boolean()),
    supportsAspectRatio: Type.Optional(Type.Boolean()),
    /** 请求可能传递多少照片，0不传递。 */
    maxReferenceImages: Type.Optional(Type.Integer({ minimum: 0, maximum: 16 })),
    /** API 2.30：请求需要多少图片，默认为0。 */
    minReferenceImages: Type.Optional(Type.Integer({ minimum: 0, maximum: 16 })),
    /** API 2.30：一个参考图片到达适配器时最长的一面；较大的一面缩小。 */
    maxReferenceImageDimension: Type.Optional(Type.Integer({ minimum: 16, maximum: 4096 })),
    /** API 2.33：适配器可以使用参考图像作为主题，无需文本。 */
    promptOptionalWithReference: Type.Optional(Type.Literal(true)),
    /** API 2.34：多种输出由主机组成的订购动画帧。 */
    animationFrames: Type.Optional(Type.Literal(true)),
    /** API 2.38：设置模型下显示的节点，以 `params` 发送。 */
    params: Type.Optional(PluginParams),
    /** API 2.38：每个参考图片的用途，顺序，如起始帧。 */
    referenceImageLabels: Type.Optional(Type.Array(Text(), { minItems: 1, maxItems: 16 })),
  },
  { additionalProperties: false },
);

const MediaVideoModel = Type.Object(
  {
    ...MEDIA_MODEL_COMMON,
    /** 长得短得快。 */
    durations: Type.Array(Type.Integer({ minimum: 1, maximum: 30 }), { minItems: 1, maxItems: 30, uniqueItems: true }),
    resolutions: Type.Array(Literals(VIDEO_RESOLUTIONS), { minItems: 1, uniqueItems: true }),
    aspectRatios: Type.Array(Literals(VIDEO_ASPECT_RATIOS), { minItems: 1, uniqueItems: true }),
    /** 最多30张参考图片（API 2.8），0为无；帧模式仍最多需要两张。 */
    maxReferenceImages: Type.Optional(Type.Integer({ minimum: 0, maximum: 30 })),
    /**
     * 它如何使用这些图片： `frame` 用作第一个（和最后一个）框， `reference` 用作要遵循的外观。第一个是默认。
     */
    referenceModes: Type.Optional(Type.Array(Literals(VIDEO_REFERENCE_MODES), { minItems: 1, uniqueItems: true })),
    /** 带有图像引用的比值；默认为 aspectRatios。 API 2.7。 */
    imageAspectRatios: Type.Optional(Type.Array(Literals(VIDEO_ASPECT_RATIOS), { minItems: 1, uniqueItems: true })),
    /** 与 first/last 帧比；超过 imageAspectRatios。 API 2.7。 */
    frameAspectRatios: Type.Optional(Type.Array(Literals(VIDEO_ASPECT_RATIOS), { minItems: 1, uniqueItems: true })),
  },
  { additionalProperties: false },
);

const MediaAudioRates = Type.Optional(Type.Array(Type.Union(AUDIO_SAMPLE_RATES.map(rate => Type.Literal(rate))), { minItems: 1, uniqueItems: true }));
const MediaAudioModel = Type.Object(
  {
    ...MEDIA_MODEL_COMMON,
    /** 其造诣： `speech`， `sound-effect`， `music`。 */
    kinds: Type.Array(Literals(AUDIO_KINDS), { uniqueItems: true }),
    /** API 2。20：将主机拥有的音频文件转换成文本；类型可能随后为空。 */
    transcribes: Type.Optional(Type.Boolean()),
    /** 用声音逐字逐句地说出迅速的单词，而不是按照描述来说。 */
    readsText: Type.Optional(Type.Boolean()),
    /** API 2.22：接受自定义扬声器，包括用于即时定向音频。 */
    speaker: Type.Optional(Type.Boolean()),
    /** 共享控件；只有已声明的选项才传递给适配器。 */
    pitch: Type.Optional(Type.Boolean()),
    volume: Type.Optional(Type.Boolean()),
    style: Type.Optional(Type.Boolean()),
    ssml: Type.Optional(Type.Boolean()),
    /** 共享的 TTS 选项：克隆语音，发音，方言，计时和比特率。 */
    speechOptions: Type.Optional(Type.Boolean()),
    /** 声音，它说话，第一个默认。 */
    voices: Type.Optional(
      Type.Array(
        Type.Object(
          { id: Type.String({ minLength: 1, maxLength: 200 }), name: Text() },
          { additionalProperties: false },
        ),
        { minItems: 1, maxItems: 500 },
      ),
    ),
    /** 它能制作的文件； `mp3` 被忽略时。 */
    formats: Type.Optional(Type.Array(Literals(AUDIO_OUTPUT_FORMATS), { minItems: 1, uniqueItems: true })),
    /** API 2.25：此模式接受的清晰通道计数；未设定仅指提供者选择。 */
    channels: Type.Optional(Type.Array(Type.Union([Type.Literal(1), Type.Literal(2)]), { minItems: 1, uniqueItems: true })),
    /** API 2.17：共享-50...100比例的语文选择和语音率。 */
    languages: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 40 }), { minItems: 1, maxItems: 200, uniqueItems: true })),
    speedRange: Type.Optional(Type.Tuple([Type.Integer({ minimum: -50, maximum: 100 }), Type.Integer({ minimum: -50, maximum: 100 })])),
    /** API 2.17：支持每种申报产出格式的费率。 */
    sampleRatesByFormat: Type.Optional(Type.Object({ mp3: MediaAudioRates, wav: MediaAudioRates, ogg_opus: MediaAudioRates }, { additionalProperties: false, minProperties: 1 })),
    maxTextCharacters: Type.Optional(Type.Integer({ minimum: 1, maximum: AUDIO_PROMPT_MAX_LENGTH })),
    minDurationSeconds: Type.Optional(Type.Number({ minimum: 0.1, maximum: 600 })),
    maxDurationSeconds: Type.Optional(Type.Number({ minimum: 0.1, maximum: 600 })),
    /** 问起音乐时不带声响。 */
    instrumental: Type.Optional(Type.Boolean()),
    /** 音频在被问及时会无缝循环。 */
    loop: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);

const Media3DModel = Type.Object(
  {
    ...MEDIA_MODEL_COMMON,
    /** `text`：从一个提示； `image`：从对象的照片。 */
    operations: Type.Array(Type.Union([Type.Literal("text"), Type.Literal("image")]), { minItems: 1, uniqueItems: true }),
    /** 现有的操作控制和验证；插件仍然拥有所有供应商 HTTP。 */
    optionProfile: Type.Optional(Type.Union([Type.Literal("meshy"), Type.Literal("tripo"), Type.Literal("hyper3d")])),
    /** 如果自定义版本再次提高限制， maxReferenceImages 以外的标签将保留可用。 */
    referenceImageLabels: Type.Optional(Type.Array(Text(), { minItems: 1, maxItems: 8 })),
    estimatedCredits: Type.Optional(Type.Number({ minimum: 0 })),
    defaults: Type.Optional(Type.Object({ texture: Type.Boolean(), pbr: Type.Boolean() }, { additionalProperties: false })),
    /** 适配器自有生成模式，由可选模式编辑器曝光（API 2.16）。 */
    modelSettings: Type.Optional(Type.Object({
      imageOperation: Type.Union([Type.Literal("image-to-3d"), Type.Literal("multi-image-to-3d")]),
      modelType: Type.Union([Type.Literal("standard"), Type.Literal("smart-topology")]),
    }, { additionalProperties: false })),
    /** `image` 请求对象的视图可能通过，第一个是前方；一个是被忽略的。 */
    maxReferenceImages: Type.Optional(Type.Integer({ minimum: 1, maximum: 8 })),
    /** 三角形计算它需要；一个大小为一的模型，大小为分钟，最大和默认相同。 */
    polycount: Type.Object(
      {
        min: Type.Integer({ minimum: MODEL_3D_MIN_POLYCOUNT, maximum: 2_000_000 }),
        max: Type.Integer({ minimum: MODEL_3D_MIN_POLYCOUNT, maximum: 2_000_000 }),
        default: Type.Integer({ minimum: MODEL_3D_MIN_POLYCOUNT, maximum: 2_000_000 }),
        /** 算上画布报价；被忽略时单独默认值。 */
        presets: Type.Optional(Type.Array(Type.Integer({ minimum: MODEL_3D_MIN_POLYCOUNT, maximum: 2_000_000 }), { maxItems: 10, uniqueItems: true })),
      },
      { additionalProperties: false },
    ),
    /** 问时画模型。 */
    texture: Type.Optional(Type.Boolean()),
    /** 问起时会制作 PBR 材料。 */
    pbr: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);

/** 处理在生成模型的可见度之外保持独立可用。 API 2.11。 */
const Media3DProcessing = Type.Object(
  { ...Type.Omit(Media3DModel, ["modelSettings"]).properties, operations: Type.Array(Type.Union([Type.Literal("retexture"), Type.Literal("remesh"), Type.Literal("animate")]), { minItems: 1, uniqueItems: true }),
    animationSourceAxis: Type.Optional(Type.Literal("+Z")) },
  { additionalProperties: false },
);
export type PluginMediaProcessingModel = Static<typeof Media3DProcessing>;

/**
 * 适配器的 `models` 步骤列出了更多的卖家的型号，由此人在Sets中打开；这里的型号默认在（API 2.5.0）。
 */
const DiscoverModels = Type.Optional(Type.Boolean());

/** 请求需要多长时间，包括下载，几分钟内。 */
const MaxMinutes = Type.Integer({ minimum: 1, maximum: 120 });
/** 宣布非秘密环境被一个持久的一代人所控制。 */
const MediaConfiguration = Type.Optional(Type.Array(CamelId, { minItems: 1, maxItems: 16, uniqueItems: true }));

/**
 * `adapter` 是一个供应商在聊天之外做的（API 2.5.0），是包中的脚本，将 OhMyGame 的要求变成供应商的 API，运行在一个沙盒中，唯一的出路是 `host.fetch` 到 `capabilities.network`。
 */
const ProviderMedia = Type.Object(
  {
    adapter: RelativePath("\\.js"),
    auth: Type.Optional(MediaAuth),
    image: Type.Optional(
      Type.Object(
        { discoverModels: DiscoverModels, configuration: MediaConfiguration, recoverable: Type.Optional(Type.Literal(true)), maxMinutes: Type.Optional(Type.Integer({ minimum: 1, maximum: 120 })), backgroundRemoval: Type.Optional(MediaImageBackgroundRemoval), models: Type.Array(MediaImageModel, { minItems: 1, maxItems: 100 }) },
        { additionalProperties: false },
      ),
    ),
    video: Type.Optional(
      Type.Object(
        {
          /**
           * 一段视频需要多长时间，下载时间包括几分钟：15分钟，不包含。一个自办的模型或长队列需要更多。
           */
          maxMinutes: Type.Optional(Type.Integer({ minimum: 1, maximum: 120 })),
          discoverModels: DiscoverModels,
          models: Type.Array(MediaVideoModel, { minItems: 1, maxItems: 100 }),
        },
        { additionalProperties: false },
      ),
    ),
    /** 语音，音效和音乐； `maxMinutes` 被忽略时请求10分钟。 */
    audio: Type.Optional(
      Type.Object(
        { maxMinutes: Type.Optional(MaxMinutes), configuration: MediaConfiguration, discoverModels: DiscoverModels, listVoices: Type.Optional(Type.Boolean()), defaultVoiceSetting: Type.Optional(CamelId), models: Type.Array(MediaAudioModel, { minItems: 1, maxItems: 100 }) },
        { additionalProperties: false },
      ),
    ),
    /** 3D模型为 GLB； `maxMinutes` 被忽略时请求15分钟。 */
    "3d": Type.Optional(
      Type.Object(
        { editableModels: Type.Optional(Type.Boolean()), balance: Type.Optional(Type.Boolean()), inputFiles: Type.Optional(Type.Boolean()), processing: Type.Optional(Media3DProcessing), maxMinutes: Type.Optional(MaxMinutes), discoverModels: DiscoverModels, models: Type.Array(Media3DModel, { minItems: 1, maxItems: 100 }) },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);

/** 提供商的媒体部门能用其各部分的名称来制作什么。 */
export const PLUGIN_MEDIA_KINDS = ["image", "video", "audio", "3d"] as const;
export type PluginMediaKind = (typeof PLUGIN_MEDIA_KINDS)[number];
const MEDIA_MODEL_SCHEMAS = { image: MediaImageModel, video: MediaVideoModel, audio: MediaAudioModel, "3d": Media3DModel };
/** 一种模型，作为表单列出，适配器的 `models` 步骤返回。 */
export interface PluginMediaModels {
  image: Static<typeof MediaImageModel>;
  video: Static<typeof MediaVideoModel>;
  audio: Static<typeof MediaAudioModel>;
  "3d": Static<typeof Media3DModel>;
}
export type PluginMediaModel = PluginMediaModels[PluginMediaKind];

/** 一种模型，如设置，显示它们：清单，打开的，和适配器列出的。 */
export interface PluginMediaModelList {
  kind: PluginMediaKind;
  /** 适配器是否可以列出更多的供应商的型号。 */
  discoverable: boolean;
  /** 最后一次列入本届会议名单时。 */
  listedAt?: string;
  /** 名单所列模特儿被排除在外，因为他们没有通过支票。 */
  skipped?: number;
  /** 仅在此三维提供者选择编辑时显示。 */
  editor?: { revision: string; templates: Array<PluginMediaModels["3d"]> };
  models: Array<{ id: string; name: string; description?: string; default: boolean; shown: boolean;
    definition?: PluginMediaModels["3d"]; custom?: boolean; edited?: boolean }>;
}

/** 只有个人拥有的字段才能更改；不透明的适配器数据仍然与所选模板一起。 */
export type PluginEditable3DModel = Pick<PluginMediaModels["3d"], "id" | "title" | "operations" | "polycount" | "maxReferenceImages" | "texture" | "pbr" | "defaults" | "modelSettings">;
export interface PluginSave3DModel {
  revision: string;
  /** 需要一个新的自定义版本；编辑现有定义时不在此列。 */
  templateId?: string;
  model: PluginEditable3DModel;
}

/** 一种模式有什么不对的超越它的计划，作为[场，信息]。 */
export function mediaModelIssues(kind: PluginMediaKind, model: PluginMediaModel | PluginMediaProcessingModel | PluginImageBackgroundRemoval): Array<[string, string]> {
  const issues: Array<[string, string]> = [];
  if (model.data !== undefined && JSON.stringify(model.data).length > PLUGIN_MEDIA_MODEL_DATA_MAX_CHARACTERS)
    issues.push(["data", `must be at most ${PLUGIN_MEDIA_MODEL_DATA_MAX_CHARACTERS / 1024} KB as JSON`]);
  if (kind === "image") {
    const image = model as PluginMediaModels["image"];
    // 处理模型没有生成维度。
    if ("resolutions" in image) {
      for (const [choices, supported] of [["resolutions", "supportsResolution"], ["aspectRatios", "supportsAspectRatio"]] as const) {
        if (image[supported] === false ? image[choices].length !== 0 : image[choices].length === 0)
          issues.push([choices, image[supported] === false ? "must be empty when the workflow owns this dimension" : "needs at least one choice"]);
      }
    }
    if ((image.minReferenceImages ?? 0) > (image.maxReferenceImages ?? 0))
      issues.push(["minReferenceImages", "must not be more than maxReferenceImages"]);
    if (image.maxReferenceImageDimension !== undefined && !image.maxReferenceImages)
      issues.push(["maxReferenceImageDimension", "requires maxReferenceImages greater than zero"]);
    if (image.promptOptionalWithReference && !image.maxReferenceImages)
      issues.push(["promptOptionalWithReference", "requires maxReferenceImages greater than zero"]);
    if ("params" in image && image.params) {
      for (const [at, message] of pluginParamIssues(image.params)) issues.push([`params${at}`, message]);
      // 画布图像节点将这些保存在模型自身设置之外。
      for (const key of IMAGE_NODE_PARAM_NAMES) if (key in image.params) issues.push([`params/${key}`, "is a reserved name for image models"]);
    }
    if ("referenceImageLabels" in image && image.referenceImageLabels && image.referenceImageLabels.length > (image.maxReferenceImages ?? 0))
      issues.push(["referenceImageLabels", "must not name more pictures than maxReferenceImages"]);
  }
  if (kind === "video") {
    const video = model as PluginMediaModels["video"];
    for (const field of ["imageAspectRatios", "frameAspectRatios"] as const)
      if (video[field] && !video.maxReferenceImages) issues.push([field, "requires maxReferenceImages greater than zero"]);
    if (video.frameAspectRatios && video.referenceModes && !video.referenceModes.some((mode) => mode === "frame"))
      issues.push(["frameAspectRatios", "requires the frame reference mode"]);
  }
  if (kind === "audio") {
    const audio = model as PluginMediaModels["audio"];
    if (!audio.kinds.length && !audio.transcribes) issues.push(["kinds", "needs an audio kind or transcribes: true"]);
    if (audio.voices && !audio.readsText) issues.push(["voices", "voices are for a model that reads text"]);
    if (audio.ssml && !audio.readsText) issues.push(["ssml", "requires a model that reads text"]);
    if (audio.speechOptions && !audio.readsText) issues.push(["speechOptions", "requires a model that reads text"]);
    if (audio.minDurationSeconds && audio.maxDurationSeconds && audio.minDurationSeconds > audio.maxDurationSeconds)
      issues.push(["minDurationSeconds", "must not be more than maxDurationSeconds"]);
    if (audio.speedRange && (!audio.kinds.length || audio.speedRange[0] > audio.speedRange[1]))
      issues.push(["speedRange", "requires a generation model and min ≤ max"]);
    if (audio.sampleRatesByFormat && Object.keys(audio.sampleRatesByFormat).some(format => !(audio.formats ?? ["mp3"]).includes(format as typeof AUDIO_OUTPUT_FORMATS[number])))
      issues.push(["sampleRatesByFormat", "rates must name a declared output format"]);
  }
  if (kind === "3d") {
    const value = model as PluginMediaModels["3d"] | PluginMediaProcessingModel;
    const range = value.polycount;
    const settings = (value as PluginMediaModels["3d"]).modelSettings;
    if (settings?.imageOperation === "image-to-3d" && (value.maxReferenceImages ?? 1) !== 1)
      issues.push(["modelSettings", "single-image models take exactly one reference image"]);
    if (settings?.modelType === "smart-topology" && settings.imageOperation !== "image-to-3d")
      issues.push(["modelSettings", "smart topology requires a single-image model"]);
    if (value.defaults?.texture && !value.texture || value.defaults?.pbr && (!value.pbr || !value.defaults.texture)) issues.push(["defaults", "defaults must be supported by texture and pbr capabilities"]);
    if (!(range.min <= range.default && range.default <= range.max) || range.presets?.some((count) => count < range.min || count > range.max))
      issues.push(["polycount", "needs min ≤ default and presets ≤ max"]);
  }
  return issues;
}

/**
 * 检查一个适配器的 `models` 步骤返回的模型，因为检查的是表单的模型：它有什么问题，或者在可以列出时是 undefined。
 */
export function pluginMediaModelProblem(kind: PluginMediaKind, value: unknown): string | undefined {
  const [error] = Errors(MEDIA_MODEL_SCHEMAS[kind], value);
  if (error) return `${error.instancePath || "/"} ${error.message}`;
  const [issue] = mediaModelIssues(kind, value as PluginMediaModel);
  return issue ? `/${issue[0]} ${issue[1]}` : undefined;
}

const Provider = Type.Object(
  {
    id: Slug,
    title: Text(),
    icon: Type.Optional(Icon),
    /** 聊天，与 `baseUrl`；一个只让媒体将两者都抛出来的供应商。 */
    api: Type.Optional(Literals(CUSTOM_MODEL_APIS)),
    baseUrl: Type.Optional(HttpsUrl),
    /** `secret` 配置字段，持有密钥。 */
    apiKey: Type.Optional(CamelId),
    models: Type.Optional(
      Type.Array(
        Type.Object(
          {
            id: Type.String({ minLength: 1, maxLength: 200 }),
            title: Type.Optional(Text()),
          },
          { additionalProperties: false },
        ),
        { minItems: 1, maxItems: 200 },
      ),
    ),
    discoverModels: Type.Optional(Type.Boolean()),
    media: Type.Optional(ProviderMedia),
  },
  { additionalProperties: false },
);

/**
 * 插件添加的编码智能体，在其stdio上会讲 Agent 客户端协议。 `command` 是个人计算机上的一个程序，和内置智能体一样；它只在个人在 Sets → Agents 中打开智能体时运行，和内置智能体一样。
 */
const Agent = Type.Object(
  {
    id: Slug,
    title: Text(),
    /** 它的标志，显示于Sets → Agents和模型菜单（API 2.5.0）中。 */
    icon: Type.Optional(Icon),
    command: Type.String({ pattern: "^[a-zA-Z0-9][a-zA-Z0-9._-]*$", maxLength: 100 }),
    /** 协议的开始，例如 `["--acp"]`。 */
    args: Type.Optional(
      Type.Array(Type.String({ minLength: 1, maxLength: 200 }), { maxItems: 20 }),
    ),
    installUrl: Type.Optional(HttpsUrl),
    /** 何以在终端里跑来签到。 */
    loginCommand: Type.Optional(Type.String({ minLength: 1, maxLength: 300 })),
    /**
     * 智能体如何从没有自己的工具， MCP 服务器或配置指令开始，所以可以在对话之外进行回答，比如对画布文本或插件的模型（API 2.38.0）进行回答。一种没有它的智能体仅在对话中提供。
     */
    sealed: Type.Optional(
      Type.Object(
        {
          args: Type.Optional(
            Type.Array(Type.String({ minLength: 1, maxLength: 2000 }), { maxItems: 20 }),
          ),
          env: Type.Optional(
            Type.Record(
              Type.String({ pattern: "^[A-Za-z_][A-Za-z0-9_]{0,63}$" }),
              Type.String({ maxLength: 4000 }),
              { additionalProperties: false, maxProperties: 20 },
            ),
          ),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);

/**
 * 个人在插件设置中看到服务器旁边的东西：如何运行（`setup`，纯文本， `%key%` 翻译） 和关于它的页面（`docs`）。绝不是服务器启动的部分。
 */
const McpServerGuide = {
  setup: Type.Optional(Text(1000)),
  docs: Type.Optional(HttpsUrl),
};

/** 一个可以将配置值命名为 `${config.field}` 的字符串。 */
const Template = (maxLength = 2000) => Type.String({ maxLength });

/**
 * 插件带来的 MCP 服务器：进程（`command`，除非 `cwd` 说不），或者 HTTP 服务器（`url`，其主机 `capabilities.network` 必须列出）。智能体只看到 `tools` 的名称。
 */
const McpProcessServer = Type.Object(
  {
    id: Slug,
    title: Text(),
    command: Type.String({ pattern: "^[a-zA-Z0-9][a-zA-Z0-9._-]*$", maxLength: 100 }),
    args: Type.Optional(Type.Array(Template(), { maxItems: 50 })),
    env: Type.Optional(
      Type.Record(Type.String({ pattern: "^[A-Za-z_][A-Za-z0-9_]{0,63}$" }), Template(), {
        additionalProperties: false,
      }),
    ),
    cwd: Type.Optional(RelativePath("/?")),
    tools: Type.Array(Type.String({ pattern: "^[A-Za-z0-9_.-]{1,100}$" }), {
      minItems: 1,
      maxItems: 100,
      uniqueItems: true,
    }),
    timeoutSeconds: Type.Optional(TimeoutSeconds),
    ...McpServerGuide,
  },
  { additionalProperties: false },
);

const McpHttpServer = Type.Object(
  {
    id: Slug,
    title: Text(),
    url: Template(),
    headers: Type.Optional(
      Type.Record(Type.String({ pattern: "^[A-Za-z0-9-]{1,64}$" }), Template(), {
        additionalProperties: false,
      }),
    ),
    tools: Type.Array(Type.String({ pattern: "^[A-Za-z0-9_.-]{1,100}$" }), {
      minItems: 1,
      maxItems: 100,
      uniqueItems: true,
    }),
    timeoutSeconds: Type.Optional(TimeoutSeconds),
    ...McpServerGuide,
  },
  { additionalProperties: false },
);

const McpServer = Type.Union([McpProcessServer, McpHttpServer]);

const Panel = Type.Object(
  {
    id: Slug,
    title: Text(),
    icon: Type.Optional(Icon),
    area: Literals(["left", "center", "right", "bottom"]),
    entry: RelativePath("\\.html"),
    when: Type.Optional(When),
    /**
     * `onRequest`：面板只有在人物，命令或插件打开时才会加入布局，而不是第一次提供（API 2.3.7.0）。
     */
    opens: Type.Optional(Literals(["onRequest"])),
  },
  { additionalProperties: false },
);

/**
 * 预览的大小可以显示游戏的大小，并且是内置的大小。它只设置游戏的视图，不模拟设备。它的大小限制为 game_use。
 */
const PreviewDevice = Type.Object(
  {
    id: Slug,
    title: Text(),
    width: Type.Integer({ minimum: 240, maximum: 4096 }),
    height: Type.Integer({ minimum: 240, maximum: 4096 }),
  },
  { additionalProperties: false },
);

const FilterRow = (limit: number) =>
  Type.Array(Type.Number({ minimum: -limit, maximum: limit }), { minItems: 3, maxItems: 3 });

/**
 * 游戏上方的颜色矩阵。它只改变红色、绿色和蓝色，保留α，并命名其系数的颜色空间和来源。
 */
const PreviewFilter = Type.Object(
  {
    id: Slug,
    title: Text(),
    /** 系数来自何处，如纸张、缺陷和严重性。 */
    source: Text(300),
    colorSpace: Literals(PREVIEW_FILTER_COLOR_SPACES),
    matrix: Type.Array(FilterRow(PREVIEW_FILTER_MAX_COEFFICIENT), { minItems: 3, maxItems: 3 }),
    offset: Type.Optional(FilterRow(1)),
  },
  { additionalProperties: false },
);

const KeyCode = Type.String({ pattern: KEY_CODE_PATTERN });
const keyRecord = (names: readonly string[]) =>
  Type.Object(Object.fromEntries(names.map((name) => [name, Type.Optional(KeyCode)])), { additionalProperties: false });

/**
 * 标准游戏板的按钮和按键键（`KeyboardEvent.code`），用于只读取键盘的游戏。关闭到被选手选中为止。
 */
const InputMap = Type.Object(
  {
    id: Slug,
    title: Text(),
    buttons: Type.Optional(keyRecord(GAMEPAD_BUTTONS)),
    sticks: Type.Optional(
      Type.Object(
        Object.fromEntries(GAMEPAD_STICKS.map((stick) => [stick, Type.Optional(keyRecord(STICK_DIRECTIONS))])),
        { additionalProperties: false },
      ),
    ),
    /** 棍子按键前的距离有多远，从0.1到0.9；默认为0.5。 */
    deadZone: Type.Optional(Type.Number({ minimum: 0.1, maximum: 0.9 })),
  },
  { additionalProperties: false },
);

const list = <T extends Parameters<typeof Type.Array>[0]>(item: T) =>
  Type.Optional(Type.Array(item, { minItems: 1, maxItems: 50 }));

const PLUGIN_ID_PATTERN = "^[a-z0-9]+(?:-[a-z0-9]+)*/[a-z0-9]+(?:-[a-z0-9]+)*$";

/** 插件的出版商由人物自行制作。 */
export const PERSONAL_PUBLISHER = "personal";
/**
 * OhMyGame 自己的插件的出版商：它捆绑的插件，以及那些属于其 `@ohmygame` npm 范围的插件，只有它的组织才能向它们发布。
 */
export const OHMYGAME_PUBLISHER = "ohmygame";
/** 一个项目内部制造的插件的出版商，只携带它。 */
export const PROJECT_PUBLISHER = "project";
/**
 * 仅发布器为 OhMyGame，其插件构建器和项目使用，因此除了 OhMyGame 自有的 npm ( `assertAddablePlugin` )之外，外部的软件包无法使用。
 */
export const RESERVED_PUBLISHERS: ReadonlySet<string> = new Set([OHMYGAME_PUBLISHER, PERSONAL_PUBLISHER, PROJECT_PUBLISHER]);

/** `id` 是否是一个插件 id， `publisher/name`，安全可用作路径。 */
export function isPluginId(id: string): boolean {
  return id.length <= 129 && new RegExp(PLUGIN_ID_PATTERN).test(id);
}

export const PluginManifestV2Schema = Type.Object(
  {
    $schema: Type.Optional(Type.String()),
    id: Type.String({
      pattern: PLUGIN_ID_PATTERN,
      maxLength: 129,
      description: "publisher/name",
    }),
    version: Type.String({ minLength: 5, maxLength: 256 }),
    engines: Type.Object(
      { "ohmygame-api": VersionRange },
      { additionalProperties: false },
    ),
    displayName: Text(PLUGIN_DISPLAY_NAME_MAX),
    description: Text(300),
    /** 插件的页面在 About 下显示。 */
    longDescription: Type.Optional(Text(2000)),
    /** 提示插件的页面提议尝试它。 */
    examples: Type.Optional(
      Type.Array(Text(300), { minItems: 1, maxItems: 5 }),
    ),
    /** 仍在检查真实的项目；应用标记为Beta。 */
    beta: Type.Optional(Type.Boolean()),
    icon: Type.Optional(Icon),
    /**
     * 在个人决定前的操作中： `"project"`，仅在打开它的项目中； `{ files }`，也仅存在于一个目录有这些文件的项目中（从项目根中找到的路径，或者在根上的文件的 `*.ext`）。
     * 没有它，每个项目都有一个只添加技能的插件，一个来自源头的插件也一样。
     */
    activation: Type.Optional(
      Type.Union([
        Type.Literal("project"),
        Type.Object(
          {
            files: Type.Array(
              Type.String({
                pattern: `^(?:${PROJECT_PATH_SEGMENT}(?:/${PROJECT_PATH_SEGMENT})*|\\*\\.[A-Za-z0-9]{1,20})$`,
                maxLength: 200,
              }),
              { minItems: 1, maxItems: 10, uniqueItems: true },
            ),
          },
          { additionalProperties: false },
        ),
      ]),
    ),
    /** 项目类型插件套装：内置的ID，或 `publisher/name:type`。 */
    appliesTo: Type.Optional(
      Type.Array(
        Type.String({
          pattern:
            "^(?:[a-z0-9]+(?:-[a-z0-9]+)*/[a-z0-9]+(?:-[a-z0-9]+)*:)?[a-z0-9]+(?:-[a-z0-9]+)*$",
          maxLength: 200,
        }),
        { minItems: 1, maxItems: 20, uniqueItems: true },
      ),
    ),
    /** 其作品的图片，在应用和市场页面上显示（API 2.4.0）。 */
    screenshots: Type.Optional(
      Type.Array(
        Type.Object(
          { path: RelativePath("\\.(?:png|jpe?g|webp)"), caption: Type.Optional(Text(120)) },
          { additionalProperties: false },
        ),
        { minItems: 1, maxItems: PLUGIN_SCREENSHOTS_MAX, uniqueItems: true },
      ),
    ),
    categories: Type.Optional(
      Type.Array(Literals(PLUGIN_CATEGORIES), {
        minItems: 1,
        maxItems: 3,
        uniqueItems: true,
      }),
    ),
    /** 人们可以通过其页面（API 2.5.0）中显示的单词搜索它。 */
    keywords: Type.Optional(
      Type.Array(Text(PLUGIN_KEYWORD_MAX_LENGTH), { minItems: 1, maxItems: PLUGIN_KEYWORDS_MAX, uniqueItems: true }),
    ),
    links: Type.Optional(
      Type.Object(
        {
          homepage: Type.Optional(HttpsUrl),
          sponsor: Type.Optional(HttpsUrl),
        },
        { additionalProperties: false },
      ),
    ),
    entrypoints: Type.Optional(
      Type.Object(
        { native: Type.Optional(RelativePath("\\.m?js")) },
        { additionalProperties: false },
      ),
    ),
    capabilities: Type.Optional(Capabilities),
    /**
     * 文件或目录，如 `./.maker/`，插件会在项目中离开。取消列表后，把它们留下，因为它们是项目的。
     */
    projectFiles: Type.Optional(
      Type.Array(RelativePath(), { minItems: 1, maxItems: 20, uniqueItems: true }),
    ),
    /**
     * 插件的页面： `major` 是它们使用的页面组件的版本， `preview` 让他们加载一个仍然在预览中， `accent` 是它的品牌颜色，用于进步，选择和链接，在它从面板表面突出的地方。
     */
    ui: Type.Optional(
      Type.Object(
        {
          major: Type.Optional(Type.Integer({ minimum: 1, maximum: 999 })),
          preview: Type.Optional(Type.Boolean()),
          /**
           * 项目的目录，如 `./pixelfx/`，其 `.js` 和 `.mjs` 文件的插件页可能导入，带有 `project.files` ( API 2.35.0.)。
           */
          projectModules: Type.Optional(
            Type.Array(RelativePath("/?"), { minItems: 1, maxItems: 10, uniqueItems: true }),
          ),
          accent: Type.Optional(
            Type.Union([
              HexColor,
              Type.Object(
                { light: Type.Optional(HexColor), dark: Type.Optional(HexColor) },
                { additionalProperties: false },
              ),
            ]),
          ),
        },
        { additionalProperties: false },
      ),
    ),
    configuration: Type.Optional(
      Type.Record(
        Type.String({ pattern: "^[a-z][a-zA-Z0-9]{0,63}$" }),
        ConfigurationField,
        { additionalProperties: false },
      ),
    ),
    contributes: Type.Optional(
      Type.Object(
        {
          projectTypes: list(ProjectType),
          skills: Type.Optional(RelativePath("/?")),
          instructions: Type.Optional(Type.String({ minLength: 1, maxLength: PLUGIN_INSTRUCTIONS_MAX_CHARS, pattern: "\\S" })),
          tools: list(Tool),
          commands: list(Command),
          settings: Type.Optional(Settings),
          themes: list(Theme),
          providers: list(Provider),
          agents: list(Agent),
          panels: list(Panel),
          mcpServers: list(McpServer),
          previewDevices: list(PreviewDevice),
          previewFilters: list(PreviewFilter),
          inputMaps: list(InputMap),
          /** 本地条目所听到的事件；见 `PluginHookInputs`。 */
          hooks: Type.Optional(
            Type.Array(Literals(PLUGIN_HOOKS), { minItems: 1, uniqueItems: true }),
          ),
          canvasNodes: list(CanvasNode),
          assetSources: list(AssetSource),
          browserShortcuts: list(BrowserShortcut),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);

export type PluginManifestV2 = Static<typeof PluginManifestV2Schema>;
export type PluginContributions = NonNullable<PluginManifestV2["contributes"]>;

/**
 * 插件是否只添加技能而要求什么。这样插件无法运行代码或访问自己的文件，因此可以应用到它所要的每个项目，而无需启动一个项目。
 */
export function isAppWidePlugin(manifest: PluginManifestV2): boolean {
  const contributes = manifest.contributes ?? {};
  return (
    !manifest.entrypoints?.native &&
    !manifest.configuration &&
    Object.values(manifest.capabilities ?? {}).every(
      (value) => value === undefined || value === false || (Array.isArray(value) && !value.length),
    ) &&
    contributes.skills !== undefined &&
    Object.entries(contributes).every(
      ([key, value]) => key === "skills" || value === undefined,
    )
  );
}

/** 是什么让插件和这个版本的应用软件一起工作。 */
export type PluginVersionFix = "update-app" | "update-plugin";

export interface PluginManifestIssue {
  /** 当插件很好但为另一个版本的应用而制作时。 */
  fix?: PluginVersionFix;
  /** JSON 指向标单，如 `/contributes/themes/0/dark`。 */
  path: string;
  message: string;
}

/**
 * `ignored` 列出了该运单上所说的该应用不知道的内容：字段和分类或钩子名称来自更新的插件 API，或typos。该应用读取了该运单时没有它们； `plugin check` 将它们显示为警告。
 */
export type PluginManifestResult =
  | { ok: true; manifest: PluginManifestV2; ignored?: PluginManifestIssue[] }
  | { ok: false; issues: PluginManifestIssue[]; ignored?: PluginManifestIssue[] };

/** 平原 JSON 舍马 TypeBox 的建筑，只要读出一个表象需要它。 */
interface SchemaNode {
  type?: string;
  properties?: Record<string, SchemaNode>;
  required?: string[];
  patternProperties?: Record<string, SchemaNode>;
  additionalProperties?: boolean | SchemaNode;
  items?: SchemaNode;
  anyOf?: SchemaNode[];
  const?: unknown;
}

/** 列出一个更新的应用可能添加的值；这个不列出它不知道的名字。 */
const OPEN_LISTS = new Set(["/categories", "/contributes/hooks"]);
const IGNORED = "isn't known to this version of OhMyGame, so it's ignored";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * 运算表没有这个应用所不知道的，所以为更新的 API 制造的插件仍然在加载；它是否需要 API 才能达到它的 `engines["ohmygame-api"]`。
 * 仅漏出字段，绝不是一个错误的值：剩下的部分会被对照整个计划检查。
 * 可能不止一个形式的值会保留其未知的字段，所以它仍然像它那样失败。
 */
function withoutUnknown(schema: SchemaNode, value: unknown, at: string, ignored: PluginManifestIssue[]): unknown {
  if (schema.anyOf) {
    if (!isRecord(value)) return value;
    const forms = schema.anyOf.filter((form) => form.type === "object" && (form.required ?? []).every((key) => Object.hasOwn(value, key)));
    return forms.length === 1 ? withoutUnknown(forms[0]!, value, at, ignored) : value;
  }
  if (schema.type === "array" && schema.items && Array.isArray(value)) {
    const names = OPEN_LISTS.has(at) ? schema.items.anyOf?.map((form) => form.const) : undefined;
    if (names) {
      const known = value.filter((item, index) => {
        if (typeof item !== "string" || names.includes(item)) return true;
        ignored.push({ path: `${at}/${index}`, message: `"${item}" ${IGNORED}` });
        return false;
      });
      return known;
    }
    return value.map((item, index) => withoutUnknown(schema.items!, item, `${at}/${index}`, ignored));
  }
  if (schema.type !== "object" || !isRecord(value)) return value;
  const entries: [string, unknown][] = [];
  for (const [key, item] of Object.entries(value)) {
    const path = `${at}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`;
    const property = Object.hasOwn(schema.properties ?? {}, key) ? schema.properties![key]! : undefined;
    const pattern = property ? undefined : Object.entries(schema.patternProperties ?? {}).find(([source]) => new RegExp(source, "u").test(key))?.[1];
    if (property || pattern) {
      const known = withoutUnknown((property ?? pattern)!, item, path, ignored);
      // 每一个名字都未知的开放列表都说不出这个应用可以使用什么。
      if (!(OPEN_LISTS.has(path) && Array.isArray(item) && item.length && Array.isArray(known) && !known.length)) entries.push([key, known]);
    } else if (schema.additionalProperties === false && !schema.patternProperties) {
      ignored.push({ path, message: IGNORED });
    } else entries.push([key, item]);
  }
  // fromEntries 定义了每个键，因此一个命名为 __proto__ 的键会保持一个普通的字段。
  return Object.fromEntries(entries);
}

/** CSS 颜色，主题值可以是：六进制，或 rgb/hsl/oklch 函数。 */
const COLOR =
  /^(?:#[0-9a-fA-F]{3,4}|#[0-9a-fA-F]{6}|#[0-9a-fA-F]{8}|(?:rgb|rgba|hsl|hsla|oklch|oklab)\([0-9.,%\s/+-]+\))$/;

/** 检查一份清单与计划及其无法表达的规则相对应。 */
/**
 * `project`：一个项目所携带的插件，没有人浏览，因此它可能忽略仅显示插件页和标签的内容，如图标。使其成为一个可以全部共享检查的插件。
 */
export function validatePluginManifest(value: unknown, { project = false }: { project?: boolean } = {}): PluginManifestResult {
  const ignored: PluginManifestIssue[] = [];
  const known = withoutUnknown(PluginManifestV2Schema as SchemaNode, value, "", ignored);
  const notes = () => (ignored.length ? { ignored } : {});
  const schemaIssues = [...Errors(PluginManifestV2Schema, known)]
    .filter((error) => error.keyword !== "boolean")
    .map((error) => ({
      path: error.instancePath,
      message: error.message,
    }));
  if (schemaIssues.length) return { ok: false, issues: schemaIssues, ...notes() };
  const manifest = known as PluginManifestV2;
  const issues: PluginManifestIssue[] = [];
  const issue = (path: string, message: string) =>
    issues.push({ path, message });
  const contributes = manifest.contributes ?? {};
  const capabilities = manifest.capabilities ?? {};
  const native = Boolean(manifest.entrypoints?.native);

  if (!isPluginVersion(manifest.version))
    issue("/version", "must be a semantic version");
  if (manifest.ui?.projectModules && !capabilities["project.files"])
    issue("/ui/projectModules", "pages import the project's modules with the project.files capability");
  if (manifest.ui?.projectModules && !contributes.panels?.length)
    issue("/ui/projectModules", "only pages import modules, and the plugin has no panels");
  // 页面服务器没有隐藏路径服务，所以一个模块永远无法加载。
  for (const [index, folder] of (manifest.ui?.projectModules ?? []).entries())
    if (folder.split("/").some((part) => part.startsWith(".") && part !== "."))
      issue(`/ui/projectModules/${index}`, "pages can't import modules from a hidden folder");
  if (native !== Boolean(capabilities.native))
    issue(
      "/capabilities/native",
      native
        ? "a native entrypoint needs the native capability"
        : "the native capability needs a native entrypoint",
    );
  if (capabilities.sessions && !native)
    issue("/capabilities/sessions", "only native code accesses app sessions");
  if (capabilities.game && !native)
    issue("/capabilities/game", "only native code plays the game");

  for (const [id, field] of Object.entries(manifest.configuration ?? {})) {
    const path = `/configuration/${id}`;
    if (field.type === "json" && typeof field.default === "string") {
      try { parsePluginJson(field.default); }
      catch (cause) { issue(`${path}/default`, (cause as Error).message); }
    }
    if (field.type === "secret" && field.default !== undefined)
      issue(`${path}/default`, "a secret can't have a default");
    if (field.type === "select") {
      if (!field.options) issue(`${path}/options`, "a select needs options");
      else if (
        field.default !== undefined &&
        !field.options.includes(String(field.default))
      )
        issue(`${path}/default`, "must be one of the options");
    } else if (field.options)
      issue(`${path}/options`, "only a select has options");
    if (
      field.default !== undefined &&
      typeof field.default !== (field.type === "boolean" ? "boolean" : "string")
    )
      issue(
        `${path}/default`,
        `must be a ${field.type === "boolean" ? "boolean" : "string"}`,
      );
  }

  for (const key of [
    "projectTypes",
    "commands",
    "themes",
    "providers",
    "agents",
    "panels",
    "mcpServers",
    "previewDevices",
    "previewFilters",
    "inputMaps",
    "canvasNodes",
    "assetSources",
    "browserShortcuts",
  ] as const) {
    const seen = new Set<string>();
    contributes[key]?.forEach((item, index) => {
      if (seen.has(item.id))
        issue(`/contributes/${key}/${index}/id`, `duplicate id ${item.id}`);
      seen.add(item.id);
    });
  }
  contributes.browserShortcuts?.forEach((shortcut, index) => {
    if (!isBrowserUrl(shortcut.url)) issue(`/contributes/browserShortcuts/${index}/url`, "must be a web address without credentials");
  });
  const toolNames = new Set<string>();
  contributes.tools?.forEach((tool, index) => {
    if (toolNames.has(tool.name))
      issue(`/contributes/tools/${index}/name`, `duplicate tool ${tool.name}`);
    toolNames.add(tool.name);
  });
  // 工具运行在本地条目中，除非面板的页面回答它。
  if (contributes.tools?.some((tool) => !tool.panel) && !native)
    issue("/contributes/tools", "tools run in the native entrypoint unless they name the panel that answers them");
  if (contributes.hooks && !native)
    issue("/contributes/hooks", "hooks run in the native entrypoint");
  contributes.tools?.forEach((tool, index) => {
    if (agentToolName(manifest.id, tool.name).length > AGENT_TOOL_NAME_MAX)
      issue(
        `/contributes/tools/${index}/name`,
        `with the plugin id it must fit in ${AGENT_TOOL_NAME_MAX} characters`,
      );
  });

  const slashes = new Set<string>();
  const panels = new Set(contributes.panels?.map((panel) => panel.id));
  contributes.tools?.forEach((tool, index) => {
    if (tool.panel !== undefined && !panels.has(tool.panel))
      issue(`/contributes/tools/${index}/panel`, `no panel ${tool.panel}`);
  });
  const commands = new Set(contributes.commands?.map((command) => command.id));
  contributes.projectTypes?.forEach((type, index) => {
    // 文学结合在推断类型中从未读过，因此声明被读作书面。
    const gameUse = type.gameUse as PluginGameUseSpec | undefined;
    if (!gameUse) return;
    const path = `/contributes/projectTypes/${index}/gameUse`;
    if ((type.preview as string) !== "native")
      issue(path, "only a \"native\" type runs its game through its plugin");
    if (!native) issue(path, "needs a native entrypoint");
    const acts = gameUse.operations.includes("act");
    if (acts && !gameUse.input) issue(`${path}/input`, "act needs the input it takes");
    if (!acts && gameUse.input) issue(`${path}/input`, "only act takes input");
    const frames = gameUse.operations.includes("captureFrame");
    if (frames && gameUse.maxFrame === undefined)
      issue(`${path}/maxFrame`, "captureFrame needs the highest frame it can capture");
    if (!frames && gameUse.maxFrame !== undefined)
      issue(`${path}/maxFrame`, "only captureFrame takes a frame");
  });
  contributes.projectTypes?.forEach((type, index) => {
    if (!type.ready) return;
    const path = `/contributes/projectTypes/${index}/ready`;
    const run = contributes.commands?.find((command) => command.id === type.ready!.command)?.run;
    if (!run || !("native" in run) || run.input)
      issue(`${path}/command`, `must name a native command without input`);
    if (!panels.has(type.ready.panel))
      issue(`${path}/panel`, `no panel named ${type.ready.panel}`);
  });
  contributes.commands?.forEach((command, index) => {
    const path = `/contributes/commands/${index}`;
    const run = command.run;
    if ("tool" in run && !toolNames.has(run.tool))
      issue(`${path}/run/tool`, `no tool named ${run.tool}`);
    if ("native" in run && !native)
      issue(`${path}/run/native`, "needs a native entrypoint");
    if ("openPanel" in run && !panels.has(run.openPanel))
      issue(`${path}/run/openPanel`, `no panel named ${run.openPanel}`);
    if ("openPanel" in run && run.state !== undefined) {
      const stateIssue = panelStateIssue(run.state);
      if (stateIssue) issue(`${path}/run/state`, stateIssue);
    }
    command.slots?.forEach((slot, slotIndex) => {
      const compiled = slot.when === undefined ? undefined : compileWhen(slot.when);
      if (compiled && !compiled.ok)
        issue(`${path}/slots/${slotIndex}/when`, compiled.error);
      if (slot.slot === "panel.toolbar") {
        if (!panels.size)
          issue(`${path}/slots/${slotIndex}/slot`, "panel.toolbar needs a panel");
        if ("native" in run && run.input)
          issue(`${path}/slots/${slotIndex}/slot`, "a toolbar button has no input to give this command");
      }
    });
    if (command.slash) {
      if (slashes.has(command.slash))
        issue(`${path}/slash`, `duplicate slash command ${command.slash}`);
      slashes.add(command.slash);
    }
  });

  contributes.inputMaps?.forEach((map, index) => {
    const keys = [...Object.values(map.buttons ?? {}), ...Object.values(map.sticks ?? {}).flatMap((stick) => Object.values(stick ?? {}))];
    if (!keys.length) issue(`/contributes/inputMaps/${index}`, "presses no keys");
  });

  contributes.assetSources?.forEach((source, index) => {
    if (!native) issue(`/contributes/assetSources/${index}/search`, "needs a native entrypoint");
    const collections = new Set<string>();
    source.collections?.forEach((collection, at) => {
      if (collections.has(collection.id)) issue(`/contributes/assetSources/${index}/collections/${at}/id`, `duplicate collection ${collection.id}`);
      collections.add(collection.id);
    });
  });
  contributes.canvasNodes?.forEach((node, index) => {
    const path = `/contributes/canvasNodes/${index}`;
    if (!native) issue(`${path}/run/native`, "needs a native entrypoint");
    const inputs = new Set<string>();
    node.inputs?.forEach((input, inputIndex) => {
      if (inputs.has(input.id))
        issue(`${path}/inputs/${inputIndex}/id`, `duplicate input ${input.id}`);
      // 一块板保留了平版对象中的输入和设置，这些名称已经取下。
      if (input.id in Object.prototype) issue(`${path}/inputs/${inputIndex}/id`, `${input.id} is a reserved name`);
      inputs.add(input.id);
    });
    for (const [at, message] of pluginParamIssues(node.params ?? {})) issue(`${path}/params${at}`, message);
  });

  contributes.panels?.forEach((panel, index) => {
    const compiled = panel.when === undefined ? undefined : compileWhen(panel.when);
    if (compiled && !compiled.ok)
      issue(`/contributes/panels/${index}/when`, compiled.error);
  });

  contributes.settings?.groups.forEach((group, groupIndex) =>
    group.rows.forEach((row, rowIndex) => {
      const path = `/contributes/settings/groups/${groupIndex}/rows/${rowIndex}`;
      if ("field" in row && !manifest.configuration?.[row.field])
        issue(`${path}/field`, `no configuration field ${row.field}`);
      if ("action" in row && !commands.has(row.action.command))
        issue(`${path}/action/command`, `no command ${row.action.command}`);
      // 警告，不是错误：应用检查此内容之前发布的插件。
      if ("widget" in row && row.widget === "status" && !hasSettingsStatusCommand(manifest))
        ignored.push({ path, message: "shows only with native code and a native settings-status command with changesFiles: false, so it's ignored" });
    }),
  );

  const tokens = new Set<string>(THEME_TOKENS);
  contributes.themes?.forEach((theme, index) => {
    const path = `/contributes/themes/${index}`;
    if (!theme.dark && !theme.light)
      issue(path, "a theme needs dark or light values");
    for (const appearance of ["dark", "light"] as const)
      for (const [token, color] of Object.entries(theme[appearance] ?? {})) {
        // 更新的应用可能会让主题设置更多；这个程序会让主题单独设置。
        if (!tokens.has(token)) {
          ignored.push({ path: `${path}/${appearance}/${token}`, message: `${token} ${IGNORED}` });
          delete theme[appearance]![token];
        } else if (!COLOR.test(color.trim()))
          issue(`${path}/${appearance}/${token}`, "must be a colour");
      }
  });
  // 剩下的一个主题，没有这个应用知道什么，选择的时候，将改变不了什么。
  const emptyThemes = new Set(contributes.themes?.filter((theme) => (theme.dark || theme.light) && !Object.keys({ ...theme.dark, ...theme.light }).length));
  if (emptyThemes.size) {
    contributes.themes!.forEach((theme, index) => {
      if (emptyThemes.has(theme)) ignored.push({ path: `/contributes/themes/${index}`, message: "sets no colour this version of OhMyGame knows, so it's ignored" });
    });
    contributes.themes = contributes.themes!.filter((theme) => !emptyThemes.has(theme));
  }

  contributes.providers?.forEach((provider, index) => {
    const path = `/contributes/providers/${index}`;
    if (provider.apiKey) {
      const field = manifest.configuration?.[provider.apiKey];
      if (field?.type !== "secret")
        issue(`${path}/apiKey`, "must name a secret configuration field");
    }
    if (provider.media?.audio?.defaultVoiceSetting) {
      const field = manifest.configuration?.[provider.media.audio.defaultVoiceSetting];
      if (field?.type !== "text" && field?.type !== "select")
        issue(`${path}/media/audio/defaultVoiceSetting`, "must name a text or select configuration field");
      if (provider.media.audio.listVoices)
        issue(`${path}/media/audio/defaultVoiceSetting`, "account voices require an explicit voice selection");
    }
    const chat = provider.api !== undefined || provider.baseUrl !== undefined;
    if (chat && (!provider.api || !provider.baseUrl))
      issue(path, "chat needs both api and baseUrl");
    if (chat && !provider.models && !provider.discoverModels)
      issue(path, "list models or discover them");
    if (!chat && (provider.models || provider.discoverModels))
      issue(path, "models and discoverModels are for chat, which needs api and baseUrl");
    if (!chat && !provider.media)
      issue(path, "a provider needs chat (api and baseUrl) or media");
    if (provider.media) {
      const media = provider.media;
      if (!media.image && !media.video && !media.audio && !media["3d"])
        issue(`${path}/media`, "list what it makes: image, video, audio or 3d");
      for (const kind of PLUGIN_MEDIA_KINDS) {
        media[kind]?.models.forEach((model, modelIndex) => {
          for (const [field, message] of mediaModelIssues(kind, model)) issue(`${path}/media/${kind}/models/${modelIndex}/${field}`, message);
        });
      }
      for (const kind of ["image", "audio"] as const) {
        const keys = media[kind]?.configuration;
        if (!keys) continue;
        if (kind === "image" && !media.image!.recoverable) issue(`${path}/media/image/configuration`, "requires recoverable image generation");
        for (const key of keys) {
          const field = manifest.configuration?.[key];
          if (!field || !["text", "select", "boolean", "json"].includes(field.type))
            issue(`${path}/media/${kind}/configuration`, `${key} must name a text, select, boolean or json setting`);
        }
      }
      const backgroundRemoval = media.image?.backgroundRemoval;
      if (media.image?.maxMinutes && !media.image.recoverable)
        issue(`${path}/media/image/maxMinutes`, "requires recoverable image generation");
      if (backgroundRemoval) {
        if (media.image?.models.some(model => model.id === backgroundRemoval.id)) issue(`${path}/media/image/backgroundRemoval/id`, "must differ from generation model IDs");
        for (const [field, message] of mediaModelIssues("image", backgroundRemoval)) issue(`${path}/media/image/backgroundRemoval/${field}`, message);
      }
      const processing = media["3d"]?.processing;
      if (processing) {
        if (!media["3d"]?.inputFiles) issue(`${path}/media/3d/processing`, "processing requires inputFiles");
        if (processing.animationSourceAxis && !processing.operations.includes("animate")) issue(`${path}/media/3d/processing/animationSourceAxis`, "requires animate");
        if (media["3d"]?.models.some(model => model.id === processing.id)) issue(`${path}/media/3d/processing/id`, "must differ from generation model IDs");
        for (const [field, message] of mediaModelIssues("3d", processing)) issue(`${path}/media/3d/processing/${field}`, message);
      }
      if (!capabilities.network?.length)
        issue(`${path}/media`, "media needs capabilities.network, the hosts its adapter reaches");
    }
  });

  const processes = new Set(capabilities.processes);
  contributes.agents?.forEach((agent, index) => {
    if (!processes.has(agent.command))
      issue(`/contributes/agents/${index}/command`, `${agent.command} must be listed in capabilities.processes`);
  });
  contributes.mcpServers?.forEach((server, index) => {
    const path = `/contributes/mcpServers/${index}`;
    if ("url" in server) {
      if (!capabilities.network?.length) issue(`${path}/url`, "an HTTP server needs capabilities.network");
      for (const name of configReferences(server.url)) {
        const field = manifest.configuration?.[name];
        if (!field) issue(`${path}/url`, `no configuration field ${name}`);
        else if (field.type === "secret") issue(`${path}/url`, `${name} is a secret, which a URL can't carry; send it in a header`);
      }
      for (const name of configReferences(server.headers)) {
        const field = manifest.configuration?.[name];
        if (!field) issue(`${path}/headers`, `no configuration field ${name}`);
        else if (field.type === "secret" && !capabilities.secrets)
          issue(`${path}/headers`, `${name} is a secret, which needs capabilities.secrets`);
      }
      // URL 启动时，设置默认值，必须已经允许。
      const initial = server.url.replace(/\$\{config\.([a-zA-Z0-9]+)\}/g, (match, name: string) => {
        const value = manifest.configuration?.[name]?.default;
        return typeof value === "string" ? value : match;
      });
      if (!configReferences(initial).length) {
        const problem = mcpUrlIssue(initial, capabilities.network);
        if (problem) issue(`${path}/url`, `${initial} ${problem}`);
      }
      return;
    }
    if (!processes.has(server.command))
      issue(`${path}/command`, `${server.command} must be listed in capabilities.processes`);
    const syntax = mcpServerSyntaxIssue(server);
    if (syntax) issue(path, syntax);
    if (server.env && Object.keys(server.env).some((key) => key.toUpperCase() === PLUGIN_DATA_ENV))
      issue(`${path}/env`, `${PLUGIN_DATA_ENV} is set by the app`);
    // 指南是给人物的文本；只有服务器启动的方式才能命名设置。
    for (const name of configReferences({ ...server, setup: undefined, docs: undefined })) {
      const field = manifest.configuration?.[name];
      if (!field) issue(path, `no configuration field ${name}`);
      else if (field.type === "secret" && !capabilities.secrets)
        issue(path, `${name} is a secret, which needs capabilities.secrets`);
    }
  });

  if (contributes.panels && !manifest.icon && !project)
    issue("/icon", "a plugin with panels needs an icon for their tabs");

  return issues.length ? { ok: false, issues, ...notes() } : { ok: true, manifest, ...notes() };
}

/** MCP 适配器在数值上会扩展到： `${VAR}`， `$env:VAR` 或 `{env:VAR}`。 */
/** 环境变量，它能给插件的 MCP 服务器提供数据目录。 */
export const PLUGIN_DATA_ENV = "OHMYGAME_PLUGIN_DATA_DIR";

const ADAPTER_SYNTAX = /\$\{\w+\}|\$env:\w+|\{env:\w+\}/;

/**
 * 为什么 MCP 服务器的值不能像现在这样交给适配器，或者 undefined。
 * 适配器读取环境变量到 `args` 和 `cwd`，所以插件或加载一个设置就可以读取应用的秘密。 `env` 是字面传递的，因此它的值可能从 `!` 开始，或者名称变量，而不由适配器在它们上行事。
 */
export function mcpServerSyntaxIssue(server: { args?: string[]; cwd?: string }): string | undefined {
  return [...(server.args ?? []), server.cwd].some((value) => value !== undefined && ADAPTER_SYNTAX.test(value))
    ? "args and cwd can't name environment variables"
    : undefined;
}

/** 托管 HTTP MCP 服务器时可能使用 plain HTTP，并使用：使用此计算机上的。 */
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost"]);

/**
 * `capabilities.network` 是否涵盖 URL：条目准确的命名主机，带有任何端口，或者仅该端口的 `host:port` ( URL 属于自己的，或者它的方案有 443 或 80)。
 */
export function networkCovers(network: readonly string[] | undefined, url: URL): boolean {
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  return (network ?? []).some((entry) => {
    const [host, only] = entry.split(":");
    return host === url.hostname && (only === undefined || only === port);
  });
}

/**
 * HTTP MCP 服务器为何不能使用 URL，或 undefined：它必须是https，或http在这个计算机上，没有用户名或密码，并且是主机 `capabilities.network` 列表。
 */
export function mcpUrlIssue(value: string, network: readonly string[] | undefined): string | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "is not a URL";
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname)))
    return "must use https, or http on this computer (127.0.0.1 or localhost)";
  if (url.username || url.password) return "can't carry a user name or password";
  if (!networkCovers(network, url)) return `is on ${url.host}, which capabilities.network doesn't list`;
  return undefined;
}

/** 由字段值取代的 `value` 副本，其中每个字符串中都有 `${config.field}`。 */
export function fillConfigReferences<T>(value: T, values: Record<string, unknown>): T {
  return JSON.parse(JSON.stringify(value), (_key, item: unknown) =>
    typeof item === "string"
      ? item.replace(/\$\{config\.([a-zA-Z0-9]+)\}/g, (_match, name: string) => String(values[name]))
      : item,
  ) as T;
}

/** 配置将一个值名作为 `${config.field}`，在其内任意位置。 */
export function configReferences(value: unknown): string[] {
  return [...new Set([...JSON.stringify(value ?? null).matchAll(/\$\{config\.([a-zA-Z0-9]+)\}/g)].map((match) => match[1]!))];
}

function semver(value: string) {
  if (!isPluginVersion(value)) return undefined;
  const [core, prerelease] = value.split("+")[0]!.split(/-(.*)/s);
  return { core: core!, prerelease: prerelease || undefined };
}

/**
 * `version` 是否在 `range` 中（准确，^ x.y.z，~ x.y.z 或XQ x.y.z），如 npm 读作：构建元数据被忽略，而预释时只匹配一个精确命名它的范围。
 */
export function satisfiesVersionRange(version: string, range: string): boolean {
  const match = /^(\^|~|>=)?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(
    range,
  );
  const parsed = semver(version);
  if (!match || !parsed) return false;
  const [, operator, major, minor, patch] = match;
  const base = `${major}.${minor}.${patch}`;
  if (!operator) return !parsed.prerelease && parsed.core === base;
  if (parsed.prerelease) return false;
  const atLeast = !isNewerPluginVersion(base, parsed.core);
  if (operator === ">=") return atLeast;
  const upper =
    operator === "~"
      ? `${major}.${Number(minor) + 1}.0`
      : major !== "0"
        ? `${Number(major) + 1}.0.0`
        : minor !== "0"
          ? `0.${Number(minor) + 1}.0`
          : `0.0.${Number(patch) + 1}`;
  return atLeast && isNewerPluginVersion(upper, parsed.core);
}

/** 检查已声明的 API 范围，即使其余的列表无效。 */
export function pluginApiIssue(
  manifest: unknown,
  hostApi = PLUGIN_HOST_API_VERSION,
): { message: string; fix: PluginVersionFix } | undefined {
  if (!isRecord(manifest) || !isRecord(manifest.engines)) return undefined;
  const range = manifest.engines["ohmygame-api"];
  if (!Check(VersionRange, range) || satisfiesVersionRange(hostApi, range)) return undefined;
  const lowest = /\d+\.\d+\.\d+/.exec(range)?.[0];
  return lowest && isNewerPluginVersion(lowest, hostApi)
    ? {
        fix: "update-app",
        message: `This plugin needs a newer version of OhMyGame: plugin API ${range}, and this version has ${hostApi}. Update OhMyGame to use it.`,
      }
    : {
        fix: "update-plugin",
        message: `This plugin was made for an older version of OhMyGame: plugin API ${range}, and this version has ${hostApi}. Its author needs to update it.`,
      };
}

/** 为什么这个版本的应用不能显示插件的页面，从他们声明的组件主页。 */
export function pluginUiIssue(
  manifest: Pick<PluginManifestV2, "ui">,
  served: readonly string[] = PLUGIN_UI_MAJORS,
  preview: ReadonlySet<string> = PLUGIN_UI_PREVIEW_MAJORS,
): { message: string; fix?: PluginVersionFix } | undefined {
  const major = manifest.ui?.major;
  if (major === undefined) return undefined;
  if (served.includes(String(major)))
    return preview.has(String(major)) && !manifest.ui?.preview
      ? { message: `Page components ${major} are in preview, so ui.preview must be true to use them` }
      : undefined;
  return major > Math.max(0, ...served.map(Number))
    ? {
        fix: "update-app",
        message: `This plugin needs a newer version of OhMyGame: its pages use page components ${major}. Update OhMyGame to use it.`,
      }
    : {
        fix: "update-plugin",
        message: `This plugin was made for an older version of OhMyGame: its pages use page components ${major}, which it no longer has. Its author needs to update it.`,
      };
}

/** 最长的工具名称为模型 APIs 接受。 */
export const AGENT_TOOL_NAME_MAX = 64;

/**
 * 名称智能体查看插件工具：跨插件独有，在字符内每个 API 模型允许工具名称。
 */
export function agentToolName(pluginId: string, tool: string): string {
  const [publisher, name] = pluginId.split("/");
  return `${publisher}__${name}__${tool}`;
}

/** 关键词工具的输入或输出计划可能使用，并包含每个工具的控件。 */
const TOOL_SCHEMA_KEYWORDS: Record<
  string,
  | "schema"
  | "schemas"
  | "map"
  | "strings"
  | "string"
  | "number"
  | "boolean"
  | "any"
  | "type"
  | "array"
> = {
  type: "type",
  title: "string",
  description: "string",
  format: "string",
  pattern: "string",
  $ref: "string",
  properties: "map",
  $defs: "map",
  required: "strings",
  items: "schema",
  additionalProperties: "schema",
  anyOf: "schemas",
  oneOf: "schemas",
  allOf: "schemas",
  not: "schema",
  enum: "array",
  const: "any",
  default: "any",
  examples: "array",
  minimum: "number",
  maximum: "number",
  exclusiveMinimum: "number",
  exclusiveMaximum: "number",
  multipleOf: "number",
  minLength: "number",
  maxLength: "number",
  minItems: "number",
  maxItems: "number",
  minProperties: "number",
  maxProperties: "number",
  uniqueItems: "boolean",
};
const COUNT_KEYWORDS = new Set([
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
  "minProperties",
  "maxProperties",
]);
const SCHEMA_TYPES = new Set([
  "object",
  "array",
  "string",
  "number",
  "integer",
  "boolean",
  "null",
]);

/**
 * 工具的 JSON Schema 存在问题：根必须描述对象，只允许上面的关键字， `$ref` 只能指向文档中。返回带有消息的 JSON 指针。
 */
export function toolSchemaIssues(schema: unknown): string[] {
  const issues: string[] = [];
  const refs: [string, string][] = [];
  const visit = (value: unknown, at: string, depth: number) => {
    if (depth > 20) return void issues.push(`${at} nests too deeply`);
    if (typeof value === "boolean") return;
    if (!value || typeof value !== "object" || Array.isArray(value))
      return void issues.push(`${at} must be a schema object`);
    for (const [keyword, child] of Object.entries(value)) {
      const where = `${at}/${keyword}`;
      const kind = TOOL_SCHEMA_KEYWORDS[keyword];
      if (!kind) issues.push(`${where} is not a supported keyword`);
      else if (kind === "schema") visit(child, where, depth + 1);
      else if (kind === "schemas") {
        if (!Array.isArray(child) || !child.length)
          issues.push(`${where} must be a non-empty array of schemas`);
        else
          child.forEach((item, index) =>
            visit(item, `${where}/${index}`, depth + 1),
          );
      } else if (kind === "map") {
        if (!child || typeof child !== "object" || Array.isArray(child))
          issues.push(`${where} must be an object of schemas`);
        else
          for (const [name, item] of Object.entries(child))
            visit(item, `${where}/${name}`, depth + 1);
      } else if (kind === "strings") {
        if (
          !Array.isArray(child) ||
          !child.every((item) => typeof item === "string")
        )
          issues.push(`${where} must be an array of strings`);
      } else if (kind === "array") {
        if (!Array.isArray(child)) issues.push(`${where} must be an array`);
      } else if (kind === "type") {
        const types = Array.isArray(child) ? child : [child];
        if (
          !types.length ||
          !types.every(
            (item) => typeof item === "string" && SCHEMA_TYPES.has(item),
          )
        )
          issues.push(`${where} must name JSON types`);
      } else if (kind !== "any" && typeof child !== kind)
        issues.push(`${where} must be a ${kind}`);
      else if (kind === "number" && COUNT_KEYWORDS.has(keyword)) {
        if (!Number.isInteger(child) || (child as number) < 0)
          issues.push(`${where} must be a non-negative integer`);
      } else if (keyword === "multipleOf" && !((child as number) > 0))
        issues.push(`${where} must be greater than 0`);
      if (
        keyword === "$ref" &&
        typeof child === "string" &&
        child.startsWith("#")
      )
        refs.push([where, child]);
      if (
        keyword === "$ref" &&
        typeof child === "string" &&
        !child.startsWith("#")
      )
        issues.push(`${where} may only point inside the schema`);
      if (keyword === "pattern" && typeof child === "string") {
        try {
          new RegExp(child, "u");
        } catch {
          issues.push(`${where} is not a valid pattern`);
        }
      }
    }
  };
  visit(schema, "", 0);
  // 本地引用必须指向文档中的某个内容。
  for (const [where, ref] of refs) {
    let target: unknown = schema;
    for (const part of ref.slice(1).split("/").slice(1)) {
      const name = decodeURIComponent(part)
        .replace(/~1/g, "/")
        .replace(/~0/g, "~");
      target =
        target && typeof target === "object" && Object.hasOwn(target, name)
          ? (target as Record<string, unknown>)[name]
          : undefined;
    }
    if (target === undefined || (ref !== "#" && !ref.startsWith("#/")))
      issues.push(`${where} points at nothing in the schema`);
  }
  if (!issues.length && (schema as { type?: unknown }).type !== "object")
    issues.push("/type must be object");
  return issues;
}
