import { createReadStream } from "node:fs";
import { type PublishProjectRequest } from "../../../shared/contracts/contracts.js";
import { publicationOf } from "../../../shared/contracts/publish-v1.js";
import { PublishError, publishContents, type GameArchive } from "../../publish/archive.js";
import { RemotePublishError } from "../../clients/publish-client.js";
import { LOCAL_DEBUG_ACCESS_TOKEN } from "../../../shared/utils/local-debug.js";
import { exportProjectArchive, ProjectArchiveError } from "./project-archive.js";
import { publishProjectSchema } from "./project.schema.js";
import type { AppServices } from "../../app-services.js";
import type { FastifyInstance } from "fastify";

type Dependencies = Pick<AppServices,
  "business" | "projects" | "localPublisher" | "agents" | "publishing" | "building" | "events" | "startBuild" | "restoreLocalMultiplayer" | "artifacts" | "publisher" | "projectZipDisposition" | "buildArtifact"
>;

export function registerProjectPublishRoutes(app: FastifyInstance, services: Dependencies) {
  const { projects, localPublisher, agents, publishing, building, events, startBuild, restoreLocalMultiplayer, artifacts, publisher, projectZipDisposition, buildArtifact } = services;

  app.post<{ Params: { projectId: string }; Body: PublishProjectRequest }>(
    "/projects/:projectId/publish",
    { schema: publishProjectSchema },
    async (request, reply) => {
      const project = projects.get(request.params.projectId);
      if (!project) return reply.code(404).send({ error: "Project not found" });
      if (project.pluginType?.preview === "native") return reply.code(409).send({ error: "This project runs outside OhMyGame. Follow its plugin's publishing workflow." });
      if (!localPublisher && request.body.accessToken === LOCAL_DEBUG_ACCESS_TOKEN) {
        return reply.code(401).send({ error: "Local debug sign-in is unavailable outside local development" });
      }
      if (agents.isProjectBusy(project.id)) {
        return reply.code(409).send({ error: "Wait for the agent to finish before publishing" });
      }
      if (publishing.has(project.id)) return reply.code(409).send({ error: "Project is already being published" });
      if (building.has(project.id)) return reply.code(409).send({ error: "Wait for the web build to finish before publishing" });
      publishing.add(project.id);
      events.publish(project.id, "publish.started", {});
      const build = startBuild(project, "publish");
      const finish = services.business.startRelease(project.id, localPublisher && request.body.accessToken === LOCAL_DEBUG_ACCESS_TOKEN ? "local" : "web");
      try {
        const localDebug = localPublisher && request.body.accessToken === LOCAL_DEBUG_ACCESS_TOKEN;
        if (localDebug) await restoreLocalMultiplayer(project);
        const cover = await projects.cover(project.id);
        // 游戏先是构建并检查，一旦其记录存在就进行包装，因此一个已发布的构建可以给游戏命名为"云保存"。
        const prepared = localDebug ? undefined : await artifacts.prepare(project, cover, request.body.multiplayer);
        let archive: GameArchive | undefined;
        const result = await publisher.publish(
          project,
          async (gameId) => {
            archive = prepared
              ? await prepared.package(gameId, { accessToken: request.body.accessToken })
              : await artifacts.createLocal(project, cover, request.body.multiplayer);
            return build.succeeded(archive);
          },
          request.body.accessToken,
          { title: request.body.title.trim(), description: request.body.description?.trim() },
        ).finally(() => Promise.all([archive, prepared].map((resource) =>
          resource?.dispose().catch((error) => request.log.warn({ err: error }, "Could not remove publish temporary files")),
        )));
        await projects.setPublication(project.id, publicationOf(result.game));
        finish("published", result.game.deploymentId);
        events.publish(project.id, "publish.completed", { game: result.game });
        return reply.code(201).send(result);
      } catch (cause) {
        finish("failed");
        build.failed(cause);
        const error = cause instanceof Error ? cause.message : String(cause);
        events.publish(project.id, "publish.error", { error });
        const statusCode = cause instanceof PublishError || cause instanceof RemotePublishError ? cause.statusCode : 502;
        return reply.code(statusCode).send({ error });
      } finally {
        publishing.delete(project.id);
      }
    },
  );
  app.get<{ Params: { projectId: string } }>("/projects/:projectId/publish/contents", async (request, reply) => {
    const project = projects.get(request.params.projectId);
    if (!project) return reply.code(404).send({ error: "Project not found" });
    try {
      return await publishContents(project);
    } catch (cause) {
      if (cause instanceof PublishError) return reply.code(409).send({ error: cause.message });
      throw cause;
    }
  });
  app.post<{ Params: { projectId: string } }>("/projects/:projectId/build", async (request, reply) => {
    const project = projects.get(request.params.projectId);
    if (!project) return reply.code(404).send({ error: "Project not found" });
    if (agents.isProjectBusy(project.id)) return reply.code(409).send({ error: "Wait for the agent to finish before building" });
    if (publishing.has(project.id)) return reply.code(409).send({ error: "Project is already being published" });
    if (building.has(project.id)) return reply.code(409).send({ error: "The web build is already being exported" });
    building.add(project.id);
    try {
      const disposition = projectZipDisposition(project.name);
      const artifact = await buildArtifact(project, "export", () => artifacts.build(project));
      const download = createReadStream(artifact.file);
      const stopDownload = () => download.destroy();
      reply.raw.once("close", stopDownload);
      download.once("close", () => {
        reply.raw.off("close", stopDownload);
        void artifact.dispose().catch((error) => request.log.warn({ err: error }, "Could not remove game archive"));
      });
      if (reply.raw.destroyed) {
        download.destroy();
        return reply;
      }
      return reply
        .header("content-type", "application/zip")
        .header("content-length", artifact.byteLength)
        .header("content-disposition", disposition)
        .send(download);
    } catch (cause) {
      const statusCode = cause instanceof PublishError ? cause.statusCode : 500;
      return reply.code(statusCode).send({ error: cause instanceof Error ? cause.message : String(cause) });
    } finally {
      building.delete(project.id);
    }
  });
  app.post<{ Params: { projectId: string } }>("/projects/:projectId/export", async (request, reply) => {
    const project = projects.get(request.params.projectId);
    if (!project) return reply.code(404).send({ error: "Project not found" });
    if (agents.isProjectBusy(project.id)) return reply.code(409).send({ error: "Wait for the agent to finish before exporting" });
    try {
      // 无法读取的设置的档案会为他们携带备用设备。
      await projects.readySettings(project.id);
    } catch (cause) {
      return reply.code(409).send({ error: (cause as Error).message });
    }
    try {
      const archive = await exportProjectArchive(project);
      return reply
        .header("content-type", "application/zip")
        .header("content-disposition", projectZipDisposition(project.name))
        .send(archive);
    } catch (cause) {
      if (cause instanceof ProjectArchiveError) return reply.code(cause.statusCode).send({ error: cause.message });
      throw cause;
    }
  });
}
