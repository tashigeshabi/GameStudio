import { useEffect, useState } from "react";
import type { AgentInstructionsView } from "@/shared/agent/agent-instructions.js";
import type { ProjectType } from "@/shared/contracts/contracts.js";
import { getAgentInstructions, getAgentInstructionsLimit, setAgentInstructions } from "@/renderer/api/api.js";
import { Spinner } from "@/renderer/icons.js";
import { SettingsDetailHead, SettingsGroup, SettingsNote } from "./settings-parts.js";
import { Button, CodeBlock, Tabs, Textarea } from "@/renderer/ui/index.js";
import { t } from "@/renderer/i18n.js";

/** 设置 QQ智能体 QQ指令：页面的ID在智能体中。 */
export const AGENT_INSTRUCTIONS = "instructions";

function typeLabel(type: ProjectType): string {
  return type === "plugin" ? t("settings.agents.instructions.pluginBuilder") : t(`projectType.${type}`);
}

/** 按项目类型和当事人共享的定制说明书设置默认。 */
export function AgentInstructionsSettings({ onBack }: { onBack: () => void }) {
  const [view, setView] = useState<AgentInstructionsView>();
  const [draft, setDraft] = useState("");
  const [type, setType] = useState<ProjectType>("web-game");
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let active = true;
    getAgentInstructions()
      .then((loaded) => { if (active) { setView(loaded); setDraft(loaded.custom); } })
      .catch((cause: unknown) => { if (active) setError(cause instanceof Error ? cause.message : String(cause)); });
    // 仅在设置页打开期间刷新上限，不覆盖用户正在编辑的草稿。
    let pending = false;
    const timer = window.setInterval(async () => {
      if (pending || document.hidden) return;
      pending = true;
      try {
        const { maxCharacters } = await getAgentInstructionsLimit();
        if (active) setView(current => current && current.maxCharacters !== maxCharacters
          ? { ...current, maxCharacters } : current);
      } catch {
        // 暂时离线时沿用当前上限。
      } finally {
        pending = false;
      }
    }, 3000);
    return () => { active = false; window.clearInterval(timer); };
  }, []);

  async function save(): Promise<void> {
    setSaving(true);
    setError(undefined);
    setSaved(false);
    try {
      const next = await setAgentInstructions(draft);
      setView(next);
      setDraft(next.custom);
      setSaved(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  }

  const length = draft.trim().length;
  const tooLong = view !== undefined && length > view.maxCharacters;
  const changed = view !== undefined && draft.trim() !== view.custom;
  const builtIn = view?.builtIn.find((entry) => entry.type === type) ?? view?.builtIn[0];

  return (
    <>
      <SettingsDetailHead title={t("settings.agents.instructions.title")} description={t("settings.agents.instructions.description")} onBack={onBack} backLabel={t("settings.agents.back")} />
      {!view && !error ? <div className="settings-loading-row"><Spinner size="md" />{t("common.loading")}</div> : null}
      {error && !view ? <SettingsNote tone="danger">{error}</SettingsNote> : null}
      {view ? <>
        <SettingsGroup title={t("settings.agents.instructions.mine")} description={t("settings.agents.instructions.mineHint")} bare>
          <div className="agent-instructions-editor">
            {view.problem ? <SettingsNote tone="danger">{t("settings.agents.instructions.unreadable", { problem: view.problem })}</SettingsNote> : null}
            <Textarea
              value={draft}
              rows={8}
              disabled={Boolean(view.problem) || saving}
              placeholder={t("settings.agents.instructions.placeholder")}
              aria-label={t("settings.agents.instructions.mine")}
              onChange={(event) => { setDraft(event.target.value); setSaved(false); }}
            />
            <div className="agent-instructions-actions">
              <span className={`agent-instructions-count${tooLong ? " is-over" : ""}`}>
                {t("settings.agents.instructions.count", { count: length, max: view.maxCharacters })}
              </span>
              {saved && !changed ? <span className="agent-instructions-saved" role="status">{t("settings.agents.instructions.saved")}</span> : null}
              <Button size="sm" variant="primary" disabled={!changed || tooLong || saving || Boolean(view.problem)} onClick={() => void save()}>
                {saving ? <Spinner size="sm" /> : null}{t("common.save")}
              </Button>
            </div>
            {error ? <SettingsNote tone="danger">{error}</SettingsNote> : null}
          </div>
        </SettingsGroup>
        <SettingsGroup title={t("settings.agents.instructions.builtIn")} description={t("settings.agents.instructions.builtInHint")} bare>
          <div className="agent-instructions-built-in">
            <Tabs
              label={t("settings.agents.instructions.builtIn")}
              variant="pills"
              value={builtIn?.type ?? type}
              tabs={view.builtIn.map((entry) => ({ value: entry.type, label: typeLabel(entry.type) }))}
              onChange={setType}
            />
            {builtIn ? <CodeBlock title={typeLabel(builtIn.type)} code={builtIn.text} /> : null}
            <p className="settings-detail-hint">{t("settings.agents.instructions.fullHint")}</p>
          </div>
        </SettingsGroup>
      </> : null}
    </>
  );
}
