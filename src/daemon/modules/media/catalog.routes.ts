import { migratedMediaModel } from "./media-model-migration.js";
import { type AgentModelRef } from "../../../shared/contracts/contracts.js";
import { MEDIA_MODEL_USAGES } from "../../../shared/contracts/contracts.js";
import { ToolRunError } from "../../services/tools.js";
import { AudioGenerationError } from "./audio-generation.js";
import { AUDIO_KINDS } from "../../../shared/media/audio.js";
import { modelRefSchema } from "../model/model.schema.js";
import type { AppServices } from "../../app-services.js";
import type { FastifyInstance } from "fastify";

type Dependencies = Pick<AppServices,
  "providerAudio" | "providerModelSettings" | "mediaMigrations" | "elevenLabsSettings" | "catalogRefresh" | "providerImages" | "providerVideos" | "providerModels3D" | "tools"
>;

export function registerMediaCatalogRoutes(app: FastifyInstance, services: Dependencies) {
  const { providerAudio, providerModelSettings, mediaMigrations, elevenLabsSettings, catalogRefresh, providerImages, providerVideos, providerModels3D, tools } = services;

  app.get("/audio-models/catalog", async () => providerAudio.catalog());
  // 类型智能体不会生成。设置默认模式，或者自动打开一个类型。
  app.get("/media-models/off", async () => ({ usages: providerModelSettings.mediaGenerationOff() }));
  for (const usage of MEDIA_MODEL_USAGES) {
    app.put(`/media-models/${usage}/off`, async (_request, reply) => {
      await providerModelSettings.setMediaGenerationOff(usage);
      return reply.code(204).send();
    });
  }
  for (const kind of AUDIO_KINDS) {
    app.put<{ Body: AgentModelRef }>(`/audio-models/${kind}/default`, { schema: { body: modelRefSchema } }, async (request, reply) => {
      const selected = migratedMediaModel(request.body, kind, mediaMigrations);
      if (!(await providerAudio.catalog()).models.some((model) => model.provider === selected.provider && model.id === selected.id && model.capabilities.produces.includes(kind))) {
        return reply.code(400).send({ error: `Audio model is not available for ${kind.replace("-", " ")}` });
      }
      await providerModelSettings.setDefaultMediaModel(kind, selected);
      return reply.code(204).send();
    });
    app.delete(`/audio-models/${kind}/default`, async (_request, reply) => {
      await providerModelSettings.setDefaultMediaModel(kind);
      return reply.code(204).send();
    });
  }
  app.get("/settings/models/providers/elevenlabs", async () => elevenLabsSettings.get());
  app.put<{ Body: { apiKey: string } }>("/settings/models/providers/elevenlabs", {
    schema: { body: { type: "object", additionalProperties: false, minProperties: 1, properties: {
      apiKey: { type: "string", minLength: 1, maxLength: 10_000 },
    } } },
  }, async (request, reply) => {
    try {
      const result = await elevenLabsSettings.update(request.body);
      catalogRefresh.invalidate("elevenlabs");
      return result;
    } catch (cause) { return reply.code(400).send({ error: cause instanceof Error ? cause.message : String(cause) }); }
  });
  app.delete("/settings/models/providers/elevenlabs/credential", async (_request, reply) => {
    await elevenLabsSettings.clear();
    catalogRefresh.invalidate("elevenlabs");
    return reply.code(204).send();
  });
  app.get<{ Params: { provider: string }; Querystring: { search?: string; pageToken?: string } }>("/audio-providers/:provider/voices", {
    schema: { querystring: { type: "object", additionalProperties: false, properties: {
      search: { type: "string", maxLength: 200 },
      pageToken: { type: "string", minLength: 1, maxLength: 2_000 },
    } } },
  }, async (request, reply) => {
    try { return await providerAudio.voices(request.params.provider, request.query); }
    catch (cause) {
      if (cause instanceof AudioGenerationError) return reply.code(cause.statusCode).send({ error: cause.message });
      throw cause;
    }
  });
  for (const [path, usage, generator] of [
    ["image-models", "image", providerImages], ["video-models", "video", providerVideos], ["model3d-models", "3d", providerModels3D],
  ] as const) {
    app.get<{ Querystring: { locale?: string } }>(`/${path}/catalog`, async (request) => path === "image-models"
      ? providerImages.catalog(undefined, request.query.locale === "zh-CN" ? "zh-CN" : "en")
      : generator.catalog());
    app.put<{ Body: AgentModelRef }>(`/${path}/default`, { schema: { body: modelRefSchema } }, async (request, reply) => {
      const catalog = await generator.catalog();
      if (!catalog.models.some((model) => model.provider === request.body.provider && model.id === request.body.id)) return reply.code(400).send({ error: "Media model is not available" });
      await providerModelSettings.setDefaultMediaModel(usage, request.body);
      return reply.code(204).send();
    });
    app.delete(`/${path}/default`, async (_request, reply) => {
      await providerModelSettings.setDefaultMediaModel(usage);
      return reply.code(204).send();
    });
  }
  app.get("/model3d-operations", async () => providerModels3D.operationModels());
  app.get<{ Querystring: { provider?: string; id?: string; rigModel?: string; rigType?: string } }>("/model3d-animations", async (request, reply) => {
    const { provider, id, rigModel, rigType } = request.query;
    if ((provider && !id) || (!provider && id)) return reply.code(400).send({ error: "Specify provider and model ID together" });
    try {
      return await tools.animationActions(provider && id ? { provider, id } : undefined, {
        ...(rigModel ? { rigModel: rigModel as import("../../../shared/contracts/contracts.js").Model3DOptions["rigModel"] } : {}),
        ...(rigType ? { rigType: rigType as import("../../../shared/contracts/contracts.js").Model3DOptions["rigType"] } : {}),
      });
    } catch (cause) {
      if (cause instanceof ToolRunError) return reply.code(cause.statusCode).send({ error: cause.message });
      throw cause;
    }
  });
  app.get<{ Querystring: { provider: string; id: string } }>("/model3d-balance", { schema: { querystring: modelRefSchema } }, async (request, reply) => {
    try { return await providerModels3D.balance(request.query); }
    catch (cause) { if (cause instanceof Error && "statusCode" in cause) return reply.code(Number(cause.statusCode)).send({ error: cause.message }); throw cause; }
  });
}
