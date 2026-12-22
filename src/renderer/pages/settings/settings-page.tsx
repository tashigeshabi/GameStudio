import { appName, brand } from "@/shared/config/index.js";
import { useEffect, useState, type ReactNode } from "react";
import { ArrowLeft, Cloud, ExternalLink, Globe2, MessageCircle } from "@/renderer/icons.js";
import githubMark from "@lobehub/icons-static-svg/icons/github.svg";
import { useAuth } from "@/renderer/features/auth/auth.js";
import { ModelsSettings, type ModelsView, type ProvidersLink } from "./models-settings.js";
import { AgentsSettings } from "./agents-settings.js";
import { PageFrame } from "@/renderer/layouts/page-frame.js";
import type { SettingsSection } from "@/renderer/app/routes.js";
import { UserAvatar } from "@/renderer/features/auth/user-avatar.js";
import { BrandLogo } from "@/renderer/components/brand-logo.js";
import { WindowDragRegion } from "@/renderer/layouts/window-drag-region.js";
import { installingText, useDesktopUpdate } from "@/renderer/hooks/use-desktop-update.js";
import { SETTINGS_NAV as NAV } from "./settings-sections.js";
import {
  readAppearance, readChatFont, readPalette, readPluginTheme, readZoom,
  setAppearance as persistAppearance, setChatFont, setPalette, setPluginTheme, setZoom,
  ZOOM_LEVELS, type Appearance, type ChatFont, type Palette,
} from "@/renderer/app/appearance.js";
import type { PluginTheme } from "@/shared/plugins/plugins.js";
import { ConnectionsSettings } from "./connections-settings.js";
import { WebSearchSettingsPanel } from "./web-search-settings.js";
import { NetworkSettingsPanel } from "./network-settings.js";
import { ExternalAgentsSettings } from "./external-agents-settings.js";
import { readNotificationSettings, setNotificationSettings, useNotificationPermission, type NotificationSettings as NotificationPreferences } from "@/renderer/features/agent/agent-notifications.js";
import { readLanguagePreference, setLanguagePreference, t, type LanguagePreference } from "@/renderer/i18n.js";
import { ChangelogPanel } from "@/renderer/components/changelog-panel.js";
import { ApiError, exportDiagnostics, getProjectLocation, listPluginThemes, setProjectLocation } from "@/renderer/api/api.js";
import { accountNameProblem, normalizeAccountName } from "@/shared/utils/account-names.js";
import { readGeneralPreferences, setGeneralPreference, type GeneralPreferences } from "./general-preferences.js";
import { Badge, Button, Dialog, Disclosure, Field, Input, Progress, SegmentedControl, Select, Spinner, Switch, Tooltip } from "@/renderer/ui/index.js";
import { SettingsGroup, SettingsNote, SettingsRow } from "./settings-parts.js";
import { FileHistoryAutoClear } from "@/renderer/features/project/project-file-history.js";
import { ExternalLinkFallback, useExternalLink } from "@/renderer/utils/external-link.js";
import { TokenUsage } from "@/renderer/features/account/usage-stats.js";
import "./settings.css";
import { SystemThemePreview, ThemePreview } from "./theme-preview.js";
import { readUsageDataEnabled, setUsageDataEnabled } from "@/renderer/utils/analytics.js";

const BILLING_DASHBOARD_URL = "https://account.ohmygame.ai/account/billing";
/** 账号网站打开了登录方法列表，其中 GitHub 和Google连接。 */
const SIGN_IN_METHODS_URL = "https://account.ohmygame.ai/?open=sign-in-methods";
const LANGUAGE_OPTIONS: readonly { value: LanguagePreference; label: string }[] = [
  { value: "system", label: t("settings.appearance.system") },
  // 语言名称保留在自己的语言中，以便人们能够找到自己的语言。
  { value: "en", label: "English" },
  { value: "zh-CN", label: "简体中文" },
];

