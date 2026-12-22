import { PANEL_CAPTURE_SCHEMA } from "./plugin-setup.js";
import { entryCommands, entryPanels } from "./plugin-services.js";
import { projectHistory, projectUsage } from "./plugin-data.js";
import { isPluginId, PROJECT_PUBLISHER } from "@/shared/plugins/plugin-manifest.js";
import { type PageToolAnswer } from "./plugin-page-tools.js";
import { type PanelScreenshotAnswer } from "@/daemon/modules/preview/panel-screenshots.js";
import { PluginPageStorageError } from "./plugin-page-storage.js";
import { PluginPageFetchError, pluginPageFetch, recordProjectPluginError } from "./plugin-pages.js";
import { PLUGIN_UI_HISTORY_MAX, PLUGIN_UI_MESSAGE_MAX_BYTES, PLUGIN_UI_STORAGE_MAX_BYTES } from "@/shared/plugins/plugin-ui-protocol.js";
import type { AppServices } from "@/daemon/app-services.js";
import type { FastifyInstance } from "fastify";

type Dependencies = Pick<AppServices,
  "pagePluginData" | "conversations" | "usageIndex" | "projects" | "pluginServices" | "pluginSetup" | "syncFileWatch" | "pluginUiServer" | "pageModules" | "pagePanels" | "pageStorage" | "pageTools" | "panelScreenshots"
>;

