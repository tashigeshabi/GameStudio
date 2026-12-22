import { useReadyRuntimeGeneration } from "@/renderer/features/desktop/runtime-connection.js";
import { PluginDraftPage, PluginDraftRow, pluginDrafts, usePluginWorkspaces } from "./plugin-builder.js";
import { draftPlugin, draftSetupId } from "@/shared/plugins/plugin-setup.js";
import { openPluginBuilder } from "./plugin-builder-navigation.js";
import { ChevronLeft, CirclePlus, Package, RefreshCw, Server, SlidersHorizontal, Sparkles, Spinner as SpinnerIcon, TriangleAlert } from "@/renderer/icons.js";
import { Activity, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { PluginMarketSourcesDialog } from "@/renderer/features/plugin/plugin-market-sources.js";
import { type MarketPlugin, type PluginAddPreview, type PluginAddSource, type PluginMarketListing, type PluginSourceUpdate, type StorePlugin } from "@/shared/plugins/plugins.js";
import { PERSONAL_PUBLISHER } from "@/shared/plugins/plugin-manifest.js";
import { addPlugin, ApiError, inspectAddedPlugin, listStorePlugins, readPluginMarket, readPluginStatus, readPluginUpdates, waitForRuntime } from "@/renderer/api/api.js";
import { groupStorePlugins, marketUpdate, sourceUpdate, type StorePluginGroup, StorePluginRow, StorePluginDetail, storePluginEnabled, storePluginSearchText, useInstalledPluginMenu, useEveryProjectSwitch } from "./plugin-store.js";
import { MarketPluginPage } from "./plugin-catalog.js";
import type { PluginRoleFacts } from "@/shared/plugins/plugin-roles.js";
import { DISCOVER_GROUPS, discoverGroupOf, discoverSequence, DiscoverView, type DiscoverShelf } from "./plugin-discover.js";
import { DiscoverDialog } from "@/renderer/components/discover-dialog.js";
import { SidebarPageHeader } from "@/renderer/layouts/sidebar-page.js";
import { settingsHash, type PluginListTab, type PluginsSection, type PluginsTab } from "@/renderer/app/routes.js";
import { t } from "@/renderer/i18n.js";
import type { TryPlugin } from "@/renderer/features/plugin/plugin-try.js";
import { marketPluginSource, PluginAddDialog } from "@/renderer/features/plugin/plugin-add-dialog.js";
import { Alert, Button, DropdownMenu, Empty, SearchInput, Spinner, Tabs, type MenuEntry } from "@/renderer/ui/index.js";
import "./plugins.css";

/**
 * 一个由 AI 制作，或从目录中开发。安装后先列出它们，并附上插件构建器的草稿。从目录或文件中添加的包是某人的释放，所以是其它的。
 */
const isMine = (plugin: StorePlugin) => plugin.id.startsWith(`${PERSONAL_PUBLISHER}/`) || plugin.origin?.type === "development";

export function PluginsSettings({ pluginId, section, tab: routeTab, onPluginChange, onTabChange, onTryPlugin }: {
  pluginId?: string;
  /** 打开发现此部分，作为使用此插件的链接。 */
  section?: PluginsSection;
  /** 标签路由名称；插件的页面和后方保留最后一个显示的页。 */
  tab?: PluginsTab;
  onPluginChange: (pluginId?: string, tab?: PluginListTab) => void;
  onTabChange?: (tab: PluginsTab) => void;
  onTryPlugin: TryPlugin;
}) {
  const serviceGeneration = useReadyRuntimeGeneration();
  const [store, setStore] = useState<StorePlugin[]>([]);
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const [market, setMarket] = useState<PluginMarketListing>();
  const [updates, setUpdates] = useState<PluginSourceUpdate[]>();
  const [operation, setOperation] = useState<InstallOperation>();
  const dialog = operation?.kind === "dialog" ? operation.options : operation?.kind === "card" ? operation.review : undefined;
  const installing = operation !== undefined;
  const [updatedAll, setUpdatedAll] = useState<{ updated: number; review: number; failed: string[] }>();
  const [safeMode, setSafeMode] = useState(false);
  const runtimeService = typeof window === "undefined" ? undefined : window.ohMyGameDesktop?.runtimeService;
  const restart = (mode: boolean) => void runtimeService?.restart({ safeMode: mode }).catch((cause: unknown) => setError(errorMessage(cause)));
  // 发现是第一，就像商店一样：安装的东西大多是开机和关闭项目。
  const [shownTab, showTab] = useState<PluginsTab>(routeTab ?? "discover");
  const [query, setQuery] = useState("");
  // 发现的段落，或全；打开一个链接。在插件打开和横跨标签时按住。
  const [shelf, setShelf] = useState<DiscoverShelf>(section ?? "all");
  const pageRef = useRef<HTMLElement>(null);
  const inventoryRef = useRef<HTMLElement>(null);
  const detailBack = useRef<HTMLButtonElement>(null);
  const pendingFocus = useRef<"detail" | "row" | "search" | undefined>(undefined);
  const activeRoute = useRef<string | undefined>(pluginId);
  const [compact, setCompact] = useState(false);
  const [lastInstalledId, setLastInstalledId] = useState<string>();
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  // 一个插件刚刚从Discover 获得：当它需要一个键或其他设置时，它的页面会在设置上打开。
  const [justAdded, setJustAdded] = useState<string>();
  useLayoutEffect(() => {
    const page = pageRef.current;
    if (!page || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const width = page.clientWidth;
      if (width > 0) setCompact(width < 660);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(page);
    return () => observer.disconnect();
  }, []);
  useEffect(() => { if (routeTab) showTab(routeTab); }, [routeTab]);
  useEffect(() => {
    if (!section) return;
    showTab("discover");
    setShelf(section);
  }, [section]);
  function setTab(next: PluginsTab): void {
    showTab(next);
    onTabChange?.(next);
  }
  const [error, setError] = useState<string>();

  async function load(): Promise<void> {
    setPhase("loading");
    setError(undefined);
    try {
      await waitForRuntime();
      setStore(await listStorePlugins());
      setPhase("ready");
    } catch (cause) {
      setError(errorMessage(cause));
      setPhase("error");
    }
  }

  /** 改后：如果列表无法再读，页面中的内容会保留。 */
  async function reload(): Promise<void> {
    try {
      setStore(await listStorePlugins());
      setError(undefined);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }

  const everyProject = useEveryProjectSwitch(reload);
  const updateDisabled = installing || Boolean(everyProject.busy);

  useEffect(() => { void load(); }, [serviceGeneration]);
  // 页面没有市场，所以它既不等待也不报告失败。守护进程从背后的答案中回答，并刷新，所以再次问是便宜的。一个失败的读取保留了之前读过的东西，或者说市场无法到达。
  const [marketSettings, setMarketSettings] = useState(false);
  const readMarket = () => void waitForRuntime().then(readPluginMarket).then(setMarket, () => setMarket(current => current ?? { status: "unavailable", plugins: [], blocked: [] }));
  useEffect(() => {
    readMarket();
    const timer = setInterval(readMarket, MARKET_READ_MS);
    return () => clearInterval(timer);
  }, [serviceGeneration]);

  // 已安装插件来自何处，打开页面时会检查，并在添加一个插件后再次检查。
  const readUpdates = () => void waitForRuntime().then(readPluginUpdates).then(setUpdates, () => {});
  useEffect(readUpdates, [serviceGeneration]);
  useEffect(() => { void waitForRuntime().then(readPluginStatus).then((status) => setSafeMode(status.safeMode), () => {}); }, [serviceGeneration]);
  async function refreshInstalled(): Promise<void> {
    await reload();
    readUpdates();
  }

  function openAddDialog(options: AddDialogOptions = {}): void {
    if (!installing) setOperation({ kind: "dialog", options });
  }

  function installedFromDialog(id: string): void {
    if (operation?.kind === "card") {
      setOperation({ kind: "card", id: operation.id });
      void refreshInstalled().finally(() => setOperation(undefined));
    } else {
      setOperation(undefined);
      setJustAdded(id);
      void refreshInstalled().then(() => onPluginChange(id, tab === "discover" ? undefined : tab));
    }
  }

  function draftDeleted(id: string): void {
    workspaces.removed(id);
    if (activeRoute.current === draftPlugin(id)) showCatalog();
  }

  /** 发现区的新搜索查看了所有东西任何部分都打开了。 */
  function search(next: string): void {
    if (tab === "discover" && next && !query) setShelf("all");
    setQuery(next);
  }

  function createWithAi(): void {
    void openPluginBuilder().catch(cause => setError(errorMessage(cause)));
  }

  const normalizedQuery = query.trim().toLowerCase();
  const groups = groupStorePlugins(store).sort((left, right) => left.plugin.displayName.localeCompare(right.plugin.displayName));
  const matching = groups.filter(({ plugin }) => !normalizedQuery || storePluginSearchText(plugin).includes(normalizedQuery));
  // 每一个添加的方法都不是发现，和发现的插件来自哪里。
  const addItems: MenuEntry[] = [
    { label: t("plugins.createWithAi"), icon: <Sparkles size="sm" />, onSelect: createWithAi },
    { label: t("pluginAdd.menu"), icon: <Package size="sm" />, disabled: installing, onSelect: () => openAddDialog() },
    { label: t("plugins.addMcp"), icon: <Server size="sm" />, onSelect: () => { window.location.hash = settingsHash("connections"); } },
    ...(market && market.status !== "off" ? ["separator" as const, { label: t("pluginMarketSettings.open"), icon: <SlidersHorizontal size="sm" />, disabled: installing, onSelect: () => setMarketSettings(true) }] : []),
  ];
  // 导航计数描述已安装的库，并保留搜索时可用。
  const everyProjectIds = new Set(groups.filter(({ plugin }) => plugin.everyProject && storePluginEnabled(plugin))
    .map(({ plugin }) => plugin.id));
  const toUpdate = groups.flatMap(({ plugin }) => {
    const target = updateTarget(plugin);
    return target ? [{ plugin, target }] : [];
  });
  const updateIds = new Set(toUpdate.map(({ plugin }) => plugin.id));
  const workspaces = usePluginWorkspaces();
  const drafts = pluginDrafts(workspaces.sessions ?? [], new Set(groups.map(({ plugin }) => plugin.id)), normalizedQuery);
  const detail = pluginId ? groups.find(group => group.plugin.id === pluginId) : undefined;
  // 草稿没有安装，所以它就在Mine，只要一个链接说它是。
  const tab: PluginsTab = shownTab === "installed" && pluginId && !detail && draftSetupId(pluginId) ? "mine" : shownTab;
  // 安装：安装了所有设备，包括个人的，由更新的，然后是发现的组。矿井：个人的，然后是他们的草稿。每个都用名字。
  const installedGroups = tab === "mine"
    ? [{ id: "mine", title: t("plugins.mineTab"), plugins: matching.filter(({ plugin }) => isMine(plugin)) }].filter((group) => group.plugins.length || drafts.length)
    : [
      { id: "updates", title: t("plugins.groupUpdates"), plugins: matching.filter(({ plugin }) => updateIds.has(plugin.id)) },
      ...DISCOVER_GROUPS.map((id) => ({ id, title: t(`pluginCatalog.sections.${id}`), plugins: matching.filter(({ plugin }) =>
        !updateIds.has(plugin.id) && discoverGroupOf(installedRoleFacts(plugin)) === id) })),
    ].filter((group) => group.plugins.length);
  const listTab: PluginListTab = tab === "mine" ? "mine" : "installed";
  const shownInstalled = installedGroups.flatMap((group) => group.plugins);
  // 一组人不需要标题。
  const groupHeadings = installedGroups.length > 1;

  function updateTarget(plugin: StorePlugin): UpdateTarget | undefined {
    const listed = marketUpdate(plugin, market);
    if (listed) return { source: marketPluginSource(listed), listed };
    const fromSource = sourceUpdate(plugin, market, updates);
    return fromSource && { source: fromSource.source };
  }

  async function updatePlugin(plugin: StorePlugin): Promise<void> {
    if (updateDisabled) return;
    const target = updateTarget(plugin);
    if (!target) return;
    setUpdatedAll(undefined);
    // 检查运行时保留对话框，即使用户打开了另一个插件。
    setOperation({ kind: "card", id: plugin.id });
    try {
      const preview = await installIfNoNewPermissions(target.source);
      if (preview) {
        setOperation({ kind: "card", id: plugin.id, review: { preview, listed: target.listed } });
        return;
      }
      await refreshInstalled();
    } catch (cause) {
      setUpdatedAll({ updated: 0, review: 0, failed: [`${plugin.displayName}: ${updateErrorMessage(cause)}`] });
    }
    setOperation(undefined);
  }

  /** 安装不需要新权限的每个更新。其余保留用于个人审查。 */
  async function updateAll(): Promise<void> {
    if (updateDisabled || normalizedQuery || !toUpdate.length) return;
    setOperation({ kind: "batch" });
    setUpdatedAll(undefined);
    const result = { updated: 0, review: 0, failed: [] as string[] };
    try {
      for (const { plugin, target } of toUpdate) {
        setOperation({ kind: "batch", id: plugin.id });
        try {
          if (await installIfNoNewPermissions(target.source)) result.review += 1;
          else result.updated += 1;
        } catch (cause) {
          result.failed.push(`${plugin.displayName}: ${updateErrorMessage(cause)}`);
        }
      }
      setOperation({ kind: "batch" });
      await refreshInstalled();
      setUpdatedAll(result);
    } finally {
      setOperation(undefined);
    }
  }
  // 发现：区块中的市场。一张卡片打开插件的页面，和安装的页面相同。
  const installedIds = new Set(groups.map(group => group.plugin.id));
  const marketPlugins = market?.plugins ?? [];
  // 一个没有安装的插件有相同的页面，从市场对此的说法来看。
  const linked = pluginId && !detail ? marketPlugins.find(plugin => plugin.id === pluginId) : undefined;
  const page = pluginId;

  // 未安装的草稿在安装中有自己的页面，以插件 ID 运行。回到我的上，上面没有选择任何内容，草稿最后在列出时会重新打开。
  const rememberedDraft = !pluginId && tab === "mine" && lastInstalledId ? draftSetupId(lastInstalledId) : undefined;
  const draftId = pluginId && !detail ? draftSetupId(pluginId)
    : rememberedDraft && workspaces.sessions?.some((session) => session.id === rememberedDraft) ? rememberedDraft : undefined;
  const inInstalled = tab !== "discover" && (!pluginId || Boolean(detail) || Boolean(draftId));
  // 从Discover打开，插件的页面打开卡片，卡片就留在原处。
  const inDialog = Boolean(page) && !inInstalled && tab === "discover";
  // 牌的顺序，打开的一步步。
  const sequence = inDialog ? discoverSequence(marketPlugins, normalizedQuery, shelf) : [];
  const installedSelection = inInstalled && !draftId ? detail ?? shownInstalled.find(({ plugin }) => plugin.id === lastInstalledId) ?? shownInstalled[0] : undefined;
  const selectedId = installedSelection?.plugin.id;
  const selectedDraft = inInstalled && draftId ? workspaces.sessions?.find(session => session.id === draftId) : undefined;
  const showInstalledDetail = Boolean((selectedId || selectedDraft) && (!compact || pluginId));
  const installedListed = installedGroups.length > 0 || showInstalledDetail;
  useEffect(() => {
    if (!inInstalled || !pluginId) return;
    setLastInstalledId(pluginId);
  }, [inInstalled, pluginId]);
  // 保存每个编辑器的草稿和选中的标签，同时隐藏隐藏效果。
  useEffect(() => {
    if (!showInstalledDetail || !selectedId) return;
    setOpened((current) => current.has(selectedId) ? current : new Set([...current, selectedId]));
  }, [showInstalledDetail, selectedId]);
  // 一个插件的自页从它的顶端开始。
  const pageView = Boolean(page && !inInstalled && !inDialog);
  useLayoutEffect(() => {
    if (pageView) pageScroller()?.scrollTo({ top: 0 });
  }, [pageView, pluginId]);
  useLayoutEffect(() => {
    activeRoute.current = pluginId;
    const target = pendingFocus.current;
    if (target === "detail" && pluginId && detailBack.current) {
      detailBack.current.focus();
      pendingFocus.current = undefined;
    } else if (target && target !== "detail" && !pluginId && inventoryRef.current) {
      const row = target === "row" ? inventoryRef.current.querySelector<HTMLButtonElement>('[aria-current="true"]') : null;
      (row ?? headerSearch())?.focus({ preventScroll: true });
      pendingFocus.current = undefined;
    }
  }, [pluginId, compact, query]);

  const pluginMenu = useInstalledPluginMenu({ market, updates, everyProject, busy: updateDisabled, onChanged: reload,
    onUpdate: (plugin) => void updatePlugin(plugin),
    onRemoved: (id) => { if (activeRoute.current === id) showCatalog(); } });

  const editor = (group: StorePluginGroup, embedded: boolean) => <StorePluginDetail key={group.plugin.id} group={group}
    openOn={group.plugin.id === justAdded && needsSetup(group.plugin) ? "settings" : undefined}
    safeMode={safeMode} market={market} updates={updates} installDisabled={updateDisabled} everyProject={everyProject}
    onUpdate={(listed) => openAddDialog({ listed })} onUpdateSource={({ source }) => openAddDialog({ source })}
    onAddAgain={() => openAddDialog()} onChanged={reload}
    onRemoved={() => {
      // 删除一个插件可以在用户选择另一个插件后完成。
      if (activeRoute.current === group.plugin.id) {
        if (embedded && compact) pendingFocus.current = "search";
        showCatalog();
      }
    }} onTry={onTryPlugin}
    onSearch={(keyword) => {
      setQuery(keyword);
      if (!embedded || compact) {
        if (embedded) pendingFocus.current = "search";
        showCatalog();
      } else {
        headerSearch()?.focus();
      }
    }} />;

  const discoverTab = <>
    {/* 主要的指数可能是人物设定的，所以设定的所在就在这里。 */}
    {market?.status === "unavailable" || market?.status === "stale" ? <Alert tone="info" title={t(market.status === "stale" ? "plugins.marketStale" : "plugins.marketUnavailable")}
      action={<Button variant="ghost" size="sm" disabled={installing} onClick={() => setMarketSettings(true)}>{t("pluginMarketSettings.open")}</Button>} /> : null}
    {marketPlugins.length ? <DiscoverView plugins={marketPlugins} installed={installedIds} query={normalizedQuery}
      shelf={shelf} onShelf={setShelf} onOpen={onPluginChange} />
     : <Empty title={t("plugins.nothingToDiscover")} description={t("plugins.browseEmpty")} action={<div className="plugins-empty-actions">
      <Button disabled={installing} icon={<Package size="sm" />} onClick={() => openAddDialog()}>{t("pluginAdd.menu")}</Button>
      <Button icon={<Sparkles size="sm" />} onClick={createWithAi}>{t("plugins.createWithAi")}</Button>
      {/* 没有铁路可以持枪，市场从这里上市的地方也是在这里。 */}
      {market && market.status !== "off" ? <Button variant="ghost" icon={<SlidersHorizontal size="sm" />} disabled={installing} onClick={() => setMarketSettings(true)}>{t("pluginMarketSettings.open")}</Button> : null}
    </div>} />}
  </>;

  const installedTab = <>
    {updatedAll ? <Alert tone={updatedAll.failed.length ? "danger" : updatedAll.review ? "info" : "success"}
      title={[
        updatedAll.updated ? t("plugins.updatedAll", { count: updatedAll.updated }) : "",
        updatedAll.review ? t("plugins.updatesToReview", { count: updatedAll.review }) : "",
        updatedAll.failed.length ? t("plugins.updatesFailed", { count: updatedAll.failed.length }) : "",
      ].filter(Boolean).join(" ")}
      action={<Button variant="ghost" size="sm" onClick={() => setUpdatedAll(undefined)}>{t("common.close")}</Button>}>
      {updatedAll.failed.length ? updatedAll.failed.join("; ") : null}
    </Alert> : null}
    {/* 没有什么可以列举的：面板说它宽度，还有下一步。 */}
    {workspaces.error && !installedListed ? <Alert tone="danger" title={t("pluginBuilder.loadFailed", { error: workspaces.error })} /> : null}
    {!installedListed ? tab === "mine"
      ? <Empty fill title={normalizedQuery ? t("plugins.noMatch") : t("plugins.noneMine")} description={normalizedQuery ? undefined : t("plugins.noneMineHint")}
        action={normalizedQuery ? undefined : <Button icon={<Sparkles size="sm" />} onClick={createWithAi}>{t("plugins.createWithAi")}</Button>} />
      : <Empty fill title={groups.length ? t("plugins.noMatch") : t("plugins.noneInstalled")} action={!groups.length
        ? <Button icon={<Package size="sm" />} onClick={() => setTab("discover")}>{t("plugins.discoverTab")}</Button> : undefined} />
    : null}
    <div className="installed-plugins" data-compact={compact || undefined} hidden={!installedListed}>
      <aside ref={inventoryRef} className="installed-plugin-inventory" aria-label={t(`plugins.${listTab}Tab`)} hidden={compact && showInstalledDetail}>
        {workspaces.error ? <Alert tone="danger" title={t("pluginBuilder.loadFailed", { error: workspaces.error })} /> : null}
        {installedGroups.length ? installedGroups.map((group) => <section key={group.id} className="installed-plugin-group" aria-label={group.title}>
          {groupHeadings || group.id === "updates" ? <div className="installed-plugin-group-head">
            {groupHeadings ? <h2>{group.title}</h2> : null}
            {/* 更新所有更新需要每个更新，所以不要在搜索时隐藏一些。 */}
            {group.id === "updates" && group.plugins.length > 1 && !normalizedQuery ? <Button size="sm" variant="ghost" disabled={updateDisabled}
              icon={operation?.kind === "batch" ? <SpinnerIcon size="sm" /> : <RefreshCw size="sm" />}
              onClick={() => void updateAll()}>{t("plugins.updateAll")}</Button> : null}
          </div> : null}
          <ul className="installed-plugin-list">
            {group.plugins.map((plugin) => <StorePluginRow key={plugin.plugin.id}
              group={plugin} market={market} updates={updates} selected={plugin.plugin.id === selectedId}
              showEveryProject={everyProjectIds.has(plugin.plugin.id)}
              updating={operation?.kind !== "dialog" && operation?.id === plugin.plugin.id} updateDisabled={updateDisabled}
              menu={pluginMenu.menuFor(plugin)}
              onUpdate={() => void updatePlugin(plugin.plugin)} onOpen={() => {
                if (compact) pendingFocus.current = "detail";
                onPluginChange(plugin.plugin.id, listTab);
              }} />)}
            {group.id === "mine" ? drafts.map((session) => <PluginDraftRow key={session.id} session={session}
              selected={session.id === selectedDraft?.id} onOpen={() => {
                if (compact) pendingFocus.current = "detail";
                onPluginChange(draftPlugin(session.id), "mine");
              }} onDeleted={() => draftDeleted(session.id)} onError={(cause) => setError(errorMessage(cause))} />) : null}
          </ul>
        </section>)
          : null}
      </aside>
      <section className="installed-plugin-editor" aria-label={t("plugins.detailPane")} hidden={!showInstalledDetail}>
        {compact && showInstalledDetail ? <Button ref={detailBack} size="sm" variant="ghost" icon={<ChevronLeft size="sm" />} onClick={() => {
          pendingFocus.current = "row";
          showCatalog();
        }}>{t(`plugins.${listTab}Tab`)}</Button> : null}
        {groups.filter(({ plugin }) => opened.has(plugin.id) || (showInstalledDetail && plugin.id === selectedId)).map((group) => <Activity
          key={group.plugin.id} mode={showInstalledDetail && group.plugin.id === selectedId ? "visible" : "hidden"}>
          <div className="installed-plugin-document">{editor(group, true)}</div>
        </Activity>)}
        {selectedDraft && showInstalledDetail ? <div className="installed-plugin-document"><PluginDraftPage key={selectedDraft.id} session={selectedDraft}
          onDeleted={() => draftDeleted(selectedDraft.id)} onError={(cause) => setError(errorMessage(cause))} /></div> : null}
      </section>
    </div>
  </>;

  const pageError = error ?? everyProject.error ?? pluginMenu.error;
  // 只有插件自己的页面读取的宽度很窄；卡片和插件旁边的列表会拓宽。
  const ownPage = Boolean(page && !inInstalled && !inDialog);
  // 插件旁边的列表会占用窗口的高度，并且每个滚动片会自己滚动。
  const besideList = phase === "ready" && inInstalled && installedListed;
  return <section ref={pageRef} className={`plugins-page${ownPage ? "" : " page-wide"}${besideList ? " is-split" : ""}`}>
    {safeMode ? <div className="plugins-safe-mode"><Alert tone="danger" title={t("pluginSafeMode.title")} action={runtimeService
      ? <Button size="sm" onClick={() => restart(false)}>{t("pluginSafeMode.restartNormally")}</Button> : undefined}>
      {t("pluginSafeMode.hint")}
    </Alert></div> : null}
    {phase === "ready" && pageError ? <Alert tone="danger" title={pageError} /> : null}
    {ownPage ? <>
      <div className="plugins-back">
        <Button variant="ghost" icon={<ChevronLeft size="sm" />} onClick={showCatalog}>{t("plugins.title")}</Button>
      </div>
      {pluginPage()}
    </> : <>
      <SidebarPageHeader title={t("plugins.title")} lead={<Tabs<PluginsTab> variant="pills" label={t("plugins.title")} value={tab} onChange={setTab} tabs={[
        { value: "discover", label: t("plugins.discoverTab") },
        { value: "installed", label: t("plugins.installedTab"), attention: toUpdate.length ? t("plugins.updatesAvailable") : undefined },
        { value: "mine", label: t("plugins.mineTab"), attention: toUpdate.some(({ plugin }) => isMine(plugin)) ? t("plugins.updatesAvailable") : undefined },
      ]} />} actions={<div className="plugins-toolbar">
        {/* 搜索打开的标签。 */}
        <SearchInput value={query} onChange={search} placeholder={t(tab === "installed" ? "plugins.searchInstalled" : tab === "mine" ? "plugins.searchMine" : "plugins.search")} label={t("plugins.searchLabel")} />
        <DropdownMenu placement="bottom-end" items={addItems} trigger={(props) => (
          <Button {...props} variant="primary" icon={<CirclePlus size="sm" />}>{t("plugins.add")}</Button>
        )} />
      </div>} />
      <div className="plugins-panel" role="tabpanel" aria-label={t(`plugins.${tab}Tab`)}>
        {phase === "loading" ? <PluginState>{t("plugins.loading")}</PluginState> : null}
        {phase === "error" ? <PluginError message={error} onRetry={() => void load()} /> : null}
        {phase === "ready" && tab === "discover" ? discoverTab : null}
        {phase === "ready" && (inInstalled || opened.size > 0) ? <Activity mode={inInstalled ? "visible" : "hidden"}>
          <div className="installed-plugin-workspace">{installedTab}</div>
        </Activity> : null}
      </div>
    </>}
    {/* 一个打开的插件的页面在加载时会自述，在服务重新连接时会保留其中的键入，由插件键入，所以每个插件都打开顶部。 */}
    {inDialog && pluginId ? <DiscoverDialog key={pluginId} label={(detail?.plugin ?? linked)?.displayName ?? t("plugins.detailPane")}
      position={sequence.indexOf(pluginId)} total={sequence.length} onStep={(by) => {
        const next = sequence[sequence.indexOf(pluginId) + by];
        if (next) onPluginChange(next);
      }} onClose={showCatalog}>{pluginPage()}</DiscoverDialog> : null}
    {pluginMenu.dialogs}
    {marketSettings ? <PluginMarketSourcesDialog sources={market?.sources} onClose={() => setMarketSettings(false)} onSaved={readMarket} /> : null}
    {dialog ? <PluginAddDialog {...dialog} onClose={() => setOperation(undefined)} onAdded={installedFromDialog} /> : null}
  </section>;

  function pageScroller(): HTMLElement | null | undefined {
    return pageRef.current?.closest<HTMLElement>(".sidebar-page");
  }

  function headerSearch(): HTMLInputElement | null | undefined {
    return pageRef.current?.querySelector<HTMLInputElement>('.plugins-toolbar input[type="search"]');
  }

  /** 打开插件的页面，是否安装。 */
  function pluginPage(): ReactNode {
    return detail
      ? editor(detail, false)
      : linked ? <MarketPluginPage key={linked.id} plugin={linked} getDisabled={installing} onGet={() => openAddDialog({ listed: linked })}
        // 一个关键词搜索整个市场，不只是它打开的一节。
        onSearch={(keyword) => { setShelf("all"); setQuery(keyword); pageScroller()?.scrollTo({ top: 0 }); showDiscover(); }} />
      : phase === "loading" || !market ? <PluginState>{t("plugins.loadingPlugin")}</PluginState>
        : error ? <PluginError message={error} onRetry={() => { readMarket(); void load(); }} />
        // 既不安装也不列出：重试找不到，浏览可能会找到意思。
        : <div className="plugins-error-state">
          <Empty fill icon={<Package size="md" />} title={t("pluginStore.notFound")} description={t("pluginStore.notFoundHint")}
            action={<Button onClick={showDiscover}>{t("pluginStore.browse")}</Button>} />
        </div>;
  }

  function showDiscover(): void {
    showTab("discover");
    if (onTabChange) onTabChange("discover");
    else onPluginChange();
  }

  function showCatalog(): void {
    // 回到标签上，插件是从打开的。
    if (onTabChange) onTabChange(tab);
    else onPluginChange();
  }
}

/** 插件在工作前是否要某个东西：一个键，或者一个它不能没有的设置。 */
function needsSetup(plugin: StorePlugin): boolean {
  return plugin.adds.modelProviders.length > 0 || plugin.settings.some((field) => field.required || field.type === "secret");
}

/** 开页多时会接回守护进程市场读到的。 */
const MARKET_READ_MS = 2 * 60_000;

function PluginState({ children }: { children: ReactNode }): ReactNode {
  return <div className="plugins-state"><Spinner size={14} label={typeof children === "string" ? children : undefined} />{children}</div>;
}

/** 页面无法加载：与社区项目和项目相同的失败状态。 */
function PluginError({ message, onRetry }: { message?: string; onRetry: () => void }): ReactNode {
  return <div className="plugins-error-state">
    <Empty fill tone="error" icon={<TriangleAlert size="md" />} title={message ?? t("common.somethingWrong")}
      action={<Button onClick={onRetry}>{t("common.retry")}</Button>} />
  </div>;
}

type AddDialogOptions = { listed?: MarketPlugin; source?: PluginAddSource; preview?: PluginAddPreview };
type InstallOperation =
  | { kind: "dialog"; options: AddDialogOptions }
  | { kind: "card"; id: string; review?: AddDialogOptions }
  | { kind: "batch"; id?: string };
type UpdateTarget = { source: PluginAddSource; listed?: MarketPlugin };

async function installIfNoNewPermissions(source: PluginAddSource): Promise<PluginAddPreview | undefined> {
  const preview = await inspectAddedPlugin(source);
  if (!preview.source || preview.newAsks?.length !== 0) return preview;
  await addPlugin(preview.source, preview.digest);
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : t("common.somethingWrong");
}

function updateErrorMessage(cause: unknown): string {
  if (cause instanceof ApiError) {
    if (cause.code === "needs-app-update") return t("pluginAdd.needsAppUpdate");
    if (cause.code === "needs-plugin-update") return t("pluginAdd.needsPluginUpdate");
  }
  return errorMessage(cause);
}

/** 如何决定一个已安装的插件的发现组，从它的表单添加的。 */
function installedRoleFacts(plugin: StorePlugin): PluginRoleFacts {
  const { adds } = plugin;
  return { categories: plugin.categories ?? [], adds: {
    projectTypes: adds.projectTypes.length, agents: adds.agents.length, providers: adds.modelProviders.length,
    panels: adds.panels.length, commands: adds.commands.length, mcpServers: adds.mcpServers.length,
    tools: adds.tools, skills: adds.skills, hooks: adds.hooks?.length ?? 0, instructions: adds.instructions ? 1 : 0,
  } };
}
