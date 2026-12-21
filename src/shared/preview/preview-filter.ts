// 插件预览过滤器：人物所看到的游戏上方的颜色矩阵，如彩色视觉模拟。只有红、绿和蓝的更改；α 被保存。屏幕截图、 封面和录音保持未过滤。

export const PREVIEW_FILTER_COLOR_SPACES = ["linearRGB", "sRGB"] as const;
export type PreviewFilterColorSpace = (typeof PREVIEW_FILTER_COLOR_SPACES)[number];

export interface PreviewColorFilter {
  /** 矩阵的空间工作在 SVG 的 `color-interpolation-filters` 中。 */
  colorSpace: PreviewFilterColorSpace;
  /** 红，绿和蓝的排成一排，每排都超过红，绿和蓝的。 */
  matrix: number[][];
  /** 于矩阵后加入红，绿和蓝。 */
  offset?: number[];
}

export const PREVIEW_FILTER_MAX_COEFFICIENT = 4;

const finite = (value: unknown, limit: number) =>
  typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= limit;

const triple = (value: unknown, limit: number) =>
  Array.isArray(value) && value.length === 3 && value.every((item) => finite(item, limit));

/** `value` 是否是过滤器，游戏主机可以应用，因为它是发送到交叉的。 */
export function isPreviewColorFilter(value: unknown): value is PreviewColorFilter {
  if (!value || typeof value !== "object") return false;
  const filter = value as Partial<PreviewColorFilter>;
  return PREVIEW_FILTER_COLOR_SPACES.includes(filter.colorSpace as PreviewFilterColorSpace) &&
    Array.isArray(filter.matrix) && filter.matrix.length === 3 &&
    filter.matrix.every((row) => triple(row, PREVIEW_FILTER_MAX_COEFFICIENT)) &&
    (filter.offset === undefined || triple(filter.offset, 1));
}

/** 滤波器作为 `feColorMatrix` 值：四行五，α通过。 */
export function colorMatrixValues(filter: PreviewColorFilter): string {
  const rows = filter.matrix.map((row, index) => [...row, 0, filter.offset?.[index] ?? 0]);
  return [...rows, [0, 0, 0, 1, 0]].map((row) => row.join(" ")).join(" ");
}
