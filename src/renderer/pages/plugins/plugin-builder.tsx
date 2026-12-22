import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { NEW_PLUGIN_TITLE, type PluginDraft, type PluginSetupSummary } from "@/shared/plugins/plugin-setup.js";
import { allowPluginDraftRun, deletePluginSetup, installPluginDraft, readPluginLog, listPluginSetups, listStorePlugins, readPluginDraft, readPluginSetup, testPluginDraft,
  uninstallStorePlugin, updatePluginDraftIcon, waitForRuntime } from "@/renderer/api/api.js";
import { AppRail, RailConversationsItem, type RailConversations } from "@/renderer/layouts/app-sidebar.js";
import type { AppNavigationTarget } from "@/renderer/app/routes.js";
import { PluginGlyph } from "@/renderer/features/plugin/plugin-icons.js";
import { PluginIconPicker } from "@/renderer/features/plugin/plugin-icon-picker.js";
import { groupStorePlugins, PluginExportDialog, useEveryProjectSwitch } from "./plugin-store.js";
import { draftCheck, draftCheckLabel, PluginOverview } from "./plugin-builder-overview.js";
import { ProjectFrame, ProjectTop } from "@/renderer/features/project/project-frame.js";
import { ProjectShell, type ProjectWorkspaceView } from "@/renderer/pages/workspace/project-shell.js";
import { pluginBuilderHash, pluginHash, pluginsTabHash } from "@/renderer/app/routes.js";
import { useReadyRuntimeGeneration } from "@/renderer/features/desktop/runtime-connection.js";
import { openPluginBuilder, takePendingBuilderPrompt } from "./plugin-builder-navigation.js";
import { PluginLogDialog } from "@/renderer/features/plugin/plugin-log.js";
import { PluginAddsList, pluginAddRows, PluginHead, type PluginAddRow } from "@/renderer/features/plugin/plugin-summary.js";
import { PluginPublishDialog } from "@/renderer/features/plugin/plugin-publish.js";
import { NativeCodeWarning, PluginCapabilityList } from "@/renderer/features/plugin/plugin-consent-dialog.js";
import type { TryPlugin } from "@/renderer/features/plugin/plugin-try.js";
import { Bell, Check, CirclePlus, ExternalLink, FileText, FolderPlus, Palette, LayoutGrid, Spinner, Package,
  MoreHorizontal, Pencil, Plug, RefreshCw, Share2, Sparkles, Toolbox, Trash2, Upload, WandSparkles } from "@/renderer/icons.js";
import { Alert, Button, Dialog, DropdownMenu, Empty, IconButton, Tooltip, useContextMenu, type MenuEntry } from "@/renderer/ui/index.js";
import "./plugin-builder.css";
import { language, t } from "@/renderer/i18n.js";
import { SKILLS_ENTRY_VISIBLE } from "@/renderer/pages/skills/skills-entry.js";

const RECENT_LIMIT = 8;

/**
 * 插件构建器的工作区，首先是您组组所安装的：尚未安装的草稿是行，并打开它的工作区。
 */
export function usePluginWorkspaces(): { sessions?: PluginSetupSummary[]; error?: string; removed: (id: string) => void } {
  const generation = useReadyRuntimeGeneration();
  const [sessions, setSessions] = useState<PluginSetupSummary[]>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let active = true;
    void waitForRuntime().then(listPluginSetups).then(items => { if (active) { setSessions(items); setError(undefined); } })
      .catch(cause => { if (active) setError(message(cause)); });
    return () => { active = false; };
  }, [generation]);
  return { ...(sessions ? { sessions } : {}), ...(error ? { error } : {}), removed: (id) => setSessions(current => current?.filter(session => session.id !== id)) };
}

/**
 * 工作区中的草稿：每个插件最新的工作区，其插件没有安装，或者一个尚未制作的工作区。
 */
export function pluginDrafts(sessions: readonly PluginSetupSummary[], installed: ReadonlySet<string>, query: string): PluginSetupSummary[] {
  const seen = new Set<string>();
  return sessions.filter(session => {
    const key = session.pluginId ?? session.id;
    if (seen.has(key)) return false;
    seen.add(key);
    return !(session.pluginId && installed.has(session.pluginId)) && workspaceTitle(session.title).toLowerCase().includes(query);
  });
}

