import { type FastifyReply } from "fastify";
import { PluginSkillContentError, readPluginSkillContent, resolvePluginSkillFile } from "./plugin-runtime.js";
import { localizePluginString, pluginAdds, pluginAppOnly } from "./plugin-index.js";
import { isPluginId, PLUGIN_MEDIA_KINDS, pluginApiIssue, type PluginMediaKind, type PluginSave3DModel } from "../../../shared/plugins/plugin-manifest.js";
import { PluginMediaModelChoiceError } from "./plugin-media-models.js";
import { capabilityGrants } from "../project/project-plugins.js";
import { type PluginSourceUpdate, type PluginTheme, type StorePlugin } from "../../../shared/plugins/plugins.js";
import { pluginSettingsView } from "../../../shared/plugins/plugin-settings.js";
import type { AppServices } from "../../app-services.js";
import type { FastifyInstance } from "fastify";

type Dependencies = Pick<AppServices,
  "pluginServices" | "pluginSources" | "bundledPluginEntry" | "preinstalledFields" | "pluginDevelopment" | "storeSkills" | "pluginUpdates" | "pluginMediaProviders" | "storeSkillOwner"
>;

export function registerPluginCatalogRoutes(app: FastifyInstance, services: Dependencies) {
  const { pluginServices, pluginSources, bundledPluginEntry, preinstalledFields, pluginDevelopment, storeSkills, pluginUpdates, pluginMediaProviders, storeSkillOwner } = services;

  // 人物所戴插件的主题，每一个都来自其最新版本；设置 QQ外观提供它们。
  app.get<{ Querystring: { locale?: string } }>("/plugin-themes", async (request): Promise<PluginTheme[]> => {
    await pluginServices.ready();
    const locale = request.query.locale === "zh-CN" ? "zh-CN" : "en";
    return [...new Set(pluginServices.index.entries().map((entry) => entry.id))].sort().flatMap((id) => {
      const entry = pluginServices.index.get(id);
      // 主题是应用的，所以它们跟随插件的切换器，用于每个项目。
      if (!entry || pluginApiIssue(entry.manifest) || pluginServices.grants.plugin(id)?.enabled === false || !pluginServices.onInEveryProject(id)) return [];
      return (entry.manifest.contributes?.themes ?? []).map((theme) => ({
        id: `${id}:${theme.id}`,
        plugin: id,
        title: localizePluginString(entry, theme.title, locale),
        ...(theme.dark ? { dark: theme.dark } : {}),
        ...(theme.light ? { light: theme.light } : {}),
      }));
    });
  });
  app.get<{ Querystring: { locale?: string } }>("/plugin-store/plugins", async (request): Promise<StorePlugin[]> => {
    await pluginServices.ready();
    const locale = request.query.locale === "zh-CN" ? "zh-CN" : "en";
    const runnable = await pluginServices.settingsPlugins();
    return Promise.all(pluginServices.index.entries().map(async (entry) => {
      const text = (value: string) => localizePluginString(entry, value, locale);
      const added = await pluginSources.origin(entry.id, entry.version);
      const settingsView = pluginSettingsView(entry.manifest, text);
      return {
        id: entry.id,
        version: entry.version,
        displayName: text(entry.manifest.displayName),
        description: text(entry.manifest.description),
        capabilities: capabilityGrants(entry.manifest),
        revision: entry.digest,
        grants: pluginServices.grants.plugin(entry.id) ?? null,
        bundled: bundledPluginEntry(entry.root),
        ...preinstalledFields(entry),
        ...(added ? { origin: added } : {}),
        ...(added?.type === "development" && pluginDevelopment.error(entry.id) ? { developmentError: pluginDevelopment.error(entry.id) } : {}),
        everyProject: pluginServices.onInEveryProject(entry.id),
        ...(pluginServices.native.quarantined(entry.id) ? { quarantined: true } : {}),
        ...(entry.manifest.categories ? { categories: entry.manifest.categories } : {}),
        ...(entry.manifest.keywords ? { keywords: entry.manifest.keywords.map(text) } : {}),
        ...(entry.manifest.beta ? { beta: true } : {}),
        // 文摘随包而变化，包中包含图标。
        ...(entry.manifest.icon ? { icon: { type: "asset" as const, path: entry.manifest.icon }, iconRevision: entry.digest } : {}),
        ...(entry.manifest.longDescription ? { longDescription: text(entry.manifest.longDescription) } : {}),
        examples: (entry.manifest.examples ?? []).map(text),
        ...(entry.manifest.screenshots ? { screenshots: entry.manifest.screenshots.map((shot) => ({ ...(shot.caption ? { caption: text(shot.caption) } : {}) })) } : {}),
        ...(entry.manifest.appliesTo ? { appliesTo: entry.manifest.appliesTo } : {}),
        ...(entry.manifest.links?.homepage ? { homepage: entry.manifest.links.homepage } : {}),
        skills: storeSkills(entry),
        settings: Object.entries(entry.manifest.configuration ?? {}).map(([name, field]) => ({
          name,
          type: field.type,
          title: text(field.title),
          ...(field.description ? { description: text(field.description) } : {}),
          ...(field.required ? { required: true } : {}),
          ...(field.options ? { options: field.options } : {}),
        })),
        ...(settingsView ? { settingsView } : {}),
        ...(runnable.has(entry.id) && pluginServices.index.get(entry.id)?.version === entry.version ? { runnable: true as const } : {}),
        ...(entry.manifest.contributes?.mcpServers?.length ? { mcpServers: pluginServices.mcpServerViews(entry, text) } : {}),
        adds: pluginAdds(entry, text),
        ...(pluginAppOnly(entry.manifest) ? { appOnly: true as const } : {}),
      };
    }));
  });
  app.get("/plugin-store/updates", (): Promise<PluginSourceUpdate[]> => pluginUpdates.check());
  app.get("/plugin-store/status", (): { safeMode: boolean } => ({ safeMode: pluginServices.safeMode }));
  // 插件提供者在设置中的某种媒体模型：列出供应商的，然后打开或关闭。
  const mediaModelsParams = { type: "object", required: ["providerId", "kind"], properties: { providerId: { type: "string", maxLength: 300 }, kind: { type: "string", enum: [...PLUGIN_MEDIA_KINDS] } } } as const;
  const mediaModelsReply = async <T>(reply: FastifyReply, run: () => Promise<T>) => {
    try {
      return await run();
    } catch (cause) {
      if (cause instanceof PluginMediaModelChoiceError) return reply.code(cause.statusCode).send({ error: cause.message });
      throw cause;
    }
  };
  app.get<{ Params: { providerId: string; kind: PluginMediaKind } }>("/plugin-media-providers/:providerId/models/:kind", { schema: { params: mediaModelsParams } },
    (request, reply) => mediaModelsReply(reply, () => pluginMediaProviders.listModels(request.params.providerId, request.params.kind)));
  app.post<{ Params: { providerId: string; kind: PluginMediaKind } }>("/plugin-media-providers/:providerId/models/:kind/list", { schema: { params: mediaModelsParams } },
    (request, reply) => mediaModelsReply(reply, () => pluginMediaProviders.listModels(request.params.providerId, request.params.kind, true)));
  app.put<{ Params: { providerId: string; kind: PluginMediaKind }; Body: { ids: string[]; shown: boolean } }>("/plugin-media-providers/:providerId/models/:kind", {
    schema: { params: mediaModelsParams, body: { type: "object", required: ["ids", "shown"], additionalProperties: false, properties: {
      ids: { type: "array", minItems: 1, maxItems: 2000, items: { type: "string", minLength: 1, maxLength: 200 } },
      shown: { type: "boolean" },
    } } },
  }, (request, reply) => mediaModelsReply(reply, () => pluginMediaProviders.setModelsShown(request.params.providerId, request.params.kind, request.body.ids, request.body.shown)));
  const modelEditParams = { type: "object", required: ["providerId"], properties: { providerId: mediaModelsParams.properties.providerId } } as const;
  const modelEditRevision = { type: "string", pattern: "^[a-f0-9]{64}$" } as const;
  app.post<{ Params: { providerId: string }; Body: PluginSave3DModel }>("/plugin-media-providers/:providerId/models/3d/definitions", {
    schema: { params: modelEditParams, body: { type: "object", required: ["revision", "model"], additionalProperties: false, properties: {
      revision: modelEditRevision, templateId: { type: "string", minLength: 1, maxLength: 200 },
      model: { type: "object", required: ["id", "operations", "polycount"], maxProperties: 10 },
    } } },
  }, (request, reply) => mediaModelsReply(reply, () => pluginMediaProviders.saveModel3D(request.params.providerId, request.body)));
  app.delete<{ Params: { providerId: string; modelId: string }; Body: { revision: string; reset?: boolean } }>("/plugin-media-providers/:providerId/models/3d/definitions/:modelId", {
    schema: { params: { ...modelEditParams, required: ["providerId", "modelId"], properties: { ...modelEditParams.properties, modelId: { type: "string", minLength: 1, maxLength: 200 } } },
      body: { type: "object", required: ["revision"], additionalProperties: false, properties: { revision: modelEditRevision, reset: { type: "boolean" } } } },
  }, (request, reply) => mediaModelsReply(reply, () => pluginMediaProviders.removeModel3D(request.params.providerId, request.params.modelId, request.body.revision, request.body.reset)));
  app.get<{ Querystring: { locale?: string } }>("/plugin-starters", (request) => pluginServices.starters(request.query.locale === "zh-CN" ? "zh-CN" : "en"));
  const pluginSkillQuerySchema = {
    schema: {
      querystring: {
        type: "object",
        additionalProperties: false,
        required: ["id"],
        properties: { id: { type: "string", minLength: 1, maxLength: 1_000 } },
      },
    },
  } as const;
  app.get<{ Params: { pluginId: string }; Querystring: { id: string } }>("/plugins/:pluginId/skill-content", pluginSkillQuerySchema, async (request, reply) => {
    const owner = await storeSkillOwner(request.params.pluginId);
    if (!owner) return reply.code(404).send({ error: "Plugin not found" });
    try {
      const content = await readPluginSkillContent(owner.plugin, request.query.id, owner.root);
      return content === undefined
        ? reply.code(404).send({ error: "Plugin Skill not found" })
        : { id: request.query.id, content };
    } catch (cause) {
      if (cause instanceof PluginSkillContentError) return reply.code(cause.statusCode).send({ error: cause.message });
      throw cause;
    }
  });
  app.get<{ Params: { pluginId: string }; Querystring: { id: string } }>("/plugins/:pluginId/skill-file", pluginSkillQuerySchema, async (request, reply) => {
    const owner = await storeSkillOwner(request.params.pluginId);
    if (!owner) return reply.code(404).send({ error: "Installed plugin not found" });
    const filePath = await resolvePluginSkillFile(owner.plugin, request.query.id, owner.root);
    return filePath ? { path: filePath } : reply.code(404).send({ error: "Plugin Skill not found" });
  });
  app.get<{ Params: { pluginId: string } }>("/plugins/:pluginId/directory", async (request, reply) => {
    // 捆绑的插件目录是应用的自有；只有安装的人打开的东西。
    if (!isPluginId(request.params.pluginId)) return reply.code(404).send({ error: "Local plugin not found" });
    await pluginServices.ready();
    const entry = pluginServices.index.get(request.params.pluginId);
    return entry && !bundledPluginEntry(entry.root) ? { path: entry.root } : reply.code(404).send({ error: "Local plugin not found" });
  });
}
