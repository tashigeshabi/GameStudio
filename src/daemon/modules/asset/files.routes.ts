import { workspaceImageThumbnail } from "@/daemon/modules/project/workspace-image-thumbnail.js";
import { createReadStream } from "node:fs";
import { LIBRARY_UPLOAD_MAX_BYTES } from "@/shared/media/media-files.js";
import { CanvasError } from "@/daemon/modules/canvas/canvas-workspace.js";
import { ProjectAssetError } from "@/daemon/modules/project/project.service.js";
import { getWorkspaceMedia, listWorkspaceFiles, locateWorkspaceEntry, readWorkspaceFile, WorkspaceError } from "@/daemon/modules/project/workspace.js";
import type { WorkspaceFile } from "@/shared/contracts/contracts.js";
import { listWorkspaceGitChanges, readWorkspaceGitFile } from "@/daemon/modules/project/workspace-git.js";
import { assetPathQuerySchema, renameAssetSchema } from "./asset.schema.js";
import type { AppServices } from "@/daemon/app-services.js";
import type { FastifyInstance } from "fastify";

type Dependencies = Pick<AppServices,
  "projects"
>;

export function registerAssetFilesRoutes(app: FastifyInstance, services: Dependencies) {
  const { projects } = services;

  app.get<{ Params: { projectId: string } }>("/projects/:projectId/git/changes", async (request, reply) => {
    const project = projects.get(request.params.projectId);
    if (!project) return reply.code(404).send({ error: "Project not found" });
    return listWorkspaceGitChanges(project.workspacePath);
  });
  app.get<{ Params: { projectId: string }; Querystring: { path: string } }>(
    "/projects/:projectId/git/file",
    { schema: { querystring: assetPathQuerySchema } },
    async (request, reply) => {
      const project = projects.get(request.params.projectId);
      if (!project) return reply.code(404).send({ error: "Project not found" });
      try { return await readWorkspaceGitFile(project.workspacePath, request.query.path); }
      catch (cause) {
        if (cause instanceof WorkspaceError) return reply.code(cause.code === "ENOENT" ? 404 : 400).send({ error: cause.message });
        throw cause;
      }
    },
  );
  app.get<{ Params: { projectId: string }; Querystring: { directory?: string } }>("/projects/:projectId/files", {
    schema: { querystring: { type: "object", properties: { directory: { type: "string", maxLength: 4096 } } } },
  }, async (request, reply) => {
    const project = projects.get(request.params.projectId);
    if (!project) return reply.code(404).send({ error: "Project not found" });
    let files: WorkspaceFile[];
    try { files = await listWorkspaceFiles(project.workspacePath, request.query.directory); }
    catch (cause) {
      if (cause instanceof WorkspaceError) return reply.code(cause.code === "ENOENT" ? 404 : 400).send({ error: cause.message });
      throw cause;
    }
    return files.map((file) => file.mediaType
      ? { ...file, origin: !file.origin || file.origin === "unknown" ? "workspace" : file.origin, purpose: file.purpose ?? "asset" }
      : file);
  });
  app.post<{ Params: { projectId: string }; Body: { parent?: string; name: string; kind: "file" | "folder" } }>("/projects/:projectId/files", {
    schema: { body: { type: "object", additionalProperties: false, required: ["name", "kind"], properties: {
      parent: { type: "string", maxLength: 1000 }, name: { type: "string", minLength: 1, maxLength: 200 }, kind: { enum: ["file", "folder"] },
    } } },
  }, async (request, reply) => {
    try { return reply.code(201).send({ path: await projects.createWorkspaceEntry(request.params.projectId, request.body.parent ?? "", request.body.name, request.body.kind) }); }
    catch (cause) {
      if (cause instanceof ProjectAssetError || cause instanceof CanvasError) return reply.code(cause.statusCode).send({ error: cause.message });
      if (cause instanceof WorkspaceError) return reply.code(400).send({ error: cause.message });
      throw cause;
    }
  });
  app.patch<{ Params: { projectId: string }; Querystring: { path: string }; Body: { name: string } }>("/projects/:projectId/files", { schema: renameAssetSchema }, async (request, reply) => {
    try { return { path: await projects.renameWorkspaceEntry(request.params.projectId, request.query.path, request.body.name) }; }
    catch (cause) {
      if (cause instanceof ProjectAssetError || cause instanceof CanvasError) return reply.code(cause.statusCode).send({ error: cause.message });
      if (cause instanceof WorkspaceError) return reply.code(400).send({ error: cause.message });
      throw cause;
    }
  });
  app.delete<{ Params: { projectId: string }; Querystring: { path: string } }>("/projects/:projectId/files", { schema: { querystring: assetPathQuerySchema } }, async (request, reply) => {
    try { await projects.deleteWorkspaceEntry(request.params.projectId, request.query.path); return reply.code(204).send(); }
    catch (cause) {
      if (cause instanceof ProjectAssetError || cause instanceof CanvasError) return reply.code(cause.statusCode).send({ error: cause.message });
      if (cause instanceof WorkspaceError) return reply.code(400).send({ error: cause.message });
      throw cause;
    }
  });
  app.get<{ Params: { projectId: string }; Querystring: { path: string } }>(
    "/projects/:projectId/files/location",
    { schema: { querystring: assetPathQuerySchema } },
    async (request, reply) => {
      const project = projects.get(request.params.projectId);
      if (!project) return reply.code(404).send({ error: "Project not found" });
      try {
        return { path: await locateWorkspaceEntry(project.workspacePath, request.query.path) };
      } catch (cause) {
        if (cause instanceof WorkspaceError) return reply.code(400).send({ error: cause.message });
        throw cause;
      }
    },
  );
  app.patch<{ Params: { projectId: string }; Querystring: { path: string }; Body: { name: string } }>(
    "/projects/:projectId/assets",
    { schema: renameAssetSchema },
    async (request, reply) => {
      if (!projects.get(request.params.projectId)) return reply.code(404).send({ error: "Project not found" });
      try {
        return { path: await projects.renameAsset(request.params.projectId, request.query.path, request.body.name) };
      } catch (cause) {
        if (cause instanceof ProjectAssetError) return reply.code(cause.statusCode).send({ error: cause.message });
        if (cause instanceof WorkspaceError) return reply.code(400).send({ error: cause.message });
        throw cause;
      }
    },
  );
  app.delete<{ Params: { projectId: string }; Querystring: { path: string } }>(
    "/projects/:projectId/assets",
    { schema: { querystring: assetPathQuerySchema } },
    async (request, reply) => {
      if (!projects.get(request.params.projectId)) return reply.code(404).send({ error: "Project not found" });
      try {
        await projects.deleteAsset(request.params.projectId, request.query.path);
        return reply.code(204).send();
      } catch (cause) {
        if (cause instanceof WorkspaceError) return reply.code(400).send({ error: cause.message });
        throw cause;
      }
    },
  );
  app.get<{ Params: { projectId: string }; Querystring: { path?: string } }>(
    "/projects/:projectId/files/content",
    async (request, reply) => {
      const project = projects.get(request.params.projectId);
      if (!project) return reply.code(404).send({ error: "Project not found" });
      if (!request.query.path) return reply.code(400).send({ error: "File path is required" });
      try {
        return await readWorkspaceFile(project.workspacePath, request.query.path);
      } catch (cause) {
        if (cause instanceof WorkspaceError) return reply.code(400).send({ error: cause.message });
        throw cause;
      }
    },
  );
  app.get<{ Params: { projectId: string }; Querystring: { path?: string; thumbnail?: string } }>(
    "/projects/:projectId/files/raw",
    async (request, reply) => {
      const project = projects.get(request.params.projectId);
      if (!project) return reply.code(404).send({ error: "Project not found" });
      if (!request.query.path) return reply.code(400).send({ error: "File path is required" });
      try {
        const media = await getWorkspaceMedia(project.workspacePath, request.query.path);
        let thumbnail: Buffer | undefined;
        if (request.query.thumbnail === "tile") {
          if (media.mediaType === "video") {
            if (media.size <= LIBRARY_UPLOAD_MAX_BYTES) {
              const { workspaceVideoPoster } = await import("@/daemon/modules/media/media-tools.js");
              thumbnail = await workspaceVideoPoster(media.absolutePath, media.contentType, request.signal);
            }
            if (!thumbnail) return reply.code(204).header("cache-control", "no-store").send();
          } else thumbnail = await workspaceImageThumbnail(media.absolutePath, media.contentType, media.size, request.signal);
        }
        return reply
          .type(thumbnail ? (media.mediaType === "video" ? "image/jpeg" : "image/webp") : media.contentType)
          .header("content-length", thumbnail?.length ?? media.size)
          .header("cache-control", "no-store")
          .header("x-content-type-options", "nosniff")
          .send(thumbnail ?? createReadStream(media.absolutePath));
      } catch (cause) {
        if (cause instanceof WorkspaceError) return reply.code(400).send({ error: cause.message });
        throw cause;
      }
    },
  );
}