/** 安装列表中的草稿：它打开了列表旁边的页面，菜单会删除它。 */
export function PluginDraftRow({ session, selected, onOpen, onDeleted, onError }: {
  session: PluginSetupSummary;
  selected: boolean;
  onOpen: () => void;
  onDeleted: () => void;
  onError: (cause: unknown) => void;
}) {
  const name = workspaceTitle(session.title);
  const removal = useDraftRemoval(session, name, onDeleted, onError);
  const context = useContextMenu([removal.entry]);
  return <><li className="installed-plugin-row" onContextMenu={context.onContextMenu}>
    <button className="installed-plugin-open" type="button" aria-current={selected ? "true" : undefined} onClick={onOpen}>
      <span className="plugin-tile">{session.status === "working" ? <Spinner size="md" /> : <PluginGlyph plugin={session} size={24} setupId={session.id} name={name} />}</span>
      <span className="installed-plugin-label">
        <span className="installed-plugin-title"><span className="installed-plugin-name" title={name}>{name}</span></span>
        <span className="installed-plugin-meta">{draftState(session)}</span>
      </span>
    </button>
  </li>{context.menu}{removal.dialog}</>;
}

/** 草稿的页面，除了安裝列表：它添加至今为止的内容，还有重新制作的路径。 */
export function PluginDraftPage({ session, onDeleted, onError }: {
  session: PluginSetupSummary;
  onDeleted: () => void;
  onError: (cause: unknown) => void;
}) {
  const generation = useReadyRuntimeGeneration();
  const [draft, setDraft] = useState<PluginDraft>();
  const name = workspaceTitle(session.title);
  const removal = useDraftRemoval(session, name, onDeleted, onError);
  useEffect(() => {
    let active = true;
    // 没有可读的草稿，页面仍然有其名称和状态，构建者说出什么是错的。
    void readPluginDraft(session.id).then(next => { if (active) setDraft(next); }, () => { if (active) setDraft(undefined); });
    return () => { active = false; };
  }, [session.id, session.updatedAt, generation]);
  const plugin = draft?.plugin;
  const rows: PluginAddRow[] = plugin ? [
    ...plugin.skills.map(skill => ({ id: `skill:${skill.id}`, kind: t("plugins.skills"), title: skill.name })),
    ...pluginAddRows({ ...plugin.adds, skills: 0 }),
  ] : [];
  return <div className="plugin-page">
    <PluginHead title={plugin?.displayName ?? name} description={plugin?.description || draftState(session)}
      tile={<span className="plugin-tile plugin-tile-large">{session.status === "working" ? <Spinner size="md" /> : <PluginGlyph plugin={session} size={40} setupId={session.id} name={name} />}</span>}>
      <div className="plugin-head-actions">
        <Button variant="primary" icon={<WandSparkles size="sm" />} onClick={() => { window.location.hash = pluginBuilderHash(session.id); }}>{t("pluginBuilder.keepMaking")}</Button>
        <DropdownMenu placement="bottom-end" items={[removal.entry]} trigger={(props) =>
          <IconButton {...props} label={t("plugins.moreActionsFor", { name })}><MoreHorizontal size="md" /></IconButton>} />
      </div>
    </PluginHead>
    {plugin?.description ? <p className="plugin-long">{draftState(session)}</p> : null}
    {rows.length ? <section className="plugins-section" aria-label={t("pluginStore.adds")}>
      <h2>{t("pluginStore.adds")}</h2>
      <PluginAddsList rows={rows} />
    </section> : null}
    {removal.dialog}
  </div>;
}

/** 草稿在哪里，最后是什么时候改变的。 */
function draftState(session: PluginSetupSummary): string {
  const edited = new Date(session.updatedAt).toLocaleDateString(language, { month: "short", day: "numeric" });
  const state = t(session.status === "working" ? "pluginMine.status.working" : session.status === "idle" ? "pluginMine.status.idle" : "pluginMine.status.draft");
  return `${state} · ${t("pluginMine.edited", { date: edited })}`;
}

