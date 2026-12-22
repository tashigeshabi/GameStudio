import { inspectPreviewConfiguration } from "./preview-configuration.js";
import { GameTuningError } from "@/daemon/modules/project/game-tuning.js";
import type { GameTuningScalar } from "@/shared/contracts/game-tuning.js";
import { validatePreviewSettings } from "@/shared/preview/preview-settings.js";
import { isGamepadKeyMap } from "@/shared/preview/preview-input.js";
import { type ProjectRunSettings } from "@/shared/contracts/contracts.js";
import { buildsWebPreview, isWebRuntimeProjectType, projectEngaged } from "@/shared/project/project-runtime.js";
import { PreviewCancelledError } from "./preview.js";
import { ProjectWorkspaceError } from "@/daemon/modules/project/project.service.js";
import { runSettingsSchema } from "@/daemon/modules/project/project.schema.js";
import type { AppServices } from "@/daemon/app-services.js";
import type { FastifyInstance } from "fastify";

type Dependencies = Pick<AppServices,
  "projects" | "previews" | "gameTuning" | "pluginWrites" | "pluginChangeReply" | "engageProject" | "restoreLocalMultiplayer"
>;

export function registerPreviewRoutes(app: FastifyInstance, services: Dependencies) {
  const { projects, previews, gameTuning, pluginWrites, pluginChangeReply, engageProject, restoreLocalMultiplayer } = services;

  app.post<{ Params: { projectId: string }; Body: ProjectRunSettings }>("/projects/:projectId/preview/inspect", { schema: runSettingsSchema }, async (request, reply) => {
    const project = projects.get(request.params.projectId);
    if (!project) return reply.code(404).send({ error: "Project not found" });
    try { validatePreviewSettings(request.body); } catch (cause) { return reply.code(400).send({ error: (cause as Error).message }); }
    return inspectPreviewConfiguration({ ...project, ...request.body, packageManager: request.body.packageManager });
  });
  app.delete<{ Params: { projectId: string } }>("/projects/:projectId/preview", async (request, reply) => {
    const project = projects.get(request.params.projectId);
    if (!project) return reply.code(404).send({ error: "Project not found" });
    await previews.stop(project);
    return { preview: project.preview };
  });
  app.put<{ Params: { projectId: string; leaseId: string }; Body: { automatic?: boolean; paused?: boolean } }>(
    "/projects/:projectId/preview/leases/:leaseId",
    { schema: { params: { type: "object", required: ["projectId", "leaseId"], properties: { projectId: { type: "string" }, leaseId: { type: "string", pattern: "^[a-zA-Z0-9-]{1,100}$" } } }, body: { type: "object", additionalProperties: false, properties: { automatic: { type: "boolean" }, paused: { type: "boolean" } } } } },
    async (request, reply) => {
      const project = projects.get(request.params.projectId);
      if (!project) return reply.code(404).send({ error: "Project not found" });
      previews.acquire(project, `editor:${request.params.leaseId}`, request.body.automatic, request.body.paused);
      return { preview: project.preview };
    },
  );
  // 选择将预览的下一次点击转换为 `preview.picked` 事件，而不是游戏输入。
  app.put<{ Params: { projectId: string }; Body: { client: string; active: boolean } }>(
    "/projects/:projectId/preview/picking",
    { schema: { body: { type: "object", additionalProperties: false, required: ["client", "active"], properties: { client: { type: "string", pattern: "^[a-zA-Z0-9-]{1,100}$" }, active: { type: "boolean" } } } } },
    async (request, reply) => {
      const project = projects.get(request.params.projectId);
      if (!project) return reply.code(404).send({ error: "Project not found" });
      if (!previews.setPicking(project, request.body.client, request.body.active) && request.body.active)
        return reply.code(409).send({ error: "The preview is not running" });
      return reply.code(204).send();
    },
  );
  // 游戏纸版地图按下人物的游戏页面中的键； null 关闭。
  app.put<{ Params: { projectId: string }; Body: { map: unknown } }>(
    "/projects/:projectId/preview/input-map",
    { schema: { body: { type: "object", additionalProperties: false, required: ["map"], properties: { map: {} } } }, bodyLimit: 16 * 1024 },
    async (request, reply) => {
      const project = projects.get(request.params.projectId);
      if (!project) return reply.code(404).send({ error: "Project not found" });
      const { map } = request.body;
      if (map !== null && !isGamepadKeyMap(map)) return reply.code(400).send({ error: "Invalid input map" });
      previews.setInputMap(project, map ?? undefined);
      return reply.code(204).send();
    },
  );
  app.get<{ Params: { projectId: string } }>("/projects/:projectId/tuning", async (request, reply) => {
    const project = projects.get(request.params.projectId);
    if (!project) return reply.code(404).send({ error: "Project not found" });
    return gameTuning.state(project);
  });
  // 更改一次到达游戏，并保留草稿直到保存； null 返回保存的内容。错误类型的值会被丢弃到文件的条目上，它知道类型。
  app.put<{ Params: { projectId: string }; Body: { values: Record<string, GameTuningScalar | null> } }>(
    "/projects/:projectId/tuning/draft",
    { schema: { body: { type: "object", additionalProperties: false, required: ["values"], properties: { values: { type: "object", maxProperties: 100 } } } } },
    async (request, reply) => {
      const project = projects.get(request.params.projectId);
      if (!project) return reply.code(404).send({ error: "Project not found" });
      return gameTuning.setDraft(project, request.body.values);
    },
  );
  app.post<{ Params: { projectId: string } }>("/projects/:projectId/tuning/save", async (request, reply) => {
    const project = projects.get(request.params.projectId);
    if (!project) return reply.code(404).send({ error: "Project not found" });
    try {
      // 其自己的不可撤销的更改，保留在外转动的更改插件中。
      const { change } = await gameTuning.save(project, (operation) => pluginWrites.run(project, { plugin: "ohmygame/tuning", action: "tuning:save", title: "Save tuning values", inPlace: true }, operation));
      return { state: await gameTuning.state(project), ...(change ? { changeId: change.id } : {}) };
    } catch (cause) {
      if (cause instanceof GameTuningError) return reply.code(409).send({ error: cause.message });
      return pluginChangeReply(reply, cause);
    }
  });
  app.delete<{ Params: { projectId: string; leaseId: string } }>("/projects/:projectId/preview/leases/:leaseId", async (request, reply) => {
    const project = projects.get(request.params.projectId);
    if (!project) return reply.code(404).send({ error: "Project not found" });
    previews.release(project, `editor:${request.params.leaseId}`);
    return reply.code(204).send();
  });
  app.post<{ Params: { projectId: string }; Querystring: { reuse?: string; reinstall?: string; background?: string } }>("/projects/:projectId/preview", async (request, reply) => {
    const project = projects.get(request.params.projectId);
    if (!project) return reply.code(404).send({ error: "Project not found" });
    // 应用要求自己做的，作为缩略图，从未为个人从别处开始一个项目。
    const background = request.query.background === "1";
    if (background && !projectEngaged(project)) return reply.code(409).send({ error: "This project came from elsewhere and runs only once the person starts it.", code: "PROJECT_NOT_STARTED" });
    const reuse = request.query.reuse === "1";
    // 一个插件构建的游戏会播放其网页版本。
    if (reuse && !isWebRuntimeProjectType(project.type) && !buildsWebPreview(project)) return reply.code(409).send({ error: "Play requires a Web Game or General Game project." });
    try {
      if (!background) await engageProject(project);
      await restoreLocalMultiplayer(project);
      const url = await (reuse ? previews.ensureStarted(project) : previews.start(project, request.query.reinstall === "1"));
      return { url, title: project.name };
    } catch (cause) {
      if (cause instanceof PreviewCancelledError) return reply.code(409).send({ error: cause.message, code: "PREVIEW_CANCELLED" });
      if (cause instanceof ProjectWorkspaceError) return reply.code(409).send({ error: cause.message });
      return reply.code(503).send({ error: cause instanceof Error ? cause.message : String(cause) });
    }
  });
}
