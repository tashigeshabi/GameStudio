import { ProjectWriteError } from "@/daemon/modules/project/project-writes.js";
import { localizePluginString, pluginAppOnly, type PluginIndexEntry } from "./plugin-index.js";
import { pluginApiIssue } from "@/shared/plugins/plugin-manifest.js";
import { PluginChangeError } from "./plugin-writes.js";
import { downloadRelease, installRelease } from "./plugin-releases.js";
import { PluginMarketSettingsError } from "./plugin-market-settings.js";
import { exportPlugin, PluginExportError } from "./plugin-export.js";
import { GitHubError } from "./plugin-github.js";
import { DeclinedUnreadableError } from "./plugin-sources.js";
import { capabilityGrants, missingGrants, projectPluginSuits } from "@/daemon/modules/project/project-plugins.js";
import { draftSetupId } from "@/shared/plugins/plugin-setup.js";
import { PLUGIN_ARCHIVE_MAX_BYTES, PLUGIN_DOWNLOAD_SOURCES, type PluginAddSource, type PluginDownloadSource, type PluginLogView, type PluginUninstallPreview, type ProjectPluginItem, type ProjectPluginsView } from "@/shared/plugins/plugins.js";
import { CORE_PROJECT_TYPES, projectTypePlugin } from "@/shared/project/project-file.js";
import type { AppServices } from "@/daemon/app-services.js";
import type { FastifyInstance } from "fastify";

type Dependencies = Pick<AppServices,
  "pluginLocaleQuery" | "pluginMarket" | "pluginMarketSettings" | "pluginSourceBody" | "pluginSources" | "sourceReply" | "pluginDigest" | "pluginUpdates" | "pluginServices" | "storeReply" | "github" | "projects" | "pluginSetup" | "bundledPluginEntry" | "preinstalledPlugins" | "pluginToolApprovals" | "projectKindOf" | "agents" | "syncPluginType" | "pluginWrites" | "pluginChangeReply" | "options"
>;