/** 将草稿的工作区删除，询问后；智能体在其中工作时不这样做。 */
function useDraftRemoval(session: PluginSetupSummary, name: string, onDeleted: () => void, onError: (cause: unknown) => void) {
  const [confirming, setConfirming] = useState(false);
  const remove = () => {
    setConfirming(false);
    void deletePluginSetup(session.id).then(onDeleted, onError);
  };
  const entry: MenuEntry = { label: t("pluginBuilder.deleteWorkspace"), icon: <Trash2 size="sm" />, danger: true, disabled: session.status === "working", onSelect: () => setConfirming(true) };
  const dialog = <Dialog open={confirming} onClose={() => setConfirming(false)} size="sm"
    title={t("pluginBuilder.deleteTitle", { title: name })} description={t("pluginBuilder.deleteDescription")}
    footer={<>
      <Button onClick={() => setConfirming(false)}>{t("common.cancel")}</Button>
      <Button variant="primary" onClick={remove}>{t("common.delete")}</Button>
    </>} />;
  return { entry, dialog };
}

/** 一个新的工作区是没有名字的，守护进程的名称就是英语。 */
function workspaceTitle(title: string): string {
  return title === NEW_PLUGIN_TITLE ? t("pluginBuilder.newPlugin") : title;
}

/** 开始的方法，每个打开一个快完成。 */
// 一旦显示，技能单曲在技能网页上制作。
const STARTERS = [
  ...SKILLS_ENTRY_VISIBLE ? [] : [{ id: "skill", icon: FileText } as const],
  { id: "panel", icon: LayoutGrid } as const, { id: "tool", icon: Toolbox } as const, { id: "mcp", icon: Plug } as const,
  { id: "hook", icon: Bell } as const, { id: "projectType", icon: FolderPlus } as const, { id: "theme", icon: Palette } as const,
];

// 铁路最后显示的是：打开另一个工作区重新挂载页面，铁路不应该空置和重新填充。
let railSessions: PluginSetupSummary[] = [];

/** 栏杆：最近的 AI 工作区和一个新的插件。其余的插件页。 */
function BuilderRail({ sessionId, revision, conversations, onNavigate, onError }: {
  sessionId: string;
  /** 开放的工作区的谈话，因为它的项目的悬浮列表。 */
  conversations?: RailConversations;
  /** 铁路显示开放工作区的是什么：列表在变化时再次加载。 */
  revision?: string;
  onNavigate: (page: AppNavigationTarget) => void;
  onError: (cause: unknown) => void;
}) {
  const generation = useReadyRuntimeGeneration();
  const [sessions, setSessions] = useState(railSessions);
  useEffect(() => {
    let active = true;
    void waitForRuntime().then(listPluginSetups).then(next => {
      railSessions = next;
      if (active) setSessions(next);
    }).catch(() => { /* 铁路保持它拥有的；页面上报道了一个无法到达的守护进程。 */ });
    return () => { active = false; };
  }, [generation, sessionId, revision]);
  // 名单是最新的，不管旧有还是旧有，开放的工作区都保留在名单上。
  const listed = sessions.filter((session, index) => index < RECENT_LIMIT || session.id === sessionId);
  return <AppRail label={t("pluginBuilder.workspaces")} onNavigate={onNavigate}>
    {/* 每个都列出其对话的悬浮状态，就像一个项目一样。 */}
    {listed.map(session => <RailConversationsItem key={session.id} className="plugin-builder-rail-item"
      projectId={session.projectId} name={workspaceTitle(session.title)} updatedAt={new Date(session.updatedAt).toISOString()}
      cover={session.status === "working" ? <Spinner size="md" /> : <PluginGlyph plugin={session} size={18} setupId={session.id} />}
      hash={pluginBuilderHash(session.id)} conversationHash={id => pluginBuilderHash(session.id, id)}
      open={hash => { window.location.hash = hash; }}
      conversations={session.id === sessionId ? conversations : undefined} />)}
    <Tooltip content={t("pluginBuilder.newPlugin")} placement="right-start">
      <button type="button" className="sidebar-app sidebar-app-new" aria-label={t("pluginBuilder.newPlugin")} onClick={() => void openPluginBuilder().catch(onError)}><CirclePlus size="md" /></button>
    </Tooltip>
  </AppRail>;
}

async function loadBuilderSnapshot(sessionId: string) {
  const summary = await readPluginSetup(sessionId);
  const [draft, stored, log] = await Promise.all([
    readPluginDraft(sessionId),
    summary.pluginId ? listStorePlugins().then(rows => groupStorePlugins(rows).find(group => group.plugin.id === summary.pluginId)) : undefined,
    // 安装的版本出了什么问题，在项目中，自从应用开始。
    summary.pluginId ? readPluginLog(summary.pluginId).catch(() => undefined) : undefined,
  ]);
  return { summary, draft, stored, logErrors: log?.entries.filter(entry => entry.level === "error").length ?? 0 };
}
type BuilderSnapshot = Awaited<ReturnType<typeof loadBuilderSnapshot>>;

