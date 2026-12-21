import type { BusinessStore } from "../../database/business-store.js";
import type { FastifyInstance } from "fastify";
import type { CreateProjectRequest } from "../../../shared/contracts/contracts.js";
import { projectController, type ProjectDependencies } from "./project.controller.js";
import { createProjectSchema } from "./project.schema.js";

export function registerProjectRoutes(app: FastifyInstance, services: ProjectDependencies & { business: BusinessStore }) {
  const controller = projectController(services);
  // 选择打开名称的目录类型，因此新项目对话框将开始于它。
  app.post<{ Body: { workspacePath: string } }>("/projects/folder-type", {
    schema: { body: { type: "object", additionalProperties: false, required: ["workspacePath"], properties: { workspacePath: { type: "string", minLength: 1 } } } },
  }, controller.folderType);
  app.post<{ Body: CreateProjectRequest }>("/projects", { schema: createProjectSchema }, controller.create);
  // 插件工作区的项目从插件页面打开，而不是从项目列表打开。
  app.get("/projects", controller.list);
  app.get<{ Params: { id: string } }>("/projects/:id/business-history", async ({ params }, reply) => {
    if (!services.projects.get(params.id)) return reply.code(404).send({ error: "Project not found" });
    return await services.business.history(params.id) ?? reply.code(503).send({ error: "Business database unavailable" });
  });
}
