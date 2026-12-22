import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import type { ProjectState } from "@/shared/contracts/contracts.js";
import type { StorePlugin } from "@/shared/plugins/plugins.js";
import type { InstalledSkill, SkillMarketListing, SkillsView, SkillUpdate } from "@/shared/agent/skills.js";
import { ApiError, listMarketSkills, listProjects, listSkills, listSkillUpdates, listStorePlugins, moveSkill, removeSkill, updateMarketSkill, waitForRuntime, type SkillTarget } from "@/renderer/api/api.js";
import { skillDisplayName } from "@/renderer/features/chat/composer-mentions.js";
import { t } from "@/renderer/i18n.js";
import { ChevronRight, CirclePlus, FolderOpen, Globe2, Monitor, RefreshCw, Skill, Trash2 } from "@/renderer/icons.js";
import { PluginIcon } from "@/renderer/features/plugin/plugin-icons.js";
import { usePluginTry, type TryPlugin } from "@/renderer/features/plugin/plugin-try.js";
import type { SkillRoute, SkillsTab } from "@/renderer/app/routes.js";
import { useReadyRuntimeGeneration } from "@/renderer/features/desktop/runtime-connection.js";
import { SidebarPageHeader } from "@/renderer/layouts/sidebar-page.js";
import { SkillAddDialog, type SkillAddKind } from "./skill-add-dialog.js";
import { SkillDetail } from "./skill-detail.js";
import { CollectionLogo, SkillDiscover, type DiscoverOpen } from "./skill-discover.js";
import { SkillIcon } from "./skill-media.js";
import { Alert, Badge, Button, Dialog, DropdownMenu, Empty, Field, SearchInput, Select, Spinner, Tabs, type MenuEntry } from "@/renderer/ui/index.js";
import "./skills.css";

interface Loaded {
  view: SkillsView;
  projects: ProjectState[];
  plugins: StorePlugin[];
}

/**
 * 技能页面：发现，技能市场，安装：每个项目和每个项目自己的技能，技能插件将折叠在下方。见 docs/skills.md.
 */