/**
 * AI 工作区：它的项目聊天和文件，插件的概览旁边还有它自己的铁路和顶端栏。
 */
export function PluginBuilder({ sessionId, conversationId, onOpenConversation, onNavigate, onTryPlugin }: {
  sessionId: string;
  conversationId?: string;
  onOpenConversation: (conversationId: string, replace?: boolean) => void;
  onNavigate: (page: AppNavigationTarget) => void;
  /** 尝试项目中已安装的插件，如其页面一样。 */
  onTryPlugin?: TryPlugin;
}) {
  const generation = useReadyRuntimeGeneration();
  const [summary, setSummary] = useState<PluginSetupSummary>();
  const [error, setError] = useState<string>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setError(undefined);
    void waitForRuntime().then(() => readPluginSetup(sessionId))
      .then(next => { if (active) setSummary(next); })
      .catch(cause => { if (active) setError(message(cause)); });
    return () => { active = false; };
  }, [sessionId, generation, retry]);
  const rail = (conversations?: RailConversations) => <BuilderRail sessionId={sessionId} revision={summary && `${summary.title}:${summary.status}:${summary.icon?.path}`}
    conversations={conversations} onNavigate={onNavigate} onError={cause => setError(message(cause))} />;
  if (!summary) return <ProjectFrame rail={rail()} top={null}><div className="plugin-builder-card">
    {error ? <Alert tone="danger" title={error} action={<Button size="sm" onClick={() => setRetry(value => value + 1)}>{t("common.retry")}</Button>} />
      : <p className="plugin-builder-working" role="status"><Spinner size="sm" />{t("pluginBuilder.opening")}</p>}
  </div></ProjectFrame>;
  return <ProjectShell key={summary.projectId} projectId={summary.projectId} conversationId={conversationId} onOpenConversation={onOpenConversation}
    onNavigate={onNavigate} onHome={() => { window.location.hash = pluginsTabHash("installed"); }} homeLabel={t("navigation.backTo", { page: t("plugins.title") })}
    workspace={{
      rail,
      // 其插件安装后，一个工作区会编辑它，然而它已经开始了。
      placeholder: t(summary.mode === "edit" || summary.pluginId ? "pluginBuilder.editPlaceholder" : "pluginBuilder.placeholder"),
      render: view => <BuilderView sessionId={sessionId} view={view} onChange={setSummary} onTryPlugin={onTryPlugin} />,
    }} />;
}

