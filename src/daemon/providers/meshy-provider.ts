import { createHash } from "node:crypto";
import type { Generated3DModel, Model3DAnimationAction, Model3DAnimationInput, Model3DGenerationInput, Model3DGenerator, Model3DExecution } from "@/daemon/modules/model3d/model3d.js";
import { Model3DGenerationError, Model3DRequestNotSent, readModel3DResult } from "@/daemon/modules/model3d/model3d.js";
import { mergeAnimationClips } from "@/daemon/modules/model3d/merge-animations.js";
import { ANIMATION_ACTIONS_PER_REQUEST, MAX_ANIMATION_ACTIONS } from "@/shared/media/generation-config.js";
import { modelFacingPositiveZ } from "@/daemon/modules/model3d/model3d-inspect.js";
import type { CustomModel3DSettings, Model3DBalance, Model3DModelRef, Model3DOptions } from "@/shared/contracts/contracts.js";
import { model3DPreset } from "@/shared/media/model3d-presets.js";
import { remeshPolycount } from "@/shared/media/model3d-operations.js";
import { networkErrorDetail } from "@/shared/utils/network-errors.js";

// 3D的图像生活在v1下；v2只服务于文本到-3D，并以404"找不到"来回答这条路径。
const BASE_URL = "https://api.meshy.ai/openapi/v1";
const POLL_INTERVAL_MS = 2_000;
const MAX_WAIT_MS = 60 * 60_000;
/** 在工作放弃之前可能无法连接的连续身份调查；一个被放弃的请求不应失去一份有酬工作。 */
const MAX_POLL_NETWORK_FAILURES = 3;

export class MeshyProvider implements Model3DGenerator {
  /** 跨行业重复使用付费钻机；每份钻机都记录它用来回收的钻机。 */
  readonly #rigs = new Map<string, string>();

  constructor(
    private readonly apiKey: () => string | undefined,
    private readonly request: typeof fetch = fetch,
    private readonly pollIntervalMs = POLL_INTERVAL_MS,
    private readonly isEnabled: () => boolean = () => true,
    private readonly connection?: { baseUrl: string; headers?: Record<string, string>; authentication?: "api_key" | "none"; settings?: CustomModel3DSettings },
  ) {}

  async generate(input: Model3DGenerationInput, signal?: AbortSignal, settings?: CustomModel3DSettings): Promise<Generated3DModel> {
    const config = settings ?? this.connection?.settings ?? model3DPreset(input.model.provider, input.model.id)?.settings;
    const meshy = meshyTask(input, config);
    return this.#session(signal, "Meshy generation timed out", async (apiKey, requestSignal) => {
      let { taskId, task } = await this.#runTask(apiKey, meshy.endpoint, meshy.body, requestSignal, "Meshy generation request failed", input.execution, "generate");
      if (input.operation === "text" && (input.texture ?? config?.defaults?.texture ?? config?.supportsTexture ?? true)) {
        ({ taskId, task } = await this.#runTask(apiKey, "text-to-3d", { mode: "refine", preview_task_id: taskId, enable_pbr: input.pbr ?? config?.defaults?.pbr ?? false }, requestSignal, "Meshy texture refinement failed", input.execution, "refine"));
      }
      return { bytes: await this.#downloadGlb(record(task.model_urls).glb, requestSignal), mediaType: "model/gltf-binary", requestId: taskId, ...(!input.operation || input.operation === "image" || input.operation === "text" ? { metadata: { forwardAxis: "+Z" as const } } : {}) };
    });
  }

