import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { expect } from "vitest";
import { createAssetGenerationNode, type AssetCanvasStarter } from "../src/shared/canvas/asset-canvas.js";
import type { CanvasBoardDetail, CanvasWorkspaceDetail } from "../src/shared/canvas/canvas-workspace.js";
import type { AssetCanvasNode, AssetCanvasReference, ToolJob } from "../src/shared/contracts/contracts.js";

type Data<T extends AssetCanvasStarter> = Extract<AssetCanvasNode, { type: T }>["data"];
/** 要更改的节点设置； `params` 只更改它命名的设置。 */
type NodeData<T extends AssetCanvasStarter> = Partial<Omit<Data<T>, "params">> & { params?: Partial<NonNullable<Data<T>["params"]>> };

export interface CanvasGeneration {
  /** 生成请求的回复：202与工作，或棋盘或画布拒绝的错误。 */
  response: LightMyRequestResponse;
  projectId: string;
  nodeId: string;
  /** 等待工作离开 `running`，并用节点输出素材返回。 */
  finished(timeout?: number): Promise<ToolJob & { assetId?: string }>;
}

/**
 * 生成一次在画布节点，一个人或 Agent 的方式：在项目板上添加一个带有 `data` 的节点，并要求画布生成。 `data` 可以为项目制作，比如在画布上引用。
 */
export async function generateOnCanvas<T extends AssetCanvasStarter>(
  app: FastifyInstance,
  type: T,
  data: NodeData<T> | ((projectId: string) => Promise<NodeData<T>>),
  options: { projectId?: string; headers?: Record<string, string> } = {},
): Promise<CanvasGeneration> {
  const headers = options.headers ?? {};
  const projectId = options.projectId
    ?? (await app.inject({ method: "POST", url: "/projects", headers, payload: { name: "Generation", type: "asset-canvas" } })).json<{ id: string }>().id;
  const base = `/projects/${projectId}/canvas`;
  const workspace = (await app.inject({ method: "GET", url: `${base}/workspace`, headers })).json<CanvasWorkspaceDetail>();
  const boardUrl = `${base}/boards/${workspace.boards[0]!.id}`;
  const board = (await app.inject({ method: "GET", url: boardUrl, headers })).json<CanvasBoardDetail>();
  const node = createAssetGenerationNode(type, { x: 0, y: 0 });
  const { params, ...settings } = typeof data === "function" ? await data(projectId) : data;
  Object.assign(node.data, settings, params ? { params: { ...node.data.params, ...params } } : {});
  board.board.nodes.push(node);
  board.board.editorLayout.nodes[node.id] = node.position;
  const saved = await app.inject({ method: "PUT", url: boardUrl, headers, payload: board });
  // 棋盘拒绝保存永不生成的节点；其反应是拒绝。
  const response = saved.statusCode === 200
    ? await app.inject({ method: "POST", url: `${boardUrl}/nodes/${node.id}/generate`, headers })
    : saved;
  return {
    response,
    projectId,
    nodeId: node.id,
    async finished(timeout = 10_000) {
      expect(response.statusCode, response.body).toBe(202);
      const id = response.json<ToolJob>().id;
      let job: ToolJob | undefined;
      await expect.poll(async () => {
        job = (await app.inject({ method: "GET", url: `${base}/jobs`, headers })).json<ToolJob[]>().find((item) => item.id === id);
        return job?.status;
      }, { timeout }).not.toBe("running");
      const current = (await app.inject({ method: "GET", url: boardUrl, headers })).json<CanvasBoardDetail>()
        .board.nodes.find((item) => item.id === node.id);
      const assetId = current && "assetId" in current.data ? current.data.assetId : undefined;
      return { ...job!, ...(assetId ? { assetId } : {}) };
    },
  };
}

/** A 1×1 PNG，用于仅需要一些参考图像的节点。 */
export const TINY_PNG = { mediaType: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==" } as const;

/** 在项目的画布上放置一个图像，作为它的节点可以使用的参考。 */
export async function canvasReference(app: FastifyInstance, projectId: string, image: { mediaType: string; data: string } = TINY_PNG, headers: Record<string, string> = {}): Promise<AssetCanvasReference> {
  const query = new URLSearchParams({ name: `reference.${image.mediaType.split("/")[1]}`, mediaType: image.mediaType });
  const uploaded = await app.inject({ method: "POST", url: `/projects/${projectId}/canvas/assets?${query}`, headers: { ...headers, "content-type": "application/octet-stream" }, payload: Buffer.from(image.data, "base64") });
  expect(uploaded.statusCode, uploaded.body).toBe(201);
  return { type: "library", assetId: uploaded.json<{ id: string }>().id };
}
