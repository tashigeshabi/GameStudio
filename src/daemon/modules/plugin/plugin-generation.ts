import type { AudioKind } from "../../../shared/media/audio.js";
import type { RunToolRequest, ToolRun } from "../../../shared/contracts/contracts.js";
import { PLUGIN_GENERATION_LIMITS, type PluginGenerationKind, type PluginGenerationRequest, type PluginGenerationResult } from "../../../shared/plugins/plugin-generation.js";
import { PluginLimits } from "./plugin-limits.js";
import { ToolRunError } from "../../services/tools.js";

// 与人物模型（`capabilities.media`）一起制作图像和音频的插件。
// 每个请求都运行应用自己一代的运行方式，通过相同的工具运行，所以插件的图像钩和回收应用；它花费了人物，所以一个插件一次得到几个，每个插件都写在它的日志中。
// 它的制作结果会转到插件上，它与 `assets.add` 保持了关系。

export class PluginGenerationError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
  }
}

export interface PluginGenerationOptions {
  tools: {
    run(toolId: string, input: RunToolRequest, signal?: AbortSignal, projectId?: string): Promise<ToolRun>;
    file(runId: string, fileName: string): Promise<{ bytes: Buffer; mediaType: string } | undefined>;
    removeRun(runId: string): Promise<void>;
  };
  /** 这个项目的连结型号是一类的，一个没有型号的要求就用上了。 */
  models(projectId: string, media: PluginGenerationKind, kind?: AudioKind, signal?: AbortSignal): Promise<{ default?: { provider: string; id: string }; models: unknown[] }>;
  /** 在插件日志中写入一行。 */
  log(plugin: string, text: string): void;
  now?(): number;
}

export class PluginGeneration {
  readonly #limits: PluginLimits;

  constructor(private readonly options: PluginGenerationOptions) {
    this.#limits = new PluginLimits({ concurrent: PLUGIN_GENERATION_LIMITS.concurrent, perMinute: PLUGIN_GENERATION_LIMITS.perMinute, ...(options.now ? { now: options.now } : {}) });
  }

  models(projectId: string, media: PluginGenerationKind, kind?: AudioKind) {
    return this.options.models(projectId, media, kind);
  }

  /** 满足项目中的要求。 */
  async generate(plugin: string, projectId: string, request: PluginGenerationRequest, signal: AbortSignal): Promise<PluginGenerationResult> {
    const taken = this.#limits.take(plugin);
    if (!taken.ok) throw new PluginGenerationError(taken.reached === "concurrent"
      ? `A plugin makes at most ${PLUGIN_GENERATION_LIMITS.concurrent} things at once. Wait for one to finish.`
      : `A plugin makes at most ${PLUGIN_GENERATION_LIMITS.perMinute} things a minute. Wait a moment.`, 429);
    const toolId = request.media === "image" ? "generate-image" : "generate-audio";
    let run: ToolRun | undefined;
    try {
      run = await this.options.tools.run(toolId, toolInput(request), signal, projectId);
      const made = run.model ? ` with ${run.model.provider}/${run.model.id}` : "";
      // 音频运行会保留字幕和元数据，并保存在声音旁边；插件会得到声音。
      const outputs = run.files.filter((file) => !file.role || file.role === "audio");
      this.options.log(plugin, `Made ${request.media === "audio" ? "audio" : `${outputs.length} image${outputs.length === 1 ? "" : "s"}`}${made}`);
      const files = [];
      for (const output of outputs) {
        const file = await this.options.tools.file(run.id, output.name);
        if (!file) throw new PluginGenerationError("What the model made couldn't be read", 502);
        files.push({ name: output.name, type: file.mediaType, data: file.bytes.toString("base64") });
      }
      return { ...(run.model ? { model: { provider: run.model.provider, id: run.model.id } } : {}), files };
    } catch (cause) {
      if (!run) this.options.log(plugin, `Making ${request.media === "audio" ? "audio" : "an image"}: ${signal.aborted ? "stopped" : `failed: ${cause instanceof Error ? cause.message : String(cause)}`}`);
      if (signal.aborted) throw new PluginGenerationError("Cancelled", 409);
      if (cause instanceof ToolRunError) throw new PluginGenerationError(cause.message, cause.statusCode);
      throw cause;
    } finally {
      // 插件有它做的；运行自己的复制不需要。
      if (run) await this.options.tools.removeRun(run.id).catch(() => undefined);
      taken.release();
    }
  }
}

/** 插件的请求，当应用的一代自己接受它时。 */
function toolInput(request: PluginGenerationRequest): RunToolRequest {
  if (request.media === "audio") {
    const { media: _, ...audio } = request;
    return audio as RunToolRequest;
  }
  const { media: _, model, images, ...image } = request;
  return {
    ...image,
    ...(model ? { imageModel: model } : {}),
    ...(images ? { images: images.map((item) => ({ mediaType: item.type, data: item.data })) } : {}),
  } as RunToolRequest;
}