export function registerPluginStoreRoutes(app: FastifyInstance, services: Dependencies) {
  const { pluginLocaleQuery, pluginMarket, pluginMarketSettings, pluginSourceBody, pluginSources, sourceReply, pluginDigest, pluginUpdates, pluginServices, storeReply, github, projects, pluginSetup, bundledPluginEntry, preinstalledPlugins, pluginToolApprovals, projectKindOf, agents, syncPluginType, pluginWrites, pluginChangeReply, options } = services;

  app.get<{ Querystring: { locale?: string } }>("/plugin-market", { schema: { querystring: pluginLocaleQuery } }, (request) => pluginMarket.listing(request.query.locale));
  app.get("/settings/plugin-market", () => pluginMarketSettings.settings());
  app.put<{ Body: { index: string; extra: string[]; download: PluginDownloadSource; proxy: string } }>("/settings/plugin-market", {
    schema: { body: { type: "object", required: ["index", "extra", "download", "proxy"], additionalProperties: false, properties: {
      index: { type: "string", maxLength: 500 },
      extra: { type: "array", maxItems: 20, items: { type: "string", maxLength: 500 } },
      download: { enum: [...PLUGIN_DOWNLOAD_SOURCES] },
      proxy: { type: "string", maxLength: 500 },
    } } },
  }, async (request, reply) => {
    try {
      const saved = await pluginMarketSettings.set(request.body);
      pluginMarket.setSources(pluginMarketSettings.sources());
      pluginMarket.setDownload(pluginMarketSettings.downloads());
      return saved;
    } catch (cause) {
      if (cause instanceof PluginMarketSettingsError) return reply.code(cause.statusCode).send({ error: cause.message });
      throw cause;
    }
  });
  app.get<{ Querystring: { path: string; role: "icon" | "screenshot"; source?: string } }>("/plugin-market/images", {
    schema: { querystring: { type: "object", required: ["path", "role"], additionalProperties: false, properties: {
      path: { type: "string", maxLength: 500 }, role: { enum: ["icon", "screenshot"] }, source: { type: "string", maxLength: 500 },
    } } },
  }, async (request, reply) => {
    const image = await pluginMarket.image(request.query.path, request.query.role, request.query.source).catch(() => undefined);
    if (!image) return reply.code(404).send({ error: "Image not found" });
    return reply
      .header("Cache-Control", "private, max-age=86400, immutable")
      .header("X-Content-Type-Options", "nosniff")
      .header("Content-Security-Policy", "default-src 'none'; sandbox")
      .type(image.mediaType)
      .send(image.bytes);
  });
  app.get<{ Params: { id: string } }>("/plugin-market/avatars/:id", {
    schema: { params: { type: "object", required: ["id"], properties: { id: { type: "string", pattern: "^[0-9]{1,12}$" } } } },
  }, async (request, reply) => {
    const image = await pluginMarket.avatar(request.params.id).catch(() => undefined);
    if (!image) return reply.code(404).send({ error: "Avatar not found" });
    return reply
      .header("Cache-Control", "private, max-age=86400")
      .header("X-Content-Type-Options", "nosniff")
      .header("Content-Security-Policy", "default-src 'none'; sandbox")
      .type(image.mediaType)
      .send(image.bytes);
  });
  app.post<{ Body: { source: PluginAddSource }; Querystring: { locale?: string } }>("/plugin-sources/inspect", {
    schema: { querystring: pluginLocaleQuery, body: { type: "object", required: ["source"], additionalProperties: false, properties: { source: pluginSourceBody } } },
  }, async (request, reply) => {
    try {
      return await pluginSources.inspect(request.body.source, request.query.locale);
    } catch (cause) {
      return sourceReply(reply, cause);
    }
  });
  app.post<{ Body: { source: PluginAddSource; digest: string }; Querystring: { locale?: string } }>("/plugin-sources/install", {
    schema: { querystring: pluginLocaleQuery, body: { type: "object", required: ["source", "digest"], additionalProperties: false, properties: { source: pluginSourceBody, digest: pluginDigest } } },
  }, async (request, reply) => {
    try {
      const { id, version } = await pluginSources.install(request.body.source, request.body.digest, request.query.locale);
      // 这份最新消息已经过时了。
      pluginUpdates.last = undefined;
      return await reply.code(201).send({ id, version });
    } catch (cause) {
      return sourceReply(reply, cause);
    }
  });
  app.post<{ Body: Buffer; Querystring: { locale?: string } }>("/plugin-sources/file/inspect", {
    bodyLimit: PLUGIN_ARCHIVE_MAX_BYTES,
    schema: { querystring: pluginLocaleQuery },
  }, async (request, reply) => {
    try {
      return await pluginSources.inspectFile(request.body, request.query.locale);
    } catch (cause) {
      return sourceReply(reply, cause);
    }
  });
  app.post<{ Body: Buffer; Querystring: { digest: string } }>("/plugin-sources/file/install", {
    bodyLimit: PLUGIN_ARCHIVE_MAX_BYTES,
    schema: { querystring: { type: "object", required: ["digest"], additionalProperties: false, properties: { digest: pluginDigest } } },
  }, async (request, reply) => {
    try {
      const { id, version } = await pluginSources.installFile(request.body, request.query.digest);
      return await reply.code(201).send({ id, version });
    } catch (cause) {
      return sourceReply(reply, cause);
    }
  });
  app.post<{ Body: { release: unknown } }>("/plugin-store/releases", {
    schema: { body: { type: "object", required: ["release"], additionalProperties: false, properties: { release: { type: "object" } } } },
  }, async (request, reply) => {
    try {
      const entry = await installRelease({
        release: request.body.release,
        keys: options.pluginReleaseKeys ?? {},
        services: pluginServices,
        directory: pluginServices.packagesDirectory,
        download: downloadRelease,
      });
      return { id: entry.id, version: entry.version, capabilities: capabilityGrants(entry.manifest) };
    } catch (cause) {
      return storeReply(reply, cause);
    }
  });
  app.put<{ Params: { publisher: string; name: string }; Body: { on: boolean } }>("/plugin-store/:publisher/:name/every-project", {
    schema: { body: { type: "object", required: ["on"], additionalProperties: false, properties: { on: { type: "boolean" } } } },
  }, async (request, reply) => {
    try {
      await pluginServices.setEveryProject(`${request.params.publisher}/${request.params.name}`, request.body.on);
      return reply.code(204).send();
    } catch (cause) {
      return storeReply(reply, cause);
    }
  });
  // 停止崩溃后再次启动插件。
  app.post<{ Params: { publisher: string; name: string } }>("/plugin-store/:publisher/:name/restart", async (request, reply) => {
    try {
      await pluginServices.restart(`${request.params.publisher}/${request.params.name}`);
      return reply.code(204).send();
    } catch (cause) {
      return storeReply(reply, cause);
    }
  });
  // 在插件构建器中制作的插件，作为包复制出来，在个人自己的出版商下发布。
  app.post<{ Params: { publisher: string; name: string }; Body: { publisher: string; folder: string } }>("/plugin-store/:publisher/:name/export", {
    schema: { body: { type: "object", required: ["publisher", "folder"], additionalProperties: false, properties: { publisher: { type: "string", minLength: 1, maxLength: 100 }, folder: { type: "string", minLength: 1, maxLength: 4096 } } } },
  }, async (request, reply) => {
    await pluginServices.ready();
    const entry = pluginServices.index.get(`${request.params.publisher}/${request.params.name}`);
    if (!entry) return reply.code(404).send({ error: "Plugin not found" });
    try {
      return { folder: await exportPlugin(entry, request.body.publisher.trim(), request.body.folder) };
    } catch (cause) {
      if (cause instanceof PluginExportError) return reply.code(cause.statusCode).send({ error: cause.message });
      throw cause;
    }
  });
  // 插件构建器所出版的 GitHub 账户，并用 GitHub 的设备流签名。
  app.get("/github/account", () => github.view());
  app.post("/github/account/sign-in", async (_request, reply) => {
    try {
      return await github.signIn();
    } catch (cause) {
      if (cause instanceof GitHubError) return reply.code(cause.statusCode).send({ error: cause.message });
      throw cause;
    }
  });
  app.delete("/github/account", async (_request, reply) => {
    await github.signOut();
    return reply.code(204).send();
  });
  // 在插件构建器中制作的插件，作为签名账户在 GitHub 上发布，市场找到它。
  app.post<{ Params: { publisher: string; name: string } }>("/plugin-store/:publisher/:name/publish-github", async (request, reply) => {
    await pluginServices.ready();
    const entry = pluginServices.index.get(`${request.params.publisher}/${request.params.name}`);
    if (!entry) return reply.code(404).send({ error: "Plugin not found" });
    try {
      return await github.publish(entry);
    } catch (cause) {
      if (cause instanceof GitHubError || cause instanceof PluginExportError) return reply.code(cause.statusCode).send({ error: cause.message });
      throw cause;
    }
  });
  /** 使用每个版本的插件的项目名称。 */
  const projectsUsingPlugin = async (id: string): Promise<Record<string, string[]>> => {
    const using: Record<string, string[]> = {};
    for (const project of projects.list()) {
      const resolved = await pluginServices.resolve(project.workspacePath).catch(() => undefined);
      const state = resolved?.ok ? resolved.plugins.find((item) => item.id === id) : undefined;
      const version = state?.entry?.source === "project" ? undefined : state?.version;
      if (version) (using[version] ??= []).push(project.name);
    }
    for (const names of Object.values(using)) names.sort((a, b) => a.localeCompare(b));
    return using;
  };
  // 将一个版本的解码器和它使用的项目删除，让个人先看到。
  app.get<{ Params: { publisher: string; name: string; version: string } }>("/plugin-store/:publisher/:name/:version/uninstall", async (request, reply): Promise<PluginUninstallPreview | undefined> => {
    await pluginServices.ready();
    const id = `${request.params.publisher}/${request.params.name}`;
    if (!pluginServices.index.get(id, request.params.version)) return reply.code(404).send({ error: `${id} ${request.params.version} is not installed` });
    const preview = await pluginServices.uninstallPreview(id, request.params.version);
    return { ...preview, projects: (await projectsUsingPlugin(id))[request.params.version] ?? [] };
  });
  // 一个插件的日志，经过编辑，是否被隔离；一个面板未发现的错误从应用中添加。
  app.get<{ Params: { publisher: string; name: string } }>("/plugin-store/:publisher/:name/log", async (request): Promise<PluginLogView> => {
    await pluginServices.ready();
    return pluginServices.log(`${request.params.publisher}/${request.params.name}`);
  });
  app.post<{ Params: { publisher: string; name: string }; Body: { text: string } }>("/plugin-store/:publisher/:name/log", {
    schema: { body: { type: "object", required: ["text"], additionalProperties: false, properties: { text: { type: "string", minLength: 1, maxLength: 4000 } } } },
  }, async (request, reply) => {
    await pluginServices.ready();
    const id = `${request.params.publisher}/${request.params.name}`;
    // 一份草稿的页码，以它的身份代号，供它的工作区的智能体阅读。
    const setupId = draftSetupId(id);
    // 一份草稿自上载后就被打破了，但报告仍属报告，而这正是其智能体最需要知道的时候。
    const known = setupId ? await pluginSetup.hasWorkspace(setupId) : pluginServices.index.get(id);
    if (!known) return reply.code(404).send({ error: `${id} is not installed` });
    pluginServices.logs.add(id, { level: "error", source: "panel", text: request.body.text });
    return reply.code(204).send();
  });
  app.delete<{ Params: { publisher: string; name: string; version: string }; Querystring: { keepData?: string } }>("/plugin-store/:publisher/:name/:version", {
    schema: { querystring: { type: "object", additionalProperties: false, properties: { keepData: { type: "string", enum: ["true"] } } } },
  }, async (request, reply) => {
    await pluginServices.ready();
    const entry = pluginServices.index.get(`${request.params.publisher}/${request.params.name}`, request.params.version);
    if (entry && bundledPluginEntry(entry.root)) return reply.code(409).send({ error: "A plugin that ships with OhMyGame can only be turned off" });
    const id = `${request.params.publisher}/${request.params.name}`;
    // 被删除的版本本身不会回来，甚至不会返回最后一个版本，他们可能会再添加一个更老的版本。无法读取的文件已经自己停止更新，所以删除就继续。
    if (entry) await pluginSources.decline(id, request.params.version).catch((err: unknown) => {
      if (!(err instanceof DeclinedUnreadableError)) throw err;
      app.log.warn({ err, plugin: id }, "Could not record a removed plugin version");
    });
    await pluginServices.uninstall(id, request.params.version, {
      keepData: request.query.keepData === "true",
      beforeLast: async () => {
        // 删除文件前的记录删除，以包变换锁为主。接收失败后，已安装的插件完好可重新试。
        await preinstalledPlugins.markRemoved(id);
        if (request.query.keepData !== "true") await pluginToolApprovals.forget(id);
      },
    });
    return reply.code(204).send();
  });
  // 项目的插件工作表：适合项目的每个插件，以及它的任何文件要求的，每个在此打开或关闭。
  app.get<{ Params: { projectId: string }; Querystring: { locale?: string } }>("/projects/:projectId/plugins", async (request, reply): Promise<ProjectPluginsView | undefined> => {
    const project = projects.get(request.params.projectId);
    if (!project) return reply.code(404).send({ error: "Project not found" });
    await pluginServices.ready();
    const locale = request.query.locale === "zh-CN" ? "zh-CN" : "en";
    const resolved = await pluginServices.resolve(project.workspacePath).catch(() => undefined);
    const states = resolved?.ok ? resolved.plugins : [];
    const kind = projectKindOf(project);
    const owner = resolved?.ok && resolved.file ? projectTypePlugin(resolved.file.type) : undefined;
    const type = resolved?.ok ? resolved.file?.type : undefined;
    // 只有在项目中工作时，才会提供已安装的插件。
    const offered = new Map<string, PluginIndexEntry>();
    for (const id of new Set(pluginServices.index.entries().map((entry) => entry.id))) {
      const entry = pluginServices.index.get(id)!;
      if (pluginServices.grants.plugin(id)?.enabled !== false && !pluginApiIssue(entry.manifest)
        && projectPluginSuits(entry, kind, type))
        offered.set(id, entry);
    }
    const ids = [...new Set([...states.map((state) => state.id), ...offered.keys()])]
      .sort((a, b) => a === owner ? -1 : b === owner ? 1 : a.localeCompare(b));
    // 唯一加入应用的不是项目。
    const copyable = (id: string) => { const installed = pluginServices.index.get(id); return Boolean(installed && !pluginAppOnly(installed.manifest)); };
    const plugins = ids.map((id): ProjectPluginItem => {
      const state = states.find((item) => item.id === id);
      const skills = state?.status === "active" && state.entry?.skills.length ? { skills: state.entry.skills.map(({ name }) => name) } : {};
      // 项目本身的副本为已安装的插件，为一个版本，没有允许的。
      if (state?.status === "off" || state?.status === "invalid" || state?.entry?.source === "project") {
        const entry = state.entry;
        return {
          id,
          displayName: entry ? localizePluginString(entry, entry.manifest.displayName, locale) : id,
          description: entry ? localizePluginString(entry, entry.manifest.description, locale) : "",
          version: state.version,
          copy: true,
          ...(state.status === "off" ? {} : { status: state.status }),
          ...(state.status === "off" || state.status === "invalid" ? {} : { used: state.version }),
          ...(state.issues ? { issues: state.issues } : {}),
          ...(entry?.manifest.contributes?.commands?.some((command) => command.slots?.some((slot) => slot.slot === "game.start")) ? { startsGame: true as const } : {}),
          providesType: state.providesType,
          everyProject: false,
          capabilities: entry ? capabilityGrants(entry.manifest) : [],
          consented: true,
          ...(copyable(id) ? { canCopy: true as const } : {}),
          ...skills,
        };
      }
      const entry = state?.entry ?? offered.get(id) ?? pluginServices.index.get(id);
      const requested = entry ? capabilityGrants(entry.manifest) : [];
      const grant = pluginServices.grants.plugin(id);
      return {
        id,
        displayName: entry ? localizePluginString(entry, entry.manifest.displayName, locale) : id,
        description: entry ? localizePluginString(entry, entry.manifest.description, locale) : "",
        version: entry?.version ?? state?.version ?? "",
        ...(state ? { used: state.version, status: state.status } : {}),
        ...(state?.detected ? { detected: true as const } : {}),
        ...(entry?.manifest.contributes?.commands?.some((command) => command.slots?.some((slot) => slot.slot === "game.start")) ? { startsGame: true as const } : {}),
        providesType: state?.providesType ?? false,
        everyProject: pluginServices.onInEveryProject(id),
        ...(copyable(id) ? { canCopy: true as const } : {}),
        capabilities: requested,
        consented: missingGrants(requested, grant?.allowed ?? []).length === 0,
        ...(entry?.manifest.icon ? { icon: { type: "asset" as const, path: entry.manifest.icon }, iconRevision: entry.digest } : {}),
        ...skills,
      };
    });
    return { plugins };
  });
  // 在项目中打开或关闭插件。
  app.put<{ Params: { projectId: string; publisher: string; name: string }; Body: { on: boolean } }>("/projects/:projectId/plugins/:publisher/:name", {
    schema: { body: { type: "object", required: ["on"], additionalProperties: false, properties: { on: { type: "boolean" } } } },
  }, async (request, reply) => {
    const project = projects.get(request.params.projectId);
    if (!project) return reply.code(404).send({ error: "Project not found" });
    if (agents.isProjectBusy(project.id)) return reply.code(409).send({ error: "Wait for the agent to finish first" });
    try {
      await pluginServices.ready();
      // 在插件被安装之前制作的项目，每个项目现在可以得到 `ohmygame.json`。
      const initialType = (CORE_PROJECT_TYPES as readonly string[]).includes(project.type) ? project.type : "general";
      await pluginServices.setProjectPlugin(project.workspacePath, `${request.params.publisher}/${request.params.name}`, request.body.on, {
        initialType,
      });
      // 变化的听众也这样做；在这里等待意味着答复会随之而来。
      await syncPluginType(project);
      return reply.code(204).send();
    } catch (cause) {
      return storeReply(reply, cause);
    }
  });
  // 复制一个已安装的插件到项目中，或者将已安装的插件放回，每个插件都作为一次更改 Undo 返回。
  type ForkParams = { Params: { projectId: string; publisher: string; name: string } };
  const forkChange = async <T>(request: { params: ForkParams["Params"] }, reply: Parameters<typeof storeReply>[0], action: string, title: string,
    run: (folder: string, id: string) => Promise<T>) => {
    const project = projects.get(request.params.projectId);
    if (!project) return reply.code(404).send({ error: "Project not found" });
    const id = `${request.params.publisher}/${request.params.name}`;
    try {
      const { result } = await pluginWrites.run(project, { plugin: id, action, title }, () => run(project.workspacePath, id));
      return result === undefined ? reply.code(204).send(undefined) : result;
    } catch (cause) {
      return cause instanceof PluginChangeError || cause instanceof ProjectWriteError ? pluginChangeReply(reply, cause) : storeReply(reply, cause);
    }
  };
  app.post<ForkParams>("/projects/:projectId/plugins/:publisher/:name/fork", (request, reply) =>
    forkChange(request, reply, "fork", "Copy the plugin into the project", (folder, id) => pluginServices.forkPlugin(folder, id)));
  app.delete<ForkParams>("/projects/:projectId/plugins/:publisher/:name/fork", (request, reply) =>
    forkChange(request, reply, "fork:delete", "Delete the project's copy of the plugin", (folder, id) => pluginServices.deleteCopy(folder, id)));
}
