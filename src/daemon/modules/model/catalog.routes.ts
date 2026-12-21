import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { type BuiltinProjectType, type AgentModelRef, type UpdateAgentDefaultsRequest } from "../../../shared/contracts/contracts.js";
import { findAgentModel } from "../../../shared/agent/agent-models.js";
import { supportedReasoningLevels } from "../../../shared/agent/reasoning.js";
import { type RuntimeModel } from "../agent/agent.js";
import { ACCOUNT_RUNTIME_IDS, isAccountProfileIds, isAgentRuntimeId } from "../../../shared/agent/agent-runtimes.js";
import { generateGameIdea } from "./text-generation.js";
import { agentDefaultsSchema, gameIdeaSchema } from "./model.schema.js";
import type { AppServices } from "../../app-services.js";
import type { FastifyInstance } from "fastify";

type Dependencies = Pick<AppServices,
  "agentRuntimes" | "getModelRuntime" | "catalogRefresh" | "resolveModels" | "providerEnabled" | "providerModelSettings" | "configuredDefaultModel" | "dataDirectory" | "piAgentDirectory" | "defaultReasoningLevel" | "availableModel" | "textModels" | "providerSummaries" | "codexImages"
>;

export function registerModelCatalogRoutes(app: FastifyInstance, services: Dependencies) {
  const { agentRuntimes, getModelRuntime, catalogRefresh, resolveModels, providerEnabled, providerModelSettings, configuredDefaultModel, dataDirectory, piAgentDirectory, defaultReasoningLevel, availableModel, textModels, providerSummaries, codexImages } = services;

  app.get<{ Querystring: { runtimes?: string; profiles?: string; background?: string } }>("/models", async (request, reply) => {
    let profiles: unknown = {};
    try { profiles = request.query.profiles ? JSON.parse(request.query.profiles) : {}; } catch { return reply.code(400).send({ error: "Invalid account profile selections" }); }
    if (!isAccountProfileIds(profiles)) return reply.code(400).send({ error: "Invalid account profile selections" });
    for (const runtime of ACCOUNT_RUNTIME_IDS) if (profiles[runtime]) profiles[runtime] = agentRuntimes.settings.resolveProfileId(runtime, profiles[runtime]);
    const runtime = await getModelRuntime();
    const loadingProviders = catalogRefresh.schedule(runtime);
    const available = resolveModels(runtime, (await runtime.getAvailable()).filter((model) => providerEnabled(model.provider)));
    const models = available.filter((model) => providerModelSettings.isVisible(model));
    const hidden = available.filter((model) => !providerModelSettings.isVisible(model));
    const defaultModel = findAgentModel(models, configuredDefaultModel(dataDirectory, piAgentDirectory));
    const summary = (model: RuntimeModel) => ({
      provider: model.provider,
      providerName: runtime.getProvider(model.provider)?.name ?? model.provider,
      id: model.id,
      name: model.name,
      reasoningLevels: supportedReasoningLevels(model),
    });
    // 编码智能体标注独立模式的模型也回答外部对话。
    const agents = request.query.runtimes === "1"
      ? await agentRuntimes.models(profiles, { background: request.query.background === "1" })
      : { models: [], loading: [] };
    const nativeDefaults = request.query.runtimes === "1" ? agentRuntimes.settings.defaultModel() : undefined;
    const nativeDefault = nativeDefaults ? findAgentModel(agents.models, nativeDefaults.model) : undefined;
    // 默认情况下，在对话之外应答什么，因为 TextModels 在没有项目的情况下选择它。
    const textDefault = request.query.runtimes === "1"
      ? (nativeDefault?.standalone ? nativeDefault : undefined) ?? defaultModel ?? models[0] ?? agents.models.find((model) => model.standalone)
      : undefined;
    return {
      models: [...models.map(summary), ...agents.models],
      ...(loadingProviders.length ? { loadingProviders } : {}),
      ...(agents.loading.length ? { loadingRuntimes: agents.loading } : {}),
      ...(hidden.length ? { hiddenModels: hidden.map(summary) } : {}),
      ...(nativeDefault ? { defaultModel: { provider: nativeDefault.provider, id: nativeDefault.id }, ...(nativeDefaults?.nativeReasoningLevel ? { defaultNativeReasoningLevel: nativeDefaults.nativeReasoningLevel } : {}) } : defaultModel ? { defaultModel: { provider: defaultModel.provider, id: defaultModel.id } } : {}),
      ...(textDefault ? { textDefaultModel: { provider: textDefault.provider, id: textDefault.id } } : {}),
      defaultReasoningLevel: defaultReasoningLevel(dataDirectory, piAgentDirectory),
    };
  });
  app.put<{ Body: UpdateAgentDefaultsRequest }>("/models/default", { schema: agentDefaultsSchema }, async (request, reply) => {
    if (isAgentRuntimeId(request.body.model.provider)) {
      if (request.body.reasoningLevel !== undefined) return reply.code(400).send({ error: "Use nativeReasoningLevel for a coding agent's model" });
      const native = await agentRuntimes.model(request.body.model.provider, request.body.model.id);
      if (!native) return reply.code(400).send({ error: "Model is not available" });
      const level = request.body.nativeReasoningLevel;
      if (level && !native.nativeReasoningLevels?.includes(level)) return reply.code(400).send({ error: "Reasoning level is not available for this model" });
      await agentRuntimes.settings.setDefaultModel({ model: { provider: request.body.model.provider, id: native.id }, ...(level ? { nativeReasoningLevel: level } : {}) });
      return reply.code(204).send();
    }
    if (request.body.nativeReasoningLevel !== undefined) return reply.code(400).send({ error: "Native reasoning is only available for coding agents" });
    if (request.body.reasoningLevel === undefined) return reply.code(400).send({ error: "Invalid agent defaults" });
    if (!providerEnabled(request.body.model.provider)) return reply.code(400).send({ error: "Provider is disabled" });
    const model = await availableModel(request.body.model.provider, request.body.model.id);
    if (!model) return reply.code(400).send({ error: "Model is not available" });
    if (!supportedReasoningLevels(model).includes(request.body.reasoningLevel)) {
      return reply.code(400).send({ error: "Reasoning level is not available for this model" });
    }
    const settings = SettingsManager.create(dataDirectory, piAgentDirectory);
    settings.setDefaultModelAndProvider(model.provider, model.id);
    settings.setDefaultThinkingLevel(request.body.reasoningLevel);
    await settings.flush();
    const failure = settings.drainErrors()[0];
    if (failure) throw failure.error;
    await agentRuntimes.settings.setDefaultModel(undefined);
    return reply.code(204).send();
  });
  // 新游戏对话框的随机想法：从模型中，当个人可以在对话之外回答时选择，否则默认；没有，对话框使用自己的。
  app.post<{ Body: { type: BuiltinProjectType; locale: string; model?: AgentModelRef; avoid?: string } }>("/ideas/game", { schema: gameIdeaSchema }, async (request, reply) => {
    const model = (request.body.model && await textModels.choose(request.body.model)) || await textModels.choose(undefined);
    if (!model) return reply.code(409).send({ error: "No language model is available" });
    const idea = await generateGameIdea(textModels, model, request.body, AbortSignal.timeout(model.kind === "agent" ? 60_000 : 30_000)).catch(() => undefined);
    if (!idea) return reply.code(502).send({ error: "The language model returned no idea" });
    return { idea };
  });
  app.get<{ Querystring: { locale?: string } }>("/settings/providers", (request) => providerSummaries(request.query.locale === "zh-CN" ? "zh-CN" : "en"));
  app.post("/settings/models/providers/codex-cli/images/recheck", async () => codexImages.recheck(providerEnabled("codex-cli")));
}
