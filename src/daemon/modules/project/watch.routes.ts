
import type { AppServices } from "@/daemon/app-services.js";
import type { FastifyInstance } from "fastify";

type Dependencies = Pick<AppServices,
  "projectActivity" | "projects" | "openEventStream" | "watchCanvas" | "canvasStore" | "activityStreams"
>;

export function registerProjectWatchRoutes(app: FastifyInstance, services: Dependencies) {
  const { projectActivity, projects, openEventStream, watchCanvas, canvasStore, activityStreams } = services;

  app.get("/projects/activity", async () => projectActivity());
  app.get<{ Params: { projectId: string } }>("/projects/:projectId/canvas/events", async (request, reply) => {
    const project = projects.get(request.params.projectId);
    if (!project) return reply.code(404).send({ error: "Project not found" });
    const keepOpen = openEventStream(request, reply);
    // 改变之处是，重新阅读范围清单；棋盘上的操作是应用的。
    const send = (event: unknown) => reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);
    const unwatch = watchCanvas(project.workspacePath, send), stopOps = canvasStore.onOps(project.id, send);
    keepOpen(() => { unwatch(); stopOps(); });
  });
  app.get("/projects/activity/events", async (request, reply) => {
    const keepOpen = openEventStream(request, reply);
    let sent = "";
    const send = (snapshot: string) => {
      if (snapshot === sent) return;
      sent = snapshot;
      reply.raw.write(`event: activity\ndata: ${snapshot}\n\n`);
    };
    activityStreams.add(send);
    send(JSON.stringify(projectActivity()));
    keepOpen(() => activityStreams.delete(send));
  });
}
