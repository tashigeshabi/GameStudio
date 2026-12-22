import type { Model3DAnimationAction, Model3DActionId, Model3DBalance, Model3DMetadata, Model3DOperation, Model3DOptions, Model3DModel, Model3DModelRef, PromptImage } from "@/shared/contracts/contracts.js";

export type { Model3DAnimationAction };

import type { MediaTaskJournal } from "@/daemon/modules/media/media-task-journal.js";

export interface Model3DGenerationInput {
  operation?: Exclude<Model3DOperation, "animate">;
  prompt?: string;
  source?: Buffer;
  options?: Model3DOptions;
  execution?: Model3DExecution;
  /** 保留插件提供者的任务，因此在重启后再次重试。 */
  journal?: MediaTaskJournal;
  model: Model3DModelRef;
  images: PromptImage[];
  targetPolycount?: number;
  texture?: boolean;
  pbr?: boolean;
}

export interface Model3DAnimationInput {
  /** 适合选定供应商和钻机类型的 GLB 型。 */
  model: Buffer;
  actionIds: Model3DActionId[];
  providerModel?: Model3DModelRef;
  options?: Model3DOptions;
  forwardAxis?: Model3DMetadata["forwardAxis"];
  execution?: Model3DExecution;
  heightMeters?: number;
  /** 将插件装配和动画步骤保存到最后素材被存储为止。 */
  journal?: MediaTaskJournal;
}

export interface Generated3DModel {
  bytes: Buffer;
  mediaType: "model/gltf-binary";
  requestId?: string;
  metadata?: Partial<Model3DMetadata>;
}

export interface Model3DGenerator {
  generate(input: Model3DGenerationInput, signal?: AbortSignal): Promise<Generated3DModel>;
  /** 装配和动画；没有它，供应商不能给模型动画。 */
  animate?(input: Model3DAnimationInput, signal?: AbortSignal): Promise<Generated3DModel>;
  animations?(signal?: AbortSignal, model?: Model3DModelRef, options?: Model3DOptions): Promise<Model3DAnimationAction[]>;
  operationModels?(): Promise<Model3DModel[]>;
  balance?(model: Model3DModelRef, signal?: AbortSignal): Promise<Model3DBalance>;
  resolveOperationModel?(model: Model3DModelRef | undefined, operation: Model3DOperation): Promise<Model3DModel | undefined>;
  resolveModel?(model?: Model3DModelRef): Promise<Model3DModel | undefined>;
}

/** 私人耐久任务证书；从未寄给渲染器。 */
export interface Model3DExecution {
  submitted<T extends Record<string, string>>(stage: string, scope: string, input: unknown, create: () => Promise<T>): Promise<T>;
}
export class Model3DGenerationError extends Error {
  constructor(message: string, readonly statusCode = 502) {
    super(message);
  }
}

/** 仅使用主机获取的证明从未被调用。永远不要用于不确定的运输故障。 */
export class Model3DRequestNotSent extends Model3DGenerationError {}

/** 流线时绑定下载的文物，然后分配完整的 GLB。 */
export async function readModel3DResult(response: Response): Promise<Buffer> {
  const maximum = 100 * 1024 * 1024;
  if (!response.body) throw new Model3DGenerationError("Generated model download is empty");
  if (Number(response.headers.get("content-length")) > maximum) {
    await response.body.cancel().catch(() => {});
    throw new Model3DGenerationError("Generated model is too large", 413);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maximum) throw new Model3DGenerationError("Generated model is too large", 413);
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (!size) throw new Model3DGenerationError("Generated model download is empty");
  return Buffer.concat(chunks);
}