  /**
   * 将一个人造 GLB 重置，然后将所选的库动作烤成一个文件，并每个动作有一个剪辑。Messy 封装每个动画请求，因此更大的套件会随着同一机具上的顺序请求运行，并且它们的剪辑被合并。
   */
  async animate(input: Model3DAnimationInput, signal?: AbortSignal): Promise<Generated3DModel> {
    if (input.actionIds.some((id) => typeof id !== "number" || !Number.isInteger(id) || id < 0)) throw new Model3DGenerationError("Meshy actions must be numeric library IDs", 400);
    if (input.actionIds.length < 1 || input.actionIds.length > MAX_ANIMATION_ACTIONS) {
      throw new Model3DGenerationError(`Choose 1 to ${MAX_ANIMATION_ACTIONS} animations`, 400);
    }
    return this.#session(signal, "Meshy animation timed out", async (apiKey, requestSignal) => {
      const rigTaskId = await this.#rig(apiKey, input, requestSignal);
      const batches: { taskId: string; bytes: Buffer }[] = [];
      for (const [index, actionIds] of chunks(input.actionIds, ANIMATION_ACTIONS_PER_REQUEST).entries()) {
        const { taskId, task } = await this.#runTask(apiKey, "animations", {
          rig_task_id: rigTaskId,
          action_ids: actionIds,
        }, requestSignal, "Meshy animation request failed", input.execution, `animation-${index}`);
        batches.push({ taskId, bytes: await this.#downloadGlb(record(task.result).animation_glb_url, requestSignal) });
      }
      const bytes = await mergeAnimationClips(batches.map((batch) => batch.bytes));
      return { bytes, mediaType: "model/gltf-binary", requestId: batches.map((batch) => batch.taskId).join(","), metadata: { forwardAxis: "+Z" } };
    });
  }

  /** 重新使用同一型号和高度的最近钻机，因为重新激活一个字符很常见，而且操纵是开具的。 */
  async #rig(apiKey: string, input: Model3DAnimationInput, signal: AbortSignal): Promise<string> {
    const key = createHash("sha256").update(this.scope(apiKey)).update(input.model).update(`\0${input.heightMeters ?? ""}\0${input.forwardAxis ?? ""}`).digest("hex");
    const body = {
      model_url: `data:application/octet-stream;base64,${(await modelFacingPositiveZ(input.model, input.forwardAxis)).toString("base64")}`,
      height_meters: input.heightMeters,
    };
    const url = `${this.baseUrl}/rigging`;
    let reused = false;
    const submit = async () => {
      const cached = this.#rigs.get(key);
      if (cached && await this.#rigAvailable(apiKey, cached, signal)) { reused = true; return { taskId: cached }; }
      this.#rigs.delete(key);
      return this.#submitTask(apiKey, url, body, signal, "Meshy rigging request failed");
    };
    const { taskId } = input.execution
      ? await input.execution.submitted("rig", this.scope(apiKey), { endpoint: "rigging", body }, submit)
      : await submit();
    // 已对吊车钻机进行了检查；收回了新提交的钻机，仍需要投票。
    if (!reused) await this.#waitTask(apiKey, url, taskId, signal);
    this.#rigs.set(key, taskId);
    return taskId;
  }

  /**
   * 状态检查是免费的，因此在动画请求花费之前会确认缓存的钻机。Meshy 用账户中的其他一些任务而不是404来回答未知任务 ID，因此 ID 检查就只能再次失败了。
   */
  async #rigAvailable(apiKey: string, taskId: string, signal: AbortSignal): Promise<boolean> {
    try {
      const task = await this.json(`${this.baseUrl}/rigging/${encodeURIComponent(taskId)}`, { signal }, apiKey, "Meshy status request failed");
      const expiresAt = task.expires_at;
      return task.id === taskId && string(task.status)?.toUpperCase() === "SUCCEEDED"
        && typeof expiresAt === "number" && expiresAt > Date.now() + MAX_WAIT_MS;
    } catch {
      signal.throwIfAborted();
      return false;
    }
  }

  /** 列出梅希预设动画；调用是免费的，因此守护进程可以在用完任何东西之前显示。 */
  async animations(signal?: AbortSignal, _model?: Model3DModelRef, _options?: Model3DOptions): Promise<Model3DAnimationAction[]> {
    return this.#session(signal, "Meshy animation library timed out", async (apiKey, requestSignal) => {
      const body = await this.json(`${this.baseUrl}/animations/library`, { signal: requestSignal }, apiKey, "Meshy animation library request failed");
      const items: unknown[] = Array.isArray(body) ? body : [];
      return items.flatMap((item) => {
        const value = record(item);
        const id = value.action_id;
        const name = string(value.name);
        if (typeof id !== "number" || !Number.isInteger(id) || !name) return [];
        return [{
          id,
          name,
          category: string(value.category) ?? "Other",
          subCategory: string(value.sub_category) ?? "Other",
          ...(httpUrl(value.preview_url) ? { previewUrl: value.preview_url } : {}),
        }];
      });
    });
  }

  async #session<T>(signal: AbortSignal | undefined, timeoutMessage: string, run: (apiKey: string, signal: AbortSignal) => Promise<T>): Promise<T> {
    if (!this.isEnabled()) throw new Model3DGenerationError("Meshy provider is disabled", 409);
    const apiKey = this.apiKey();
    if (!apiKey && this.connection?.authentication !== "none") throw new Model3DGenerationError("Meshy API key is not configured", 503);
    const timeout = AbortSignal.timeout(MAX_WAIT_MS);
    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      return await run(apiKey ?? "", requestSignal);
    } catch (cause) {
      if (timeout.aborted && !signal?.aborted) throw new Model3DGenerationError(timeoutMessage, 504);
      throw cause;
    }
  }

  /** 创建任务并进行民意测验，直到它完成；梅希的任务终点都共享这个形状。 */
  async #runTask(apiKey: string, endpoint: string, body: Record<string, unknown>, signal: AbortSignal, message: string, execution?: Model3DExecution, stage = endpoint): Promise<{ taskId: string; task: Record<string, unknown> }> {
    // 文本生成是文件记载的v1 API 的 v2 兄弟姐妹，包括选择的兼容继电器。
    const base = endpoint === "text-to-3d" ? this.baseUrl.replace(/\/v1$/, "/v2") : this.baseUrl;
    const url = `${base}/${endpoint}`;
    const submit = () => this.#submitTask(apiKey, url, body, signal, message);
    const { taskId } = execution ? await execution.submitted(stage, this.scope(apiKey), { endpoint, body }, submit) : await submit();
    return { taskId, task: await this.#waitTask(apiKey, url, taskId, signal) };
  }

  async #submitTask(apiKey: string, url: string, body: Record<string, unknown>, signal: AbortSignal, message: string): Promise<{ taskId: string }> {
    const created = await this.json(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
    }, apiKey, message);
    const taskId = string(created.result) ?? string(created.id);
    if (!taskId) throw new Model3DGenerationError("Meshy returned no task ID");
    return { taskId };
  }

  async #waitTask(apiKey: string, url: string, taskId: string, signal: AbortSignal): Promise<Record<string, unknown>> {
    let networkFailures = 0;
    while (true) {
      signal.throwIfAborted();
      let task: Record<string, unknown>;
      try {
        task = await this.json(`${url}/${encodeURIComponent(taskId)}`, { signal }, apiKey, "Meshy status request failed");
        networkFailures = 0;
      } catch (cause) {
        if (!(cause instanceof MeshyNetworkError) || ++networkFailures >= MAX_POLL_NETWORK_FAILURES) throw cause;
        await delay(this.pollIntervalMs, signal);
        continue;
      }
      const status = string(task.status)?.toUpperCase();
      if (status === "SUCCEEDED" || status === "COMPLETED") return task;
      if (status === "FAILED" || status === "CANCELED" || status === "CANCELLED") {
        throw new Model3DGenerationError(string(record(task.task_error).message) ?? string(task.message) ?? `Meshy task ${status.toLowerCase()}`, 400);
      }
      await delay(this.pollIntervalMs, signal);
    }
  }

  async #downloadGlb(url: unknown, signal: AbortSignal): Promise<Buffer> {
    if (!httpUrl(url)) throw new Model3DGenerationError("Meshy task completed without a GLB artifact");
    const content = await this.request(url, { signal });
    if (!content.ok) throw new Model3DGenerationError(`Meshy GLB download failed (${content.status})`, content.status);
    return readModel3DResult(content);
  }

  private async json(url: string, init: RequestInit, apiKey: string, message: string): Promise<Record<string, unknown>> {
    let response: Response;
    try {
      response = await this.request(url, { ...init, signal: AbortSignal.any([AbortSignal.timeout(60_000), ...(init.signal ? [init.signal] : [])]), headers: { ...this.connection?.headers, ...(this.connection?.authentication === "none" ? {} : { authorization: `Bearer ${apiKey}` }), ...init.headers } });
    } catch (cause) {
      if (cause instanceof Model3DRequestNotSent) throw cause;
      if (init.signal?.aborted) throw init.signal.reason ?? cause;
      throw new MeshyNetworkError(cause);
    }
    const body = await response.json().catch(() => ({})) as Record<string, unknown>;
    if (response.ok) return body;
    if (response.status === 401 || response.status === 403) throw new Model3DGenerationError("Meshy API key was rejected", 503);
    if (response.status === 429) throw new Model3DGenerationError("Meshy is temporarily rate limited", 429);
    throw new Model3DGenerationError(`Meshy ${response.status}: ${string(body.message) ?? message}`, response.status >= 500 ? 502 : 400);
  }

  private scope(key: string) { return JSON.stringify([this.baseUrl, key, this.connection?.headers, this.connection?.authentication]); }
  async accountBalance(signal?: AbortSignal): Promise<Model3DBalance> {
    return this.#session(signal, "Meshy balance timed out", async (key, requestSignal) => {
      const value = await this.json(`${this.baseUrl}/balance`, { signal: requestSignal }, key, "Balance request failed");
      if (typeof value.balance !== "number") throw new Model3DGenerationError("Meshy returned an invalid balance");
      return { balance: value.balance };
    });
  }
  private get baseUrl(): string { return (this.connection?.baseUrl ?? BASE_URL).replace(/\/$/, ""); }
}

