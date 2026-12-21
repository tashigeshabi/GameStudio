import { type ProjectAppearance } from "../../../shared/contracts/contracts.js";
import { MAX_PROJECT_LOGO_BYTES } from "./project-covers.js";
import { projectAppearanceSchema } from "./project.schema.js";
import type { AppServices } from "../../app-services.js";
import type { FastifyInstance } from "fastify";

type Dependencies = Pick<AppServices,
  "projects" | "isWebp" | "publishProjectRenamed"
>;

export function registerProjectAppearanceRoutes(app: FastifyInstance, services: Dependencies) {
  const { projects, isWebp, publishProjectRenamed } = services;

  app.get<{ Params: { projectId: string } }>("/projects/:projectId", async (request, reply) => {
    const project = projects.get(request.params.projectId);
    return project ?? reply.code(404).send({ error: "Project not found" });
  });
  app.get<{ Params: { projectId: string } }>("/projects/:projectId/cover", async (request, reply) => {
    if (!projects.get(request.params.projectId)) return reply.code(404).send({ error: "Project not found" });
    const cover = await projects.cover(request.params.projectId);
    if (!cover) return reply.code(404).send({ error: "Project cover not found" });
    reply.header("content-type", "image/webp");
    reply.header("cache-control", "no-store");
    reply.header("x-content-type-options", "nosniff");
    return reply.send(cover);
  });
  app.get<{ Params: { projectId: string } }>("/projects/:projectId/cover/state", async (request, reply) => {
    if (!projects.get(request.params.projectId)) return reply.code(404).send({ error: "Project not found" });
    reply.header("cache-control", "no-store");
    return projects.coverState(request.params.projectId);
  });
  app.put<{ Params: { projectId: string }; Body: { mode?: string } }>("/projects/:projectId/cover/state", async (request, reply) => {
    const project = projects.get(request.params.projectId);
    if (!project) return reply.code(404).send({ error: "Project not found" });
    const mode = request.body?.mode;
    if (mode !== "auto" && mode !== "custom") return reply.code(400).send({ error: "Invalid cover mode" });
    await projects.setCoverMode(project.id, mode);
    return reply.code(204).send();
  });
  app.put<{ Params: { projectId: string }; Querystring: { source?: string }; Body: Buffer }>("/projects/:projectId/cover", async (request, reply) => {
    if (!projects.get(request.params.projectId)) return reply.code(404).send({ error: "Project not found" });
    const source = request.query.source ?? "custom";
    if (source !== "auto" && source !== "custom") return reply.code(400).send({ error: "Invalid cover source" });
    if (!isWebp(request.body)) return reply.code(400).send({ error: "Project cover must be a WebP image" });
    await projects.setCover(request.params.projectId, request.body, source);
    return reply.code(204).send();
  });
  app.delete<{ Params: { projectId: string } }>("/projects/:projectId/cover", async (request, reply) => {
    if (!projects.get(request.params.projectId)) return reply.code(404).send({ error: "Project not found" });
    await projects.setCoverMode(request.params.projectId, "auto");
    return reply.code(204).send();
  });
  app.put<{ Params: { projectId: string }; Body: Omit<ProjectAppearance, "logo"> }>(
    "/projects/:projectId/appearance",
    { schema: projectAppearanceSchema },
    async (request, reply) => {
      if (!projects.get(request.params.projectId)) return reply.code(404).send({ error: "Project not found" });
      const project = await projects.setAppearance(request.params.projectId, request.body);
      publishProjectRenamed(project);
      return project;
    },
  );
  app.get<{ Params: { projectId: string } }>("/projects/:projectId/logo", async (request, reply) => {
    if (!projects.get(request.params.projectId)) return reply.code(404).send({ error: "Project not found" });
    const logo = await projects.logo(request.params.projectId);
    if (!logo) return reply.code(404).send({ error: "Project logo not found" });
    reply.header("content-type", "image/webp");
    reply.header("cache-control", "no-store");
    reply.header("x-content-type-options", "nosniff");
    return reply.send(logo);
  });
  app.put<{ Params: { projectId: string }; Body: Buffer }>("/projects/:projectId/logo", async (request, reply) => {
    if (!projects.get(request.params.projectId)) return reply.code(404).send({ error: "Project not found" });
    if (!isWebp(request.body)) return reply.code(400).send({ error: "Project logo must be a WebP image" });
    if (request.body.length > MAX_PROJECT_LOGO_BYTES) return reply.code(413).send({ error: "Project logo is too large" });
    const project = await projects.setLogo(request.params.projectId, request.body);
    publishProjectRenamed(project);
    return project;
  });
  app.delete<{ Params: { projectId: string } }>("/projects/:projectId/logo", async (request, reply) => {
    if (!projects.get(request.params.projectId)) return reply.code(404).send({ error: "Project not found" });
    const project = await projects.setLogo(request.params.projectId, undefined);
    publishProjectRenamed(project);
    return project;
  });
}
