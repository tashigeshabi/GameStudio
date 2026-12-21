import { randomUUID } from "node:crypto";
import { PassThrough } from "node:stream";
import path from "node:path";
import { type FastifyRequest } from "fastify";
import { IMAGE_MAX_REFERENCE_IMAGES } from "../../../shared/contracts/contracts.js";
import { readMediaFile } from "../media/media-routes.js";
import { PluginLimits } from "./plugin-limits.js";
import { ProjectAssetError } from "../project/project.service.js";
import { AUDIO_KINDS, AUDIO_PROMPT_MAX_LENGTH, type AudioKind } from "../../../shared/media/audio.js";
import { PluginModelError, PluginModels } from "./plugin-models.js";
import { PluginGeneration, PluginGenerationError } from "./plugin-generation.js";
import { PLUGIN_GENERATION_LIMITS, readPluginGenerationRequest } from "../../../shared/plugins/plugin-generation.js";
import { PluginAssistant, PluginAssistantError, type PluginAssistantTool } from "./plugin-assistant.js";
import { readPluginAssistantRequest } from "../../../shared/plugins/plugin-assistant.js";
import { PLUGIN_MODEL_LIMITS, readPluginModelRequest } from "../../../shared/plugins/plugin-models.js";
import { DRAFT_PLUGIN_PUBLISHER } from "../../../shared/plugins/plugin-setup.js";
import { PLUGIN_UI_LIBRARY_PROMPT_MAX } from "../../../shared/plugins/plugin-ui-protocol.js";
import { workspaceMediaInfo } from "../project/workspace.js";
import { type PluginFileParams } from "./plugin-file.types.js";
import type { AppServices } from "../../app-services.js";
import type { FastifyInstance } from "fastify";

type Dependencies = Pick<AppServices,
  "textModels" | "pluginServices" | "projectForHostFolder" | "pagePluginData" | "PLUGIN_LIBRARY_ADDS_PER_MINUTE" | "projects" | "tools" | "mediaModelsFor" | "dataDirectory" | "pluginWrites"
>;

