/** 一种工具的输出量显示在对话中：从开始到结束，一半。 */
export const MAX_TOOL_OUTPUT = 12_000;

/** 将输出缩短到显示的内容。文本已经缩短，文本不会变。 */
export function boundToolOutput(value: string): string {
  if (value.length <= MAX_TOOL_OUTPUT) return value;
  const half = MAX_TOOL_OUTPUT / 2;
  return `${value.slice(0, half)}\n\n... output truncated ...\n\n${value.slice(-half)}`;
}