export function SettingsPage({ section, agent, providersLink, onSectionChange, onLeave, onOpenOnboarding }: {
  section: SettingsSection;
  /** 智能体在智能体（`#/settings/agents/<id>`）下自己的页面。 */
  agent?: string;
  /** 供应商过滤到它是什么（`#/settings/providers?kind=<kind>`）。 */
  providersLink?: ProvidersLink;
  onSectionChange: (section: SettingsSection, agent?: string) => void;
  /** 回到页面设置是从打开的。 */
  onLeave: () => void;
  onOpenOnboarding?: () => void;
}) {
  const [modelsView, setModelsView] = useState<ModelsView>({ page: "providers" });

  function chooseSection(next: SettingsSection): void {
    if (next === "providers") setModelsView({ page: "providers" });
    onSectionChange(next);
  }

  // 比林从列表中隐藏，但仍回答其链接。
  const current = NAV.flatMap((group) => group.items).find((item) => item.section === section)
    ?? (section === "billing" ? { label: t("settings.nav.billing") } : undefined);
  // 细节页带有自己的后页头，因此该节标题步数为边。
  const inDetail = (section === "agents" && Boolean(agent)) || (section === "providers" && modelsView.page === "provider");
  return (
    // 设置将窗口作为自己的位置：其侧边栏所在的路段，以及返回它们上方的路段。
    <PageFrame aside={
      <nav className="settings-nav" aria-label={t("settings.nav.label")}>
        <button type="button" className="settings-nav-back" onClick={onLeave}>
          <ArrowLeft size="sm" />
          <span>{t("navigation.backToApp")}</span>
        </button>
        {NAV.map((group, index) => (
          <div className="settings-nav-group" key={index}>
            {group.heading ? <div className="settings-nav-heading">{group.heading}</div> : null}
            {group.items.map((item) => {
              const Icon = item.icon;
              const active = section === item.section;
              return (
                <button className={`settings-nav-item${active ? " is-current" : ""}`} type="button" aria-current={active ? "page" : undefined} onClick={() => chooseSection(item.section)} key={item.section}>
                  <Icon size={16} />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        ))}
      </nav>
    }>
      <main className="settings-scroll">
        <WindowDragRegion />
        <div className="settings-body">
          {!inDetail && current ? (
            <header className="settings-head">
              <h1>{current.label}</h1>
            </header>
          ) : null}
          {section === "general" ? <GeneralSettings /> : null}
          {section === "appearance" ? <AppearanceSettings /> : null}
          {section === "account" ? <AccountSettings /> : null}
          {section === "billing" ? <BillingSettings /> : null}
          {section === "providers" ? <ModelsSettings view={modelsView} link={providersLink} onViewChange={setModelsView} onOpenAgents={(agent) => onSectionChange("agents", agent)} /> : null}
          {section === "agents" ? <AgentsSettings agent={agent} onOpen={(id) => onSectionChange("agents", id)} onBack={() => onSectionChange("agents")} onOpenSection={chooseSection} /> : null}
          {section === "web-search" ? <WebSearchSettingsPanel /> : null}
          {section === "usage" ? <TokenUsage /> : null}
          {section === "network" ? <NetworkSettingsPanel /> : null}
          {section === "connections" ? <ConnectionsSettings /> : null}
          {section === "mcp-server" ? <ExternalAgentsSettings /> : null}
          {section === "about" ? <AboutSettings onOpenNetwork={() => chooseSection("network")} onOpenOnboarding={onOpenOnboarding} /> : null}
        </div>
      </main>
    </PageFrame>
  );
}

// ---------- 常规 ----------

function GeneralSettings() {
  const [language, updateLanguage] = useState<LanguagePreference>(readLanguagePreference);
  const [preferences, updatePreferences] = useState<GeneralPreferences>(readGeneralPreferences);
  const desktop = Boolean(window.ohMyGameDesktop);
  const mod = window.ohMyGameDesktop?.platform === "darwin" || navigator.platform.toLowerCase().includes("mac") ? "⌘" : "Ctrl";
  function change<K extends keyof GeneralPreferences>(key: K, value: GeneralPreferences[K]): void {
    setGeneralPreference(key, value);
    updatePreferences((current) => ({ ...current, [key]: value }));
  }
  return (
    <>
      <SettingsGroup>
        <SettingsRow title={t("settings.general.openTo")}>
          <Select size="sm" label={t("settings.general.openTo")} value={preferences.openTo} onChange={(value) => change("openTo", value)} options={[
            { value: "home", label: t("settings.general.openToHome") },
            { value: "last", label: t("settings.general.openToLast") },
          ]} />
        </SettingsRow>
        <SettingsRow title={t("settings.appearance.language")} description={t("settings.general.languageHint")}>
          <Select size="sm" label={t("settings.appearance.languageLabel")} options={LANGUAGE_OPTIONS} value={language} onChange={(next) => {
            updateLanguage(next);
            setLanguagePreference(next);
          }} />
        </SettingsRow>
        <ProjectLocationRow />
      </SettingsGroup>
      <SettingsGroup title={t("settings.general.conversation")}>
        <SettingsRow title={t("settings.general.sendKey")} description={preferences.sendKey === "enter" ? t("settings.general.sendEnterHint") : t("settings.general.sendModEnterHint", { mod })}>
          <SegmentedControl size="sm" label={t("settings.general.sendKey")} value={preferences.sendKey} onChange={(value) => change("sendKey", value)} options={[
            { value: "enter", label: "Enter" },
            { value: "mod-enter", label: `${mod} Enter` },
          ]} />
        </SettingsRow>
      </SettingsGroup>
      <SettingsGroup title={t("projectFileHistory.title")}>
        <FileHistoryAutoClear />
      </SettingsGroup>
      <SettingsGroup title={t("settings.general.notifications")}>
        {window.ohMyGameDesktop?.notifications ? <DesktopNotificationRow /> : <SettingsRow title={t("settings.general.runNotifications")} description={t("settings.general.runNotificationsHint")}>
          <Switch label={t("settings.general.runNotifications")} checked={preferences.runNotifications} onChange={(value) => change("runNotifications", value)} />
        </SettingsRow>}
        <SettingsRow title={t("settings.general.runSound")}>
          <Switch label={t("settings.general.runSound")} checked={preferences.runSound} onChange={(value) => change("runSound", value)} />
        </SettingsRow>
      </SettingsGroup>
      {desktop ? (
        <SettingsGroup title={t("settings.general.system")}>
          {window.ohMyGameDesktop?.backgroundRunning ? <BackgroundRunningRow /> : null}
          {window.ohMyGameDesktop?.gpuFallback ? <GpuFallbackRow /> : null}
          <SettingsRow title={t("settings.general.keepAwake")} description={t("settings.general.keepAwakeHint")}>
            <Switch label={t("settings.general.keepAwake")} checked={preferences.keepAwake} onChange={(value) => change("keepAwake", value)} />
          </SettingsRow>
          {window.ohMyGameDesktop?.updates?.setAutomatic ? (
            <SettingsRow title={t("settings.general.autoUpdate")} description={t("settings.general.autoUpdateHint")}>
              <Switch label={t("settings.general.autoUpdate")} checked={preferences.autoUpdate} onChange={(value) => change("autoUpdate", value)} />
            </SettingsRow>
          ) : null}
        </SettingsGroup>
      ) : null}
    </>
  );
}

/** 桌面拥有此偏好，因此在渲染器打开前可以使用。 */
function BackgroundRunningRow() {
  const bridge = window.ohMyGameDesktop!.backgroundRunning!;
  const [enabled, setEnabled] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    let active = true;
    void bridge.get().then((value) => {
      if (active) { setEnabled(value); setLoaded(true); }
    }, (cause: unknown) => { if (active) setError(String(cause)); });
    return () => { active = false; };
  }, [bridge]);
  async function change(value: boolean) {
    setBusy(true);
    setError(undefined);
    try { setEnabled(await bridge.set(value)); }
    catch (cause) { setError(String(cause)); }
    finally { setBusy(false); }
  }
  return <>
    <SettingsRow title={t("settings.general.backgroundRunning")} description={t(window.ohMyGameDesktop?.platform === "win32" ? "settings.general.backgroundRunningWindowsHint" : "settings.general.backgroundRunningMacHint")}>
      <Switch label={t("settings.general.backgroundRunning")} checked={enabled} disabled={!loaded || busy} onChange={(value) => { void change(value); }} />
    </SettingsRow>
    {error ? <SettingsNote tone="danger">{error}</SettingsNote> : null}
  </>;
}

/** 硬件加速，当 GPU 进程持续崩溃时桌面会关闭它自己。 */
function GpuFallbackRow() {
  const bridge = window.ohMyGameDesktop!.gpuFallback!;
  const [disabled, setDisabled] = useState<boolean>();
  const [turnedOn, setTurnedOn] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    let active = true;
    void bridge.get().then((value) => { if (active) setDisabled(value.disabled); }, (cause: unknown) => { if (active) setError(String(cause)); });
    return () => { active = false; };
  }, [bridge]);
  async function change(disabled: boolean) {
    setError(undefined);
    try { setDisabled((await bridge.set(disabled)).disabled); setTurnedOn(true); }
    catch (cause) { setError(String(cause)); }
  }
  if (disabled === undefined && error === undefined) return null;
  return <>
    {disabled ? (
      <SettingsRow title={t("settings.general.hardwareAcceleration")} description={t("settings.general.hardwareAccelerationOffHint")}>
        <Button size="sm" onClick={() => { void change(false); }}>{t("settings.general.hardwareAccelerationTurnOn")}</Button>
      </SettingsRow>
    ) : null}
    {turnedOn && disabled === false ? (
      <SettingsRow title={t("settings.general.hardwareAcceleration")} description={t("settings.general.hardwareAccelerationRestartHint")}>
        <Button size="sm" onClick={() => { void window.ohMyGameDesktop?.restartApp?.(); }}>{t("settings.general.hardwareRestartNow")}</Button>
      </SettingsRow>
    ) : null}
    {error ? <SettingsNote tone="danger">{error}</SettingsNote> : null}
  </>;
}

