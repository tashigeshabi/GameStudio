import { readFile } from "node:fs/promises";
import { convertToPng } from "@earendil-works/pi-coding-agent";
import sharp from "sharp";
import type { AssetCanvasNode, AssetCanvasReference, AssetCanvasTextReference, ProjectState, PromptImage, RunToolRequest, RunVideoToolRequest, ToolId, ToolRun, ToolRunFile } from "@/shared/contracts/contracts.js";
import { audioSettings } from "@/shared/media/audio.js";
import { combineAssetCanvasPrompt } from "@/shared/canvas/asset-canvas.js";
import { buildModel3DToolRequest } from "@/shared/media/generation-config.js";
import { imageModelParams, model3DOptions } from "@/shared/canvas/canvas-node-params.js";
import { resolveVideoMentions } from "@/shared/media/video-references.js";
import { addCanvasAsset } from "@/daemon/modules/canvas/canvas-assets.js";
import { CanvasError } from "@/daemon/modules/canvas/canvas-files.js";
import type { ProjectManager } from "@/daemon/modules/project/project.service.js";
import type { ToolRunner } from "@/daemon/services/tools.js";
import { getWorkspaceMedia } from "@/daemon/modules/project/workspace.js";

// 每个呼叫者要求生成器的都是在这里建造的，从项目中的文件，它所做的保存在这里：画布节点和智能体的直接工具发送相同的请求，用于相同的设置，并保持结果的相同方式。

/** 请求，其输入图片是项目文件，通过工作区——相对路径。 */
export type MediaRecipe =
  | { toolId: "generate-image"; request: Extract<RunToolRequest, { prompt: string; imageModel?: unknown }>; images?: readonly string[] }
  | { toolId: "image-to-3d"; request: Omit<Extract<RunToolRequest, { targetPolycount?: number }>, "images">; images?: readonly string[] }
  | { toolId: "remove-image-background"; request: Omit<Extract<RunToolRequest, { image: PromptImage }>, "image">; images: readonly [string] }
  | { toolId: Exclude<ToolId, "generate-image" | "image-to-3d" | "remove-image-background">; request: RunToolRequest; images?: undefined };

/** 画布上的生成节点：每个节点都用应用的一台发电机制作媒体。 */
export type MediaNodeType = "image" | "video" | "model-3d" | "animate-3d" | "audio";
export type MediaNode = Extract<AssetCanvasNode, { type: MediaNodeType }>;
/** 一个媒体节点的设置，没有它的输出。 */
export type MediaNodeData<T extends MediaNodeType> = Omit<Extract<AssetCanvasNode, { type: T }>["data"], "assetId">;
/** 画布上有一个媒体工具放它的节点：一个板子，一个现有的节点，和一个标签。 */
export type CanvasTarget = { boardId?: string; nodeId?: string; title?: string };
/** 一个节点的设置来自一个工具的调用： `reference` 名称是输入文件，作为节点保存； `current` 是正在重生成的节点。 */
export type MediaNodeSettings<T extends MediaNodeType> = (reference: (file: string) => Promise<AssetCanvasReference>, current?: MediaNodeData<T>) => Promise<MediaNodeData<T>>;

/**
 * 一个节点的设置要问它的生成器什么。 `path` 给项目文件一个输入引用名称； `linked` 是一个即时源添加的文本，例如文本节点的文本。
 */
export async function nodeRecipe(
  node: MediaNode,
  path: (reference: AssetCanvasReference) => string,
  linked: (source: AssetCanvasTextReference | undefined) => Promise<string | undefined>,
): Promise<MediaRecipe> {
  if (node.type === "image" && node.data.backgroundRemoval) {
    if (node.data.images.length !== 1 || !node.data.model) throw new CanvasError("Choose one source image and a background removal provider");
    return { toolId: "remove-image-background", request: { model: node.data.model }, images: [path(node.data.images[0]!)] };
  }
  if (node.type === "animate-3d") {
    if (!node.data.source || !node.data.actionIds.length) throw new CanvasError("Choose a source model and animation actions first");
    return { toolId: "animate-3d", request: { model: node.data.model, options: model3DOptions(node.data.params), path: path(node.data.source), actionIds: node.data.actionIds, heightMeters: node.data.params.heightMeters } };
  }
  if (node.type === "model-3d") {
    const operation = node.data.operation ?? "image";
    if (operation === "image" && !node.data.images.length) throw new CanvasError("Add a reference image before generating");
    const text = await linked(node.data.promptSource);
    const prompt = combineAssetCanvasPrompt(text, node.data.prompt ?? "");
    const options = model3DOptions(node.data.params);
    return { toolId: "image-to-3d", request: { ...buildModel3DToolRequest({ ...node.data.params, model: node.data.model }, operation), operation, ...(prompt ? { prompt } : {}), ...(node.data.source ? { sourcePath: path(node.data.source) } : {}), ...(options ? { options } : {}) }, images: node.data.images.map(path) };
  }
  if (node.type === "audio") {
    const linkedText = await linked(node.data.promptSource);
    const prompt = combineAssetCanvasPrompt(linkedText, node.data.prompt);
    if (!prompt) throw new CanvasError("Add a prompt before generating audio");
    const params = node.data.params ?? {};
    return { toolId: "generate-audio", request: {
      ...audioSettings(params), prompt,
      ...(node.data.kind ? { kind: node.data.kind } : {}),
      ...(node.data.model ? { model: node.data.model } : {}),
      ...(params.durationSeconds !== undefined ? { durationSeconds: params.durationSeconds } : {}),
      ...(params.loop !== undefined ? { loop: params.loop } : {}),
      ...(params.instrumental !== undefined ? { instrumental: params.instrumental } : {}),
    } };
  }
  if (node.type !== "image" && node.type !== "video") throw new CanvasError("Unsupported generation node");
  const prompt = combineAssetCanvasPrompt(await linked(node.data.promptSource), node.data.prompt);
  if (!prompt && (node.type !== "image" || !node.data.images.length)) throw new CanvasError("Add a prompt or reference image before generating");
  if (node.type === "image") {
    // 序列模板留给它绘制的动作。
    if (prompt.includes("{USER_ACTION}")) throw new CanvasError("Replace {USER_ACTION} in the prompt with the action before generating");
    const own = imageModelParams(node.data.params);
    return { toolId: "generate-image", request: { prompt, resolution: node.data.params.resolution, aspectRatio: node.data.params.aspectRatio, ...(node.data.model ? { imageModel: node.data.model } : {}), ...(node.data.model && Object.keys(own).length ? { params: own } : {}), ...(node.data.transparentBackground ? { transparentBackground: true } : {}) }, images: node.data.images.map(path) };
  }
  const references = node.data.references.map((reference) => ({ type: "image" as const, path: path(reference) }));
  let resolvedPrompt: string;
  try { resolvedPrompt = resolveVideoMentions(prompt, node.data.references, node.data.referenceMentions); }
  catch (cause) { throw new CanvasError(cause instanceof Error ? cause.message : String(cause)); }
  const { resolution, aspectRatio, duration } = node.data.params;
  return { toolId: "generate-video", request: { prompt: resolvedPrompt, model: node.data.model, resolution, aspectRatio, duration, references, ...(node.data.referenceMode ? { referenceMode: node.data.referenceMode } : {}) } };
}

