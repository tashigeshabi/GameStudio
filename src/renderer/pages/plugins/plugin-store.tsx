import { creationKind, defaultCreation } from "@/shared/config/index.js";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { parsePluginJson, PLUGIN_JSON_MAX_BYTES } from "@/shared/plugins/plugin-json.js";
import { isNewerPluginVersion, isOfficialRepository, OHMYGAME_GITHUB_OWNER, releaseJoins, type MarketBlock, type MarketPlugin, type PluginMarketListing, type PluginSourceUpdate, type PluginUninstallPreview, type StorePlugin, type StorePluginConfiguration } from "@/shared/plugins/plugins.js";
import { appWidePluginSuits, pluginAppliesTo } from "@/shared/project/project-runtime.js";
import { PERSONAL_PUBLISHER } from "@/shared/plugins/plugin-manifest.js";
import { openPluginBuilder } from "./plugin-builder-navigation.js";
import { exportStorePlugin, readPluginScreenshotImage, readPluginUninstall, readStorePluginConfiguration, restartStorePlugin, saveStorePluginConfiguration, setStorePluginEveryProject, uninstallStorePlugin } from "@/renderer/api/api.js";
import { appliesToLabels, categoryLabel, isOfficialPlugin, PluginKeywords, pluginPublisherName, PluginScreenshots, repositoryLabel } from "./plugin-catalog.js";
import { PluginMarks } from "@/renderer/features/plugin/plugin-marks.js";
import { formatBytes } from "@/renderer/utils/format-bytes.js";
import { t } from "@/renderer/i18n.js";
import { PluginAddsList, pluginAddRows, PluginHead } from "@/renderer/features/plugin/plugin-summary.js";
import { CircleHelp, ExternalLink, FileText, FolderOpen, FolderWithFiles, MoreHorizontal, Spinner, Play, RefreshCw, Share2, Trash2, Upload, WandSparkles } from "@/renderer/icons.js";
import { PluginGlyph } from "@/renderer/features/plugin/plugin-icons.js";
import { SkillSection } from "@/renderer/features/plugin/plugin-skills.js";
import { PluginCapabilityList } from "@/renderer/features/plugin/plugin-consent-dialog.js";
import { PluginLogDialog } from "@/renderer/features/plugin/plugin-log.js";
import { PluginToolAccess } from "@/renderer/features/plugin/plugin-tool-access.js";
import { PluginMcpServers } from "@/renderer/features/plugin/plugin-mcp-servers.js";
import { PluginSettingsActions } from "@/renderer/pages/settings/plugin-settings-actions.js";
import { PluginProviderList, usePluginProviders } from "@/renderer/pages/settings/models-settings.js";
import { usePluginTry, type TryPlugin } from "@/renderer/features/plugin/plugin-try.js";
import { Alert, Button, Checkbox, Dialog, DropdownMenu, Field, IconButton, Input, Skeleton, Switch, Tabs, useContextMenu, type MenuEntry } from "@/renderer/ui/index.js";
import { PluginPublishDialog } from "@/renderer/features/plugin/plugin-publish.js";

// 插件页面上的插件。它们被安装在应用上；这里每个插件都打开或关闭它所适合的每个项目，而一个项目的插件工作表仍然可以在那里切换。插件页面也得到个人的同意，选择其设置，停止在任何地方和卸载。

/** 已安装的插件：其最新版本，以及每个版本都安装了。 */
export interface StorePluginGroup {
  plugin: StorePlugin;
  versions: StorePlugin[];
}

/** 组合商店的行，它们首先是最新版本，通过插件进行。 */
export function groupStorePlugins(rows: readonly StorePlugin[]): StorePluginGroup[] {
  const groups = new Map<string, StorePluginGroup>();
  for (const row of rows) {
    const group = groups.get(row.id);
    if (group) group.versions.push(row);
    else groups.set(row.id, { plugin: row, versions: [row] });
  }
  return [...groups.values()];
}

/** 安全模式无法阻挡，唯一能阻止插件的。 */
export const storePluginEnabled = (plugin: StorePlugin) => plugin.grants?.enabled !== false;

/** 连接只有在个人选择桌面优先使用时才能超过其窗口。 */
export function SessionBackgroundPrompt() {
  const bridge = window.ohMyGameDesktop?.backgroundRunning;
  const [enabled, setEnabled] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    let active = true;
    const read = () => { void bridge?.get().then(value => { if (active) setEnabled(value); }, (cause: unknown) => { if (active) setError(message(cause)); }); };
    read();
    window.addEventListener("focus", read);
    return () => { active = false; window.removeEventListener("focus", read); };
  }, [bridge]);
  if (!bridge || enabled || dismissed || (enabled === undefined && !error)) return null;
  async function enable() {
    setBusy(true); setError(undefined);
    try { setEnabled(await bridge!.set(true)); }
    catch (cause) { setError(message(cause)); }
    finally { setBusy(false); }
  }
  return <section className="plugin-background-prompt" aria-label={t("pluginStore.backgroundTitle")}>
    <h3>{t("pluginStore.backgroundTitle")}</h3>
    <p>{t("pluginStore.backgroundHint")}</p>
    <div className="plugin-background-actions">
      <Button size="sm" disabled={busy} onClick={() => { void enable(); }}>{t("pluginStore.backgroundEnable")}</Button>
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => setDismissed(true)}>{t("pluginStore.backgroundLater")}</Button>
    </div>
    {error ? <p role="alert">{error}</p> : null}
  </section>;
}
/**
 * OhMyGame 的自有：与应用捆绑在一起，从它的 npm 范围，或在 WhiteTowerAI 的 GitHub 上发布。正在开发的目录也可能使用该发布器，所以它不是。
 */
const isOfficialStorePlugin = (plugin: StorePlugin) =>
  isOfficialPlugin(plugin.id) && (plugin.bundled || plugin.preinstalled || plugin.origin?.type === "npm"
    || (plugin.origin?.type === "github" && isOfficialRepository(plugin.origin.repository)));

export function storePluginSearchText(plugin: StorePlugin): string {
  return [plugin.displayName, plugin.description, plugin.id, ...(plugin.keywords ?? []),
    ...plugin.adds.modelProviders, ...plugin.adds.agents, ...plugin.skills.map(({ name }) => name)].join(" ").toLowerCase();
}

