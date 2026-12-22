import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ProjectState } from "@/shared/contracts/contracts.js";
import type { ProjectPluginItem } from "@/shared/plugins/plugins.js";
import type { SkillsView } from "@/shared/agent/skills.js";
import { listProjects, listProjectSkills, setProjectSkillOn } from "@/renderer/api/api.js";
import { leave } from "@/renderer/app/app-navigation.js";
import { skillDisplayName } from "@/renderer/features/chat/composer-mentions.js";
import { t } from "@/renderer/i18n.js";
import { CirclePlus, Skill } from "@/renderer/icons.js";
import { PluginIcon } from "@/renderer/features/plugin/plugin-icons.js";
import { skillsHash } from "@/renderer/app/routes.js";
import { SkillAddDialog } from "@/renderer/pages/skills/skill-add-dialog.js";
import { SkillIcon } from "@/renderer/pages/skills/skill-media.js";
import { Alert, Button, Skeleton, Switch } from "@/renderer/ui/index.js";
import "@/renderer/pages/skills/skills.css";

/**
 * 项目插件和技能表的技巧标签：项目本身的技能，每个项目的技能，每个打开或关闭这里，以及此处插件带来的技能标签，这些技术标签跟随其插件。参见 docs/skills.md.
 */
export function useProjectSkills(projectId: string, open: boolean, plugins: readonly ProjectPluginItem[] | undefined, onChanged?: () => void, onMake?: () => void): {
  content: ReactNode;
  footer: ReactNode;
  /** 有多少技能在这里，一旦读。 */
  count?: number;
  /** 复读如是一念复陀经后。 */
  reload: () => void;
} {
  const [view, setView] = useState<SkillsView>();
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState<string>();
  const [adding, setAdding] = useState<ProjectState[]>();
  // 被每个读、更改、打开和关闭的字句所冲动：一个对一个更老的字句的答案被丢掉。
  const latest = useRef(0);
  // 由开关和关闭而跳动，所以从早先的开关中添加会打开什么也无。
  const opened = useRef(0);

  const load = () => {
    const read = ++latest.current;
    return listProjectSkills(projectId).then((skills) => {
      if (read !== latest.current) return;
      setView(skills);
      setError(undefined);
    }, (cause: unknown) => {
      if (read === latest.current) setError(message(cause));
    });
  };
  useEffect(() => {
    if (!open) return;
    setView(undefined);
    setAdding(undefined);
    void load();
    return () => {
      latest.current += 1;
      opened.current += 1;
    };
  }, [open, projectId]);

  async function change(name: string, on: boolean): Promise<void> {
    const write = ++latest.current;
    setPending(name);
    setError(undefined);
    try {
      const next = await setProjectSkillOn(projectId, name, on);
      if (write === latest.current) setView(next);
      onChanged?.();
    } catch (cause) {
      setError(message(cause));
    } finally {
      setPending(undefined);
    }
  }

  const own = view?.project ?? [];
  const ownNames = new Set(own.map(({ name }) => name));
  const global = view?.global ?? [];
  // 插件的“ 技能” 到达代理服务器时它会在这里运行。
  const fromPlugins = (plugins ?? []).flatMap((plugin) => plugin.skills?.length ? [{ plugin, skills: plugin.skills }] : []);
  // 以名字计算，作为智能体呼叫：两个地方给出的是一个。智能体跳过一个，没有描述。
  const count = view && plugins ? new Set([
    ...own.filter((skill) => skill.description).map(({ name }) => name),
    ...global.filter((skill) => skill.on !== false && skill.description).map(({ name }) => name),
    ...fromPlugins.flatMap(({ skills }) => skills),
  ]).size : undefined;
  const openSkill = (scope: "global" | "project", name: string) => leave(() => {
    window.location.hash = skillsHash({ scope, name, ...(scope === "project" ? { project: projectId } : {}) });
  });

  const content = <div className="project-plugins">
    {error ? <Alert tone="danger" title={error} /> : null}
    {!view && !error ? <Skeleton height={120} /> : null}
    {view && plugins && !own.length && !global.length && !fromPlugins.length
      ? <p className="project-plugins-empty"><strong>{t("projectSkills.none")}</strong>{t("projectSkills.noneHint")}</p> : null}
    {own.length ? <section className="project-plugins-section" aria-label={t("projectSkills.here")}>
      <h3 className="project-plugins-heading">{t("projectSkills.here")}</h3>
      {own.map((skill) => <button type="button" className="project-plugin project-skill" key={skill.name} onClick={() => openSkill("project", skill.name)}>
        <SkillIcon />
        <span className="project-plugin-text"><strong>{skillDisplayName(skill.name)}</strong><small>{skill.description}</small></span>
      </button>)}
    </section> : null}
    {global.length ? <section className="project-plugins-section" aria-label={t("projectSkills.everyProject")}>
      <h3 className="project-plugins-heading">{t("projectSkills.everyProject")}</h3>
      {global.map((skill) => {
        const shadowed = ownNames.has(skill.name);
        return <div className="project-plugin project-skill" key={skill.name}>
          <button type="button" className="project-skill-open" onClick={() => openSkill("global", skill.name)}>
            <SkillIcon />
            <span className="project-plugin-text">
              <strong>{skillDisplayName(skill.name)}</strong>
              <small>{shadowed ? t("projectSkills.shadowed") : skill.description}</small>
            </span>
          </button>
          <Switch size="sm" checked={!shadowed && skill.on !== false} label={skillDisplayName(skill.name)}
            disabled={shadowed || pending !== undefined} onChange={(next) => void change(skill.name, next)} />
        </div>;
      })}
    </section> : null}
    {fromPlugins.length ? <section className="project-plugins-section" aria-label={t("projectSkills.fromPlugins")}>
      <h3 className="project-plugins-heading">{t("projectSkills.fromPlugins")}<span>{t("projectSkills.fromPluginsHint")}</span></h3>
      {fromPlugins.map(({ plugin, skills }) => <div className="project-plugin" key={plugin.id}>
        <PluginIcon plugin={plugin} />
        <span className="project-plugin-text">
          <strong>{plugin.displayName}</strong>
          <small>{skills.join(" · ")}</small>
        </span>
      </div>)}
    </section> : null}
    {adding ? <SkillAddDialog kind="github" projects={adding} project={projectId} onClose={() => setAdding(undefined)}
      onInstalled={() => {
        setAdding(undefined);
        onChanged?.();
        void load();
      }} /> : null}
  </div>;

  const footer = <>
    {count !== undefined ? <span className="project-skills-count">{t("projectSkills.count", { count })}</span> : null}
    {onMake ? <Button variant="ghost" icon={<Skill size="sm" />} onClick={onMake}>{t("skills.makeWithAi")}</Button> : null}
    <Button icon={<CirclePlus size="sm" />} onClick={() => {
      const opening = opened.current;
      void listProjects().then((projects) => {
        if (opening === opened.current) setAdding(projects);
      }, (cause: unknown) => setError(message(cause)));
    }}>{t("projectSkills.add")}</Button>
  </>;
  return { content, footer, ...(count !== undefined ? { count } : {}), reload: () => void load() };
}

function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
