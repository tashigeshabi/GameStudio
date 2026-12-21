// 人物的插件是什么：模型服务，智能体，引擎或平台，或制作游戏的工具。
// 插件页面、 设置和作曲家的@ 菜单都这样排序插件，从列表中添加的而不是作者选择的类别，因此一个只添加模型提供者的插件从不被列入艺术工具中。

/** 插件页按顺序列出它们。 */
export const PLUGIN_ROLES = ["engines", "agents", "models", "tools"] as const;
export type PluginRole = (typeof PLUGIN_ROLES)[number];

/** 如何决定插件的作用。 */
export interface PluginRoleFacts {
  /** 每个 `contributes` 中有多少人列出其列表加，因为市场 `adds` 的计算数；0是零。 */
  adds: Readonly<Record<string, number | undefined>>;
  categories?: readonly string[];
}

/** 列出仅服务于其他对象的列表：为它们设置的设置，以及项目类型所玩的输入。 */
const SUPPORTING = new Set(["settings", "inputMaps"]);

/**
 * 一个插件的角色，按 `PLUGIN_ROLES` 顺序排列。
 * 添加模型提供者的是一个模型服务，添加智能体的是一个智能体；一个插件可以同时是，因为一个与自己的模型的编码智能体是。
 * 一种是增加项目类型，或说是引擎，是引擎或平台，其工具和技能是其中的一部分。
 * 其他一切都是工具，包括迄今没有增加的任何工具。
 */
export function pluginRoles({ adds, categories = [] }: PluginRoleFacts): PluginRole[] {
  const has = (key: string) => (adds[key] ?? 0) > 0;
  const engine = has("projectTypes") || categories.includes("engine");
  const rest = Object.keys(adds).some((key) => has(key) && !SUPPORTING.has(key) && key !== "providers" && key !== "agents" && key !== "projectTypes");
  const roles = new Set<PluginRole>();
  if (engine) roles.add("engines");
  if (has("agents")) roles.add("agents");
  if (has("providers")) roles.add("models");
  if (!engine && (rest || !roles.size)) roles.add("tools");
  return PLUGIN_ROLES.filter((role) => roles.has(role));
}

/** 每个清单中有多少个是 `contributes`，市场计算它们；一个是一。 */
export function manifestAdds(contributes: Readonly<Record<string, unknown>> | undefined): Record<string, number> {
  return Object.fromEntries(Object.entries(contributes ?? {}).map(([key, value]) => [key, Array.isArray(value) ? value.length : value ? 1 : 0]));
}

/**
 * 模式服务是一条通过一条钥匙为许多公司的模型服务的一个网关，如同Fal和 SiliconFlow 一样；否则它就为公司自己的模型服务，或者为个人运行的模型服务。只有插件可以说出什么。
 */
export const isGatewayPlugin = (categories: readonly string[] | undefined): boolean => Boolean(categories?.includes("gateway"));