/**
 * 尝试一个安装的插件：它适合的项目，或者一个新的，打开它，并且开始对话时会有一个提示。Name。
 */
export function useStorePluginTry(plugin: StorePlugin, onTry: TryPlugin | undefined) {
  return usePluginTry({
    displayName: plugin.displayName,
    suits: (project) => appWidePluginSuits(plugin.appliesTo, project) || project.pluginType?.plugin === plugin.id,
    emptyLabel: t("plugins.noCompatibleProjects"),
    target: {
      // 如果还没有启动，它就会被打开，并且被提示者提到了。
      turnOn: plugin.id,
      mention: { name: plugin.id.slice(plugin.id.indexOf("/") + 1), marketplaceId: plugin.id.slice(0, plugin.id.indexOf("/")), displayName: plugin.displayName },
      newProjectType: pluginAppliesTo(plugin.appliesTo, creationKind(defaultCreation)) ? creationKind(defaultCreation) : undefined,
    },
    onTry: onTry ?? (async () => {}),
  });
}

/**
 * 一个插件是一个切换器：在每个项目中，它都允许它要求的东西，正如它在添加时的审查所言。一个项目仍然可以自己打开或关闭。
 */
export function useEveryProjectSwitch(onChanged: () => Promise<void>): {
  toggle: (plugin: StorePlugin, on: boolean) => void;
  busy?: string;
  error?: string;
} {
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  async function set(plugin: StorePlugin, on: boolean): Promise<void> {
    setBusy(plugin.id);
    setError(undefined);
    try {
      await setStorePluginEveryProject(plugin.id, on);
      await onChanged();
    } catch (cause) {
      setError(message(cause));
    } finally {
      setBusy(undefined);
    }
  }
  return {
    toggle: (plugin, on) => {
      if (!busy) void set(plugin, on);
    },
    ...(busy ? { busy } : {}),
    ...(error ? { error } : {}),
  };
}

function StoreTile({ plugin, large = false }: { plugin: StorePlugin; large?: boolean }): ReactNode {
  return <span className={`plugin-tile${large ? " plugin-tile-large" : ""}`}><PluginGlyph plugin={plugin} name={plugin.displayName} size={large ? 40 : 24} /></span>;
}

/**
 * 市场上的更新版本。仅针对同一寄存器（或 OhMyGame 自己从 npm） 发布的插件：从其它任何无法加入的任何地方，一个从该分支的 GitHub 分支中添加了更新。
 */