class MeshyNetworkError extends Model3DGenerationError {
  constructor(cause: unknown) {
    super(`Could not reach Meshy (${networkErrorDetail(cause)})`, 502);
  }
}

/** Meshy在不同的端点上运行T2和7.1，并有不同的多计数控制。 */
function meshyTask(input: Model3DGenerationInput, settings?: CustomModel3DSettings): { endpoint: string; body: Record<string, unknown> } {
  if (!settings || settings.protocol !== "meshy") throw new Model3DGenerationError(`Meshy does not offer ${input.model.provider}/${input.model.id}`, 400);
  const operation = input.operation ?? "image";
  if (operation === "retexture" || operation === "remesh") {
    if (!input.source?.length) throw new Model3DGenerationError("Choose a source GLB", 400);
    const model_url = `data:application/octet-stream;base64,${input.source.toString("base64")}`;
    if (operation === "remesh") {
      const range = remeshPolycount("meshy"), count = input.targetPolycount ?? range.default;
      if (!Number.isInteger(count) || count < range.min || count > range.max) throw new Model3DGenerationError("Meshy remesh face count must be 100–300000", 400);
      return { endpoint: "remesh", body: { model_url, target_polycount: count, topology: "triangle", target_formats: ["glb"] } };
    }
    if (input.images.length > 1 || input.images.length && input.prompt?.trim()) throw new Model3DGenerationError("Meshy retexture accepts one style image or a prompt", 400);
    const ai_model = input.options?.textureModel ?? "latest";
    if (!["latest", "meshy-7", "meshy-6", "meshy-6-lite"].includes(ai_model)) throw new Model3DGenerationError("Unsupported Meshy texture version", 400);
    return { endpoint: "retexture", body: { model_url, ai_model, enable_pbr: input.pbr ?? false,
      ...(input.images[0] ? { image_style_url: `data:${input.images[0].mediaType};base64,${input.images[0].data}` } : { text_style_prompt: input.prompt }) } };
  }
  const images = input.images.map((image) => `data:${image.mediaType};base64,${image.data}`);
  if (operation === "image" && (images.length < 1 || images.length > settings.maxReferenceImages)) {
    const name = model3DPreset(input.model.provider, input.model.id)?.name ?? input.model.id;
    throw new Model3DGenerationError(settings.maxReferenceImages === 1 ? `${name} requires exactly one reference image` : `${name} takes 1 to ${settings.maxReferenceImages} reference images`, 400);
  }
  const polycount = input.targetPolycount ?? settings.polycount.default;
  if (!Number.isInteger(polycount) || polycount < settings.polycount.min || polycount > settings.polycount.max) throw new Model3DGenerationError(`Meshy face count must be between ${settings.polycount.min} and ${settings.polycount.max}`, 400);
  const texture = input.texture ?? settings.defaults?.texture ?? settings.supportsTexture;
  const pbr = texture && (input.pbr ?? settings.defaults?.pbr ?? false);
  if (texture && !settings.supportsTexture || pbr && !settings.supportsPbr) throw new Model3DGenerationError("The selected 3D model does not support these texture options", 400);
  if (operation === "text") {
    if (images.length || !input.prompt?.trim() || input.prompt.length > 800) throw new Model3DGenerationError("Meshy text generation needs a prompt up to 800 characters", 400);
    return { endpoint: "text-to-3d", body: { mode: "preview", prompt: input.prompt, ai_model: input.model.id, model_type: settings.modelType,
      ...(settings.modelType === "standard" ? { should_remesh: true } : {}), target_polycount: polycount, topology: "triangle", ...(input.options?.pose ? { pose_mode: input.options.pose } : {}) } };
  }
  return { endpoint: settings.operation, body: {
    ...(settings.operation === "image-to-3d" ? { image_url: images[0] } : { image_urls: images }),
    ...(input.options?.pose ? { pose_mode: input.options.pose } : {}),
    ai_model: input.model.id, should_texture: texture, enable_pbr: pbr, target_polycount: polycount,
    ...(settings.modelType === "smart-topology" ? { model_type: "smart-topology" } : { should_remesh: true, topology: "triangle" }),
  } };
}

function chunks<T>(values: T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(values.length / size) }, (_, index) => values.slice(index * size, (index + 1) * size));
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function string(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function httpUrl(value: unknown): value is string {
  return Boolean(string(value)?.match(/^https?:\/\//));
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout>;
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
}
