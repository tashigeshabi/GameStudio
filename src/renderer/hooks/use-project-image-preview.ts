import { useCallback } from "react";
import type { ProjectState } from "@/shared/contracts/contracts.js";
import { getProjectCover, getProjectLogo } from "@/renderer/api/api.js";
import { ImagePreviews, useImagePreview } from "@/renderer/features/asset/image-preview.js";
import { useReadyRuntimeGeneration } from "@/renderer/features/desktop/runtime-connection.js";

// 侧边栏和项目卡可以同时使用相同的图像。
const images = new ImagePreviews();

export function useProjectImagePreview(project: ProjectState, kind: "cover" | "logo" | undefined) {
  const { id, updatedAt } = project;
  const runtime = useReadyRuntimeGeneration();
  const load = useCallback(() => kind === "logo" ? getProjectLogo(id) : getProjectCover(id), [id, kind]);
  // 项目时间戳请求检查。图像的字节决定是否更改 URL。
  return useImagePreview(kind ? JSON.stringify([id, kind]) : undefined, `${runtime}:${updatedAt}`, load, images);
}