export function registerPluginMediaRoutes(app: FastifyInstance, services: Dependencies) {
  const { textModels, pluginServices, projectForHostFolder, pagePluginData, PLUGIN_LIBRARY_ADDS_PER_MINUTE, projects, tools, mediaModelsFor, dataDirectory, pluginWrites } = services;

  // 插件，从页面或本地代码中询问人物的语言模型（`capabilities.models`）。
  const pluginModels = new PluginModels({
    models: textModels,
    log: (plugin, text) => pluginServices.logs.add(plugin, { level: "info", source: "host", text }),
  });
  pluginServices.native.serveModels(async (plugin, folder, request, signal) => {
    const project = folder ? await projectForHostFolder(folder) : undefined;
    if (request.operation === "list") return pluginModels.list(project?.workspacePath);
    const read = readPluginModelRequest(request.request);
    if (!read.ok) throw new Error(read.error);
    return pluginModels.complete(plugin, project?.workspacePath, read.request, signal);
  });
  const pagePluginModels = async (params: PluginFileParams) => {
    const project = await pagePluginData(params, "models");
    return project ? { project, id: `${params.publisher}/${params.name}` } : undefined;
  };
  const NO_PLUGIN_MODELS = { error: "This plugin can't use the person's AI models" };
  app.get<{ Params: PluginFileParams }>("/projects/:projectId/plugin-models/:publisher/:name", async (request, reply) => {
    const found = await pagePluginModels(request.params);
    if (!found) return reply.code(403).send(NO_PLUGIN_MODELS);
    return { models: await pluginModels.list(found.project.workspacePath) };
  });
  // 已创建的文件页面，输入项目媒体（`assets.add`）。个人看到每个都来了。插件是否可能而且不会增加太多，在读取文件前会检查，可能是 200 MB。
  const libraryAdds = new PluginLimits({ concurrent: 2, perMinute: PLUGIN_LIBRARY_ADDS_PER_MINUTE });
  const libraryAdding = new WeakMap<FastifyRequest, (options?: { uncount?: boolean }) => void>();
  app.post<{ Params: PluginFileParams; Querystring: { name: string; prompt?: string }; Body: Buffer }>("/projects/:projectId/plugin-library/:publisher/:name", {
    schema: { querystring: { type: "object", additionalProperties: false, required: ["name"], properties: {
      name: { type: "string", minLength: 1, maxLength: 200 },
      prompt: { type: "string", maxLength: PLUGIN_UI_LIBRARY_PROMPT_MAX },
    } } },
    onRequest: async (request, reply) => {
      const params = request.params as PluginFileParams;
      // 插件构建器草稿在工作区中试用；人物的项目不属于此范畴。
      if (params.publisher === DRAFT_PLUGIN_PUBLISHER) return reply.code(403).send({ error: "A Plugin Builder preview doesn't add to the project's assets. Try it once the plugin is installed." });
      if (!await pagePluginData(params, "library")) return reply.code(403).send({ error: "This plugin can't add to the project's assets" });
      const taken = libraryAdds.take(`${params.publisher}/${params.name}`);
      if (!taken.ok) return reply.code(429).send({ error: taken.reached === "concurrent"
        ? "A plugin adds at most 2 files at once. Wait for one to finish."
        : `A plugin adds at most ${PLUGIN_LIBRARY_ADDS_PER_MINUTE} files a minute. Wait a moment.` });
      libraryAdding.set(request, taken.release);
    },
    // 刚刚加的才算数。
    onResponse: async (request, reply) => libraryAdding.get(request)?.({ uncount: reply.statusCode !== 201 }),
    onRequestAbort: async (request) => libraryAdding.get(request)?.({ uncount: true }),
  }, async (request, reply) => {
    const contents = request.body;
    if (!Buffer.isBuffer(contents) || !contents.length) return reply.code(400).send({ error: "The file is empty" });
    const file = readMediaFile(request.query.name, contents);
    if (!file.ok) return reply.code(400).send({ error: file.error });
    // 该应用服务于项目媒体作为自己的；一个 SVG 可以持有脚本。
    if (file.contentType === "image/svg+xml") return reply.code(400).send({ error: "Pages add images as PNG, JPEG or WebP, not SVG, which can hold a script" });
    try {
      const prompt = request.query.prompt?.trim();
      const projectPath = await projects.addMedia(request.params.projectId, file.name, { bytes: contents }, { origin: "generated", ...(prompt ? { prompt } : {}) });
      return reply.code(201).send({ path: projectPath, name: path.basename(projectPath), mediaType: workspaceMediaInfo(projectPath)!.mediaType });
    } catch (cause) {
      if (cause instanceof ProjectAssetError) return reply.code(cause.statusCode).send({ error: cause.message });
      throw cause;
    }
  });
  app.post<{ Params: PluginFileParams; Body: unknown }>("/projects/:projectId/plugin-models/:publisher/:name/complete", {
    bodyLimit: PLUGIN_MODEL_LIMITS.images * PLUGIN_MODEL_LIMITS.imageChars + 2 * PLUGIN_MODEL_LIMITS.textChars * 4 + 64 * 1024,
  }, async (request, reply) => {
    const found = await pagePluginModels(request.params);
    if (!found) return reply.code(403).send(NO_PLUGIN_MODELS);
    const read = readPluginModelRequest(request.body);
    if (!read.ok) return reply.code(400).send({ error: read.error });
    // 页面放弃，或窗口关闭。
    const controller = new AbortController();
    reply.raw.on("close", () => { if (!reply.raw.writableFinished) controller.abort(); });
    try {
      return await pluginModels.complete(found.id, found.project.workspacePath, read.request, controller.signal);
    } catch (cause) {
      if (cause instanceof PluginModelError) return reply.code(cause.statusCode).send({ error: cause.message });
      return reply.code(502).send({ error: cause instanceof Error ? cause.message : String(cause) });
    }
  });
  // 与人物模型制作图像和音频的页面（`capabilities.media`）。
  const pluginGeneration = new PluginGeneration({
    tools,
    models: (projectId, media, kind, signal) => mediaModelsFor(projectId).list(media, kind, signal),
    log: (plugin, text) => pluginServices.logs.add(plugin, { level: "info", source: "host", text }),
  });
  const NO_PLUGIN_MEDIA = { error: "This plugin can't use the person's image and audio models" };
  app.get<{ Params: PluginFileParams; Querystring: { media: "image" | "audio"; kind?: AudioKind } }>("/projects/:projectId/plugin-media/:publisher/:name", {
    schema: { querystring: { type: "object", additionalProperties: false, required: ["media"], properties: {
      media: { enum: ["image", "audio"] },
      kind: { enum: [...AUDIO_KINDS] },
    } } },
  }, async (request, reply) => {
    const project = await pagePluginData(request.params, "media");
    if (!project) return reply.code(403).send(NO_PLUGIN_MEDIA);
    return pluginGeneration.models(project.id, request.query.media, request.query.media === "audio" ? request.query.kind : undefined);
  });
  app.post<{ Params: PluginFileParams; Body: unknown }>("/projects/:projectId/plugin-media/:publisher/:name/generate", {
    bodyLimit: IMAGE_MAX_REFERENCE_IMAGES * PLUGIN_GENERATION_LIMITS.imageChars + AUDIO_PROMPT_MAX_LENGTH * 4 + 64 * 1024,
  }, async (request, reply) => {
    // 当事人同意了插件安装时花费多少；一份没有使用的草稿。
    if (request.params.publisher === DRAFT_PLUGIN_PUBLISHER) return reply.code(403).send({ error: "A Plugin Builder preview doesn't make images or audio. Try it once the plugin is installed." });
    const project = await pagePluginData(request.params, "media");
    if (!project) return reply.code(403).send(NO_PLUGIN_MEDIA);
    const read = readPluginGenerationRequest(request.body);
    if (!read.ok) return reply.code(400).send({ error: read.error });
    const id = `${request.params.publisher}/${request.params.name}`;
    // 页面放弃，或者窗口关闭，即使上面检查过：那时没有花费。
    const controller = new AbortController();
    reply.raw.on("close", () => { if (!reply.raw.writableFinished) controller.abort(); });
    if (reply.raw.destroyed || request.raw.destroyed) controller.abort();
    try {
      return await pluginGeneration.generate(id, project.id, read.request, controller.signal);
    } catch (cause) {
      if (cause instanceof PluginGenerationError) return reply.code(cause.statusCode).send({ error: cause.message });
      return reply.code(502).send({ error: cause instanceof Error ? cause.message : String(cause) });
    }
  });
  // 一个面板助手（`host.assistant`）：人物模型与插件自己的工具循环，其对话为项目的每一面板保留。
  const pluginAssistant = new PluginAssistant({ directory: path.join(dataDirectory, "plugin-assistant"), models: pluginModels });
  const NO_PLUGIN_ASSISTANT = { error: "This panel can't use the person's AI models" };
  /** 安装的插件的面板带有 `models`，在使用它的项目中，它自己的项目插件也一样；一个草稿的预览没有。 */
  const pageAssistant = async (params: PluginFileParams, panel: unknown) => {
    const project = projects.get(params.projectId);
    if (!project || typeof panel !== "string") return undefined;
    const id = `${params.publisher}/${params.name}`;
    const entry = await pluginServices.projectPlugin(project.workspacePath, id);
    if (!entry?.manifest.capabilities?.models || !entry.manifest.contributes?.panels?.some((item) => item.id === panel)) return undefined;
    return { project, entry, panel };
  };
  const pluginAssistantStatus = (cause: unknown) =>
    cause instanceof PluginModelError || cause instanceof PluginAssistantError ? cause.statusCode : 502;
  app.post<{ Params: PluginFileParams; Body: unknown }>("/projects/:projectId/plugin-assistant/:publisher/:name", {
    bodyLimit: PLUGIN_MODEL_LIMITS.images * PLUGIN_MODEL_LIMITS.imageChars + 2 * PLUGIN_MODEL_LIMITS.textChars * 4 + 64 * 1024,
  }, async (request, reply) => {
    const { panel, ...body } = (request.body && typeof request.body === "object" ? request.body : {}) as Record<string, unknown>;
    const found = await pageAssistant(request.params, panel);
    if (!found) return reply.code(403).send(NO_PLUGIN_ASSISTANT);
    const read = readPluginAssistantRequest(body);
    if (!read.ok) return reply.code(400).send({ error: read.error });
    const { project, entry } = found;
    const tools = pluginServices.entryTools(entry, project.workspacePath, { localNames: true }).map((tool): PluginAssistantTool => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
      // 和命令一样，工具的编辑可以被撤销，在项目智能体忙碌时被拒绝。
      run: async (input, signal) => {
        const { result } = await pluginWrites.run(project, { plugin: entry.id, action: `assistant:${tool.name}`, title: tool.label ?? tool.name },
          () => tool.execute(randomUUID(), input as never, signal, undefined, undefined as never));
        return result.content.map((part) => part.type === "text" ? part.text : "").join("\n");
      },
    }));
    // 页面放弃，或窗口关闭。
    const controller = new AbortController();
    reply.raw.on("close", () => { if (!reply.raw.writableFinished) controller.abort(); });
    // 每次事件出现时，结果或原因都会出现 JSON 行。
    const stream = new PassThrough();
    const line = (value: unknown) => void stream.write(`${JSON.stringify(value)}\n`);
    void pluginAssistant.run({
      projectId: project.id, workspacePath: project.workspacePath, plugin: entry.id, panel: found.panel,
      request: read.request, tools, onEvent: (event) => line({ event }), signal: controller.signal,
    }).then(
      (result) => line({ result }),
      (cause: unknown) => line({ error: cause instanceof Error ? cause.message : String(cause), status: pluginAssistantStatus(cause) }),
    ).finally(() => stream.end());
    return reply.type("application/x-ndjson").header("cache-control", "no-store").send(stream);
  });
  app.get<{ Params: PluginFileParams; Querystring: { panel?: string } }>("/projects/:projectId/plugin-assistant/:publisher/:name", async (request, reply) => {
    const found = await pageAssistant(request.params, request.query.panel);
    if (!found) return reply.code(403).send(NO_PLUGIN_ASSISTANT);
    try {
      return { entries: await pluginAssistant.history(found.project.id, found.entry.id, found.panel) };
    } catch (cause) {
      return reply.code(pluginAssistantStatus(cause)).send({ error: cause instanceof Error ? cause.message : String(cause) });
    }
  });
  app.delete<{ Params: PluginFileParams; Querystring: { panel?: string } }>("/projects/:projectId/plugin-assistant/:publisher/:name", async (request, reply) => {
    const found = await pageAssistant(request.params, request.query.panel);
    if (!found) return reply.code(403).send(NO_PLUGIN_ASSISTANT);
    try {
      await pluginAssistant.clear(found.project.id, found.entry.id, found.panel);
      return reply.code(204).send();
    } catch (cause) {
      return reply.code(pluginAssistantStatus(cause)).send({ error: cause instanceof Error ? cause.message : String(cause) });
    }
  });
}
