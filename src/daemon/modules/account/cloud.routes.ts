import { Model3DGenerationError } from "@/daemon/modules/model3d/model3d.js";
import type { AppServices } from "@/daemon/app-services.js";
import type { FastifyInstance } from "fastify";

type Dependencies = Pick<AppServices,
  "cloudModels" | "options"
>;

export function registerAccountCloudRoutes(app: FastifyInstance, services: Dependencies) {
  const { cloudModels, options } = services;

  app.put<{ Body: { accessToken: string; userId: string } | null }>("/cloud/session", {
    schema: { body: { anyOf: [{ type: "null" }, { type: "object", additionalProperties: false, required: ["accessToken", "userId"], properties: {
      accessToken: { type: "string", minLength: 1, maxLength: 16_384 }, userId: { type: "string", minLength: 1, maxLength: 128 },
    } }] } },
  }, async (request, reply) => {
    // 立即更新身份；当请求目录时，云校验会运行。
    void cloudModels.setSession(options.localDebug ? null : request.body);
    return reply.code(204).send();
  });
  app.get("/cloud/quotas", async () => cloudModels.quotas());
  app.get("/cloud/jobs", async (_request, reply) => {
    try { return await cloudModels.jobs(); }
    catch (cause) { if (cause instanceof Model3DGenerationError) return reply.code(cause.statusCode).send({ error: cause.message }); throw cause; }
  });
  app.get<{ Params: { id: string } }>("/cloud/jobs/:id/result", async (request, reply) => {
    try { return reply.type("model/gltf-binary").send(await cloudModels.result(request.params.id)); }
    catch (cause) { if (cause instanceof Model3DGenerationError) return reply.code(cause.statusCode).send({ error: cause.message }); throw cause; }
  });
}