/** 工作区的顶部栏和概览，随着智能体的改变，它再次读取草稿。 */
function BuilderView({ sessionId, view, onChange, onTryPlugin }: {
  sessionId: string; view: ProjectWorkspaceView; onChange: (summary: PluginSetupSummary) => void; onTryPlugin?: TryPlugin;
}) {
  const [snapshot, setSnapshot] = useState<BuilderSnapshot>();
  const [error, setError] = useState<string>();
  const [operation, setOperation] = useState<string>();
  const [iconEditing, setIconEditing] = useState(false);
  const [confirming, setConfirming] = useState<"workspace" | "uninstall" | "more-asks">();
  const [exporting, setExporting] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [logOpen, setLogOpen] = useState(false);
  const { summary, draft, stored, logErrors } = snapshot ?? {};
  // 菲克斯留下的与 AI 别处的请求在作曲家中等待。
  useEffect(() => {
    const prompt = takePendingBuilderPrompt(sessionId);
    if (prompt) view.ask(prompt);
  }, [sessionId]);
  const draftPlugin = draft?.plugin;
  const disabled = view.busy || Boolean(operation);
  const upToDate = Boolean(stored && draft?.revision && draft.revision === draft.installedRevision);

  async function refresh() {
    const next = await loadBuilderSnapshot(sessionId);
    setSnapshot(next);
    setError(undefined);
    onChange(next.summary);
  }
  useEffect(() => {
    void refresh().catch(cause => setError(message(cause)));
    // 智能体在工作的同时，其草稿会在其下修改。
    if (!view.busy) return;
    const timer = window.setInterval(() => void refresh().catch(() => {}), 3000);
    return () => window.clearInterval(timer);
  }, [sessionId, view.revision, view.busy]);
  const everyProject = useEveryProjectSwitch(refresh);

  async function action(name: string, run: () => Promise<void>) {
    if (disabled) return;
    setOperation(name); setError(undefined);
    try { await run(); } catch (cause) { setError(message(cause)); }
    finally { setOperation(undefined); }
  }

  const install = () => void action("installing", async () => {
    if (!draft?.revision) return;
    try { await installPluginDraft(sessionId, draft.revision); }
    finally { await refresh(); }
  });
  const menu: MenuEntry[] = summary ? [
    ...(draftPlugin && !draft?.errors.length ? [{ label: t("pluginIconPicker.change"), icon: <Pencil size="sm" />, disabled, onSelect: () => setIconEditing(true) }] : []),
    ...(stored ? [
      { label: t("pluginBuilder.open"), icon: <ExternalLink size="sm" />, onSelect: () => { window.location.hash = pluginHash(summary.pluginId!); } },
      { label: t("pluginBuilder.publish.action"), icon: <Share2 size="sm" />, disabled, onSelect: () => setPublishing(true) },
      { label: t("pluginStore.export"), icon: <Upload size="sm" />, disabled, onSelect: () => setExporting(true) },
      { label: t("pluginLog.viewLog"), icon: <FileText size="sm" />, onSelect: () => setLogOpen(true) },
    ] : []),
    ...(draftPlugin || stored ? ["separator" as const] : []),
    ...(stored ? [{ label: t("pluginControls.uninstall"), icon: <Package size="sm" />, danger: true, disabled, onSelect: () => setConfirming("uninstall") }] : []),
    { label: t(draft?.path ? "pluginBuilder.deleteDraft" : "pluginBuilder.deleteWorkspace"), icon: <Trash2 size="sm" />, danger: true, disabled, onSelect: () => setConfirming("workspace") },
  ] : [];
  const notice = error ?? everyProject.error;
  const check = draft?.path ? draftCheck(draft) : undefined;
  const unsaved = Boolean(stored && draft?.revision && !upToDate);
  const status = view.busy ? t("pluginBuilder.status.working") : check ? <>
    <span className={check === "failed" ? "plugin-builder-status-failed" : undefined}>{draftCheckLabel(check)}</span>
    {unsaved ? ` · ${t("pluginBuilder.uninstalledChanges")}` : null}
  </> : undefined;

  return <>
    {createPortal(<ProjectTop name={summary ? workspaceTitle(summary.title) : ""} icon={draftPlugin ? <PluginGlyph plugin={draftPlugin} size={16} setupId={sessionId} /> : undefined}
      menu={menu} status={status}>
      {draftPlugin ? <Button size="sm" variant="primary" disabled={disabled || Boolean(draft?.errors.length) || upToDate}
        icon={operation === "installing" ? <Spinner size="sm" /> : upToDate ? <Check size="sm" /> : <Package size="sm" />}
        onClick={() => {
          // 更新要求更多说之前，它被允许。
          if (draft?.update?.asks.added.length) setConfirming("more-asks");
          else install();
        }}>{upToDate ? t("pluginBuilder.installed") : summary?.pluginId ? t("pluginBuilder.update") : t("pluginBuilder.install")}</Button> : null}
    </ProjectTop>, view.top)}
    {createPortal(<IconButton size="sm" label={t("pluginBuilder.refresh")} disabled={disabled} onClick={() => void action("refreshing", refresh)}>
      <RefreshCw size="sm" />
    </IconButton>, view.panel.toolbar)}
    {createPortal(<div className="plugin-builder-panel">
      {notice ? <Alert tone="danger" title={notice} /> : null}
      {stored && logErrors ? <Alert tone="danger" title={t("pluginBuilder.installedErrors", { count: logErrors })}
        action={<Button size="sm" onClick={() => setLogOpen(true)}>{t("pluginLog.viewLog")}</Button>} /> : null}
      {draft?.path ? <PluginOverview draft={draft} setupId={sessionId} stored={stored?.plugin} disabled={disabled} operation={operation} everyProject={everyProject}
        onEditIcon={draftPlugin && !draft.errors.length ? () => setIconEditing(true) : undefined} onOpenFile={file => view.openFile(draft.path === "." ? file : `${draft.path}/${file}`)}
        onTest={server => void action(`test:${server}`, async () => {
          if (!draft.revision) return;
          await testPluginDraft(sessionId, server, draft.revision);
          await refresh();
        })}
        // 尝试的是所审查的内容：只有草稿是安装的版本。
        {...(upToDate && onTryPlugin ? { onTry: onTryPlugin } : {})}
        onAllowRun={key => void action("allowing-run", async () => {
          await allowPluginDraftRun(sessionId, key);
          await refresh();
        })} /> : view.busy ? <Empty icon={<Sparkles size="lg" />} title={t("pluginBuilder.writingDraft")} />
        : <Empty icon={<Sparkles size="lg" />} title={t("pluginBuilder.startTitle")} description={t("pluginBuilder.noDraftHint")} action={<div className="plugin-builder-starters">
          {STARTERS.map(({ id, icon: Icon }) => <Button key={id} variant="ghost" size="sm" icon={<Icon size={14} />} onClick={() => view.ask(t(`pluginBuilder.starter.${id}.prompt`))}>
            {t(`pluginBuilder.starter.${id}.label`)}</Button>)}
        </div>} />}
    </div>, view.panel.body)}
    {exporting && stored ? <PluginExportDialog plugin={stored.plugin} onClose={() => setExporting(false)} /> : null}
    {publishing && stored ? <PluginPublishDialog plugin={stored.plugin} onClose={() => setPublishing(false)} /> : null}
    {logOpen && stored ? <PluginLogDialog plugin={stored.plugin.id} displayName={stored.plugin.displayName} onClose={() => setLogOpen(false)}
      onChanged={() => void refresh().catch(() => {})} onFix={prompt => { setLogOpen(false); view.ask(prompt); }} /> : null}
    {iconEditing && draftPlugin && draft?.revision ? <PluginIconPicker plugin={draftPlugin} setupId={sessionId} files={draft.files} disabled={disabled} onClose={() => setIconEditing(false)}
      onSave={async change => {
        setOperation("saving-icon");
        try {
          const next = await updatePluginDraftIcon(sessionId, { ...change, revision: draft.revision! });
          setSnapshot(current => current && { ...current, draft: next });
          onChange(await readPluginSetup(sessionId));
        } finally { setOperation(undefined); }
      }} /> : null}
    <Dialog open={confirming === "more-asks"} onClose={() => setConfirming(undefined)} size="sm"
      title={t("pluginBuilder.updateAsksMoreTitle")} description={t("pluginBuilder.updateAsksMoreDescription")}
      footer={<>
        <Button onClick={() => setConfirming(undefined)}>{t("common.cancel")}</Button>
        <Button variant="primary" onClick={() => { setConfirming(undefined); install(); }}>{t("pluginBuilder.update")}</Button>
      </>}>
      {draft?.update ? <><PluginCapabilityList capabilities={draft.update.asks.added} newAsks={draft.update.asks.added} /><NativeCodeWarning asks={draft.update.asks.added} /></> : null}
    </Dialog>
    <Dialog open={confirming === "workspace" || confirming === "uninstall"} onClose={() => setConfirming(undefined)} size="sm"
      title={confirming === "workspace" ? t("pluginBuilder.deleteTitle", { title: workspaceTitle(summary?.title ?? "") }) : t("pluginControls.uninstall")}
      description={confirming === "workspace" ? t("pluginBuilder.deleteDescription") : t("pluginControls.confirmUninstall", { name: stored?.plugin.displayName ?? "" })}
      footer={<>
        <Button onClick={() => setConfirming(undefined)}>{t("common.cancel")}</Button>
        <Button variant="primary" onClick={() => {
          const target = confirming;
          setConfirming(undefined);
          if (target === "workspace") void action("deleting", async () => {
            await deletePluginSetup(sessionId);
            window.location.hash = pluginsTabHash("installed");
          });
          else void action("uninstalling", async () => {
            if (stored) for (const version of stored.versions) await uninstallStorePlugin(stored.plugin.id, version.version);
            await refresh();
          });
        }}>{confirming === "uninstall" ? t("pluginControls.uninstallShort") : t("common.delete")}</Button>
      </>} />
  </>;
}

function message(cause: unknown): string { return cause instanceof Error ? cause.message : String(cause); }
