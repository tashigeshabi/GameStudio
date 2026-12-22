import type { AssetCanvasReference, VideoModel, VideoReferenceMode } from "@/shared/contracts/contracts.js";

export type VideoReferenceMentions = Record<string, AssetCanvasReference>;
const mentionPattern = /@(Image[1-9][0-9]*)(?![\w])/g;

export function sameVideoReference(left: AssetCanvasReference, right: AssetCanvasReference): boolean {
  return left.type === "node" && right.type === "node" ? left.nodeId === right.nodeId
    : left.type === "library" && right.type === "library" && left.assetId === right.assetId;
}

/** 删除后保留别名，这样旧的提法永远不能瞄准新图像。 */
export function videoReferenceAliases(references: readonly AssetCanvasReference[], saved: VideoReferenceMentions = {}): VideoReferenceMentions {
  const aliases = { ...saved };
  let next = Math.max(0, ...Object.keys(aliases).map((key) => Number(key.slice(5)) || 0)) + 1;
  for (const reference of references) {
    if (!Object.values(aliases).some((existing) => sameVideoReference(existing, reference))) aliases[`Image${next++}`] = reference;
  }
  return aliases;
}

/** 将稳定的 UI 别名溶入实际提交提供者的顺序中。 */
export function resolveVideoMentions(prompt: string, references: readonly AssetCanvasReference[], saved: VideoReferenceMentions = {}): string {
  const aliases = videoReferenceAliases(references, saved);
  return prompt.replace(mentionPattern, (_, alias: string) => {
    const reference = aliases[alias];
    const index = reference ? references.findIndex((candidate) => sameVideoReference(reference, candidate)) : -1;
    if (index < 0) throw new Error(`@${alias} refers to a missing image. Remove the mention or add the image again.`);
    return `Image ${index + 1}`;
  });
}

export function videoReferenceMode(model: VideoModel | undefined, requested?: VideoReferenceMode): VideoReferenceMode {
  // 在模式选择存在前保存的棋盘使用 first/last 框架。
  return model?.referenceModes?.length ? requested ?? "frame" : model?.imageReferenceMode ?? "frame";
}

export function videoReferenceLimit(model: VideoModel | undefined, requested?: VideoReferenceMode): number {
  return videoReferenceMode(model, requested) === "frame" ? Math.min(2, model?.maxImageReferences ?? 0) : model?.maxImageReferences ?? 0;
}

export function videoReferenceAspectRatios(model: VideoModel | undefined, count: number, requested?: VideoReferenceMode) {
  if (count > 0) {
    if (videoReferenceMode(model, requested) === "frame" && model?.frameAspectRatios?.length) return model.frameAspectRatios;
    if (model?.imageAspectRatios?.length) return model.imageAspectRatios;
  }
  return model?.aspectRatios ?? [];
}
