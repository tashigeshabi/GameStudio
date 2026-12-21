/** 图像节点工具栏中显示的类别。网格分割有自己的拾取器。 */
export const MAX_MEDIA_FRAMES = 100;
export const MAX_MEDIA_OUTPUT_BYTES = 128 * 1024 * 1024;
export const MAX_MEDIA_TOTAL_PIXELS = 64_000_000;

export const MEDIA_TOOL_GROUPS = [
  { id: "image-processing", operations: ["remove-image-background", "crop-image"] },
  {
    id: "gif-frames",
    operations: [
      "extract-gif-frames",
      "compose-gif",
      "compose-video",
    ],
  },
] as const;

export type CanvasMediaToolbarAction = CanvasMediaOperation | "remove-image-background";

/** 消耗明确命令的图像选择的操作。 */
export function isMultiImageOperation(operation: string): boolean {
  return (
    operation === "compose-gif" ||
    operation === "compose-image-layers" ||
    operation === "compose-video"
  );
}

// 智能体和 API 保留了工具栏以外的独立处理功能。
export type CanvasMediaOperation =
  | "crop-image"
  | "transcribe-audio"
  | "extract-gif-frames"
  | "compose-gif"
  | "compose-video"
  | "compose-image-layers"
  | "split-image-grid"
  | "video-frame-strip";
