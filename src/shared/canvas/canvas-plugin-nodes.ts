import { pluginParamOptionValue, type PluginContributions, type PluginParamDefinition } from "@/shared/plugins/plugin-manifest.js";
import type { PluginParamView } from "@/shared/plugins/plugins.js";

// 规则一个插件的画布节点持有它的设置和输入，由节点的形式和运行它的程序守护进程共享。一个媒体模型的设置遵循同样的规则。

export type CanvasNodeDefinition = NonNullable<PluginContributions["canvasNodes"]>[number];
export type CanvasNodeParamValue = string | number | boolean;

/** 设置值作为节点显示：人物选择什么，否则插件默认。 */
export function canvasNodeParamValue(
  param: { type: string; default?: CanvasNodeParamValue; options?: ReadonlyArray<string | { value: string }>; minimum?: number },
  value: CanvasNodeParamValue | undefined,
): CanvasNodeParamValue {
  if (value !== undefined) return value;
  if (param.default !== undefined) return param.default;
  const first = param.options?.[0];
  return param.type === "boolean" ? false : param.type === "number" ? (param.minimum ?? 0) : param.type === "select" ? (first === undefined ? "" : pluginParamOptionValue(first)) : "";
}

/**
 * 插件代码得到的值：它所声明的每一个设置，默认为没有。当一个值不匹配时，丢弃，以 `title` 命名设置。它不声明的设置值被忽略。
 */
export function pluginParams(
  declared: Record<string, PluginParamDefinition> | undefined,
  values: Record<string, CanvasNodeParamValue>,
  title: (text: string) => string = (text) => text,
): Record<string, CanvasNodeParamValue> {
  const params: Record<string, CanvasNodeParamValue> = {};
  for (const [key, param] of Object.entries(declared ?? {})) {
    const value = canvasNodeParamValue(param, Object.hasOwn(values, key) ? values[key] : undefined);
    const issue = pluginParamIssue(param, value);
    if (issue) throw new Error(`${title(param.title)} ${issue}`);
    params[key] = value;
  }
  return params;
}

/** `value` 对于一个设定有什么问题，比如"必须在4到8之间"，或者在合适时无作用。 */
export function pluginParamIssue(
  param: { type: string; options?: ReadonlyArray<string | { value: string }>; minimum?: number; maximum?: number },
  value: CanvasNodeParamValue,
): string | undefined {
  const expected = param.type === "boolean" ? "boolean" : param.type === "number" ? "number" : "string";
  if (typeof value !== expected || (typeof value === "number" && !Number.isFinite(value)))
    return `must be a ${expected === "string" ? "text" : expected}`;
  if (typeof value === "number" && ((param.minimum !== undefined && value < param.minimum) || (param.maximum !== undefined && value > param.maximum)))
    return `must be between ${param.minimum ?? "-∞"} and ${param.maximum ?? "∞"}`;
  const options = param.options?.map(pluginParamOptionValue);
  if (param.type === "select" && !options?.includes(String(value)))
    return `must be one of: ${options?.join(", ")}`;
  return undefined;
}

/** 已宣布的设置为表格，显示它们， `text` 将每个标题都用所请求的语言。 */
export function pluginParamViews(
  declared: Record<string, PluginParamDefinition> | undefined,
  text: (value: string) => string,
): PluginParamView[] {
  return Object.entries(declared ?? {}).map(([key, param]) => ({
    key,
    type: param.type,
    title: text(param.title),
    ...(param.description ? { description: text(param.description) } : {}),
    ...(param.default !== undefined ? { default: param.default } : {}),
    ...(param.options ? { options: param.options.map((option) => typeof option === "string" ? { value: option, title: option } : { value: option.value, title: text(option.title) }) } : {}),
    ...(param.minimum !== undefined ? { minimum: param.minimum } : {}),
    ...(param.maximum !== undefined ? { maximum: param.maximum } : {}),
  }));
}

/**
 * 对照节点需要的输入进行检查：每一个需要的输入都连接，一个需要它一个的源，以及它接受的类型。输入时不声明的节点被忽略。
 */
export function canvasNodeInputs<T extends { type: string }>(
  definition: CanvasNodeDefinition,
  inputs: Record<string, T[]>,
  title: (text: string) => string = (text) => text,
): Record<string, T[]> {
  const checked: Record<string, T[]> = {};
  for (const input of definition.inputs ?? []) {
    const sources = Object.hasOwn(inputs, input.id) ? inputs[input.id]! : [];
    const name = title(input.title);
    if (!sources.length && !input.optional) throw new Error(`Connect something to ${name}`);
    if (sources.length > 1 && !input.multiple) throw new Error(`${name} takes one ${input.accepts}`);
    if (sources.some((source) => source.type !== input.accepts)) throw new Error(`${name} takes ${input.accepts === "model" ? "3D model" : input.accepts} only`);
    checked[input.id] = sources;
  }
  return checked;
}