/** 由同一寄存器安装的插件的市场列表。 */
function marketListing(plugin: StorePlugin, market: PluginMarketListing | undefined): MarketPlugin | undefined {
  const origin = plugin.origin;
  if (origin?.type !== "npm" && (origin?.type !== "github" || origin.release === undefined)) return undefined;
  const listed = market?.plugins.find((item) => item.id === plugin.id);
  const repository = listed?.repository?.replace(/^https:\/\/github\.com\//, "");
  return listed && repository && releaseJoins(origin, repository) ? listed : undefined;
}

/** 市场上更新的版本，该应用可以运行。 */
export function marketUpdate(plugin: StorePlugin, market: PluginMarketListing | undefined): MarketPlugin | undefined {
  const listed = marketListing(plugin, market);
  // 其唯一更新版本需要更新的 OhMyGame，因此更新会被拒绝。
  return listed && listed.needsApp !== listed.version && isNewerPluginVersion(listed.version, plugin.version) ? listed : undefined;
}

/** 市场上的更新版本需要比这个版本更新的 OhMyGame。 */
export function marketNeedsApp(plugin: StorePlugin, market: PluginMarketListing | undefined): string | undefined {
  const needsApp = marketListing(plugin, market)?.needsApp;
  return needsApp && isNewerPluginVersion(needsApp, plugin.version) ? needsApp : undefined;
}

/** 一个新包的来历，当市场不提供时：通过同一评论更新。 */
export function sourceUpdate(plugin: StorePlugin, market: PluginMarketListing | undefined, updates: readonly PluginSourceUpdate[] | undefined): PluginSourceUpdate | undefined {
  if (marketUpdate(plugin, market)) return undefined;
  const update = updates?.find((item) => item.id === plugin.id);
  // 市场之前发现的版本需要更新的 OhMyGame。
  if (update?.version && update.source.type === "market" && update.version === marketListing(plugin, market)?.needsApp) return undefined;
  // 在更新前检查过：在下一次检查之前，已经安装过一个没有提供。
  if (update?.version) return isNewerPluginVersion(update.version, plugin.version) ? update : undefined;
  return update?.commit && plugin.origin?.type === "github" && update.commit === plugin.origin.commit ? undefined : update;
}

/** 维护者所屏蔽的已安装版本。 */
export function marketBlocks(versions: StorePlugin[], market: PluginMarketListing | undefined): MarketBlock[] {
  return versions.flatMap(({ id, origin, version }) => {
    if (origin?.type !== "npm" && origin?.type !== "github") return [];
    const block = market?.blocked.find((item) => item.version === version && (item.id ? item.id === id : releaseJoins(origin, item.repository)));
    return block ? [block] : [];
  });
}

export function StorePluginRow({ group, market, updates, selected, showEveryProject = false, updating = false, updateDisabled = false, menu, onUpdate, onOpen }: {
  group: StorePluginGroup;
  /** 右键点击菜单。 */
  menu?: readonly MenuEntry[];
  market?: PluginMarketListing | undefined;
  updates?: readonly PluginSourceUpdate[] | undefined;
  selected: boolean;
  showEveryProject?: boolean;
  updating?: boolean;
  updateDisabled?: boolean;
  onUpdate: () => void;
  onOpen: () => void;
}): ReactNode {
  const { plugin } = group;
  const nameId = useId();
  const metadataId = useId();
  // 如"发现"中：非 OhMyGame 's时，由谁或个人，否则即为何物。
  const publisher = isOfficialStorePlugin(plugin) || plugin.id.startsWith(`${PERSONAL_PUBLISHER}/`) ? undefined : pluginPublisherName(plugin.id);
  const fact = publisher ? `${t("pluginCatalog.community")} · ${publisher}` : undefined;
  const enabled = storePluginEnabled(plugin);
  const listed = marketUpdate(plugin, market);
  const fromSource = listed ? undefined : sourceUpdate(plugin, market, updates);
  const hasUpdate = Boolean(listed || fromSource);
  const updateTitle = listed
    ? t("pluginStore.updateTo", { version: listed.version })
    : fromSource?.version
      ? t("pluginStore.updateTo", { version: fromSource.version })
      : fromSource?.commit
        ? t("pluginStore.updateToCommit", { commit: fromSource.commit.slice(0, 7) })
        : undefined;
  const context = useContextMenu(menu ?? [], { disabled: !menu });
  // 菜单坐在排边，所以点击它不能到达排的处理器。
  return <><li className="installed-plugin-row" onContextMenu={context.onContextMenu}>
    <button className="installed-plugin-open" type="button" aria-current={selected ? "true" : undefined}
      aria-labelledby={nameId} aria-describedby={metadataId} onClick={onOpen}>
      <StoreTile plugin={plugin} />
      <span className="installed-plugin-label">
        <span id={nameId} className="installed-plugin-title">
          <span className="installed-plugin-identity">
            <span className="installed-plugin-name" title={plugin.displayName}>{plugin.displayName}</span>
          </span>
          <PluginMarks marks={[
            showEveryProject && enabled && "every-project",
            marketBlocks(group.versions, market).length > 0 && "blocked",
            enabled && plugin.quarantined && "stopped",
            Boolean(plugin.developmentError) && "development-error",
            !enabled && "off",
          ]} />
        </span>
        <span id={metadataId} className="installed-plugin-meta"><span className="discover-row-text">{fact ?? plugin.description}</span></span>
      </span>
    </button>
    {hasUpdate ? <Button size="sm" variant="ghost" disabled={updating || updateDisabled} aria-busy={updating || undefined}
      aria-label={t("pluginStore.updateName", { name: plugin.displayName })} title={updateTitle}
      icon={updating ? <Spinner size="sm" /> : <RefreshCw size="sm" />}
      onClick={onUpdate}>{t("pluginStore.update")}</Button> : null}
  </li>{context.menu}</>;
}

/**
 * 已安装的列表右键单击菜单：插件更新及其页面管理内容，其中的日志和未安装对话框会打开。
 */
export function useInstalledPluginMenu({ market, updates, everyProject, busy = false, onUpdate, onChanged, onRemoved }: {
  market?: PluginMarketListing | undefined;
  updates?: readonly PluginSourceUpdate[] | undefined;
  everyProject: ReturnType<typeof useEveryProjectSwitch>;
  /** 正在更新、添加或删除插件。 */
  busy?: boolean;
  onUpdate: (plugin: StorePlugin) => void;
  /** 店铺换了；重新加载。 */
  onChanged: () => Promise<void>;
  /** 其上一个版本尚未安装。 */
  onRemoved: (pluginId: string) => void;
}): { menuFor: (group: StorePluginGroup) => MenuEntry[]; dialogs: ReactNode; error?: string } {
  const [log, setLog] = useState<StorePlugin>();
  const [removing, setRemoving] = useState<{ plugin: StorePlugin; version: StorePlugin; last: boolean }>();
  const [error, setError] = useState<string>();
  const run = (work: () => Promise<unknown> | undefined) => {
    setError(undefined);
    void Promise.resolve(work()).catch((cause: unknown) => setError(message(cause)));
  };
  const menuFor = ({ plugin, versions }: StorePluginGroup): MenuEntry[] => {
    const personal = plugin.id.startsWith(`${PERSONAL_PUBLISHER}/`);
    // 一个要删除的版本在此取用对话框；在其页面上选择了多个。
    const removable = versions.filter((version) => !version.bundled);
    const hasUpdate = Boolean(marketUpdate(plugin, market) || sourceUpdate(plugin, market, updates));
    const desktop = typeof window === "undefined" ? undefined : window.ohMyGameDesktop;
    return [
      ...(hasUpdate ? [{ label: t("pluginStore.update"), icon: <RefreshCw size="sm" />, disabled: busy, onSelect: () => onUpdate(plugin) }] : []),
      ...(storePluginEnabled(plugin) ? [{ label: t("plugins.scopeEveryProject"), icon: <FolderWithFiles size="sm" />, checked: plugin.everyProject, disabled: busy || Boolean(everyProject.busy), onSelect: () => everyProject.toggle(plugin, !plugin.everyProject) }] : []),
      { label: t("pluginLog.viewLog"), icon: <FileText size="sm" />, onSelect: () => setLog(plugin) },
      ...(personal ? [{ label: t("plugins.editWithAi"), icon: <WandSparkles size="sm" />, onSelect: () => run(() => openPluginBuilder(plugin.id)) }] : []),
      ...(desktop && !plugin.bundled ? [{ label: t("plugins.openFolder"), icon: <FolderOpen size="sm" />, onSelect: () => run(() => desktop.browsePluginDirectory(plugin.id)) }] : []),
      ...(removable.length === 1 ? ["separator" as const, { label: t("pluginStore.uninstall"), icon: <Trash2 size="sm" />, danger: true, disabled: busy, onSelect: () => setRemoving({ plugin, version: removable[0]!, last: versions.length === 1 }) }] : []),
    ];
  };
  const dialogs = <>
    {log ? <PluginLogDialog plugin={log.id} displayName={log.displayName} onClose={() => setLog(undefined)} onChanged={() => void onChanged()} /> : null}
    {removing ? <UninstallDialog plugin={removing.plugin} version={removing.version} onCancel={() => setRemoving(undefined)} onUninstall={(keepData) => {
      const { plugin, version, last } = removing;
      setRemoving(undefined);
      run(async () => {
        await uninstallStorePlugin(plugin.id, version.version, { keepData });
        await onChanged();
        if (last) onRemoved(plugin.id);
      });
    }} /> : null}
  </>;
  return { menuFor, dialogs, ...(error ? { error } : {}) };
}

type StoreDetailTab = "about" | "skills" | "settings";

export function StorePluginDetail({ group, openOn, market, updates, onUpdate, onUpdateSource, onAddAgain, onChanged, onRemoved, onTry, onSearch, everyProject, safeMode = false, installDisabled = false }: {
  group: StorePluginGroup;
  /** 在设置上打开，至于插件，刚刚添加了需要键。 */
  openOn?: "settings" | undefined;
  safeMode?: boolean;
  market?: PluginMarketListing | undefined;
  updates?: readonly PluginSourceUpdate[] | undefined;
  installDisabled?: boolean;
  everyProject: ReturnType<typeof useEveryProjectSwitch>;
  /** 检讨市场新版。 */
  onUpdate?: (listed: MarketPlugin) => void;
  /** 检讨一个新包从它的来源。 */
  onUpdateSource?: (update: PluginSourceUpdate) => void;
  /** 打开添加插件，用于此计算机中添加的，无法更新。 */
  onAddAgain?: () => void;
  /** 店铺换了；重新加载。 */
  onChanged: () => Promise<void>;
  /** 其上一个版本尚未安装。 */
  onRemoved: () => void;
  /** 搜索插件中的关键词之一。 */
  onSearch?: (keyword: string) => void;
  /** 开始用它的一个实例进行交谈；没有这个，它们只会显示。 */
  onTry?: TryPlugin;
}): ReactNode {
  const { plugin, versions } = group;
  const personal = plugin.id.startsWith(`${PERSONAL_PUBLISHER}/`);
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  const [removing, setRemoving] = useState<StorePlugin>();
  const [exporting, setExporting] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [logOpen, setLogOpen] = useState(false);
  const [selectedTab, setTab] = useState<StoreDetailTab>(openOn ?? "about");
  const enabled = storePluginEnabled(plugin);
  const update = marketUpdate(plugin, market);
  const fromSource = sourceUpdate(plugin, market, updates);
  const needsApp = marketNeedsApp(plugin, market);
  const blocks = marketBlocks(versions, market);
  const local = !plugin.origin && !plugin.bundled && !plugin.preinstalled && !personal;
  const tryIt = useStorePluginTry(plugin, onTry);
  // 尝试在项目中打开它，它允许它。
  const canTry = Boolean(onTry) && enabled;
  const firstExample = plugin.examples[0];
  const browse = (action: () => Promise<void> | undefined) => {
    setError(undefined);
    void Promise.resolve(action()).catch((cause: unknown) => setError(message(cause)));
  };
  // 它的模型提供者显示在Sets → 提供者中，他们的键离开表格。
  const providers = usePluginProviders(plugin.adds.modelProviders.length ? plugin.id : undefined);
  const providerKeys = new Set(providers.providers?.flatMap((provider) => provider.plugin?.keySetting ?? []));
  const settings = plugin.settings.filter((field) => !providerKeys.has(field.name) && (!plugin.settingsView || plugin.settingsView.fields.includes(field.name)));
  const hasToolAccess = plugin.adds.hooks?.includes("tool.beforeCall");
  const settingsReady = !plugin.adds.modelProviders.length || providers.providers !== undefined || providers.error !== undefined;
  const tabs: { value: StoreDetailTab; label: string; count?: number }[] = [
    { value: "about", label: t("plugins.about") },
    ...(plugin.skills.length ? [{ value: "skills" as const, label: t("plugins.skills"), count: plugin.skills.length }] : []),
    ...(hasToolAccess || plugin.settings.length || plugin.settingsView?.status || plugin.mcpServers?.length || providers.providers?.length ? [{ value: "settings" as const, label: t("common.settings") }] : []),
  ];
  // 取消对最新版本的更新可以取消打开的标签。
  const tab = tabs.some((item) => item.value === selectedTab) ? selectedTab : "about";

  async function act(key: string, work: () => Promise<void>): Promise<void> {
    if (busy) return;
    setBusy(key);
    setError(undefined);
    try {
      await work();
      await onChanged();
    } catch (cause) {
      setError(message(cause));
    } finally {
      setBusy(undefined);
    }
  }

  const [configurationRevision, setConfigurationRevision] = useState(0);
  const restart = () => void act("restart", () => restartStorePlugin(plugin.id));
  const remove = (version: StorePlugin, keepData: boolean) => {
    setRemoving(undefined);
    void act(`remove:${version.version}`, async () => {
      await uninstallStorePlugin(plugin.id, version.version, { keepData });
      if (versions.length === 1) onRemoved();
    });
  };
  const adds = pluginAddRows(plugin.adds);
  const updateAction = update && onUpdate ? { label: t("pluginStore.updateTo", { version: update.version }), run: () => onUpdate(update) }
    : fromSource && onUpdateSource ? {
      label: fromSource.version ? t("pluginStore.updateTo", { version: fromSource.version }) : t("pluginStore.updateToCommit", { commit: fromSource.commit?.slice(0, 7) ?? "" }),
      run: () => onUpdateSource(fromSource),
    } : undefined;

  // 它的行右键菜单显示的是，页面没有显示：正在查看更新、 切换和 AI 编辑。已有几个版本，每个版本都未从信息中安装。
  const removable = versions.filter((version) => !version.bundled);
  const menu: MenuEntry[] = [
    { label: t("pluginLog.viewLog"), icon: <FileText size="sm" />, onSelect: () => setLogOpen(true) },
    ...(window.ohMyGameDesktop && !plugin.bundled ? [{ label: t("plugins.openFolder"), icon: <FolderOpen size="sm" />, onSelect: () => browse(() => window.ohMyGameDesktop?.browsePluginDirectory(plugin.id)) }] : []),
    ...(personal ? [{ label: t("pluginStore.export"), icon: <Upload size="sm" />, disabled: !!busy, onSelect: () => setExporting(true) }] : []),
    ...(removable.length === 1 ? ["separator" as const, { label: t("pluginStore.uninstall"), icon: <Trash2 size="sm" />, danger: true, disabled: !!busy, onSelect: () => setRemoving(removable[0]) }] : []),
  ];

  return <div className="plugin-page">
    <PluginHead tile={<StoreTile plugin={plugin} large />} title={plugin.displayName} description={plugin.description} badges={
      // 包含在源代码下的 OhMyGame 显示，而不是作为标记。
      <PluginMarks official={isOfficialStorePlugin(plugin)} marks={[
        plugin.beta && "beta",
        plugin.origin?.type === "development" && "development",
      ]} />
    }>
      {/* 它在顶部的下一步，因为Get在尚未安装的插件上：更新，尝试，或为个人自己出版；其余的在QQ中，与其行的菜单相同。 */}
      <div className="plugin-head-actions" ref={tryIt.anchor}>
        {personal ? <Button icon={<WandSparkles size="sm" />} disabled={!!busy} onClick={() => void openPluginBuilder(plugin.id).catch((cause) => setError(message(cause)))}>{t("plugins.editWithAi")}</Button> : null}
        {updateAction ? <Button variant="primary" icon={<RefreshCw size="sm" />} disabled={!!busy || installDisabled} onClick={updateAction.run}>{updateAction.label}</Button> : null}
        {canTry && firstExample ? <Button variant={updateAction || personal ? "secondary" : "primary"} icon={<Play size="sm" />} aria-haspopup="dialog" aria-expanded={Boolean(tryIt.prompt)}
          onClick={() => tryIt.open(firstExample)}>{t("plugins.tryNow")}</Button> : null}
        {personal && !updateAction ? <Button variant="primary" icon={<Share2 size="sm" />} disabled={!!busy} onClick={() => setPublishing(true)}>{t("pluginBuilder.publish.action")}</Button> : null}
        <DropdownMenu placement="bottom-end" items={menu} trigger={(props) =>
          <IconButton {...props} label={t("plugins.moreActionsFor", { name: plugin.displayName })}><MoreHorizontal size="md" /></IconButton>} />
        {tryIt.popover}
      </div>
    </PluginHead>
    {error ? <Alert tone="danger" title={error} /> : null}
    {plugin.developmentError ? <Alert tone="danger" title={t("pluginStore.developmentError")}>{plugin.developmentError}</Alert> : null}
    {blocks.map((block) => <Alert key={block.version} tone="danger" title={t("pluginStore.blocked", { version: block.version, reason: block.reason })} />)}
    {enabled && plugin.quarantined ? <Alert tone="danger" title={t("pluginLog.quarantined")} action={<>
      <Button size="sm" variant="ghost" onClick={() => setLogOpen(true)}>{t("pluginLog.viewLog")}</Button>
      <Button size="sm" disabled={!!busy} onClick={restart}>{t("pluginLog.turnOnAgain")}</Button>
    </>}>{t("pluginLog.quarantinedHint")}</Alert> : null}

    {/* 开关，在自己的一排说什么上下下。 */}
    {enabled && !plugin.appOnly ? <div className="plugin-enable">
      <Switch checked={plugin.everyProject} disabled={!!busy || installDisabled}
        label={t("plugins.everyProjectSwitch", { name: plugin.displayName })} onChange={(on) => everyProject.toggle(plugin, on)} />
      <span className="plugin-enable-text">
        <strong>{t("plugins.scopeEveryProject")}</strong>
        <small>{plugin.capabilities.includes("sessions") ? t("pluginStore.sessionScopeHint") : t("pluginStore.scopeHint")}</small>
      </span>
    </div> : null}
    {!safeMode && enabled && plugin.everyProject && plugin.grants?.allowed.includes("sessions") && plugin.capabilities.includes("sessions") ? <SessionBackgroundPrompt /> : null}
    <InstalledScreenshots plugin={plugin} />
    <div className="plugin-layout">
      <div className="plugin-main">
        {tabs.length > 1 ? <Tabs<StoreDetailTab> variant="pills" label={plugin.displayName} value={tab} onChange={setTab} tabs={tabs} /> : null}
        {/* 每个标签都挂载，所以未保存的设置能幸存切换标签。 */}
        <div className="plugin-tab" role="tabpanel" aria-label={t("plugins.about")} hidden={tab !== "about"}>
          {plugin.longDescription ? <p className="plugin-long">{plugin.longDescription}</p> : null}
          {plugin.examples.length ? <section className="plugins-section" aria-label={t("plugins.tryIt")}>
            <h2>{t("plugins.tryIt")}</h2>
            <div className="plugin-prompt-list">{plugin.examples.map((example) => <button type="button" key={example} className="plugin-prompt" disabled={!canTry}
              onClick={() => tryIt.open(example)}>{example}</button>)}</div>
            {onTry && !canTry ? <p className="plugins-note" role="status">{t("plugins.enableToTry")}</p> : null}
          </section> : null}
          {adds.length ? <section className="plugins-section" aria-label={t("pluginStore.adds")}>
            <h2>{t("pluginStore.adds")}</h2>
            <PluginAddsList rows={adds} />
          </section> : null}
          {plugin.capabilities.length ? <section className="plugins-section" aria-label={t("pluginStore.asksFor")}>
            <h2>{t("pluginStore.asksFor")}</h2>
            <PluginCapabilityList capabilities={plugin.capabilities} />
          </section> : null}
        </div>
        {plugin.skills.length ? <div className="plugin-tab" role="tabpanel" aria-label={t("plugins.skills")} hidden={tab !== "skills"}>
          <SkillSection pluginId={plugin.id} items={plugin.skills}
            onBrowse={(skillId) => browse(() => window.ohMyGameDesktop?.revealPluginSkill(plugin.id, skillId))} />
        </div> : null}
        {tabs.some((item) => item.value === "settings") ? <div className="plugin-tab plugin-settings" role="tabpanel" aria-label={t("common.settings")} hidden={tab !== "settings"}>
          {hasToolAccess ? <PluginToolAccess key={plugin.id} id={plugin.id} active={tab === "settings"} /> : null}
          {providers.providers?.length ? <PluginProviderList providers={providers.providers} /> : null}
          {plugin.settingsView?.status ? <PluginSettingsActions key={`${plugin.id}:${plugin.revision}`} plugin={plugin} active={tab === "settings"} onConfigurationChanged={() => setConfigurationRevision((value) => value + 1)} enabled={!safeMode && enabled && !!plugin.runnable} /> : null}
          {settingsReady && settings.length ? <StorePluginSettings key={plugin.id + plugin.version} plugin={plugin} fields={settings} revision={configurationRevision} /> : null}
          <PluginMcpServers key={`${plugin.id}:${configurationRevision}`} plugin={plugin} enabled={!safeMode && enabled && !!plugin.runnable} />
        </div> : null}
      </div>
      <aside className="plugin-side" aria-label={t("pluginCatalog.information")}>
        <h2>{t("pluginCatalog.information")}</h2>
        <dl className="plugin-props">
          <dt>{t("plugins.source")}</dt>
          <dd>{plugin.bundled || plugin.preinstalled ? t("plugins.includedWithOhMyGame") : plugin.id}</dd>
          {plugin.categories?.length ? <><dt>{t("pluginCatalog.categoriesLabel")}</dt><dd>{plugin.categories.map(categoryLabel).join(" · ")}</dd></> : null}
          {plugin.keywords?.length ? <><dt>{t("pluginCatalog.keywords")}</dt><dd><PluginKeywords keywords={plugin.keywords} onSearch={onSearch} /></dd></> : null}
          {plugin.appliesTo?.length ? <><dt>{t("pluginCatalog.worksWith")}</dt><dd>{appliesToLabels(plugin.appliesTo).join(" · ")}</dd></> : null}
          {plugin.origin?.type === "github" ? <><dt>{t("plugins.repository")}</dt><dd><a href={`https://github.com/${plugin.origin.repository}`} target="_blank" rel="noreferrer" title={`github.com/${plugin.origin.repository}`}>{repositoryLabel(plugin.origin.repository)}<ExternalLink size="xs" /></a></dd></> : null}
          {plugin.origin?.type === "development" ? <><dt>{t("pluginStore.developmentFolder")}</dt><dd className="plugins-mono" title={t("pluginStore.developmentHint")}>{plugin.origin.folder}</dd></> : null}
          {plugin.origin?.type === "npm" ? <><dt>{t("pluginStore.npmPackage")}</dt><dd>{plugin.origin.registry === "npmjs" ? <a href={`https://www.npmjs.com/package/${plugin.origin.package}/v/${plugin.origin.version}`} target="_blank" rel="noreferrer">{plugin.origin.package}<ExternalLink size="xs" /></a> : plugin.origin.package}</dd></> : null}
          {plugin.homepage ? <><dt>{t("pluginStore.homepage")}</dt><dd><a href={plugin.homepage} target="_blank" rel="noreferrer">{new URL(plugin.homepage).host}<ExternalLink size="xs" /></a></dd></> : null}
          <dt>{versions.length > 1 ? t("pluginStore.versions") : t("plugins.version")}</dt>
          <dd>
            {/* 一个版本是未安装自QQ；有几个版本，每个版本都说需要哪个项目。 */}
            {versions.length > 1 ? <ul className="plugin-store-versions">
              {versions.map((version) => <li key={version.version}>
                <span className="plugins-mono">v{version.version}</span>
                {!version.bundled ? <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => setRemoving(version)}>
                  {t("pluginStore.uninstall")}
                </Button> : null}
              </li>)}
            </ul> : <span className="plugins-mono">v{plugin.version}</span>}
            {needsApp ? <span className="plugins-note plugin-version-note">{t("pluginCatalog.needsApp", { version: needsApp })}</span> : null}
          </dd>
        </dl>
        {/* npm 上再也没有发布任何东西； OhMyGame 的自发更新则从它的 GitHub 发布中被发布。 */}
        {plugin.origin?.type === "npm" && !releaseJoins(plugin.origin, `${OHMYGAME_GITHUB_OWNER}/ohmygame-plugins`) ? <div className="plugin-side-actions">
          <p className="plugins-note">{t("pluginStore.npmNoUpdates")}</p>
        </div> : null}
        {local ? <div className="plugin-side-actions">
          <p className="plugins-note">{t("pluginStore.localUpdateHint")}</p>
          {onAddAgain ? <Button disabled={!!busy || installDisabled} onClick={onAddAgain}>{t("pluginStore.addAgain")}</Button> : null}
        </div> : null}
      </aside>
    </div>
    {exporting ? <PluginExportDialog plugin={plugin} onClose={() => setExporting(false)} /> : null}
    {publishing ? <PluginPublishDialog plugin={plugin} onClose={() => setPublishing(false)} /> : null}
    {logOpen ? <PluginLogDialog plugin={plugin.id} displayName={plugin.displayName} onClose={() => setLogOpen(false)} onChanged={() => void onChanged()} /> : null}
    {removing ? <UninstallDialog plugin={plugin} version={removing} onCancel={() => setRemoving(undefined)}
      onUninstall={(keepData) => remove(removing, keepData)} /> : null}
  </div>;
}

