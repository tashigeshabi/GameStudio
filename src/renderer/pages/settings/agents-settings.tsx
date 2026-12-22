import { appName } from "@/shared/config/index.js";
import { useEffect, useState } from "react";
import { ChevronRight, FileText, RefreshCw } from "@/renderer/icons.js";
import { AGENT_INSTRUCTIONS, AgentInstructionsSettings } from "./agent-instructions-settings.js";
import { isAgentRuntimeId, nativeEffort } from "@/shared/agent/agent-runtimes.js";
import type { ModelRef } from "@/shared/contracts/contracts.js";
import { clampReasoningLevel } from "@/shared/agent/reasoning.js";
import { getQuestionSettings, setQuestionSettings, listAgentRuntimes, notifyAgentModelsChanged, updateAgentDefaults } from "@/renderer/api/api.js";
import { CodingAgentDetail, CodingAgentsGroup } from "./coding-agents-settings.js";
import { ProviderMark, useAgentModels } from "@/renderer/features/model/model-selector.js";
import type { SettingsSection } from "@/renderer/app/routes.js";
import { Badge, Button, IconButton, Select } from "@/renderer/ui/index.js";
import { SettingsDetailHead, SettingsGroup, SettingsNote, SettingsRow } from "./settings-parts.js";
import { t } from "@/renderer/i18n.js";
import { BrandLogo } from "@/renderer/components/brand-logo.js";

/** GameStudio 的自有智能体拥有和编码智能体一样的页面。 */
export const OHMYGAME_AGENT = "ohmygame";

/**
 * 由谁在对话中完成此工作： GameStudio 的自家智能体，它使用供应商中设置的模型，而这个计算机上的编码智能体 CLIs 则带来自己的模型和账户。每个智能体都打开自己的页面（`#/settings/agents/<id>`）；一个对话在其模型拾取器中选择一个。
 */
export function AgentsSettings({
  agent,
  onOpen,
  onBack,
  onOpenSection,
}: {
  agent?: string;
  onOpen: (id: string) => void;
  onBack: () => void;
  onOpenSection: (section: SettingsSection) => void;
}) {
  if (agent === AGENT_INSTRUCTIONS)
    return <AgentInstructionsSettings onBack={onBack} />;
  if (agent === OHMYGAME_AGENT)
    return <OhMyGameAgent onBack={onBack} onOpenSection={onOpenSection} />;
  if (agent && isAgentRuntimeId(agent))
    return <CodingAgentDetail key={agent} id={agent} onBack={onBack} />;
  if (agent)
    return (
      <>
        <SettingsDetailHead title={t("settings.agents.notFound")} onBack={onBack} backLabel={t("settings.agents.back")} />
        <div><Button onClick={onBack}>{t("settings.agents.back")}</Button></div>
      </>
    );
  return <AgentList onOpen={onOpen} />;
}

function BrandMark({ size = 20 }: { size?: number }) {
  return (
    <span className="settings-mark is-brand" aria-hidden="true">
      <BrandLogo size={size} />
    </span>
  );
}

function AgentList({ onOpen }: { onOpen: (id: string) => void }) {
  const catalog = useAgentModels({ agentRuntimes: true });
  const [rescanning, setRescanning] = useState(false);
  const [error, setError] = useState<string>();
  async function rescan(): Promise<void> {
    setRescanning(true);
    setError(undefined);
    try {
      await listAgentRuntimes(true);
      notifyAgentModelsChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setRescanning(false);
    }
  }
  const defaultModel = catalog.defaultModel;
  // CLI 仍然列出其模型可能持有默认值；一旦所有模型都答复了，就决定。
  const settled = catalog.status === "ready" && !catalog.loadingRuntimes?.length;
  // 没有默认，一个新的对话开始于第一个模型，即 GameStudio 的自己一个。
  const defaultAgent = defaultModel && isAgentRuntimeId(defaultModel.provider) ? defaultModel.provider : undefined;
  const ownModels = catalog.models.filter((model) => !isAgentRuntimeId(model.provider));
  const noModels = catalog.status === "ready" && !ownModels.length;
  const startsOn = !defaultAgent ? (defaultModel && ownModels.find((model) => model.provider === defaultModel.provider && model.id === defaultModel.id)) ?? ownModels[0] : undefined;
  return (
    <>
      <SettingsGroup title={t("agents.builtIn")}>
        <SettingsRow
          className="settings-agent-row"
          icon={<BrandMark />}
          title={<>{appName}{settled && !defaultAgent ? <Badge tone="outline">{t("agents.default")}</Badge> : null}</>}
          description={noModels ? t("agents.ohmygameNoModels") : startsOn ? t("settings.agents.ohmygameModel", { model: startsOn.name }) : t("settings.agents.ohmygameSummary")}
          onClick={() => onOpen(OHMYGAME_AGENT)}
        >
          <IconButton size="sm" label={t("settings.agents.manage", { name: appName })} onClick={() => onOpen(OHMYGAME_AGENT)}>
            <ChevronRight size="md" />
          </IconButton>
        </SettingsRow>
      </SettingsGroup>
      <CodingAgentsGroup
        models={catalog.models}
        defaultAgent={defaultAgent}
        onOpen={onOpen}
        actions={
          <IconButton size="sm" label={t("agents.rescan")} disabled={rescanning} onClick={() => void rescan()}>
            <RefreshCw size="sm" className={rescanning ? "spin" : undefined} />
          </IconButton>
        }
      />
      <QuestionSettings />
      <SettingsGroup title={t("settings.agents.instructions.group")}>
        <SettingsRow
          icon={<FileText size="md" />}
          title={t("settings.agents.instructions.title")}
          description={t("settings.agents.instructions.rowHint")}
          onClick={() => onOpen(AGENT_INSTRUCTIONS)}
        >
          <IconButton size="sm" label={t("settings.agents.instructions.title")} onClick={() => onOpen(AGENT_INSTRUCTIONS)}>
            <ChevronRight size="md" />
          </IconButton>
        </SettingsRow>
      </SettingsGroup>
      {error ? <SettingsNote tone="danger">{error}</SettingsNote> : null}
    </>
  );
}

