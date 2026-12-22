import { type FastifyReply } from "fastify";
import { BrowserStoreError } from "./browser-store.js";
import type { AppServices } from "@/daemon/app-services.js";
import type { FastifyInstance } from "fastify";

type Dependencies = Pick<AppServices,
  "browserSettings" | "projects" | "projectBrowsers" | "projectStorage"
>;

export function registerPreviewBrowserRoutes(app: FastifyInstance, services: Dependencies) {
  const { browserSettings, projects, projectBrowsers, projectStorage } = services;

  // 浏览器面板共享设置，以及每个项目的标签和访问站点。
  const browserError = (reply: FastifyReply, cause: unknown) =>
    reply.code(cause instanceof BrowserStoreError ? cause.statusCode : 500).send({ error: cause instanceof Error ? cause.message : String(cause) });
  app.get("/settings/browser", () => browserSettings.get());
  app.put<{ Body: unknown }>("/settings/browser", async (request, reply) => {
    try {
      return await browserSettings.set(request.body);
    } catch (cause) {
      return browserError(reply, cause);
    }
  });
  app.get<{ Params: { projectId: string } }>("/projects/:projectId/browser", async (request, reply) => {
    const project = projects.get(request.params.projectId);
    if (!project) return reply.code(404).send({ error: "Project not found" });
    return projectBrowsers.get(projectStorage(project));
  });
  app.put<{ Params: { projectId: string }; Body: { tabs?: unknown; active?: unknown } }>("/projects/:projectId/browser/tabs", async (request, reply) => {
    const project = projects.get(request.params.projectId);
    if (!project) return reply.code(404).send({ error: "Project not found" });
    try {
      return await projectBrowsers.setTabs(projectStorage(project), request.body ?? {});
    } catch (cause) {
      return browserError(reply, cause);
    }
  });
  app.post<{ Params: { projectId: string }; Body: { url?: unknown; title?: unknown } }>("/projects/:projectId/browser/visits", async (request, reply) => {
    const project = projects.get(request.params.projectId);
    if (!project) return reply.code(404).send({ error: "Project not found" });
    try {
      await projectBrowsers.visit(projectStorage(project), request.body?.url, request.body?.title);
      return reply.code(204).send();
    } catch (cause) {
      return browserError(reply, cause);
    }
  });
  app.delete<{ Params: { projectId: string }; Body: { url?: unknown } }>("/projects/:projectId/browser/visits", async (request, reply) => {
    const project = projects.get(request.params.projectId);
    if (!project) return reply.code(404).send({ error: "Project not found" });
    try {
      await projectBrowsers.forget(projectStorage(project), request.body?.url);
      return reply.code(204).send();
    } catch (cause) {
      return browserError(reply, cause);
    }
  });
  app.delete<{ Params: { projectId: string } }>("/projects/:projectId/browser/visits/all", async (request, reply) => {
    const project = projects.get(request.params.projectId);
    if (!project) return reply.code(404).send({ error: "Project not found" });
    try {
      await projectBrowsers.clearVisits(projectStorage(project));
      return reply.code(204).send();
    } catch (cause) {
      return browserError(reply, cause);
    }
  });
}