/** 一个已安装的插件的截图，可以通过守护进程从它的软件包读取。 */
function InstalledScreenshots({ plugin }: { plugin: StorePlugin }): ReactNode {
  const [urls, setUrls] = useState<(string | undefined)[]>([]);
  const count = plugin.screenshots?.length ?? 0;
  useEffect(() => {
    if (!count) return setUrls([]);
    const controller = new AbortController();
    const made: string[] = [];
    void Promise.all(Array.from({ length: count }, (_, index) =>
      readPluginScreenshotImage(plugin.id, index, controller.signal).then((blob) => {
        const url = URL.createObjectURL(blob);
        made.push(url);
        return url;
      }, () => undefined)))
      .then((next) => { if (!controller.signal.aborted) setUrls(next); });
    return () => {
      controller.abort();
      for (const url of made) URL.revokeObjectURL(url);
    };
  }, [plugin.id, plugin.revision, count]);
  const shots = (plugin.screenshots ?? []).flatMap((shot, index) => {
    const src = urls[index];
    return src ? [{ src, ...(shot.caption ? { caption: shot.caption } : {}) }] : [];
  });
  return <PluginScreenshots shots={shots} />;
}

/** 名字按第一顺序排列，每一次都与来过多少次。 */
function countNames(names: readonly string[]): [string, number][] {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...counts];
}