const STILL_IMAGES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

/** 要求配方，并读出其图片。 */
export async function mediaRequest(workspace: string, recipe: MediaRecipe): Promise<{ toolId: ToolId; request: RunToolRequest }> {
  const images = await Promise.all((recipe.images ?? []).map((file) => referenceImage(workspace, file, recipe.toolId === "image-to-3d")));
  if (recipe.toolId === "remove-image-background") return { toolId: recipe.toolId, request: { ...recipe.request, image: images[0]! } };
  // 键按画布节点总是发送的顺序：重用一个节点的输出来比较其请求的散列。
  if (recipe.toolId === "image-to-3d") return { toolId: recipe.toolId, request: { images, ...recipe.request } };
  if (recipe.toolId === "generate-image") return { toolId: recipe.toolId, request: { ...recipe.request, ...(recipe.images ? { images } : {}) } };
  if (recipe.toolId === "generate-video") {
    for (const reference of (recipe.request as RunVideoToolRequest).references ?? []) {
      if ((await projectMedia(workspace, reference.path)).mediaType !== "image") throw new CanvasError("Video generation currently accepts image references only");
    }
  }
  return { toolId: recipe.toolId, request: recipe.request };
}

/** 要发送的图片：发电机仍取 PNG， JPEG 或 WebP，和 3D 发电机 PNG 或 JPEG。 */
async function referenceImage(workspace: string, file: string, model3d: boolean): Promise<PromptImage> {
  const source = await projectMedia(workspace, file);
  if (!STILL_IMAGES.has(source.contentType)) throw new CanvasError(model3d ? "3D generation requires PNG, JPEG or WebP reference images" : "Reference images must be PNG, JPEG, WebP or GIF");
  const bytes = await readFile(source.absolutePath);
  // 动画 GIF，如图示，作为首个帧发送。
  if (source.contentType === "image/gif") {
    const png = await sharp(bytes, { animated: false }).png().toBuffer().catch(() => { throw new CanvasError("Could not read the GIF reference image"); });
    return { mediaType: "image/png", data: png.toString("base64") };
  }
  if (model3d && source.contentType === "image/webp") {
    const png = await convertToPng(bytes.toString("base64"), source.contentType);
    if (!png) throw new CanvasError("Could not convert the WebP reference image to PNG");
    return { mediaType: "image/png", data: png.data };
  }
  return { mediaType: source.contentType as PromptImage["mediaType"], data: bytes.toString("base64") };
}

/** 要发送的项目文件，或者请求错误命名它，比如何时被删除。 */
function projectMedia(workspace: string, file: string): ReturnType<typeof getWorkspaceMedia> {
  return getWorkspaceMedia(workspace, file).catch((cause: unknown) => { throw new CanvasError(`${file}: ${cause instanceof Error ? cause.message : String(cause)}`); });
}

/**
 * 保存一个运行到项目媒体并记录它：它的名字来自提示，提示（如生成，插件更改时），以及它知道的声音或3D模型，带有3D模型的预览。
 */
export async function saveGeneratedMedia(
  project: ProjectState,
  projects: Pick<ProjectManager, "addMedia">,
  tools: Pick<ToolRunner, "file">,
  run: ToolRun,
  prompt?: string,
  signal?: AbortSignal,
): Promise<{ id: string; path: string; output: ToolRunFile }> {
  const output = run.files.find((file) => file.role === "audio") ?? run.files[0];
  const content = output && await tools.file(run.id, output.name);
  if (!output || !content) throw new CanvasError("Generation returned no file", 502);
  signal?.throwIfAborted();
  const recorded = (run.prompt ?? prompt)?.trim();
  const { id, asset } = await addCanvasAsset(project, projects, output.title ?? output.name, { bytes: content.bytes }, {
    origin: "generated",
    ...(recorded ? { prompt: recorded } : {}),
    ...(output.audio ? { audio: output.audio } : {}),
    ...(output.model3d ? { model3d: output.model3d } : {}),
    ...(content.preview ? { preview: { bytes: content.preview.bytes, extension: content.preview.mediaType === "image/png" ? "png" : "jpg" } } : {}),
  });
  output.assetId = id;
  return { id, path: asset.path, output };
}
