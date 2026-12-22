import path from "node:path";
import { type ConversationCapabilities } from "@/shared/contracts/contracts.js";
import { loadPiSkillCatalog } from "./agent.js";
import { AgentInstructionsError } from "./agent-instructions.js";
import { agentInstructionsSchema } from "@/daemon/modules/settings/settings.schema.js";
import type { AppServices } from "@/daemon/app-services.js";
import type { FastifyInstance } from "fastify";

type Dependencies = Pick<AppServices,
  "agentInstructionsView" | "agentInstructions" | "invalidatePluginSessions" | "mentionablePlugins" | "dataDirectory" | "piAgentDirectory" | "pluginServices" | "skillLibrary"
>;

export function registerAgentInstructionsRoutes(app: FastifyInstance, services: Dependencies) {
  const { agentInstructionsView, agentInstructions, invalidatePluginSessions, mentionablePlugins, dataDirectory, piAgentDirectory, pluginServices, skillLibrary } = services;

  app.get("/settings/agent-instructions/limit", async () => ({ maxCharacters: await agentInstructions.maxCharacters() }));
  app.get("/settings/agent-instructions", agentInstructionsView);
  app.put<{ Body: { custom: string } }>("/settings/agent-instructions", { schema: agentInstructionsSchema }, async (request, reply) => {
    try {
      await agentInstructions.set(request.body.custom);
      // 一个会话保留它开始的指示；闲的会话从新的会话重新开始。
      invalidatePluginSessions();
      return await agentInstructionsView();
    } catch (cause) {
      return reply.code(cause instanceof AgentInstructionsError ? cause.statusCode : 500).send({ error: cause instanceof Error ? cause.message : String(cause) });
    }
  });
  app.get<{ Querystring: { locale?: string } }>("/composer/capabilities", async (request) => {
    const [plugins, skills] = await Promise.all([
      mentionablePlugins(request.query.locale),
      loadPiSkillCatalog(
        path.join(dataDirectory, "home-composer"),
        piAgentDirectory,
        async () => [
          ...await pluginServices.everyProjectSkills().catch(() => []),
          ...await skillLibrary.sessionSkills().catch(() => []),
        ],
      ),
    ]);
    return { plugins, skills } satisfies ConversationCapabilities;
  });
}