export function SkillsPage({ skill, tab: routeTab, onOpenSkill, onTabChange, onOpenPlugin, onTryPlugin }: {
  skill?: SkillRoute;
  tab?: SkillsTab;
  onOpenSkill: (skill?: SkillRoute) => void;
  onTabChange?: (tab: SkillsTab) => void;
  onOpenPlugin: (pluginId: string) => void;
  onTryPlugin: TryPlugin;
}): ReactNode {
  const generation = useReadyRuntimeGeneration();
  const [loaded, setLoaded] = useState<Loaded>();
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState<string>();
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState<SkillAddKind>();
  const [moving, setMoving] = useState<{ skill: InstalledSkill; project?: string }>();
  const [removing, setRemoving] = useState<{ skill: InstalledSkill; project?: string }>();
  const [updating, setUpdating] = useState<SkillUpdate>();
  const [market, setMarket] = useState<SkillMarketListing>();
  const [marketError, setMarketError] = useState<string>();
  const [shownTab, showTab] = useState<SkillsTab>();
  // 发现者已经打开了它的卡片：一个收藏品或市场技能之一。
  const [opened, setOpened] = useState<DiscoverOpen>();
  const [updates, setUpdates] = useState<SkillUpdate[]>([]);
  // 安装中的收藏器用手打开或折叠，由 `project/collection` 打开。
  const [unfolded, setUnfolded] = useState<Record<string, boolean>>({});
  // 插件的技巧跟随搜索，直到该部分被手打开或折叠为止。
  const [pluginsOpen, setPluginsOpen] = useState<boolean>();
  const pluginsId = useId();

  async function load(): Promise<void> {
    try {
      await waitForRuntime();
      // 更新检查问市场，可能回答缓慢：技能不等待，一个失败者离开他们原样。
      void listSkillUpdates().then(setUpdates, () => undefined);
      const [view, projects, plugins] = await Promise.all([listSkills(), listProjects(), listStorePlugins()]);
      setLoaded({ view, projects, plugins });
      setError(undefined);
      setPhase("ready");
    } catch (cause) {
      setError(errorMessage(cause));
      setPhase((current) => current === "ready" ? current : "error");
    }
  }
  async function loadMarket(): Promise<void> {
    setMarketError(undefined);
    try {
      await waitForRuntime();
      setMarket(await listMarketSkills());
    } catch (cause) {
      setMarketError(errorMessage(cause));
    }
  }
  useEffect(() => {
    void load();
    void loadMarket();
  }, [generation]);
  // 市场技能先有，一旦有；在此之前，什么是安装的。
  const tab: SkillsTab | undefined = skill ? "installed" : routeTab ?? shownTab ?? (market ? market.status === "ok" && market.skills.length ? "discover" : "installed" : marketError ? "installed" : undefined);
  const changeTab = (next: SkillsTab) => {
    showTab(next);
    setOpened(undefined);
    onTabChange?.(next);
  };
  const installedNames = useMemo(() => new Set([...(loaded?.view.global ?? []), ...(loaded?.view.projects ?? []).flatMap(({ skills }) => skills)].map(({ name }) => name)), [loaded]);
  const updateFor = (target: InstalledSkill, project?: string) => updates.find((each) => each.name === target.name && each.scope === target.scope && each.project === project);

  const projectsById = useMemo(() => new Map((loaded?.projects ?? []).map((project) => [project.id, project])), [loaded]);
  // 插件的技巧被列出，以供参考：它们被管理在插件中。
  const pluginSkills = useMemo(() => (loaded?.plugins ?? [])
    .filter((plugin) => plugin.grants?.enabled !== false && plugin.skills.length)
    .sort((a, b) => a.displayName.localeCompare(b.displayName)), [loaded]);

  const normalized = query.trim().toLowerCase();
  const matches = (name: string, description: string, extra = "") => !normalized
    || `${name} ${skillDisplayName(name)} ${description} ${extra}`.toLowerCase().includes(normalized);

  // 经纪人在一个人选择的项目中从他们描述的开始制作。
  const making = usePluginTry({
    displayName: t("skills.makeWithAi"),
    label: t("skills.makeWithAi"),
    hint: t("skills.makeWithAiHint"),
    suits: () => true,
    emptyLabel: t("skills.noProjects"),
    target: { skillRequest: "conversation" },
    onTry: onTryPlugin,
  });
  const addItems: MenuEntry[] = [
    { label: t("skills.makeWithAi"), icon: <Skill size="sm" />, onSelect: () => making.open("") },
    "separator",
    { label: t("skills.addFromGitHub"), icon: <Globe2 size="sm" />, onSelect: () => setAdding("github") },
    { label: t("skills.addFromComputer"), icon: <Monitor size="sm" />, onSelect: () => setAdding("local") },
  ];
  const dialogs = <>
    {adding && loaded ? <SkillAddDialog kind={adding} projects={loaded.projects} onClose={() => setAdding(undefined)}
      onInstalled={async (installed, target) => {
        setAdding(undefined);
        await load();
        if (installed.length === 1) onOpenSkill({ scope: target.scope, name: installed[0]!.name, ...(target.scope === "project" ? { project: target.project } : {}) });
      }} /> : null}
    {moving && loaded ? <SkillMoveDialog skill={moving.skill} projects={loaded.projects} onClose={() => setMoving(undefined)}
      onMoved={async (target) => {
        setMoving(undefined);
        await load();
        if (skill) onOpenSkill({ scope: target.scope, name: moving.skill.name, ...(target.scope === "project" ? { project: target.project } : {}) });
      }} /> : null}
    {updating ? <Dialog open size="sm" onClose={() => setUpdating(undefined)} title={t("skills.updateTitle", { name: skillDisplayName(updating.name) })}
      description={t("skills.updateChanged")} footer={<>
        <Button onClick={() => setUpdating(undefined)}>{t("common.cancel")}</Button>
        <Button variant="primary" onClick={() => { const chosen = updating; setUpdating(undefined); void update(chosen, true); }}>{t("skills.update")}</Button>
      </>} /> : null}
    {removing ? <SkillRemoveDialog skill={removing.skill} project={removing.project ? projectsById.get(removing.project) : undefined}
      onClose={() => setRemoving(undefined)} onRemoved={() => {
        setRemoving(undefined);
        void load();
        if (skill) onOpenSkill();
      }} /> : null}
  </>;

  // 在每个项目中，或者在这个项目中：一个项目自己的技能一次回到每个项目；每个项目都有一个询问哪个项目。
  async function moveOut(target: InstalledSkill, project: string | undefined): Promise<void> {
    if (target.scope === "global") {
      setMoving({ skill: target });
      return;
    }
    try {
      await moveSkill(target, project!);
      await load();
      if (skill) onOpenSkill({ scope: "global", name: target.name });
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }

  // 这里更改了文件的 Skill 问：更新将替换它们。
  const [busyUpdate, setBusyUpdate] = useState<string>();
  async function update(chosen: SkillUpdate, confirmed = false): Promise<void> {
    if (chosen.modified && !confirmed) {
      setUpdating(chosen);
      return;
    }
    setBusyUpdate(`${chosen.scope}/${chosen.project ?? ""}/${chosen.name}`);
    try {
      await updateMarketSkill(chosen.name, chosen.scope === "global" ? { scope: "global" } : { scope: "project", project: chosen.project! }, confirmed);
      await load();
    } catch (cause) {
      // 自网页看完后更改：问，至于它知道的一个，它已经更改了。
      if (cause instanceof ApiError && cause.code === "skill-changed") setUpdating({ ...chosen, modified: true });
      else setError(errorMessage(cause));
    } finally {
      setBusyUpdate(undefined);
    }
  }
  // 排行中一个静静的按钮，作为安装的插件的；在Skill的页面上它的第一步。
  const updateButton = (target: InstalledSkill, project?: string, onPage = false) => {
    const found = updateFor(target, project);
    if (!found) return undefined;
    const busy = busyUpdate === `${found.scope}/${found.project ?? ""}/${found.name}`;
    return <Button size={onPage ? "md" : "sm"} variant={onPage ? "primary" : "ghost"} disabled={busyUpdate !== undefined}
      icon={busy ? <Spinner size={14} /> : <RefreshCw size="sm" />} onClick={() => void update(found)}>{t("skills.update")}</Button>;
  };

  const actions = (target: InstalledSkill, project?: string): MenuEntry[] => [
    target.scope === "global"
      ? { label: t("skills.moveToProject"), onSelect: () => void moveOut(target, project) }
      : { label: t("skills.moveToEveryProject"), onSelect: () => void moveOut(target, project) },
    ...(window.ohMyGameDesktop?.revealSkill ? [{
      label: t("skills.showInFolder"), icon: <FolderOpen size="sm" />,
      onSelect: () => void window.ohMyGameDesktop!.revealSkill!(target.scope, target.name, project).catch((cause: unknown) => setError(errorMessage(cause))),
    }] : []),
    "separator",
    { label: t("skills.remove"), icon: <Trash2 size="sm" />, danger: true, onSelect: () => setRemoving({ skill: target, project }) },
  ];

  const global = (loaded?.view.global ?? []).filter((each) => matches(each.name, each.description));
  const projectGroups = (loaded?.view.projects ?? []).flatMap(({ project, skills }) => {
    const found = projectsById.get(project);
    const shown = skills.filter((each) => matches(each.name, each.description));
    return found && shown.length ? [{ project: found, skills: shown }] : [];
  });
  const fromPlugins = pluginSkills.filter((plugin) => matches(plugin.displayName, plugin.description,
    plugin.skills.map(({ name, description }) => `${name} ${description}`).join(" ")));
  const nothing = !global.length && !projectGroups.length;
  // 插件的技能用插件管理：折叠到要求时，或者通过搜索找到。
  const pluginsShown = pluginsOpen ?? (!!normalized && fromPlugins.length > 0);

  // 收藏技能是一行，在它列出时的标志和来自市场的名称下。
  const collectionOf = (id: string) => market?.collections.find((each) => each.id === id);
  const entries = (skills: InstalledSkill[]) => grouped(skills, (id) => collectionOf(id)?.title ?? skillDisplayName(id));
  const firstOf = (skills: InstalledSkill[]) => { const top = entries(skills)[0]; return top && "skills" in top ? top.skills[0] : top; };
  const logoFor = (target: InstalledSkill, large = false) => {
    const cover = target.collection ? collectionOf(target.collection)?.cover : undefined;
    return cover ? <CollectionLogo cover={cover} large={large} /> : undefined;
  };

  // 技能在列表旁边打开：地址里的那个，其他的第一个。
  const firstGlobal = firstOf(global);
  const firstProject = projectGroups[0] ? firstOf(projectGroups[0].skills) : undefined;
  const first = firstGlobal ? { scope: "global" as const, name: firstGlobal.name }
    : firstProject ? { scope: "project" as const, name: firstProject.name, project: projectGroups[0]!.project.id } : undefined;
  const chosen: SkillRoute | undefined = skill ?? first;
  const chosenList = chosen?.scope === "global" ? loaded?.view.global : loaded?.view.projects?.find(({ project }) => project === chosen?.project)?.skills;
  const found = chosen ? chosenList?.find(({ name }) => name === chosen.name) : undefined;
  const isChosen = (target: InstalledSkill, project?: string) => chosen?.name === target.name && chosen.scope === target.scope && chosen.project === project;
  const row = (each: InstalledSkill, project?: string, nested = false) => <InstalledSkillRow key={`${project ?? ""}/${each.name}`} skill={each}
    selected={isChosen(each, project)} update={updateButton(each, project)} nested={nested} icon={nested ? undefined : logoFor(each)}
    onOpen={() => onOpenSkill({ scope: each.scope, name: each.name, ...(project ? { project } : {}) })} />;
  // 被折叠到点击时，由于插件的侧列表打开一个组，或者当搜索找到其一些技能时；折叠后，它被标记，而它的技能是显示的。
  const rows = (skills: InstalledSkill[], project?: string) => entries(skills).map((entry) => {
    if (!("skills" in entry)) return row(entry, project);
    const key = `${project ?? ""}/${entry.collection}`;
    const open = unfolded[key] ?? !!normalized;
    const within = !open && entry.skills.some((each) => isChosen(each, project));
    return <li key={`collection:${key}`} className="skills-collection">
      <div className="installed-plugin-row">
        <button type="button" className="installed-plugin-open skills-collection-toggle" aria-expanded={open} data-within={within ? "true" : undefined}
          aria-label={`${entry.title}, ${t("skills.count", { count: entry.skills.length })}`}
          onClick={() => setUnfolded((current) => ({ ...current, [key]: !open }))}>
          <CollectionLogo cover={collectionOf(entry.collection)?.cover} />
          <span className="skills-collection-name">{entry.title}</span>
          <span className="skills-collection-count" aria-hidden="true">{entry.skills.length}</span>
        </button>
      </div>
      {open ? <ul className="installed-plugin-list skills-collection-skills">{entry.skills.map((each) => row(each, project, true))}</ul> : null}
    </li>;
  });

  const installedTab = <>
    {phase === "loading" ? <SkillsState /> : null}
    {phase === "error" ? <Alert tone="danger" title={error} action={<Button size="sm" onClick={() => void load()}>{t("common.retry")}</Button>} /> : null}
    {phase === "ready" && nothing && !fromPlugins.length ? normalized
      ? <Empty fill title={t("skills.noMatch")} />
      : <Empty fill title={t("skills.none")} description={t("skills.noneHint")} action={<div className="skills-empty-actions">
        <Button icon={<Skill size="sm" />} onClick={() => making.open("")}>{t("skills.makeWithAi")}</Button>
        <Button icon={<Globe2 size="sm" />} onClick={() => setAdding("github")}>{t("skills.addFromGitHub")}</Button>
        <Button icon={<Monitor size="sm" />} onClick={() => setAdding("local")}>{t("skills.addFromComputer")}</Button>
      </div>} /> : null}
    {phase === "ready" && (!nothing || fromPlugins.length) ? <div className="installed-plugins">
      <aside className="installed-plugin-inventory" aria-label={t("skills.installedTab")}>
        {global.length ? <SkillGroup title={t("skills.everyProject")}>{rows(global)}</SkillGroup> : null}
        {projectGroups.map(({ project, skills }) => <SkillGroup key={project.id} title={project.name}>
          {rows(skills, project.id)}
        </SkillGroup>)}
        {fromPlugins.length ? <section className="installed-plugin-group" aria-labelledby={`${pluginsId}-title`}>
          <div className="installed-plugin-group-head">
            <button type="button" id={`${pluginsId}-title`} className="skills-from-plugins-toggle" aria-expanded={pluginsShown} aria-controls={pluginsId}
              onClick={() => setPluginsOpen(!pluginsShown)}>
              <ChevronRight size="xs" className="skills-from-plugins-caret" />
              {t("skills.fromPlugins")}<span>{fromPlugins.reduce((sum, plugin) => sum + plugin.skills.length, 0)}</span>
            </button>
          </div>
          {pluginsShown ? <div id={pluginsId}>
            <p className="skills-from-plugins-hint">{t("skills.fromPluginsHint")}</p>
            <ul className="installed-plugin-list">
              {fromPlugins.map((plugin) => <PluginSkillsRow key={plugin.id} plugin={plugin} onOpen={() => onOpenPlugin(plugin.id)} />)}
            </ul>
          </div> : null}
        </section> : null}
      </aside>
      <section className="installed-plugin-editor" aria-label={t("skills.detailPane")}>
        <div className="installed-plugin-document" key={chosen ? `${chosen.scope}/${chosen.project ?? ""}/${chosen.name}` : "none"}>
          {found && chosen ? <SkillDetail skill={found} project={chosen.project ? projectsById.get(chosen.project) : undefined} logo={logoFor(found, true)} error={error}
            actions={actions(found, chosen.project)} update={updateButton(found, chosen.project, true)} onTryPlugin={onTryPlugin} />
            : skill ? <Empty fill title={t("skills.notFound")} action={<Button onClick={() => onOpenSkill()}>{t("skills.installedTab")}</Button>} />
            : null}
        </div>
      </section>
    </div> : null}
  </>;

  // 一张列表旁边的 Skill 取了页面的高度，就像插件一样（plugins.css）。
  const split = tab === "installed" && phase === "ready" && (!nothing || fromPlugins.length > 0);
  return <section className={`skills-page plugins-page page-wide${split ? " is-split" : ""}`}>
    <SidebarPageHeader title={t("skills.title")} lead={tab ? <Tabs<SkillsTab> variant="pills" label={t("skills.title")} value={tab} onChange={changeTab} tabs={[
      { value: "discover", label: t("skills.discoverTab") },
      { value: "installed", label: t("skills.installedTab"), attention: updates.length ? t("skills.updatesAvailable") : undefined },
    ]} /> : undefined} actions={<div className="skills-toolbar" ref={making.anchor}>
      <SearchInput value={query} onChange={setQuery} placeholder={t("skills.search")} label={t("skills.search")} />
      <DropdownMenu placement="bottom-end" items={addItems} trigger={(props) => (
        <Button {...props} variant="primary" disabled={!loaded} icon={<CirclePlus size="sm" />}>{t("skills.add")}</Button>
      )} />
      {making.popover}
    </div>} />
    {tab ? <div className="skills-panel plugins-panel" role="tabpanel" aria-label={t(tab === "discover" ? "skills.discoverTab" : "skills.installedTab")}>
      {tab === "discover"
        ? <SkillDiscover listing={market} error={marketError} installed={installedNames} projects={loaded?.projects ?? []} query={query}
          opened={opened} onOpen={setOpened} onRetry={() => void loadMarket()} onInstalled={async (name, target) => {
            await load();
            setOpened(undefined);
            onOpenSkill({ scope: target.scope, name, ...(target.scope === "project" ? { project: target.project } : {}) });
          }} />
        : installedTab}
    </div> : <SkillsState />}
    {dialogs}
  </section>;
}

function SkillsState(): ReactNode {
  return <div className="skills-state"><Spinner size={14} label={t("skills.loading")} />{t("skills.loading")}</div>;
}

/** 将“ 技能” 列表作为插件安装的插件组。 */
function SkillGroup({ title, children }: { title: string; children: ReactNode }): ReactNode {
  return <section className="installed-plugin-group" aria-label={title}>
    <div className="installed-plugin-group-head"><h2>{title}</h2></div>
    <ul className="installed-plugin-list">{children}</ul>
  </section>;
}

/**
 * 技能作为列表显示了它们：从一个集合中有两个或两个以上作为该集合，按标题，它的主要技能先于其他的顺序。
 */
function grouped(skills: InstalledSkill[], title: (collection: string) => string): Array<InstalledSkill | { collection: string; title: string; skills: InstalledSkill[] }> {
  const members = new Map<string, InstalledSkill[]>();
  for (const each of skills) if (each.collection) members.set(each.collection, [...members.get(each.collection) ?? [], each]);
  const collections = [...members].filter(([, inside]) => inside.length > 1)
    // 技能号被命名为它的收藏品，作为发现者列表。
    .map(([collection, inside]) => ({ collection, title: title(collection), skills: [...inside].sort((a, b) => Number(b.name === collection) - Number(a.name === collection)) }))
    .sort((a, b) => a.title.localeCompare(b.title));
  const taken = new Set(collections.map(({ collection }) => collection));
  return [...collections, ...skills.filter((each) => !each.collection || !taken.has(each.collection))];
}

/**
 * 列表中安装的 Skill：其标记，名称和它做什么，以及更新。单是其名称，主要的标记。
 */
function InstalledSkillRow({ skill, selected, update, icon, nested = false, onOpen }: {
  skill: InstalledSkill;
  selected: boolean;
  update?: ReactNode;
  icon?: ReactNode;
  nested?: boolean;
  onOpen: () => void;
}): ReactNode {
  const name = skillDisplayName(skill.name);
  if (nested) return <li className="installed-plugin-row">
    <button type="button" className="installed-plugin-open" aria-current={selected ? "true" : undefined} onClick={onOpen}>
      <span className="installed-plugin-name" title={name}>{name}</span>
      {skill.name === skill.collection ? <em className="skills-collection-lead">{t("skillDiscover.lead")}</em> : null}
      {skill.on === false ? <Badge tone="outline">{t("skills.off")}</Badge> : null}
    </button>
    {update}
  </li>;
  return <li className="installed-plugin-row">
    <button type="button" className="installed-plugin-open" aria-current={selected ? "true" : undefined} onClick={onOpen}>
      {icon ?? <SkillIcon />}
      <span className="installed-plugin-label">
        <span className="installed-plugin-title">
          <span className="installed-plugin-identity"><span className="installed-plugin-name" title={name}>{name}</span></span>
          {skill.on === false ? <Badge tone="outline">{t("skills.off")}</Badge> : null}
        </span>
        <span className="installed-plugin-meta"><span className="discover-row-text">{skill.description || t("skills.noDescription")}</span></span>
      </span>
    </button>
    {update}
  </li>;
}

/** 一个插件的“技能”，在打开插件的一行中。 */
function PluginSkillsRow({ plugin, onOpen }: { plugin: StorePlugin; onOpen: () => void }): ReactNode {
  return <li className="installed-plugin-row">
    <button type="button" className="installed-plugin-open" onClick={onOpen}>
      <PluginIcon plugin={plugin} />
      <span className="installed-plugin-label">
        <span className="installed-plugin-title">
          <span className="installed-plugin-identity"><span className="installed-plugin-name" title={plugin.displayName}>{plugin.displayName}</span></span>
        </span>
        <span className="installed-plugin-meta"><span className="discover-row-text">{plugin.skills.map(({ name }) => skillDisplayName(name)).join(" · ")}</span></span>
      </span>
    </button>
  </li>;
}

/** 将每个项目的技能移动到一个项目中。 */
function SkillMoveDialog({ skill, projects, onClose, onMoved }: {
  skill: InstalledSkill;
  projects: ProjectState[];
  onClose: () => void;
  onMoved: (target: SkillTarget & { scope: "project" }) => void;
}): ReactNode {
  const choices = projects.filter((project) => project.type !== "plugin");
  const [project, setProject] = useState<string | undefined>(choices[0]?.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function move(): Promise<void> {
    if (!project) return;
    setBusy(true);
    setError(undefined);
    try {
      await moveSkill(skill, project);
      onMoved({ scope: "project", project });
    } catch (cause) {
      setError(errorMessage(cause));
      setBusy(false);
    }
  }
  return <Dialog open size="sm" onClose={() => { if (!busy) onClose(); }} title={t("skills.moveTitle", { name: skillDisplayName(skill.name) })}
    description={t("skills.moveHint")}
    footer={<>
      <Button disabled={busy} onClick={onClose}>{t("common.cancel")}</Button>
      <Button variant="primary" disabled={busy || !project} icon={busy ? <Spinner size={14} /> : undefined} onClick={() => void move()}>{t("skills.move")}</Button>
    </>}>
    {choices.length
      ? <Field label={t("skills.project")}>{({ id }) => <Select id={id} label={t("skills.project")} value={project} onChange={setProject}
        options={choices.map((each) => ({ value: each.id, label: each.name }))} />}</Field>
      : <p>{t("skills.noProjects")}</p>}
    {error ? <Alert tone="danger" title={error} /> : null}
  </Dialog>;
}

function SkillRemoveDialog({ skill, project, onClose, onRemoved }: {
  skill: InstalledSkill;
  project?: ProjectState;
  onClose: () => void;
  onRemoved: () => void;
}): ReactNode {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function remove(): Promise<void> {
    setBusy(true);
    setError(undefined);
    try {
      await removeSkill(skill, project?.id);
      onRemoved();
    } catch (cause) {
      setError(errorMessage(cause));
      setBusy(false);
    }
  }
  return <Dialog open size="sm" onClose={() => { if (!busy) onClose(); }} title={t("skills.removeTitle", { name: skillDisplayName(skill.name) })}
    description={project ? t("skills.removeFromProject", { project: project.name }) : t("skills.removeFromEveryProject")}
    footer={<>
      <Button disabled={busy} onClick={onClose}>{t("common.cancel")}</Button>
      <Button variant="danger" disabled={busy} icon={busy ? <Spinner size={14} /> : undefined} onClick={() => void remove()}>{t("skills.remove")}</Button>
    </>}>
    {error ? <Alert tone="danger" title={error} /> : null}
  </Dialog>;
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : t("common.somethingWrong");
}
