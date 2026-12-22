import { type AgentModelRef, type MediaModelDefaults, type ProjectRunSettings, type ProjectState } from "@/shared/contracts/contracts.js";
import { supportsWebPreview, webPreviewSettingsChanged } from "@/shared/project/project-runtime.js";
import { ProjectWorkspaceError } from "./project.service.js";
import { MEDIA_MODEL_USAGES, type MediaModelUsage } from "@/shared/contracts/contracts.js";
import { AUDIO_KINDS } from "@/shared/media/audio.js";
import { OpenEditorError } from "@/daemon/modules/preview/native-engine-sessions.js";
import { adoptTypedProject, recognizeProjectTypes } from "./project-types.js";
import { importProjectArchive, ProjectArchiveError } from "./project-archive.js";
import { renameProjectSchema, runSettingsSchema } from "./project.schema.js";
import { modelRefSchema } from "@/daemon/modules/model/model.schema.js";
import type { AppServices } from "@/daemon/app-services.js";
import type { FastifyInstance } from "fastify";

type Dependencies = Pick<AppServices,
  "projects" | "publishProjectRenamed" | "previews" | "agents" | "events" | "providerImages" | "providerVideos" | "providerModels3D" | "providerAudio" | "pluginServices" | "syncPluginType" | "removeProject"
>;

