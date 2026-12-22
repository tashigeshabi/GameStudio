import { useEffect, useState } from "react";
import type { ConversationInstructions } from "@/shared/agent/agent-instructions.js";
import { getConversationInstructions } from "@/renderer/api/api.js";
import { Spinner } from "@/renderer/icons.js";
import { Button, CodeBlock, Collapsible, Dialog } from "@/renderer/ui/index.js";
import { t } from "@/renderer/i18n.js";

/** 系统提示部分的名称；一个应用不知道自己的名字。 */
const SECTION_LABELS: Record<string, () => string> = {
  base: () => t("conversationInstructions.section.base"),
  preamble: () => t("conversationInstructions.section.preamble"),
  tools: () => t("conversationInstructions.section.tools"),
  rules: () => t("conversationInstructions.section.rules"),
  docs: () => t("conversationInstructions.section.docs"),
  addendum: () => t("conversationInstructions.section.addendum"),
  project_context: () => t("conversationInstructions.section.projectContext"),
  skills: () => t("conversationInstructions.section.skills"),
  cwd: () => t("conversationInstructions.section.cwd"),
  restore_notice: () => t("conversationInstructions.section.restoreNotice"),
};

function sectionLabel(name: string): string {
  return SECTION_LABELS[name]?.() ?? name;
}

/** 记录了 Pi 的即时和工具摘要，或者从当前配置中添加编码智能体。 */
export function ConversationInstructionsDialog({ projectId, conversationId, onClose }: { projectId: string; conversationId: string; onClose: () => void }) {
  const [instructions, setInstructions] = useState<ConversationInstructions>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    let active = true;
    setInstructions(undefined);
    setError(undefined);
    getConversationInstructions(projectId, conversationId)
      .then((loaded) => { if (active) setInstructions(loaded); })
      .catch((cause: unknown) => { if (active) setError(cause instanceof Error ? cause.message : String(cause)); });
    return () => { active = false; };
  }, [projectId, conversationId]);

  const all = instructions?.kind === "ohmygame"
    ? instructions.sections.map((section) => section.text).join("\n\n")
    : instructions?.text ?? "";

  return (
    <Dialog
      open
      size="lg"
      onClose={onClose}
      title={t("conversationInstructions.title")}
      description={instructions?.kind === "coding-agent" ? t("conversationInstructions.codingAgent") : t("conversationInstructions.description")}
      footer={<>
        {all ? <Button variant="secondary" onClick={() => void navigator.clipboard?.writeText(all).catch(() => undefined)}>{t("conversationInstructions.copyAll")}</Button> : null}
        <Button onClick={onClose}>{t("common.close")}</Button>
      </>}
    >
      <div className="conversation-instructions">
        {error ? <p className="settings-error" role="alert">{error}</p> : null}
        {!instructions && !error ? <div className="settings-loading-row"><Spinner size="md" />{t("common.loading")}</div> : null}
        {instructions?.kind === "coding-agent" ? <CodeBlock title={t("conversationInstructions.section.addendum")} code={instructions.text} /> : null}
        {instructions?.kind === "ohmygame" && !instructions.started ? <p className="settings-detail-hint">{t("conversationInstructions.notStarted")}</p> : null}
        {instructions?.kind === "ohmygame" && instructions.started ? <>
          {instructions.sections.map((section) => (
            <Collapsible key={section.name} title={sectionLabel(section.name)} meta={t("conversationInstructions.characters", { count: section.text.length })} defaultOpen={section.name === "addendum"}>
              <CodeBlock code={section.text} />
            </Collapsible>
          ))}
          <Collapsible title={t("conversationInstructions.tools")} meta={t("conversationInstructions.toolCount", { count: instructions.tools.length })}>
            <ul className="conversation-instructions-tools">
              {instructions.tools.map((tool) => <li key={tool.name}><code>{tool.name}</code><span>{tool.description}</span></li>)}
            </ul>
          </Collapsible>
        </> : null}
      </div>
    </Dialog>
  );
}