/** 说不包含一个版本的去除，以及它离开的，在它开始之前。 */
function UninstallDialog({ plugin, version, onCancel, onUninstall }: {
  plugin: StorePlugin;
  version: StorePlugin;
  onCancel: () => void;
  onUninstall: (keepData: boolean) => void;
}): ReactNode {
  const [preview, setPreview] = useState<PluginUninstallPreview>();
  const [error, setError] = useState<string>();
  const [keepData, setKeepData] = useState(false);
  useEffect(() => {
    let active = true;
    void readPluginUninstall(plugin.id, version.version).then(
      (value) => { if (active) setPreview(value); },
      (cause: unknown) => { if (active) setError(message(cause)); },
    );
    return () => { active = false; };
  }, [plugin.id, version.version]);
  const hasData = Boolean(preview && preview.last && (preview.settings || preview.dataBytes));
  return <Dialog open title={t("pluginStore.uninstallTitle", { name: plugin.displayName, version: version.version })} onClose={onCancel}
    footer={<>
      <Button variant="ghost" onClick={onCancel}>{t("common.cancel")}</Button>
      <Button variant="primary" disabled={!preview && !error} onClick={() => onUninstall(hasData && keepData)}>{t("pluginStore.uninstall")}</Button>
    </>}>
    {error ? <Alert tone="danger" title={error} /> : null}
    {!preview && !error ? <Skeleton height={64} /> : null}
    {preview ? <div className="plugin-uninstall">
      <section>
        <h3>{t("pluginStore.uninstallRemoves")}</h3>
        <ul className="plugin-uninstall-removes">
          <li>{t("pluginStore.uninstallFiles", { version: version.version })}</li>
          {preview.last ? <li>{t("pluginStore.uninstallPermissions")}</li> : null}
          {preview.last && preview.settings && !keepData ? <li>{t("pluginStore.uninstallSettings", { count: preview.settings })}</li> : null}
          {preview.last && preview.dataBytes && !keepData ? <li>{t("pluginStore.uninstallData", { size: formatBytes(preview.dataBytes) })}</li> : null}
        </ul>
        {hasData ? <Checkbox checked={keepData} onChange={setKeepData} label={t("pluginStore.uninstallKeepData")}
          description={t("pluginStore.uninstallKeepDataHint")} /> : null}
      </section>
      {preview.projects.length ? <section>
        <h3>{t("pluginStore.uninstallProjectsTitle", { count: preview.projects.length })}</h3>
        <p>{t("pluginStore.uninstallProjects", { count: preview.projects.length })}</p>
        <ul className="plugin-uninstall-box">{countNames(preview.projects).map(([name, count]) => <li key={name}>
          <span title={name}>{name}</span>{count > 1 ? <small>×{count}</small> : null}
        </li>)}</ul>
      </section> : null}
      {preview.projectFiles.length ? <section>
        <h3>{t("pluginStore.uninstallProjectFilesTitle")}</h3>
        <p>{t("pluginStore.uninstallProjectFiles")}</p>
        <ul className="plugin-uninstall-box">{preview.projectFiles.map((file) => <li key={file} className="plugins-mono"><span title={file}>{file}</span></li>)}</ul>
      </section> : null}
    </div> : null}
  </Dialog>;
}

