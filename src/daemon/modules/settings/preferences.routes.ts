import { FILE_HISTORY_AUTO_CLEAR_DAYS } from "@/daemon/modules/history/file-history-settings.js";
import type { UpdateOnboardingRequest } from "@/shared/types/onboarding.js";
import { ProjectWorkspaceError } from "@/daemon/modules/project/project.service.js";
import type { NetworkSettings } from "@/shared/types/network-settings.js";
import { type UpdateExternalAgentSettings } from "@/shared/contracts/external-mcp.js";
import type { UpdateWebSearchSettings } from "@/shared/types/web-search.js";
import { externalAgentSettingsSchema, webSearchSettingsSchema } from "./settings.schema.js";
import type { AppServices } from "@/daemon/app-services.js";
import type { FastifyInstance } from "fastify";

type Dependencies = Pick<AppServices,
  "projects" | "networkSettings" | "webSearchSettings" | "fileHistorySettings" | "pruneAllCheckpoints" | "questionnaireSettings" | "agents" | "externalAgentSettings" | "externalMcp" | "invalidatePluginSessions" | "onboarding" | "providerSummaries" | "getModelRuntime" | "resolveModels" | "providerEnabled" | "providerModelSettings" | "agentRuntimes"
>;

export function registerSettingsPreferencesRoutes(app: FastifyInstance, services: Dependencies) {
  const { projects, networkSettings, webSearchSettings, fileHistorySettings, pruneAllCheckpoints, questionnaireSettings, agents, externalAgentSettings, externalMcp, invalidatePluginSessions, onboarding, providerSummaries, getModelRuntime, resolveModels, providerEnabled, providerModelSettings, agentRuntimes } = services;

  const networkSettingsSchema = {
    body: {
      type: "object", additionalProperties: false, required: ["mode", "proxyUrl", "noProxy"],
      properties: {
        mode: { type: "string", enum: ["auto", "manual", "direct"] },
        proxyUrl: { type: "string", maxLength: 2_000 },
        noProxy: { type: "string", maxLength: 4_000 },
      },
    },
  };
  app.get("/settings/project-location", async () => ({ ...(projects.location ? { location: projects.location } : {}), storage: projects.storage }));
  app.put<{ Body: { location: string | null } }>("/settings/project-location", {
    schema: { body: { type: "object", required: ["location"], additionalProperties: false, properties: { location: { anyOf: [{ type: "string", minLength: 1, maxLength: 4096 }, { type: "null" }] } } } },
  }, async (request, reply) => {
    try {
      await projects.setLocation(request.body.location ?? undefined);
      return { ...(projects.location ? { location: projects.location } : {}), storage: projects.storage };
    } catch (cause) {
      if (cause instanceof ProjectWorkspaceError) return reply.code(400).send({ error: cause.message });
      throw cause;
    }
  });
  app.get("/settings/network", async () => networkSettings.get());
  app.put<{ Body: NetworkSettings }>("/settings/network", { schema: networkSettingsSchema }, async (request, reply) => {
    try { return await networkSettings.update(request.body); }
    catch (cause) { return reply.code(400).send({ error: cause instanceof Error ? cause.message : String(cause) }); }
  });
  app.post("/settings/network/detect", async (_request, reply) => {
    try { return await networkSettings.detect(); }
    catch { return reply.code(502).send({ error: "Could not detect the system proxy. Check your system network settings." }); }
  });
  app.post<{ Body: NetworkSettings }>("/settings/network/test", { schema: networkSettingsSchema }, async (request, reply) => {
    try { return await networkSettings.test(request.body); }
    catch (cause) { return reply.code(400).send({ error: cause instanceof Error ? cause.message : String(cause) }); }
  });
  app.get("/settings/web-search", async () => webSearchSettings.get());
  app.get("/settings/file-history", () => fileHistorySettings.get());
  app.put<{ Body: { autoClearDays: number } }>("/settings/file-history", {
    schema: { body: { type: "object", additionalProperties: false, required: ["autoClearDays"], properties: { autoClearDays: { type: "integer", enum: [...FILE_HISTORY_AUTO_CLEAR_DAYS] } } } },
  }, async (request, reply) => {
    try {
      const result = await fileHistorySettings.set(request.body.autoClearDays);
      // 现在每个项目的选择都生效，不仅仅是在跑完后的下一个小溪。
      if (result.autoClearDays) void pruneAllCheckpoints(0);
      return result;
    } catch (cause) {
      return reply.code(409).send({ error: cause instanceof Error ? cause.message : String(cause) });
    }
  });
  app.get("/settings/questions", () => questionnaireSettings.get());
  app.put<{ Body: { delaySeconds: number } }>("/settings/questions", {
    schema: { body: { type: "object", additionalProperties: false, required: ["delaySeconds"], properties: { delaySeconds: { type: "integer", enum: [0, 60, 180, 300] } } } },
  }, async (request, reply) => {
    try {
      const result = await questionnaireSettings.set(request.body.delaySeconds);
      if (!result.delaySeconds) agents.holdQuestionnaires();
      return result;
    } catch (cause) {
      return reply.code(409).send({ error: cause instanceof Error ? cause.message : String(cause) });
    }
  });
  app.get("/settings/external-agents", externalAgentSettings);
  app.put<{ Body: UpdateExternalAgentSettings }>("/settings/external-agents", { schema: externalAgentSettingsSchema }, async (request) => {
    await externalMcp.setEnabled(request.body.enabled);
    return externalAgentSettings();
  });
  app.put<{ Body: UpdateWebSearchSettings }>("/settings/web-search", { schema: webSearchSettingsSchema }, async (request, reply) => {
    try {
      const settings = await webSearchSettings.update(request.body);
      invalidatePluginSessions();
      return settings;
    } catch (cause) {
      return reply.code(400).send({ error: cause instanceof Error ? cause.message : String(cause) });
    }
  });
  app.get("/settings/onboarding", async () => {
    if (!onboarding.initialized) {
      const existingSetup = projects.list().length > 0 || (await providerSummaries())
        .some((provider) => ("languageConfigured" in provider ? provider.languageConfigured ?? provider.configured : provider.configured) && provider.capabilities.some((capability) => capability === "language"));
      // 上船前的安装没有旗号，保留正常启动。
      await onboarding.initialize(existingSetup
        ? { status: "completed", step: "connect" }
        : { status: "pending", step: "welcome" });
    }
    return onboarding.get();
  });
  app.put<{ Body: UpdateOnboardingRequest }>("/settings/onboarding", {
    schema: { body: {
      type: "object", additionalProperties: false, required: ["status", "step"],
      properties: { status: { enum: ["pending", "completed", "skipped"] }, step: { enum: ["welcome", "connect"] } },
    } },
  }, async (request, reply) => {
    if (request.body.status === "completed") {
      const runtime = await getModelRuntime();
      const available = resolveModels(runtime, (await runtime.getAvailable()).filter((model) => providerEnabled(model.provider)))
        .filter((model) => providerModelSettings.isVisible(model));
      if (!available.length && !(await agentRuntimes.models()).models.length)
        return reply.code(409).send({ error: "Connect a language model before completing setup." });
    }
    return onboarding.update(request.body);
  });
}