export function registerPluginPanelRoutes(app: FastifyInstance, services: Dependencies) {
  const { pagePluginData, conversations, usageIndex, projects, pluginServices, pluginSetup, syncFileWatch, pluginUiServer, pageModules, pagePanels, pageStorage, pageTools, panelScreenshots } = services;

  app.get<{ Params: { projectId: string; publisher: string; name: string }; Querystring: { limit?: string } }>("/projects/:projectId/plugin-data/:publisher/:name/history", async (request, reply) => {
    const project = await pagePluginData(request.params, "project.history");
    if (!project) return reply.code(403).send({ error: "This plugin can't read this project's history" });
    const limit = request.query.limit === undefined ? 20 : Number(request.query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > PLUGIN_UI_HISTORY_MAX) return reply.code(400).send({ error: `limit is a whole number from 1 to ${PLUGIN_UI_HISTORY_MAX}` });
    return { turns: await projectHistory(project, conversations, limit) };
  });
  app.get<{ Params: { projectId: string; publisher: string; name: string } }>("/projects/:projectId/plugin-data/:publisher/:name/usage", async (request, reply) => {
    const project = await pagePluginData(request.params, "project.usage");
    if (!project) return reply.code(403).send({ error: "This plugin can't read this project's usage" });
    return { rows: projectUsage((await usageIndex.stats()).rows, project.id) };
  });
  app.get<{ Params: { projectId: string }; Querystring: { locale?: string } }>("/projects/:projectId/plugin-panels", async (request, reply) => {
    const project = projects.get(request.params.projectId);
    if (!project) return reply.code(404).send({ error: "Project not found" });
    const locale = request.query.locale === "zh-CN" ? "zh-CN" : "en";
    const panels = await pluginServices.panels(project.workspacePath, locale);
    // 重新读取，而不是再使用，所以一个更改后的草稿会得到一个新的地址，并且其开放的预览会加载它。
    const draft = project.type === "plugin" ? await pluginSetup.draftRuntime(project.id, { fresh: true }) : undefined;
    const drafts = draft ? entryPanels(draft.entry, locale, draft.plugin) : [];
    // 一个开放的项目读取其面板：从那时起，如果一个插件想知道，就会监视其文件。
    void syncFileWatch(project.workspacePath);
    if (!panels.length && !drafts.length) return [];
    const server = await pluginUiServer();
    // 导入项目模块的页面在其地址（`ui.projectModules`）中会获得一个符号。
    const modules = (plugin: string, version: string | undefined, declared: readonly string[] | undefined) => declared?.length
      ? `&modules=${server.modulesToken(`${project.id}\0${plugin}\0${version ?? ""}`, plugin, pageModules(project.id, plugin, version))}`
      : "";
    return [
      // 修改后使一个更改的页面成为新的地址，所以打开的面板再次加载。
      ...await Promise.all(panels.map(async (panel) => {
        // 项目所携带的插件从项目中送达，在自己的地址，并保留其页面错误。
        const entry = await pluginServices.projectPlugin(project.workspacePath, panel.plugin).catch(() => undefined);
        if (entry?.source === "project") {
          const url = server.copyPanelUrl(project.id, entry, panel.id);
          return { ...panel, copy: true as const, url: url && `${url}${modules(panel.plugin, panel.version, entry.manifest.ui?.projectModules)}` };
        }
        const url = server.panelUrl(panel.plugin, panel.version, panel.id);
        const declared = pluginServices.index.get(panel.plugin, panel.version)?.manifest.ui?.projectModules;
        return { ...panel, url: url && `${url}?revision=${panel.revision.slice(0, 16)}${modules(panel.plugin, panel.version, declared)}` };
      })),
      // 插件构建器草稿，作为现场预览；它每次修改草稿都会重新加载。
      ...drafts.map((panel) => ({
        ...panel,
        draft: true,
        // 它的页面以一个已安装的插件的页面运行这些功能，运行项目：它的代码通过草稿自己的路由。
        draftCommands: entryCommands(draft!.entry, locale, draft!.plugin),
        // 允许它的代码也改变地址，所以在再次加载前一个页面被拒绝，可以运行。
        url: ((url) => url && `${url}${modules(draft!.plugin, undefined, draft!.entry.manifest.ui?.projectModules)}`)(
          server.draftPanelUrl(draft!.setupId, draft!.entry.manifest, panel.id, `${panel.revision.slice(0, 16)}${draft!.runAllowed ? "-run" : ""}`),
        ),
      })),
    ];
  });
  // 项目为自己制作的插件 `project/<name>`，被制作成每个项目的插件：从它开始一个新的插件构建器工作区。
  app.post<{ Params: { projectId: string; name: string } }>("/projects/:projectId/plugins/project/:name/builder", async (request, reply) => {
    const project = projects.get(request.params.projectId);
    if (!project) return reply.code(404).send({ error: "Project not found" });
    const id = `${PROJECT_PUBLISHER}/${request.params.name}`;
    const entry = isPluginId(id) ? await pluginServices.projectPlugin(project.workspacePath, id).catch(() => undefined) : undefined;
    if (entry?.source !== "project") return reply.code(404).send({ error: "The project has no such plugin" });
    try {
      const { summary, prompt } = await pluginSetup.createFromProjectPlugin(entry);
      return reply.code(201).send({ ...summary, prompt });
    } catch (cause) {
      return reply.code(409).send({ error: cause instanceof Error ? cause.message : String(cause) });
    }
  });
  // 项目所携带的插件的一页保留了项目中它没有发现的错误，智能体读取错误。
  app.post<{ Params: { projectId: string; publisher: string; name: string }; Body: { text: string } }>("/projects/:projectId/plugin-errors/:publisher/:name", {
    schema: { body: { type: "object", additionalProperties: false, required: ["text"], properties: { text: { type: "string", minLength: 1, maxLength: 4000 } } } },
  }, async (request, reply) => {
    const project = projects.get(request.params.projectId);
    const id = `${request.params.publisher}/${request.params.name}`;
    const entry = project && isPluginId(id) ? await pluginServices.projectPlugin(project.workspacePath, id).catch(() => undefined) : undefined;
    if (!project || entry?.source !== "project") return reply.code(404).send({ error: "The project carries no such plugin" });
    await recordProjectPluginError(project.workspacePath, id, request.body.text);
    return reply.code(204).send();
  });
  app.post<{ Params: { projectId: string; publisher: string; name: string }; Body: { url: string; method?: string; headers?: Record<string, string>; body?: string } }>("/projects/:projectId/plugin-net/:publisher/:name", {
    schema: { body: { type: "object", additionalProperties: false, required: ["url"], properties: {
      url: { type: "string", minLength: 1, maxLength: 2000 },
      method: { type: "string", enum: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"] },
      headers: { type: "object", maxProperties: 30, additionalProperties: { type: "string", maxLength: 4000 } },
      body: { type: "string" },
    } } },
    bodyLimit: PLUGIN_UI_MESSAGE_MAX_BYTES + 4096,
  }, async (request, reply) => {
    const project = projects.get(request.params.projectId);
    if (!project) return reply.code(404).send({ error: "Project not found" });
    const id = `${request.params.publisher}/${request.params.name}`;
    const panel = (await pagePanels(project)).find((item) => item.plugin === id);
    if (!panel?.capabilities.net?.length) return reply.code(403).send({ error: "This page can't reach the network" });
    try {
      return await pluginPageFetch(panel.capabilities.net, request.body);
    } catch (cause) {
      if (cause instanceof PluginPageFetchError) return reply.code(cause.statusCode).send({ error: cause.message });
      throw cause;
    }
  });
  // 只有项目使用的插件，有页面，才有存储处。
  const pagePlugin = async (projectId: string, publisher: string, name: string) => {
    const project = projects.get(projectId);
    if (!project) return undefined;
    const id = `${publisher}/${name}`;
    return (await pagePanels(project)).some((panel) => panel.plugin === id) ? { project, id } : undefined;
  };
  app.get<{ Params: { projectId: string; publisher: string; name: string; key: string } }>("/projects/:projectId/plugin-storage/:publisher/:name/:key", async (request, reply) => {
    const found = await pagePlugin(request.params.projectId, request.params.publisher, request.params.name);
    if (!found) return reply.code(404).send({ error: "No such plugin page in this project" });
    return { value: await pageStorage.get(found.project, found.id, request.params.key) };
  });
  app.put<{ Params: { projectId: string; publisher: string; name: string; key: string }; Body: { value: unknown } }>("/projects/:projectId/plugin-storage/:publisher/:name/:key", {
    schema: { params: { type: "object", properties: { key: { type: "string", pattern: "^[A-Za-z0-9._-]{1,100}$" } } }, body: { type: "object", required: ["value"] } },
    bodyLimit: PLUGIN_UI_STORAGE_MAX_BYTES + 1024,
  }, async (request, reply) => {
    const found = await pagePlugin(request.params.projectId, request.params.publisher, request.params.name);
    if (!found) return reply.code(404).send({ error: "No such plugin page in this project" });
    try {
      await pageStorage.set(found.project, found.id, request.params.key, request.body.value);
      return reply.code(204).send();
    } catch (cause) {
      if (cause instanceof PluginPageStorageError) return reply.code(400).send({ error: cause.message });
      throw cause;
    }
  });
  // 窗口对一个工具的答案是插件的面板页面运行：该页面有调用，其进展，然后结果或为什么失败。
  app.post<{ Params: { projectId: string; request: string }; Body: PageToolAnswer }>("/projects/:projectId/plugin-page-tools/:request", {
    // 最多100万个字符的结果，每个字符最多3个字节作为 UTF -8。
    bodyLimit: 4 * 1024 * 1024,
    schema: {
      body: {
        oneOf: [
          { type: "object", additionalProperties: false, required: ["started"], properties: { started: { const: true } } },
          { type: "object", additionalProperties: false, required: ["declined"], properties: { declined: { type: "string", maxLength: 2000 } } },
          { type: "object", additionalProperties: false, required: ["progress"], properties: { progress: { type: "string", maxLength: 2000 } } },
          { type: "object", additionalProperties: false, required: ["result"], properties: { result: {} } },
          { type: "object", additionalProperties: false, required: ["error"], properties: { error: { type: "string", maxLength: 4000 } } },
        ],
      },
    },
  }, async (request, reply) => {
    if (!pageTools.answer(request.params.projectId, request.params.request, request.body))
      return reply.code(404).send({ error: "Nothing waits for this answer" });
    return reply.code(204).send();
  });
  // 窗口对代理服务器插件面板截图的答案：它接受了请求，然后是图像，或者它为什么没有；或者它为什么不能接受。
  app.post<{ Params: { projectId: string; request: string }; Body: PanelScreenshotAnswer }>("/projects/:projectId/plugin-panel-captures/:request", {
    bodyLimit: 12 * 1024 * 1024,
    schema: {
      body: {
        oneOf: [
          { type: "object", additionalProperties: false, required: ["started"], properties: { started: { const: true } } },
          { type: "object", additionalProperties: false, required: ["declined"], properties: { declined: { type: "string", minLength: 1, maxLength: 1000 } } },
          { type: "object", additionalProperties: false, required: ["error"], properties: { error: { type: "string", minLength: 1, maxLength: 1000 } } },
          { type: "object", additionalProperties: false, required: ["image"], properties: { image: PANEL_CAPTURE_SCHEMA } },
        ],
      },
    },
  }, async (request, reply) => panelScreenshots.answer(request.params.projectId, request.params.request, request.body)
    ? reply.code(204).send()
    : reply.code(404).send({ error: "Nothing waits for this answer" }));
}