/** 插件的设置窗体。密件永远不会被读回，只被替换或清除。 */
export function StorePluginSettings({ plugin, fields = plugin.settings, revision = 0 }: { plugin: StorePlugin; fields?: StorePlugin["settings"]; revision?: number }): ReactNode {
  const fieldPrefix = useId();
  const [config, setConfig] = useState<StorePluginConfiguration>();
  const [values, setValues] = useState<Record<string, string | boolean | null>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  useEffect(() => {
    if (!plugin.settings.length) return;
    let active = true;
    void readStorePluginConfiguration(plugin.id).then(
      (value) => { if (active) setConfig(value); },
      (cause: unknown) => { if (active) setError(message(cause)); },
    );
    return () => { active = false; };
  }, [plugin.id, revision]);
  if (!plugin.settings.length) return null;

  async function save(): Promise<void> {
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    // 仅表单显示的内容：一个留下它的字段，作为提供者的键，保留其保存的值。
    const submitted = Object.fromEntries(Object.entries(values).filter(([name]) => fields.some((field) => field.name === name)));
    try {
      setConfig(await saveStorePluginConfiguration(plugin.id, submitted));
      // 字段在保存新值的同时又有所改变。
      setValues((current) => Object.fromEntries(Object.entries(current).filter(([name, value]) => !(name in submitted) || submitted[name] !== value)));
      setNotice(t("common.saved"));
    } catch (cause) {
      setError(message(cause));
    } finally {
      setBusy(false);
    }
  }

  return <section className="plugin-components plugin-configuration" aria-label={t("common.settings")}>
    <h2>{t("common.settings")}</h2>
    {config ? <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
      {fields.map((field) => {
        const fieldId = `${fieldPrefix}-${field.name}`;
        const describedBy = field.description ? `${fieldId}-hint` : undefined;
        const view = config[field.name];
        const stored = view && view.type !== "secret" ? view.value : null;
        const configured = view?.type === "secret" && view.configured;
        const value = field.name in values ? values[field.name] : stored;
        const set = (next: string | boolean | null) => setValues((current) => ({ ...current, [field.name]: next }));
        // 空空的秘密字段让保存的字段独处；清除它。
        const unset = () => setValues(({ [field.name]: _, ...rest }) => rest);
        return <div className="plugin-configuration-field" key={field.name}>
          <label htmlFor={fieldId}>{field.title}{field.required ? " *" : ""}</label>
          {field.type === "boolean" ? (
            <input id={fieldId} aria-describedby={describedBy} type="checkbox" checked={value === true} onChange={(event) => set(event.target.checked)} />
          ) : field.type === "select" ? (
            <select id={fieldId} aria-describedby={describedBy} value={typeof value === "string" ? value : ""} onChange={(event) => set(event.target.value || null)}>
              <option value="">{t("pluginControls.chooseOption")}</option>
              {field.options?.map((option) => <option key={option}>{option}</option>)}
            </select>
          ) : field.type === "json" ? (
            <PluginJsonSetting id={fieldId} describedBy={describedBy} label={field.title} value={typeof value === "string" ? value : ""} onChange={set} />
          ) : (
            <input
              id={fieldId}
              aria-describedby={describedBy}
              type={field.type === "secret" ? "password" : "text"}
              autoComplete="off"
              value={typeof value === "string" ? value : ""}
              placeholder={field.type === "secret" && configured ? t("pluginControls.configuredReplace") : field.type === "path" ? t("pluginControls.absolutePath") : undefined}
              // 空域会回到默认值。
              onChange={(event) => event.target.value ? set(event.target.value) : field.type === "secret" ? unset() : set(null)}
            />
          )}
          {field.description ? <PluginSettingDescription id={describedBy!} description={field.description} /> : null}
          {field.type === "secret" && configured ? <Button onClick={() => set(null)}>
            {values[field.name] === null ? t("pluginControls.willClear") : t("pluginControls.clearSaved")}
          </Button> : null}
        </div>;
      })}
      <Button variant="primary" type="submit" disabled={busy || !fields.some((field) => field.name in values)}>
        {busy ? t("common.saving") : t("pluginControls.saveConfiguration")}
      </Button>
    </form> : !error ? <p>{t("pluginControls.loadingConfiguration")}</p> : null}
    {notice ? <p role="status">{notice}</p> : null}
    {error ? <p role="alert">{error}</p> : null}
  </section>;
}

