import { useEffect, useRef, useState, type ReactNode } from "react";
import { readPluginSkill } from "@/renderer/api/api.js";
import { t } from "@/renderer/i18n.js";
import { ChevronRight, FolderOpen } from "@/renderer/icons.js";
import { MarkdownContent } from "@/renderer/components/markdown-content.js";
import { Alert, Button, IconButton, Spinner } from "@/renderer/ui/index.js";

/** SKILL.md 的元数据，其内容之上的行已经显示。 */
const FRONTMATTER = /^---[ \t]*\r?\n(?:[\s\S]*?\r?\n)??---[ \t]*(?:\r?\n|$)/;

/** 插件页面上的技能。 */
export type SkillItem = { id: string; name: string; description?: string };

/** 插件的技能：每个插件打开以显示其内容。 */
export function SkillSection({ pluginId, items, onBrowse }: {
  pluginId: string;
  items: SkillItem[];
  onBrowse: (skillId: string) => void;
}): ReactNode {
  const [expanded, setExpanded] = useState<{ id: string; phase: "loading" | "ready" | "error"; content?: string; error?: string }>();
  const requestId = useRef(0);

  useEffect(() => {
    requestId.current += 1;
    setExpanded(undefined);
  }, [pluginId]);

  async function loadContent(item: SkillItem): Promise<void> {
    const currentRequest = ++requestId.current;
    setExpanded({ id: item.id, phase: "loading" });
    try {
      const result = await readPluginSkill(pluginId, item.id);
      if (requestId.current === currentRequest) setExpanded({ id: item.id, phase: "ready", content: result.content });
    } catch (cause) {
      if (requestId.current === currentRequest) setExpanded({ id: item.id, phase: "error", error: errorMessage(cause) });
    }
  }

  function toggleContent(item: SkillItem): void {
    if (expanded?.id === item.id) {
      requestId.current += 1;
      setExpanded(undefined);
    } else {
      void loadContent(item);
    }
  }

  if (!items.length) return null;
  return <div className="plugin-skill-list">{items.map((item) => {
    const open = expanded?.id === item.id;
    return <div className={`plugin-skill${open ? " is-open" : ""}`} key={item.id}>
      <div className="plugin-skill-row">
        <button className="plugin-skill-open" type="button" aria-expanded={open} onClick={() => toggleContent(item)}>
          <ChevronRight size="sm" className="plugin-skill-caret" aria-hidden="true" />
          <span className="plugin-skill-copy"><strong className="plugins-mono">{item.name}</strong>{item.description ? <span>{item.description}</span> : null}</span>
        </button>
        {window.ohMyGameDesktop ? <IconButton size="sm" label={t("plugins.showNameInFolder", { name: item.name })} onClick={() => onBrowse(item.id)}><FolderOpen size="sm" /></IconButton> : null}
      </div>
      {open && expanded ? <div className="plugin-skill-content">
        {expanded.phase === "loading" ? <div className="plugins-state"><Spinner size={14} label={t("plugins.loadingSkill")} />{t("plugins.loadingSkill")}</div> : null}
        {expanded.phase === "error" ? <Alert tone="danger" title={expanded.error} action={<Button size="sm" onClick={() => void loadContent(item)}>{t("common.retry")}</Button>} /> : null}
        {expanded.phase === "ready" ? <MarkdownContent text={(expanded.content ?? "").replace(FRONTMATTER, "")} /> : null}
      </div> : null}
    </div>;
  })}</div>;
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : t("common.somethingWrong");
}
