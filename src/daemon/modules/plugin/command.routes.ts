import { CheckpointConflictError } from "@/daemon/modules/history/checkpoints.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { assertBuildable, PublishError } from "@/daemon/publish/archive.js";
import { localizePluginString } from "./plugin-index.js";
import { isPluginId } from "@/shared/plugins/plugin-manifest.js";
import { PluginConfigurationError } from "./plugin-values.js";
import { projectFolderKey } from "@/daemon/modules/project/project-plugins.js";
import { type PluginMcpResult } from "@/shared/plugins/plugins.js";
import type { AppServices } from "@/daemon/app-services.js";
import type { FastifyInstance } from "fastify";

type Dependencies = Pick<AppServices,
  "projects" | "pluginServices" | "agents" | "events" | "publishing" | "building" | "projectWrites" | "checkpoints" | "artifacts" | "pluginWrites" | "pluginChangeReply" | "pluginMcpHost" | "piAgentDirectory" | "pluginToolApprovals" | "options"
>;

export function registerPluginCommandRoutes(app: FastifyInstance, services: Dependencies) {
  const { projects, pluginServices, agents, events, publishing, building, projectWrites, checkpoints, artifacts, pluginWrites, pluginChangeReply, pluginMcpHost, piAgentDirectory, pluginToolApprovals, options } = services;

  app.post<{ Params: { projectId: string }; Body: { command: string; input?: unknown } }>("/projects/:projectId/plugin-commands", {
    schema: { body: { type: "object", additionalProperties: false, required: ["command"], properties: { command: { type: "string", minLength: 3, maxLength: 512 }, input: {} } } },
  }, async (request, reply) => {
    const project = projects.get(request.params.projectId);
    if (!project) return reply.code(404).send({ error: "Project not found" });
    try {
      const found = await pluginServices.projectCommand(project.workspacePath, request.body.command);
      if (!found) return reply.code(409).send({ error: `${request.body.command} isn't a command of a plugin this project uses` });
      const { entry, command } = found;
      // 提示、链接、面板和应用中的设置；这些运行的插件代码。
      if (!("native" in command.run) && !("tool" in command.run)) return reply.code(400).send({ error: "This command runs in the app" });
      const withBuild = "native" in command.run && command.run.build === "web";
      if (withBuild) {
        // 同样的建筑，在同样的规则下，与"出口"网页的构建相同。
        assertBuildable(project);
        if (agents.isProjectBusy(project.id)) return reply.code(409).send({ error: "Wait for the agent to finish before building" });
      }
      const call = (build?: { folder: string }) => pluginServices.runCommand(entry, command, {
        folder: project.workspacePath,
        input: request.body.input,
        ...(build ? { build } : {}),
        // 进度到达插件的页面；个人需要的链接，如登录页面，也到达了应用。
        onProgress: (message, url) => events.publish(project.id, "plugin.command.progress", { command: request.body.command, message, ...(url ? { url } : {}) }),
      });
      // 一个从未更改文件的命令，例如状态检查，在轮次时也会运行，并且没有保留撤消。
      const readOnly = "native" in command.run && command.run.changesFiles === false;
      const run = withBuild ? async () => {
        if (publishing.has(project.id)) throw new PublishError("Project is already being published");
        if (building.has(project.id)) throw new PublishError("The web build is already being exported");
        building.add(project.id);
        let folder: string | undefined;
        try {
          try {
            folder = await mkdtemp(path.join(tmpdir(), "ohmygame-plugin-build-"));
            // 其他命令已经持有工作区；此命令像“ 导出网络” 构建一样持有，所以没有写入构建中。
            const leave = readOnly ? (await agents.turnsClosed(project.id), await projectWrites.enter(project.id, true)) : undefined;
            try {
              if (readOnly && agents.isProjectBusy(project.id)) throw new PublishError("Wait for the agent to finish before building");
              if (readOnly && await checkpoints.unfinished(project)) throw new PublishError("Recover the interrupted file restore before building");
              await artifacts.buildFolder(project, folder);
            } finally {
              leave?.();
            }
          } finally {
            // 只让构建排除其他构建；插件可以从自己的副本上传几分钟。
            building.delete(project.id);
          }
          return await call({ folder });
        } finally {
          if (folder) await rm(folder, { recursive: true, force: true });
        }
      } : () => call();
      if (readOnly) return { result: (await run()) ?? null };
      const { result, change } = await pluginWrites.run(project, { plugin: entry.id, action: `command:${command.id}`, title: localizePluginString(entry, command.title, "en") }, run);
      return { result: result ?? null, ...(change ? { change } : {}) };
    } catch (cause) {
      return pluginChangeReply(reply, cause);
    }
  });
  app.get<{ Params: { projectId: string }; Querystring: { locale?: string } }>("/projects/:projectId/plugin-preview", async (request, reply) => {
    const project = projects.get(request.params.projectId);
    if (!project) return reply.code(404).send({ error: "Project not found" });
    return pluginServices.preview(project.workspacePath, request.query.locale === "zh-CN" ? "zh-CN" : "en");
  });
  app.get<{ Params: { projectId: string }; Querystring: { locale?: string } }>("/projects/:projectId/plugin-commands", async (request, reply) => {
    const project = projects.get(request.params.projectId);
    if (!project) return reply.code(404).send({ error: "Project not found" });
    return pluginServices.commands(project.workspacePath, request.query.locale === "zh-CN" ? "zh-CN" : "en");
  });
  app.get<{ Params: { projectId: string }; Querystring: { locale?: string } }>("/projects/:projectId/plugin-browser-shortcuts", async (request, reply) => {
    const project = projects.get(request.params.projectId);
    if (!project) return reply.code(404).send({ error: "Project not found" });
    return pluginServices.browserShortcuts(project.workspacePath, request.query.locale === "zh-CN" ? "zh-CN" : "en");
  });
  // 一个安装的插件打开一个面板的页面算着和它本地代码的相同限度。
  app.post<{ Params: { projectId: string }; Body: { plugin: string; panel: string } }>("/projects/:projectId/plugin-panel-open", {
    schema: { body: { type: "object", additionalProperties: false, required: ["plugin", "panel"], properties: { plugin: { type: "string", maxLength: 200 }, panel: { type: "string", maxLength: 64 } } } },
  }, async (request, reply) => {
    const project = projects.get(request.params.projectId);
    if (!project) return reply.code(404).send({ error: "Project not found" });
    if (!isPluginId(request.body.plugin)) return reply.code(400).send({ error: "Plugin id is required" });
    try {
      await pluginServices.native.authorizePanelOpen(await projectFolderKey(project.workspacePath), request.body.plugin, request.body.panel);
      return reply.code(204).send();
    } catch (cause) {
      return reply.code(409).send({ error: cause instanceof Error ? cause.message : String(cause) });
    }
  });
  app.post<{ Params: { projectId: string }; Body: { plugin?: unknown } }>("/projects/:projectId/plugin-browser-open", async (request, reply) => {
    const project = projects.get(request.params.projectId);
    if (!project) return reply.code(404).send({ error: "Project not found" });
    if (!options.browserDriver?.available) return reply.code(409).send({ error: "The browser is only in the desktop app" });
    const plugin = request.body?.plugin;
    if (typeof plugin !== "string" || !isPluginId(plugin)) return reply.code(400).send({ error: "Plugin id is required" });
    try {
      const folder = await projectFolderKey(project.workspacePath);
      await pluginServices.native.authorizeBrowserOpen(folder, plugin);
      return reply.code(204).send();
    } catch (cause) {
      return reply.code(409).send({ error: cause instanceof Error ? cause.message : String(cause) });
    }
  });
  app.get<{ Params: { projectId: string }; Querystring: { locale?: string } }>("/projects/:projectId/plugin-canvas", async (request, reply) => {
    const project = projects.get(request.params.projectId);
    if (!project) return reply.code(404).send({ error: "Project not found" });
    return pluginServices.canvas(project.workspacePath, request.query.locale === "zh-CN" ? "zh-CN" : "en");
  });
  // 插件的设置：其页面的值，仅按设置或非设置的密件。
  app.get<{ Params: { publisher: string; name: string }; Querystring: { locale?: string } }>("/plugin-store/:publisher/:name/settings-status", async (request, reply) => {
    try {
      return await pluginServices.native.runSettingsCommand(`${request.params.publisher}/${request.params.name}`, "settings-status", request.query.locale ?? "en");
    } catch (cause) {
      return reply.code(409).send({ error: cause instanceof Error ? cause.message : String(cause) });
    }
  });
  app.post<{ Params: { publisher: string; name: string; command: string }; Querystring: { locale?: string } }>("/plugin-store/:publisher/:name/settings-actions/:command", async (request, reply) => {
    try {
      return await pluginServices.native.runSettingsCommand(`${request.params.publisher}/${request.params.name}`, request.params.command, request.query.locale ?? "en");
    } catch (cause) {
      return reply.code(409).send({ error: cause instanceof Error ? cause.message : String(cause) });
    }
  });
  // 尝试一个插件的 MCP 服务器之一，并保存其设置标签。
  app.post<{ Params: { publisher: string; name: string; server: string }; Querystring: { locale?: string } }>("/plugin-store/:publisher/:name/mcp-servers/:server/test", async (request, reply): Promise<PluginMcpResult | undefined> => {
    try {
      return await pluginServices.testMcpServer(`${request.params.publisher}/${request.params.name}`, request.params.server, request.query.locale === "zh-CN" ? "zh-CN" : "en",
        (name, definition) => pluginMcpHost.probe(`plugin-test:${name}`, name, definition, piAgentDirectory, "test"));
    } catch (cause) {
      return reply.code(409).send({ error: cause instanceof Error ? cause.message : String(cause) });
    }
  });
  app.get<{ Params: { publisher: string; name: string } }>("/plugin-store/:publisher/:name/tool-access", async (request, reply) => {
    try { return await pluginToolApprovals.list(`${request.params.publisher}/${request.params.name}`); }
    catch (cause) { return reply.code(409).send({ error: cause instanceof Error ? cause.message : String(cause) }); }
  });
  app.delete<{ Params: { publisher: string; name: string }; Body: { key: string } }>("/plugin-store/:publisher/:name/tool-access", {
    schema: { body: { type: "object", required: ["key"], additionalProperties: false, properties: { key: { type: "string", minLength: 1, maxLength: 200 } } } },
  }, async (request, reply) => {
    const id = `${request.params.publisher}/${request.params.name}`;
    try {
      await pluginToolApprovals.revoke(id, request.body.key);
      return await pluginToolApprovals.list(id);
    } catch (cause) { return reply.code(409).send({ error: cause instanceof Error ? cause.message : String(cause) }); }
  });
  app.get<{ Params: { publisher: string; name: string } }>("/plugin-store/:publisher/:name/configuration", async (request, reply) => {
    await pluginServices.ready();
    const entry = pluginServices.index.get(`${request.params.publisher}/${request.params.name}`);
    if (!entry) return reply.code(404).send({ error: "Plugin not installed" });
    return pluginServices.values.view(entry);
  });
  app.put<{ Params: { publisher: string; name: string }; Body: Record<string, string | boolean | null> }>("/plugin-store/:publisher/:name/configuration", {
    schema: { body: { type: "object", maxProperties: 100, additionalProperties: { anyOf: [{ type: "string", maxLength: 4096 }, { type: "boolean" }, { type: "null" }] } } },
  }, async (request, reply) => {
    try {
      await pluginServices.configure(`${request.params.publisher}/${request.params.name}`, request.body);
      return pluginServices.values.view(pluginServices.index.get(`${request.params.publisher}/${request.params.name}`)!);
    } catch (cause) {
      return reply.code(cause instanceof PluginConfigurationError ? 400 : 404).send({ error: cause instanceof Error ? cause.message : String(cause) });
    }
  });
  app.get<{ Params: { projectId: string } }>("/projects/:projectId/plugin-changes", async (request, reply) => {
    const project = projects.get(request.params.projectId);
    if (!project) return reply.code(404).send({ error: "Project not found" });
    return pluginWrites.history(project);
  });
  app.post<{ Params: { projectId: string; changeId: string } }>("/projects/:projectId/plugin-changes/:changeId/undo", async (request, reply) => {
    const project = projects.get(request.params.projectId);
    if (!project) return reply.code(404).send({ error: "Project not found" });
    try {
      return await pluginWrites.undo(project, request.params.changeId);
    } catch (cause) {
      if (cause instanceof CheckpointConflictError) return reply.code(409).send({ error: "Files this change wrote were changed again", conflicts: cause.conflicts });
      return pluginChangeReply(reply, cause);
    }
  });
}