/** 导入被人明确选择的内容；没有文件系统路径到达插件。 */
function PluginJsonSetting({ id, describedBy, label, value, onChange }: {
  id: string; describedBy?: string; label: string; value: string; onChange: (value: string | null) => void;
}) {
  const file = useRef<HTMLInputElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const revision = useRef(0);
  const [error, setError] = useState<string>();
  useEffect(() => () => { revision.current++; }, []);
  useEffect(() => {
    let problem = "";
    if (value) {
      try { parsePluginJson(value); }
      catch { problem = t("pluginControls.invalidJson"); }
    }
    textarea.current?.setCustomValidity(problem);
  }, [value]);
  return <div className="plugin-json-setting">
    <textarea ref={textarea} id={id} aria-describedby={describedBy} rows={6} spellCheck={false} value={value} onChange={event => {
      revision.current++; setError(undefined); onChange(event.target.value || null);
    }} />
    <input ref={file} type="file" hidden accept=".json,application/json" aria-label={t("pluginControls.importJsonFor", { field: label })} onChange={event => {
      const selected = event.target.files?.[0];
      event.target.value = "";
      if (!selected) return;
      const current = ++revision.current;
      setError(undefined);
      void (async () => {
        try {
          if (selected.size > PLUGIN_JSON_MAX_BYTES) throw new Error("oversize");
          const text = await selected.text();
          parsePluginJson(text);
          if (revision.current === current) onChange(text);
        } catch {
          if (revision.current === current) setError(t("pluginControls.invalidJson"));
        }
      })();
    }} />
    <Button aria-label={t("pluginControls.importJsonFor", { field: label })} onClick={() => file.current?.click()}>{t("pluginControls.importJson")}</Button>
    {error ? <p role="alert">{error}</p> : null}
  </div>;
}