/**
 * 内置智能体：模式新对话开始，从供应商中连接的模式开始。对话在模式拾取器中选择自己的模式。
 */
function OhMyGameAgent({ onBack, onOpenSection }: {
  onBack: () => void;
  onOpenSection: (section: SettingsSection) => void;
}) {
  return (
    <>
      <SettingsDetailHead mark={<BrandMark size={28} />} title={appName} description={t("settings.agents.ohmygameDescription")} onBack={onBack} backLabel={t("settings.agents.back")} />
      <SettingsGroup
        title={t("settings.agents.models")}
        description={t("settings.agents.modelsHint")}
        actions={<Button size="sm" variant="ghost" onClick={() => onOpenSection("providers")}>{t("agents.manageModels")}</Button>}
      >
        <ChatModelDefaultRow title={t("settings.agents.chatModel")} />
      </SettingsGroup>
    </>
  );
}

/**
 * 模式新对话开始，从 GameStudio 的模型中选择。一个交换模式的对话框也会移动它；一个选择在其他地方的编码智能体模式会在默认情况下保留在列表中，也可以在可以时回答外部对话（`TextModels`）。
 */
function ChatModelDefaultRow({ title }: { title: string }) {
  const catalog = useAgentModels({ agentRuntimes: true });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const own = catalog.models.filter((model) => !isAgentRuntimeId(model.provider));
  const chosen = catalog.defaultModel;
  const modelKey = (model: ModelRef) => JSON.stringify([model.provider, model.id]);
  const current = chosen && catalog.models.find((model) => modelKey(model) === modelKey(chosen));
  // 没有默认，在 GameStudio 的第一款模型上开始新的对话。
  const first = own[0];
  const options = [
    ...(!current && first ? [{ value: "", label: t("mediaDefaults.automatic", { label: first.name }), icon: <ProviderMark provider={first.provider} name={first.providerName} /> }] : []),
    ...(current && isAgentRuntimeId(current.provider) ? [current] : []).concat(own).map((model) => ({
      value: modelKey(model), label: model.name, description: model.providerName, icon: <ProviderMark provider={model.provider} name={model.providerName} />,
    })),
  ];
  async function choose(value: string) {
    const model = catalog.models.find((item) => modelKey(item) === value);
    if (!model || saving || (current && modelKey(current) === value)) return;
    setSaving(true); setError(undefined);
    try {
      await updateAgentDefaults(isAgentRuntimeId(model.provider)
        ? { model, nativeReasoningLevel: nativeEffort(model, catalog.defaultNativeReasoningLevel) }
        : { model, reasoningLevel: clampReasoningLevel(catalog.defaultReasoningLevel, model.reasoningLevels) });
      notifyAgentModelsChanged();
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setSaving(false); }
  }
  const hint = own.length || current ? t("settings.agents.chatModelHint") : undefined;
  return <SettingsRow className="is-compact" title={title} description={error ?? hint}>
    {catalog.status === "loading" && !catalog.models.length ? <span className="settings-muted">{t("common.loading")}</span>
      : !own.length && !current ? <span className="settings-muted">{t("mediaDefaults.connectFirst")}</span>
      : <span className={saving ? "settings-select-busy" : undefined}>
        <Select size="sm" label={title} value={current ? modelKey(current) : ""} options={options} onChange={(value) => void choose(value)} />
      </span>}
  </SettingsRow>;
}

function QuestionSettings() {
  const [seconds, setSeconds] = useState<number>();
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let disposed = false;
    void getQuestionSettings().then((value) => {
      if (!disposed) { setSeconds(value.delaySeconds); setError(value.problem); }
    }).catch((cause) => { if (!disposed) setError(String(cause)); });
    return () => { disposed = true; };
  }, []);
  async function save(value: number) {
    setSaving(true);
    try { setSeconds((await setQuestionSettings(value)).delaySeconds); setError(undefined); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setSaving(false); }
  }
  return <SettingsGroup>
    <SettingsRow title={t("questionnaire.autoTitle")} description={t("questionnaire.autoHint")}>
      <Select label={t("questionnaire.autoTitle")} value={String(seconds ?? 0)} disabled={seconds === undefined || saving}
        onChange={(value) => void save(Number(value))}
        options={[{ value: "0", label: t("questionnaire.manual") }, ...[60, 180, 300].map((value) => ({ value: String(value), label: t("questionnaire.afterMinutes", { count: value / 60 }) }))]} />
    </SettingsRow>
    {error ? <SettingsNote tone="danger">{error}</SettingsNote> : null}
  </SettingsGroup>;
}
