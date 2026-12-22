import { type RuntimeEvent } from "@/shared/contracts/contracts.js";
import { ModelAuthError } from "@/daemon/modules/model/model-auth.js";
import type { AppServices } from "@/daemon/app-services.js";
import type { FastifyInstance } from "fastify";

type Dependencies = Pick<AppServices,
  "projects" | "notices" | "events" | "openEventStream" | "openStreams" | "syncFileWatch" | "fileWatches" | "modelAuth"
>;

export function registerSystemEventsRoutes(app: FastifyInstance, services: Dependencies) {
  const { projects, notices, events, openEventStream, openStreams, syncFileWatch, fileWatches, modelAuth } = services;

  app.get<{ Params: { projectId: string }; Querystring: { cursor?: string; epoch?: string } }>("/projects/:projectId/events", async (request, reply) => {
    const project = projects.get(request.params.projectId);
    if (!project) return reply.code(404).send({ error: "Project not found" });
    const cursor = Number(request.query.cursor ?? request.headers["last-event-id"] ?? 0) || 0;
    if ((request.query.epoch && request.query.epoch !== notices.epoch) || !events.canReplay(project.id, cursor)) {
      return reply.code(409).send({ error: "Event cursor expired" });
    }
    const keepOpen = openEventStream(request, reply);
    const send = (event: RuntimeEvent) => {
      reply.raw.write(`id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    };
    for (const event of events.since(project.id, cursor)) send(event);
    const unsubscribe = events.subscribe(project.id, send);
    openStreams.set(project.id, (openStreams.get(project.id) ?? 0) + 1);
    void syncFileWatch(project.workspacePath);
    keepOpen(() => {
      unsubscribe();
      const left = (openStreams.get(project.id) ?? 1) - 1;
      if (left > 0) openStreams.set(project.id, left);
      else {
        openStreams.delete(project.id);
        fileWatches.close(project.workspacePath);
      }
    });
  });
  app.get<{ Params: { operationId: string }; Querystring: { cursor?: string } }>("/settings/model-auth/:operationId/events", async (request, reply) => {
    const cursor = Number(request.query.cursor ?? request.headers["last-event-id"] ?? 0) || 0;
    try {
      const history = modelAuth.eventsSince(request.params.operationId, cursor);
      const keepOpen = openEventStream(request, reply);
      const send = (event: ReturnType<typeof modelAuth.eventsSince>[number]) => {
        reply.raw.write(`id: ${event.id}\nevent: model-auth\ndata: ${JSON.stringify(event)}\n\n`);
        if (event.type === "completed" || event.type === "cancelled" || event.type === "error") reply.raw.end();
      };
      for (const event of history) {
        send(event);
        if (reply.raw.writableEnded) return;
      }
      keepOpen(modelAuth.subscribe(request.params.operationId, send));
    } catch (cause) {
      if (cause instanceof ModelAuthError) return reply.code(cause.statusCode).send({ error: cause.message });
      throw cause;
    }
  });
}
