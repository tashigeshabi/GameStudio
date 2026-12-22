import { availableProjectTypes } from "./project-types.js";
import type { AppServices } from "@/daemon/app-services.js";
import type { FastifyInstance } from "fastify";

type Dependencies = Pick<AppServices,
  "examples" | "pluginServices" | "exampleErrorReply"
>;

export function registerProjectExamplesRoutes(app: FastifyInstance, services: Dependencies) {
  const { examples, pluginServices, exampleErrorReply } = services;

  app.get("/examples", async () => examples.list());
  // 核心项目类型和已安装的插件都提供了帮助。
  app.get<{ Querystring: { locale?: string } }>("/project-types", async (request) =>
    availableProjectTypes(pluginServices, request.query.locale === "zh-CN" ? "zh-CN" : "en"));
  app.post<{ Params: { exampleId: string } }>("/examples/:exampleId/play", async (request, reply) => {
    try {
      return { url: await examples.playUrl(request.params.exampleId) };
    } catch (cause) {
      return exampleErrorReply(request, reply, cause);
    }
  });
  app.get<{ Params: { exampleId: string } }>("/examples/:exampleId/cover", async (request, reply) => {
    const cover = await examples.cover(request.params.exampleId);
    if (!cover) return reply.code(404).send({ error: "Example not found" });
    reply.header("content-type", "image/webp");
    reply.header("cache-control", "no-store");
    reply.header("x-content-type-options", "nosniff");
    return reply.send(cover);
  });
}
