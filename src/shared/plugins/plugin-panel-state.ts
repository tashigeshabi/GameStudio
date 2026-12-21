// 插件的面板用（API 2.3.5.0） 打开： `state` 的页面听到，从命令（`run.state`），页面（`host.panels.open`） 或本地代码（`context.panels.open`）。每种方式都用 `panelStateIssue` 检查它。

/**
 * 最多一个面板的 `state` 是，作为 JSON：足够说出该往何处去，比如 `{ "effect": "impacts/ricochet" }`，而不是携带其内容。
 */
export const PLUGIN_PANEL_STATE_MAX_CHARS = 16_000;

/** 为什么一个面板的 `state` 不能发送，或者说 undefined 可以： JSON 最多 `PLUGIN_PANEL_STATE_MAX_CHARS`。 */
export function panelStateIssue(state: unknown): string | undefined {
  let json: string | undefined;
  try {
    json = JSON.stringify(state);
  } catch {
    json = undefined;
  }
  if (json === undefined) return "a panel's state is JSON";
  return json.length > PLUGIN_PANEL_STATE_MAX_CHARS
    ? `a panel's state is at most ${PLUGIN_PANEL_STATE_MAX_CHARS.toLocaleString("en")} characters of JSON`
    : undefined;
}
