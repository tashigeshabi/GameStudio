import { defaultCreation, creationKind } from "@/shared/config/index.js";
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import type { PluginMention, ProjectState } from "@/shared/contracts/contracts.js";
import type { SkillRequestKind } from "@/shared/agent/skill-request.js";
import { listProjects } from "@/renderer/api/api.js";
import { t } from "@/renderer/i18n.js";
import { ChevronRight, FolderPlus, Spinner, Search } from "@/renderer/icons.js";
import { creationLabel, ProjectTypeIcon, projectTypeLabel } from "@/renderer/features/project/project-types.js";

/** 试插件的开始：与其提示的谈话，在一个它工作的项目中。 */
export interface PluginTryTarget {
  /** 插件，提示中提及。 */
  mention?: PluginMention;
  /** 插件，通过id，如果关闭在项目中，则首先打开。 */
  turnOn?: string;
  /** 仅在插件支持默认项目类型时显示。 */
  newProjectType?: ReturnType<typeof creationKind>;
  /** 消息要求智能体保存一个技能。 */
  skillRequest?: SkillRequestKind;
}

export type TryPlugin = (target: PluginTryTarget, prompt: string, projectId?: string) => Promise<void>;

export interface PluginTryMenu {
  /** 正在尝试的提示，而项目采摘器是开放的。 */
  prompt?: string;
  open: (prompt: string) => void;
  close: () => void;
  /** 键上键和 `popover`；键外键关闭拾取器。 */
  anchor: RefObject<HTMLDivElement | null>;
  popover: ReactNode;
}

/** 项目选择器一个插件的尝试按钮打开。 */
export function usePluginTry({ displayName, label, hint, suits, emptyLabel, target, onTry }: {
  displayName: string;
  /** 选手的名字，当它不是尝试 `displayName`。 */
  label?: string;
  /** 开始项目会怎样当它没有在谈话中添加提示时。 */
  hint?: string;
  /** 哪个项目能起作用？ */
  suits: (project: ProjectState) => boolean;
  /** 名单里写着，当没有项目适合的时候。 */
  emptyLabel: string;
  target: PluginTryTarget;
  onTry: TryPlugin;
}): PluginTryMenu {
  const [prompt, setPrompt] = useState<string>();
  const [projects, setProjects] = useState<ProjectState[]>([]);
  const [phase, setPhase] = useState<"loading" | "ready" | "error" | "starting">("loading");
  const [error, setError] = useState<string>();
  const [query, setQuery] = useState("");
  const anchor = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (prompt === undefined) return;
    const close = (event: MouseEvent) => {
      if (!anchor.current?.contains(event.target as Node)) setPrompt(undefined);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPrompt(undefined);
    };
    document.addEventListener("mousedown", close);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [prompt]);

  async function open(next: string): Promise<void> {
    setPrompt(next);
    setQuery("");
    setError(undefined);
    setPhase("loading");
    try {
      const items = await listProjects();
      setProjects(items.filter(suits).sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)));
      setPhase("ready");
    } catch (cause) {
      setError(errorMessage(cause));
      setPhase("error");
    }
  }

  async function start(projectId?: string): Promise<void> {
    if (prompt === undefined || phase === "starting") return;
    setPhase("starting");
    setError(undefined);
    try {
      await onTry(target, prompt, projectId);
    } catch (cause) {
      setError(errorMessage(cause));
      setPhase("error");
    }
  }

  const normalized = query.trim().toLowerCase();
  const visible = projects.filter((project) => !normalized || project.name.toLowerCase().includes(normalized));
  const popover = prompt !== undefined ? <div className="plugin-try-popover project-switcher-popover" role="dialog" aria-label={label ?? t("plugins.tryName", { name: displayName })}>
    <div className="plugin-try-heading"><strong>{t("plugins.chooseProject")}</strong><span>{hint ?? t("plugins.promptAdded")}</span></div>
    <label className="project-switcher-search">
      <Search size="sm" />
      <input value={query} placeholder={t("projects.search")} aria-label={t("projects.search")} onChange={(event) => setQuery(event.target.value)} />
    </label>
    <div className="project-switcher-list">
      {phase === "loading" ? <div className="project-switcher-state"><Spinner size="sm" />{t("projects.loading")}</div> : null}
      {phase === "error" ? <div className="project-switcher-state is-error"><span>{error}</span><button type="button" onClick={() => void open(prompt)}>{t("common.retry")}</button></div> : null}
      {phase === "starting" ? <div className="project-switcher-state"><Spinner size="sm" />{t("plugins.startingConversation")}</div> : null}
      {phase === "ready" ? visible.map((project) => <button className="project-switcher-item" type="button" key={project.id} onClick={() => void start(project.id)}>
        <ProjectTypeIcon type={project.type} />
        <span><strong>{project.name}</strong><small>{projectTypeLabel(project.type)}</small></span>
        <ChevronRight size="sm" />
      </button>) : null}
      {phase === "ready" && !visible.length ? <div className="project-switcher-state">{normalized ? t("plugins.noMatchingProjects") : emptyLabel}</div> : null}
    </div>
    {target.newProjectType ? <div className="project-switcher-footer"><button type="button" disabled={phase !== "ready"} onClick={() => void start()}><FolderPlus size="sm" />{t("plugins.newProject", { type: creationLabel(defaultCreation) })}</button></div> : null}
  </div> : null;

  return { prompt, open: (next) => void open(next), close: () => setPrompt(undefined), anchor, popover };
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : t("common.somethingWrong");
}
