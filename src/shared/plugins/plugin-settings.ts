import type { PluginManifestV2 } from "./plugin-manifest.js";

/**
 * 一个插件自己的设置部分，来自 `contributes.settings`：显示的字段，对于一个具有本地代码的插件，状态读取和运行在其应用激活中的行动。连接插件（`sessions`） 用于对齐；其他用于检查它们需要在这个计算机上的内容。
 */
export interface PluginSettingsView {
  fields: string[];
  /** 一个 `{ widget: "status" }` 行和一个原生的 `settings-status` 命令。 */
  status: boolean;
  /** 连接插件调用区域连接；其他状态。 */
  connection: boolean;
  actions: Array<{ id: string; title: string; description?: string }>;
}

export interface PluginSettingsStatus {
  message: string;
  detail?: string;
  /** API 2.6：一个 HTTPS 授权页面，仅通过设置动作或明确点击打开。 */
  link?: { title: string; url: string; expiresAt: number };
  /** 由主机在明确动作后设置，保存配置；永远不包含证书。 */
  configurationChanged?: boolean;
  /** 短命消息复制到外部服务，阅读永远不会更新。 */
  code?: { text: string; expiresAt: number };
  /** 目前只有这些宣布的行动。 */
  actions: string[];
}

export function pluginSettingsView(
  manifest: PluginManifestV2,
  text = (value: string) => value,
): PluginSettingsView | undefined {
  const settings = manifest.contributes?.settings;
  if (!settings) return undefined;
  const rows = settings.groups.flatMap((group) => group.rows);
  const status = rows.some((row) => "widget" in row && row.widget === "status") && hasSettingsStatusCommand(manifest);
  // 任何其他插件的设置行只有在它能回答一个读到的状态后才会生效；直到那时，它的字段和命令会一直保持原样。
  if (!manifest.capabilities?.sessions && !status) return undefined;
  return {
    fields: rows.flatMap((row) => ("field" in row ? [row.field] : [])),
    status,
    connection: manifest.capabilities?.sessions === true,
    actions: rows.flatMap((row) =>
      "action" in row
        ? [
            {
              id: row.action.command,
              title: text(row.title),
              ...(row.description
                ? { description: text(row.description) }
                : {}),
            },
          ]
        : [],
    ),
  };
}

/** 插件的代码能否回答状态读取：本地的 `settings-status` 命令，更改不文件，并构建无任何内容。 */
export function hasSettingsStatusCommand(manifest: Pick<PluginManifestV2, "entrypoints" | "contributes">): boolean {
  const run = manifest.contributes?.commands?.find((command) => command.id === "settings-status")?.run;
  return !!manifest.entrypoints?.native && !!run && "native" in run && run.changesFiles === false && !run.build;
}

export function isPluginSettingsCommand(
  manifest: PluginManifestV2,
  command: string,
): boolean {
  const view = pluginSettingsView(manifest);
  return (
    !!view &&
    ((command === "settings-status" && view.status) ||
      view.actions.some((action) => action.id === command))
  );
}

/** 原生结果跨越主机边界；永远不暴露任意对象或未绑定的文本。 */
export function readPluginSettingsStatus(
  value: unknown,
  view: PluginSettingsView,
): PluginSettingsStatus {
  const object = (v: unknown): v is Record<string, unknown> =>
    !!v && typeof v === "object" && !Array.isArray(v);
  const text = (v: unknown, max: number): v is string =>
    typeof v === "string" && v.length > 0 && v.length <= max;
  const validLink = (link: unknown) => {
    if (
      !object(link) ||
      !text(link.title, 100) ||
      !text(link.url, 8192) ||
      !Number.isSafeInteger(link.expiresAt) ||
      (link.expiresAt as number) <= 0 ||
      (link.expiresAt as number) > 8_640_000_000_000_000
    )
      return false;
    try {
      const url = new URL(link.url);
      return url.protocol === "https:" && !url.username && !url.password;
    } catch {
      return false;
    }
  };
  if (
    !object(value) ||
    !text(value.message, 500) ||
    (value.detail !== undefined && !text(value.detail, 2000)) ||
    (value.link !== undefined && !validLink(value.link)) ||
    !Array.isArray(value.actions) ||
    value.actions.length > 10 ||
    !value.actions.every(
      (id) =>
        typeof id === "string" &&
        view.actions.some((action) => action.id === id),
    ) ||
    (value.code !== undefined &&
      (!object(value.code) ||
        !text(value.code.text, 200) ||
        !Number.isSafeInteger(value.code.expiresAt) ||
        (value.code.expiresAt as number) <= 0 ||
        (value.code.expiresAt as number) > 8_640_000_000_000_000))
  )
    throw new Error("The plugin returned invalid settings status");
  return {
    message: value.message,
    ...(value.link === undefined
      ? {}
      : {
          link: {
            title: (value.link as PluginSettingsStatus["link"])!.title,
            url: (value.link as PluginSettingsStatus["link"])!.url,
            expiresAt: (value.link as PluginSettingsStatus["link"])!.expiresAt,
          },
        }),
    ...(value.detail === undefined ? {} : { detail: value.detail as string }),
    ...(value.code === undefined
      ? {}
      : {
          code: {
            text: (value.code as Record<string, unknown>).text as string,
            expiresAt: (value.code as Record<string, unknown>)
              .expiresAt as number,
          },
        }),
    actions: [...new Set(value.actions as string[])],
  };
}