/** 新建项目时，无法为它们选择目录。 */
function ProjectLocationRow() {
  const [location, setLocation] = useState<string>();
  const [storage, setStorage] = useState<string>();
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const choose = window.ohMyGameDesktop?.selectProjectDirectory;
  useEffect(() => {
    let active = true;
    void getProjectLocation()
      .then((value) => { if (active) { setLocation(value.location); setStorage(value.storage); setLoaded(true); } })
      .catch((cause) => { if (active) setError(errorMessage(cause)); });
    return () => { active = false; };
  }, []);
  async function save(next: string | undefined): Promise<void> {
    setBusy(true);
    setError(undefined);
    try {
      const saved = await setProjectLocation(next);
      setLocation(saved.location);
      setStorage(saved.storage);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }
  async function pick(): Promise<void> {
    const selected = await choose?.();
    if (selected) await save(selected);
  }
  return (
    <>
      <SettingsRow title={t("settings.general.projectLocation")}>
        {loaded ? <span className="settings-mono settings-muted settings-location" title={location ?? storage}><bdi>{location ?? storage ?? t("settings.general.projectLocationDefault")}</bdi></span> : null}
        {location ? <Button size="sm" variant="ghost" disabled={busy} onClick={() => void save(undefined)}>{t("settings.general.projectLocationReset")}</Button> : null}
        {choose ? <Button size="sm" disabled={busy || !loaded} onClick={() => void pick()}>{t("settings.general.projectLocationChange")}</Button> : null}
      </SettingsRow>
      {error ? <div className="settings-pad"><SettingsNote tone="danger">{error}</SettingsNote></div> : null}
    </>
  );
}

// ---------- 通知 ----------

/** 桌面应用的系统通知，一般在完成声音旁边。 */
function DesktopNotificationRow() {
  const [notifications, updateNotifications] = useState<NotificationPreferences>(readNotificationSettings);
  const [permission, setPermission] = useNotificationPermission();
  const desktop = window.ohMyGameDesktop?.notifications;

  function changeEnabled(enabled: boolean): void {
    const next = { ...notifications, enabled };
    updateNotifications(next);
    setNotificationSettings(next);
    // 打开它们是问 macOS 的时刻，而它还没有问。
    if (enabled && permission === "not-determined" && desktop) void desktop.requestPermission().then(setPermission, () => undefined);
  }

  return (
    <>
      <SettingsRow title={t("settings.notifications.enabled")} description={t("settings.notifications.enabledDescription")}>
        <Switch label={t("settings.notifications.enabled")} checked={notifications.enabled} onChange={changeEnabled} />
      </SettingsRow>
      {notifications.enabled && permission === "denied" ? (
        <div className="settings-pad">
          <SettingsNote role="status">
            {t("settings.notifications.blocked")}{" "}
            <Button size="sm" variant="ghost" onClick={() => void desktop?.openSettings()}>{t("settings.notifications.openSystemSettings")}</Button>
          </SettingsNote>
        </div>
      ) : null}
    </>
  );
}

// ---------- 外观 ----------

function ThemeTile({ selected, label, description, onSelect, children }: {
  selected: boolean;
  label: string;
  description?: string;
  onSelect: () => void;
  children: ReactNode;
}) {
  return (
    <button type="button" role="radio" aria-checked={selected} className={`theme-tile${selected ? " is-selected" : ""}`} onClick={onSelect}>
      {children}
      <span>{label}{description ? <small>{description}</small> : null}</span>
    </button>
  );
}

function AppearanceSettings() {
  const [appearance, updateAppearance] = useState<Appearance>(readAppearance);
  const [palette, updatePalette] = useState<Palette>(readPalette);
  const [pluginTheme, updatePluginTheme] = useState<PluginTheme | undefined>(readPluginTheme);
  const [pluginThemes, setPluginThemes] = useState<PluginTheme[]>([]);
  const [chatFont, updateChatFont] = useState<ChatFont>(readChatFont);
  const [zoom, updateZoom] = useState(readZoom);
  useEffect(() => {
    let current = true;
    void listPluginThemes().then((themes) => { if (current) setPluginThemes(themes); }, () => undefined);
    // 查看 QQ 放大和放大打开时更改缩放。
    const onResize = () => updateZoom(readZoom());
    window.addEventListener("resize", onResize);
    return () => {
      current = false;
      window.removeEventListener("resize", onResize);
    };
  }, []);
  // 从菜单中缩放的图可以坐落在所列菜单之间；它代替它所环绕的图。
  const percent = (value: number) => `${Math.round(value * 100)}%`;
  const zoomOptions = [...ZOOM_LEVELS.filter((value) => !zoom || percent(value) !== percent(zoom)), ...(zoom ? [zoom] : [])]
    .sort((a, b) => a - b).map((value) => ({ value: String(value), label: percent(value) }));
  const mac = window.ohMyGameDesktop?.platform === "darwin";
  const system = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  const shown = appearance === "system" ? system : appearance;
  const themes: Appearance[] = ["system", "light", "dark"];
  const palettes: Palette[] = ["neutral", "warm", "contrast"];
  return (
    <>
      <SettingsGroup title={t("settings.appearance.theme")} bare>
        <div className="theme-tiles" role="radiogroup" aria-label={t("settings.appearance.theme")}>
          {themes.map((value) => (
            <ThemeTile key={value} selected={appearance === value} label={t(`settings.appearance.${value}`)} onSelect={() => {
              updateAppearance(value);
              persistAppearance(value);
            }}>
              {value === "system" ? (
                <SystemThemePreview palette={palette} theme={pluginTheme} />
              ) : <ThemePreview appearance={value} palette={palette} theme={pluginTheme} />}
            </ThemeTile>
          ))}
        </div>
      </SettingsGroup>
      <SettingsGroup title={t("settings.appearance.palette")} description={t("settings.appearance.paletteHint")} bare>
        <div className="theme-tiles" role="radiogroup" aria-label={t("settings.appearance.palette")}>
          {palettes.map((value) => (
            <ThemeTile key={value} selected={!pluginTheme && palette === value} label={t(`settings.appearance.palettes.${value}`)} description={t(`settings.appearance.palettes.${value}Hint`)} onSelect={() => {
              updatePalette(value);
              updatePluginTheme(undefined);
              setPalette(value);
            }}>
              <ThemePreview appearance={shown} palette={value} />
            </ThemeTile>
          ))}
          {/* 插件的主题，覆盖中性灰色。 */}
          {pluginThemes.map((theme) => (
            <ThemeTile key={theme.id} selected={pluginTheme?.id === theme.id} label={theme.title} description={t("settings.appearance.pluginTheme", { plugin: theme.plugin })} onSelect={() => {
              updatePalette("neutral");
              updatePluginTheme(theme);
              setPluginTheme(theme);
            }}>
              <ThemePreview appearance={shown} palette="neutral" theme={theme} />
            </ThemeTile>
          ))}
        </div>
      </SettingsGroup>
      <SettingsGroup title={t("settings.appearance.display")}>
        {zoom ? (
          <SettingsRow title={t("settings.appearance.zoom")} description={t("settings.appearance.zoomHint", { zoomIn: mac ? "⌘+" : "Ctrl+=", zoomOut: mac ? "⌘−" : "Ctrl+−" })}>
            <Select<string> size="sm" label={t("settings.appearance.zoom")} options={zoomOptions} value={String(zoom)} onChange={(next) => {
              updateZoom(Number(next));
              setZoom(Number(next));
            }} />
          </SettingsRow>
        ) : null}
        <SettingsRow title={t("settings.appearance.chatFont")} description={<span className={`font-sample${chatFont === "serif" ? " is-serif" : ""}`}>{t("settings.appearance.chatFontSample")}</span>}>
          <SegmentedControl size="sm" label={t("settings.appearance.chatFont")} value={chatFont} onChange={(next) => {
            updateChatFont(next);
            setChatFont(next);
          }} options={[
            { value: "sans", label: t("settings.appearance.fontDefault") },
            { value: "serif", label: t("settings.appearance.fontSerif") },
          ]} />
        </SettingsRow>
      </SettingsGroup>
    </>
  );
}

// ---------- 账户和记账 ----------

function AccountSettings() {
  const auth = useAuth();
  const link = useExternalLink();
  const [error, setError] = useState<string>();
  const [renaming, setRenaming] = useState(false);
  if (auth.state.status !== "signed-in") {
    const loading = auth.state.status === "loading";
    return (
      <SettingsGroup>
        <SettingsRow title={loading ? t("settings.account.loading") : t("settings.account.signedOut")} description={t("settings.account.signedOutHint")}>
          <Button variant="primary" disabled={loading} onClick={auth.openSignIn}>{t("common.signIn")}</Button>
        </SettingsRow>
      </SettingsGroup>
    );
  }
  const { user } = auth.state;
  return (
    <>
      <SettingsGroup>
        <div className="settings-identity">
          <UserAvatar className="settings-avatar" name={user.name} avatarUrl={user.avatarUrl} />
          <div className="settings-identity-text">
            <strong>{user.name}</strong>
            <span>{user.email ? t("settings.account.signedInWith", { email: user.email }) : t("settings.account.signedInAs")}</span>
          </div>
          {auth.rename ? <Button onClick={() => setRenaming(true)}>{t("settings.account.changeName")}</Button> : null}
          <Button onClick={() => void auth.signOut().catch((cause) => setError(errorMessage(cause)))}>{t("common.signOut")}</Button>
        </div>
        <SettingsRow title={t("settings.account.signInMethods")} description={t("settings.account.signInMethodsHint")}>
          <Button icon={<ExternalLink size="sm" />} onClick={() => void link.open(SIGN_IN_METHODS_URL)}>{t("settings.account.manage")}</Button>
        </SettingsRow>
        <ExternalLinkFallback url={link.failedUrl} />
      </SettingsGroup>
      {error ? <SettingsNote tone="danger">{error}</SettingsNote> : null}
      {renaming && auth.rename ? <RenameAccountDialog name={user.name} onRename={auth.rename} onClose={() => setRenaming(false)} /> : null}
    </>
  );
}

const NAME_PROBLEMS = {
  long: "settings.account.nameLong",
  characters: "settings.account.nameCharacters",
  reserved: "settings.account.nameReserved",
} as const;

/** 更改账户名称，云保持，社区和游戏显示。 */
function RenameAccountDialog({ name, onRename, onClose }: { name: string; onRename: (name: string) => Promise<void>; onClose: () => void }) {
  const [value, setValue] = useState(name);
  const [failure, setFailure] = useState<string>();
  const [busy, setBusy] = useState(false);
  const next = normalizeAccountName(value);
  const problem = accountNameProblem(next);
  const error = problem && problem !== "empty" ? t(NAME_PROBLEMS[problem]) : failure;
  async function save() {
    if (problem || busy) return;
    if (next === name) return onClose();
    setBusy(true);
    setFailure(undefined);
    try {
      await onRename(next);
      onClose();
    } catch (cause) {
      setFailure(cause instanceof ApiError && cause.code === "rate_limited" ? t("settings.account.nameRateLimited") : errorMessage(cause));
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      size="sm"
      onClose={() => { if (!busy) onClose(); }}
      title={t("settings.account.changeName")}
      footer={<>
        <Button onClick={onClose} disabled={busy}>{t("common.cancel")}</Button>
        <Button variant="primary" type="submit" form="rename-account" disabled={busy || Boolean(problem)}>{t("common.save")}</Button>
      </>}
    >
      <form id="rename-account" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <Field label={t("settings.account.name")} hint={t("settings.account.nameHint")} error={error}>
          {(props) => <Input {...props} autoFocus maxLength={64} autoComplete="nickname" value={value}
            onChange={(event) => { setValue(event.target.value); setFailure(undefined); }} />}
        </Field>
      </form>
    </Dialog>
  );
}

function BillingSettings() {
  const link = useExternalLink();
  return (
    <SettingsGroup>
      <SettingsRow title={t("settings.billing.title")} description={t("settings.billing.description")}>
        <Button icon={<ExternalLink size="sm" />} onClick={() => void link.open(BILLING_DASHBOARD_URL)}>{t("settings.billing.open")}</Button>
      </SettingsRow>
      <ExternalLinkFallback url={link.failedUrl} />
    </SettingsGroup>
  );
}

// ---------- 大约 ----------

const PROJECT_LINKS = [
  ...(brand.links.documentation ? [{ href: brand.links.documentation, title: () => t("settings.about.documentation"), icon: <Globe2 size="md" aria-hidden="true" /> }] : []),
  ...(brand.links.privacyPolicy ? [{ href: brand.links.privacyPolicy, title: () => t("settings.about.privacyPolicy"), icon: <Globe2 size="md" aria-hidden="true" /> }] : []),
  { href: "https://github.com/WhiteTowerAI/ohmygame", title: () => "GitHub", icon: <span className="settings-about-github" aria-hidden="true" style={{ maskImage: `url("${githubMark}")` }} /> },
  { href: brand.links.website || "https://ohmygame.ai", title: () => t("settings.about.website"), icon: <Globe2 size="md" aria-hidden="true" /> },
  { href: brand.links.feedback || "https://github.com/WhiteTowerAI/ohmygame/issues", title: () => t("settings.about.reportIssue"), icon: <MessageCircle size="md" aria-hidden="true" /> },
];

/** 以许可证为应用船进行艺术设计；Solar的 CC BY 4.0需要这种信用。 */
const CREDITS = [
  { href: "https://github.com/480-Design/Solar-Icon-Set", title: () => t("settings.about.solarIcons"), licence: "CC BY 4.0" },
  { href: "https://github.com/Nieobie/game-icon-pack", title: () => t("settings.about.gameIcons"), licence: "CC0 1.0" },
];

function AboutSettings({ onOpenNetwork, onOpenOnboarding }: { onOpenNetwork: () => void; onOpenOnboarding?: () => void }) {
  const update = useDesktopUpdate();
  const [copied, setCopied] = useState(false);
  const updates = window.ohMyGameDesktop?.updates;
  const status = update?.status;
  const version = update?.currentVersion ?? __APP_VERSION__;
  const retry = () => {
    if (status?.type !== "error" || !updates) return;
    if (status.retry === "download") void updates.download();
    else if (status.retry === "install") void updates.install();
    else void updates.check();
  };
  const copyDetails = async () => {
    if (status?.type !== "error") return;
    await navigator.clipboard.writeText([
      `${appName} ${version}`,
      `Update ${status.phase}/${status.code}`,
      status.detail,
    ].join("\n"));
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2_000);
  };
  return (
    <>
      <SettingsGroup label={t("settings.nav.about")}>
        <div className="settings-identity">
          <span className="settings-about-logo"><BrandLogo size={44} /></span>
          <div className="settings-identity-text">
            <strong>{appName}</strong>
            <span className="settings-mono">v{version}</span>
          </div>
          <nav className="settings-about-links" aria-label={t("settings.about.projectLinks")}>
            {PROJECT_LINKS.map((link) => (
              // 牌片剪辑了溢出的东西，所以工具提示浮在页面上方。
              <Tooltip key={link.href} content={link.title()} placement="bottom">
                <a className="ui-icon-button ui-icon-button-md" href={link.href} target="_blank" rel="noreferrer"
                  aria-label={link.title()}>{link.icon}</a>
              </Tooltip>
            ))}
          </nav>
          {updates ? <UpdateControl status={status} onRetry={retry} /> : null}
        </div>
        {status?.type === "error" ? (
          <div className="settings-pad settings-form" role="alert">
            <div>
              <p>{updateErrorText(status).message}</p>
              {status.dataSafe ? <p className="settings-muted">{t("settings.about.dataSafe")}</p> : null}
            </div>
            <Disclosure summary={t("common.technicalDetails")}>
              <code>{status.detail}</code>
            </Disclosure>
            <div className="settings-actions is-start">
              {status.code === "network" ? <Button size="sm" onClick={onOpenNetwork}>{t("settings.about.networkSettings")}</Button> : null}
              <Button size="sm" variant="ghost" onClick={() => void copyDetails()}>{copied ? t("common.copied") : t("common.copyDetails")}</Button>
            </div>
          </div>
        ) : null}
      </SettingsGroup>
      {onOpenOnboarding ? (
        <SettingsGroup label={t("settings.about.gettingStarted")}>
          <SettingsRow title={t("settings.about.gettingStarted")}>
            <Button size="sm" variant="ghost" onClick={onOpenOnboarding}>{t("onboarding.reopen")}</Button>
          </SettingsRow>
        </SettingsGroup>
      ) : null}
      <ChangelogPanel currentVersion={version} availableRelease={update?.availableRelease} />
      <DiagnosticsSettings />
      <UsageDataSettings />
      <SettingsGroup title={t("settings.about.acknowledgements")}>
        {CREDITS.map((credit) => (
          <SettingsRow key={credit.href} title={credit.title()} description={credit.licence}>
            <Tooltip content={credit.href.replace("https://", "")} placement="top">
              <a className="ui-icon-button ui-icon-button-md" href={credit.href} target="_blank" rel="noreferrer"
                aria-label={t("settings.about.openCredit", { name: credit.title() })}><ExternalLink size="md" aria-hidden="true" /></a>
            </Tooltip>
          </SettingsRow>
        ))}
      </SettingsGroup>
    </>
  );
}

// 更新，无论状态如何，侧边栏都显示它。
function UpdateControl({ status, onRetry }: { status?: NonNullable<ReturnType<typeof useDesktopUpdate>>["status"]; onRetry: () => void }) {
  const updates = window.ohMyGameDesktop?.updates;
  if (!updates) return null;
  switch (status?.type) {
    case "available":
      return <div className="settings-actions">
        <Badge tone="ink">{t("settings.about.available", { version: status.version })}</Badge>
        <span className="settings-about-actions"><Button variant="primary" onClick={() => void updates.download()}>{t("settings.about.download")}</Button></span>
      </div>;
    case "downloading":
      return <div className="settings-progress" role="status">
        <Progress value={status.percent / 100} label={t("settings.about.downloading", { percent: status.percent })} />
        <span>{t("settings.about.downloading", { percent: status.percent })}</span>
      </div>;
    case "ready":
      return <div className="settings-actions">
        <Badge tone="success">{t("settings.about.ready", { version: status.version })}</Badge>
        <span className="settings-about-actions"><Button variant="primary" onClick={() => void updates.install()}>{t("settings.about.restart")}</Button></span>
      </div>;
    case "installing":
      return <span className="settings-muted" role="status">{installingText()}</span>;
    case "error":
      return <div className="settings-actions">
        <Badge tone="danger">{updateErrorText(status).title}</Badge>
        <span className="settings-about-actions"><Button onClick={onRetry}>{t("common.tryAgain")}</Button></span>
      </div>;
    default:
      return <div className="settings-actions">
        {status?.type === "up-to-date" ? <Badge tone="success">{t("settings.about.upToDate")}</Badge> : null}
        {status?.type === "checking" ? <Spinner label={t("settings.about.checking")} /> : null}
        <span className="settings-about-actions"><Button icon={<Cloud size="sm" />} disabled={status?.type === "checking"} onClick={() => void updates.check()}>{t("settings.about.check")}</Button></span>
      </div>;
  }
}

/** 守护进程词最多是更新错误；渲染器可以更好地解释它本身的词。 */
function updateErrorText(status: Extract<NonNullable<NonNullable<ReturnType<typeof useDesktopUpdate>>["status"]>, { type: "error" }>): { title: string; message: string } {
  return status.code === "location"
    ? { title: t("settings.about.locationTitle"), message: t("settings.about.locationMessage") }
    : { title: status.title, message: status.message };
}

function DiagnosticsSettings() {
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string>();
  const openLogsDirectory = window.ohMyGameDesktop?.openLogsDirectory;
  const openLogs = async () => {
    setError(undefined);
    try {
      await openLogsDirectory?.();
    } catch (cause) {
      setError(t("settings.diagnostics.openLogsFailed", { message: errorMessage(cause) }));
    }
  };
  const download = async () => {
    setExporting(true);
    setError(undefined);
    try {
      const { blob, fileName } = await exportDiagnostics();
      const url = URL.createObjectURL(blob);
      const link = window.document.createElement("a");
      link.href = url;
      link.download = fileName;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
    } catch (cause) {
      setError(t("settings.diagnostics.exportFailed", { message: errorMessage(cause) }));
    } finally {
      setExporting(false);
    }
  };
  return (
    <SettingsGroup title={t("settings.diagnostics.title")} description={t("settings.diagnostics.description")}>
      <SettingsRow title={t("settings.diagnostics.exportTitle")}>
        <Button disabled={exporting} onClick={() => void download()}>
          {exporting ? t("settings.diagnostics.exporting") : t("settings.diagnostics.export")}
        </Button>
      </SettingsRow>
      {openLogsDirectory ? (
        <SettingsRow title={t("settings.diagnostics.logsTitle")}>
          <Button onClick={() => void openLogs()}>{t("settings.diagnostics.openLogs")}</Button>
        </SettingsRow>
      ) : null}
      {error ? <div className="settings-pad"><SettingsNote tone="danger">{error}</SettingsNote></div> : null}
    </SettingsGroup>
  );
}

function UsageDataSettings() {
  const [enabled, setEnabled] = useState(readUsageDataEnabled);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const desktop = Boolean(window.ohMyGameDesktop?.updateUsageData);
  const label = t(desktop ? "settings.usageData.desktopToggle" : "settings.usageData.toggle");

  async function change(value: boolean): Promise<void> {
    setSaving(true);
    setFailed(false);
    try {
      await setUsageDataEnabled(value);
      setEnabled(readUsageDataEnabled());
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <SettingsGroup title={t("settings.usageData.title")}>
      <SettingsRow title={label} description={t("settings.usageData.description")}>
        <Switch label={label} checked={enabled} disabled={saving} onChange={(value) => void change(value)} />
      </SettingsRow>
      {failed ? <div className="settings-pad"><SettingsNote tone="danger">{t("settings.usageData.saveFailed")}</SettingsNote></div> : null}
    </SettingsGroup>
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