/** 保持第一段的可见性；较长的纯文本指令是可选的帮助。 */
function PluginSettingDescription({ id, description }: { id: string; description: string }) {
  const [hint, ...paragraphs] = description.split(/\n\s*\n/);
  return <>
    <small id={id}>{hint}</small>
    {paragraphs.length ? <details className="plugin-setting-help">
      <summary><CircleHelp size="sm" aria-hidden="true" />{t("pluginControls.fieldHelp")}</summary>
      <div>{paragraphs.join("\n\n").split(/(https:\/\/[^\s<>"']+)/).map((part, index) =>
        part.startsWith("https://") && URL.canParse(part)
          ? <a key={index} href={part} target="_blank" rel="noreferrer" title={part}>{new URL(part).hostname}<ExternalLink size="xs" aria-hidden="true" /></a>
          : part,
      )}</div>
    </details> : null}
  </>;
}

function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/** `owner/repo`，一个狭长的柱子在斜线之后而不是中字包，如市场对话框所显示的那样。 */
/** 复制插件构建器中制作的插件，将其作为作者可以发布的软件包。 */
export function PluginExportDialog({ plugin, onClose }: { plugin: StorePlugin; onClose: () => void }): ReactNode {
  const [publisher, setPublisher] = useState("");
  const [folder, setFolder] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [exported, setExported] = useState<string>();
  const desktop = window.ohMyGameDesktop;
  const name = plugin.id.slice(plugin.id.indexOf("/") + 1);
  const submit = async () => {
    setBusy(true);
    setError(undefined);
    try {
      setExported((await exportStorePlugin(plugin.id, publisher.trim(), folder.trim())).folder);
    } catch (cause) {
      setError(message(cause));
    } finally {
      setBusy(false);
    }
  };
  return <Dialog open title={t("pluginStore.exportTitle", { name: plugin.displayName })} description={exported ? undefined : t("pluginStore.exportDescription")} onClose={() => { if (!busy) onClose(); }}
    footer={exported ? <Button variant="primary" onClick={onClose}>{t("common.done")}</Button> : <>
      <Button disabled={busy} onClick={onClose}>{t("common.cancel")}</Button>
      <Button variant="primary" type="submit" form="plugin-export-form" disabled={busy || !publisher.trim() || !folder.trim()}>{t("pluginStore.exportAction")}</Button>
    </>}>
    {exported ? <p>{t("pluginStore.exported", { folder: exported })}</p> : <form id="plugin-export-form" className="plugins-install-form" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <Field label={t("pluginStore.exportPublisher")} hint={t("pluginStore.exportPublisherHint", { id: `${publisher.trim() || "publisher"}/${name}` })}>{(props) => <Input {...props} autoFocus required disabled={busy} value={publisher} placeholder="publisher" spellCheck={false} onChange={(event) => setPublisher(event.target.value)} />}</Field>
      <Field label={t("pluginStore.exportFolder")} hint={t("pluginStore.exportFolderHint", { name })}>{(props) => <Input {...props} required disabled={busy} value={folder} placeholder="/Users/me/plugins" spellCheck={false} onChange={(event) => setFolder(event.target.value)} />}</Field>
      {desktop ? <Button disabled={busy} onClick={() => void desktop.selectPluginDirectory().then((selected) => { if (selected) setFolder(selected); })}>{t("pluginAdd.chooseFolder")}</Button> : null}
      {error ? <Alert tone="danger" title={error} /> : null}
    </form>}
  </Dialog>;
}
