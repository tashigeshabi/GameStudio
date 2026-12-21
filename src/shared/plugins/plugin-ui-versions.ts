// 应用按主版本提供页面组件，访问路径为
// /_ohmygame/ui/<major>/，对应源码目录 packages/plugin-ui/ui/<major>/。
// 仅为在清单中主动启用预览版的插件加载预览组件。预览版可随发布变化，稳定版只允许扩展。
//
// 保存此文件而不导入：合同检查（scripts/plugin-ui-contract.ts） 将副本加载到分支上，以了解哪些主要内容在那里是稳定的。

/** 每一个主应用服务。 */
export const PLUGIN_UI_MAJORS: readonly string[] = ["1"];

/** 仍然在预览中的主要内容。版本1在插件 API 2.2。中变得稳定。 */
export const PLUGIN_UI_PREVIEW_MAJORS: ReadonlySet<string> = new Set<string>();

/**
 * 较新的主要项目已经更换，其日期（YYYY - MM - DD）出来了，直到这一日期结束。合同检查允许一个稳定的主要项目只有在日期过后才能进行。
 */
export const PLUGIN_UI_RETIRING: Readonly<Record<string, { since: string; until: string }>> = {};

/** 换人少校至少要待多久。 */
export const PLUGIN_UI_SUPPORT_MONTHS = 12;

/** 第一天（YYYY - MM - DD），这个日期更换的少校可能停止服役。 */
export function pluginUiSupportEnd(since: string): Date {
  const end = new Date(`${since}T00:00:00Z`);
  end.setUTCMonth(end.getUTCMonth() + PLUGIN_UI_SUPPORT_MONTHS);
  return end;
}

/** 更换的少校服务时间少于支助窗口，按日期计算。 */
export function pluginUiSupportIssues(retiring: typeof PLUGIN_UI_RETIRING): string[] {
  return Object.entries(retiring).flatMap(([major, { since, until }]) => {
    const earliest = pluginUiSupportEnd(since);
    const last = new Date(`${until}T00:00:00Z`);
    return Number.isNaN(earliest.getTime()) || Number.isNaN(last.getTime()) || last < earliest
      ? [`Components ${major} must be served for ${PLUGIN_UI_SUPPORT_MONTHS} months after ${since}, not until ${until}`]
      : [];
  });
}