export function registerProjectManagementRoutes(app: FastifyInstance, services: Dependencies) {
  const { projects, publishProjectRenamed, previews, agents, events, providerImages, providerVideos, providerModels3D, providerAudio, pluginServices, syncPluginType, removeProject } = services;

  app.patch<{ Params: { projectId: string }; Body: { name: string } }>(
    "/projects/:projectId",
    { schema: renameProjectSchema },
    async (request, reply) => {
      try {
        const project = await projects.rename(request.params.projectId, request.body.name);
        publishProjectRenamed(project);
        return project;
      } catch (cause) {
        return reply.code((cause as Error).message.startsWith("Project not found") ? 404 : 400).send({ error: cause instanceof Error ? cause.message : String(cause) });
      }
    },
  );
  const syncRunSettings = async (before: ProjectState, project: ProjectState) => {
    if (webPreviewSettingsChanged(before, project)) {
      const running = before.preview.status === "ready" || before.preview.status === "starting";
      await previews.stop(project, "settings");
      await projects.refreshPreviewReadiness(project.id);
      // 预览能力和运行设置既影响智能体工具，也影响其及时性。
      agents.invalidateProjectSessions(project.id);
      if (running && supportsWebPreview(project) && project.preview.status !== "waiting") void previews.start(project, false, false).catch(() => {});
    }
    void previews.automatic(project).catch(() => {});
    events.publish(project.id, "project.updated", { project: structuredClone(project) });
    return project;
  };
  app.put<{
    Params: { projectId: string };
    Body: ProjectRunSettings;
  }>(
    "/projects/:projectId/settings/run",
    { schema: runSettingsSchema },
    async (request, reply) => {
      const existing = projects.get(request.params.projectId);
      if (!existing) return reply.code(404).send({ error: "Project not found" });
      const before = { ...existing };
      try {
        const project = await projects.setRunSettings(request.params.projectId, request.body);
        return await syncRunSettings(before, project);
      } catch (cause) {
        return reply.code(400).send({ error: cause instanceof Error ? cause.message : String(cause) });
      }
    },
  );
  // 每种都是一种模型，"关闭"，用于智能体不生成，或被忽略，以遵循全球设定。
  app.put<{ Params: { projectId: string }; Body: Partial<Record<MediaModelUsage, AgentModelRef | "off">> }>(
    "/projects/:projectId/settings/generation-models",
    { schema: { body: { type: "object", additionalProperties: true, properties: Object.fromEntries(MEDIA_MODEL_USAGES.map((usage) => [usage, { anyOf: [modelRefSchema, { const: "off" }] }])) } } },
    async (request, reply) => {
      const project = projects.get(request.params.projectId);
      if (!project) return reply.code(404).send({ error: "Project not found" });
      if (Object.keys(request.body).some((key) => !(MEDIA_MODEL_USAGES as readonly string[]).includes(key))) return reply.code(400).send({ error: "Unknown generation model setting" });
      const off = MEDIA_MODEL_USAGES.filter((usage) => request.body[usage] === "off");
      const models = Object.fromEntries(Object.entries(request.body).filter(([, value]) => value !== "off")) as MediaModelDefaults;
      for (const [usage, generator] of [["image", providerImages], ["video", providerVideos], ["3d", providerModels3D]] as const) {
        const ref = models[usage];
        const previous = project.mediaModelDefaults?.[usage];
        if (!ref || (ref.provider === previous?.provider && ref.id === previous.id)) continue;
        const catalog = await generator.catalog();
        if (!catalog.models.some((model) => model.provider === ref.provider && model.id === ref.id)) {
          return reply.code(400).send({ error: `The selected ${usage === "3d" ? "3D" : usage} model is not available` });
        }
      }
      for (const kind of AUDIO_KINDS) {
        const ref = models[kind];
        const previous = project.mediaModelDefaults?.[kind];
        if (!ref || (ref.provider === previous?.provider && ref.id === previous.id)) continue;
        if (!(await providerAudio.catalog()).models.some((model) => model.provider === ref.provider && model.id === ref.id && model.capabilities.produces.includes(kind))) {
          return reply.code(400).send({ error: `The selected ${kind.replace("-", " ")} model is not available` });
        }
      }
      return projects.setMediaModelDefaults(project.id, models, off);
    },
  );
  app.post<{ Querystring: { name?: string }; Body: unknown }>("/projects/import", {
    schema: { querystring: { type: "object", additionalProperties: false, properties: { name: { type: "string", maxLength: 255 } } } },
  }, async (request, reply) => {
    // 其他内容类型到达解析，例如作为 JSON 对象，这些对象不是档案。
    const body = request.body;
    const upload = Buffer.isBuffer(body) ? body
      : body && typeof (body as AsyncIterable<unknown>)[Symbol.asyncIterator] === "function" ? body as AsyncIterable<Buffer | string>
        : undefined;
    if (!upload) return reply.code(400).send({ error: "Choose a project archive to import." });
    try {
      const imported = await importProjectArchive(projects, upload, {
        name: request.query.name,
        // 一个普通目录会像导入目录一样，使用它的文件类型；无法确定它是否保留一个网页游戏的项目。
        recognize: async (workspace) => {
          const recognized = await recognizeProjectTypes(workspace, pluginServices).catch(() => []);
          if (recognized.length !== 1) return;
          await adoptTypedProject({ folder: workspace, type: recognized[0]!.id, services: pluginServices })
            .catch((err) => app.log.warn({ err }, "Could not take on the imported folder's type"));
        },
      });
      // 一个插件的类型预览，正如其 `ohmygame.json` 披针的版本所言。
      await syncPluginType(imported).catch((err) => app.log.warn({ err, projectId: imported.id }, "Could not update the project's plugin type"));
      return reply.code(201).send(projects.get(imported.id) ?? imported);
    } catch (cause) {
      if (cause instanceof ProjectArchiveError) return reply.code(cause.statusCode).send({ error: cause.message });
      if (cause instanceof ProjectWorkspaceError) return reply.code(400).send({ error: cause.message });
      throw cause;
    }
  });
  app.post<{ Params: { projectId: string } }>("/projects/:projectId/duplicate", async (request, reply) => {
    try {
      return reply.code(201).send(await projects.duplicate(request.params.projectId));
    } catch (cause) {
      return reply.code((cause as Error).message.startsWith("Project not found") ? 404 : 400).send({ error: cause instanceof Error ? cause.message : String(cause) });
    }
  });
  // `?keep=1` 从 OhMyGame 中删除项目，并保存其文件：参见 ProjectStore.remove。
  app.delete<{ Params: { projectId: string }; Querystring: { keep?: string } }>("/projects/:projectId", async (request, reply) => {
    const project = projects.get(request.params.projectId);
    if (!project) return reply.code(404).send({ error: "Project not found" });
    // 一个项目从跑步结束读作闲置，在轮次前稍稍稍闲置；然后要求它做什么就等待。
    await agents.turnsClosed(project.id);
    if (agents.isProjectBusy(project.id)) return reply.code(409).send({ error: "Wait for the agent to finish before deleting this project" });
    const keep = request.query.keep === "1";
    try {
      const movedTo = await removeProject(project, keep);
      return keep ? reply.send({ movedTo }) : reply.code(204).send();
    } catch (cause) {
      if (cause instanceof OpenEditorError) return reply.code(409).send({ error: cause.message, editor: cause.editor });
      throw cause;
    }
  });
}
