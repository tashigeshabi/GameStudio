import { creationInput, defaultCreation } from "@/shared/config/index.js";
import { lazy, Suspense, useEffect, useState } from "react";
import { ProjectAttentionProvider } from "@/renderer/features/project/project-attention.js";
import { Home } from "@/renderer/pages/home/home.js";
// 只有懒惰路线使用此功能；加载后，将它和代码拆分前一样，急于保持在 styles.css 之前。
import "@/renderer/pages/plugins/plugin-builder.css";
import { communityHash, createdProjectView, conversationHash, DEFAULT_SETTINGS_SECTION, gameHash, parseAppRoute, pluginBuilderHash, pluginHash, pluginsTabHash, projectHash, projectsHash, settingsHash, sidebarHash, skillsHash, skillsTabHash, type AppNavigationTarget, type PluginListTab, type SettingsSection } from "./routes.js";
import { historyState, useAppNavigation } from "./app-navigation.js";
import { PageFrame } from "@/renderer/layouts/page-frame.js";
import { SidebarPageLayout } from "@/renderer/layouts/sidebar-page.js";
import type { SidebarActive } from "@/renderer/layouts/app-sidebar.js";
import { WindowDragRegion } from "@/renderer/layouts/window-drag-region.js";
import type { PluginMention, ProjectState, PromptAttachment, PromptImage, PromptMode } from "@/shared/contracts/contracts.js";
import type { PluginTryTarget } from "@/renderer/features/plugin/plugin-try.js";
import { pluginMentionToken } from "@/shared/plugins/plugins.js";
import { reloadIfLanguageChanged, t } from "@/renderer/i18n.js";
import { createConversation, createProject, getProject, listPluginThemes, MODELS_CHANGED_EVENT, turnOnProjectPlugin } from "@/renderer/api/api.js";
import { syncPluginTheme } from "./appearance.js";
import type { ComposerDraft } from "@/renderer/features/chat/composer.js";
import { runtimeConnection, useReadyRuntimeGeneration } from "@/renderer/features/desktop/runtime-connection.js";
import { Onboarding, OnboardingLoadError, OnboardingLoading } from "@/renderer/pages/onboarding/onboarding.js";
import { useOnboarding } from "@/renderer/hooks/use-onboarding.js";
import { CommandMenuHost } from "./command-menu.js";
import { useNotificationTargets } from "@/renderer/features/agent/agent-notifications.js";
import { rememberLastProject } from "@/renderer/pages/settings/general-preferences.js";
import { useRunAlerts } from "@/renderer/features/agent/run-alerts.js";
import { GameRecordingNotices } from "@/renderer/features/preview/game-recording.js";
import { NewGameHost } from "@/renderer/features/project/new-game.js";

// 回家和上船都留在主舱内；其他路线都载着第一次参观。
const CommunityProfilePage = lazy(() => import("@/renderer/pages/community/community-profile.js").then((module) => ({ default: module.CommunityProfilePage })));
const GamesPage = lazy(() => import("@/renderer/components/games.js").then((module) => ({ default: module.GamesPage })));
const GamePlayer = lazy(() => import("@/renderer/components/games.js").then((module) => ({ default: module.GamePlayer })));
const ProjectsPage = lazy(() => import("@/renderer/pages/projects/projects.js").then((module) => ({ default: module.ProjectsPage })));
const ProjectShell = lazy(() => import("@/renderer/pages/workspace/project-shell.js").then((module) => ({ default: module.ProjectShell })));
const SettingsPage = lazy(() => import("@/renderer/pages/settings/settings-page.js").then((module) => ({ default: module.SettingsPage })));
const SkillsPage = lazy(() => import("@/renderer/pages/skills/skills.js").then((module) => ({ default: module.SkillsPage })));
const PluginsSettings = lazy(() => import("@/renderer/pages/plugins/plugins.js").then((module) => ({ default: module.PluginsSettings })));
const PluginBuilder = lazy(() => import("@/renderer/pages/plugins/plugin-builder.js").then((module) => ({ default: module.PluginBuilder })));

export function App() {
  const navigation = useAppNavigation();
  useRunAlerts((projectId) => navigation.navigate(projectHash(projectId)));
  return <ProjectAttentionProvider>
    <AppRoute navigation={navigation} />
    <CommandMenuHost navigate={navigation.navigate} />
    <GameRecordingNotices />
  </ProjectAttentionProvider>;
}

function AppRoute({ navigation }: { navigation: ReturnType<typeof useAppNavigation> }) {
  const serviceGeneration = useReadyRuntimeGeneration();
  const { route, navigate, projectReturnTo, projectBackLabel } = navigation;
  const onboarding = useOnboarding(route.page === "home");
  const [initialPrompt, setInitialPrompt] = useState<{ generation: number; conversationId: string; prompt: string; mentions: PluginMention[]; images: PromptImage[]; mode: PromptMode; attachments?: PromptAttachment[] }>();
  const [initialDraft, setInitialDraft] = useState<{ conversationId: string; draft: ComposerDraft }>();

  // 重联运行时间可能拥有不同的提供者；模型拾取者重新加载他们的。
  useEffect(() => {
    if (serviceGeneration > 1) window.dispatchEvent(new Event(MODELS_CHANGED_EVENT));
  }, [serviceGeneration]);
  // 插件主题随其插件而来：随它更新，随它而去。
  useEffect(() => {
    void syncPluginTheme(listPluginThemes);
  }, [serviceGeneration]);

  const routeProjectId = route.page === "project" ? route.projectId : undefined;
  // 设置 ~ 将军可以在下一次发射时重新打开。
  useEffect(() => { if (routeProjectId) rememberLastProject(routeProjectId); }, [routeProjectId]);
  useNotificationTargets((target) => navigateToConversation(target.projectId, target.conversationId));

  // 新游戏对话框在任意一页打开：主打卡，QQN，命令菜单和栏杆+。
  return <>{routeElement()}<NewGameHost onCreate={openCreatedProject} onOpen={openProject} /></>;

  function routeElement() {
  if ((route.page === "home" || onboarding.replaying) && onboarding.state?.status === "pending") {
    return <Onboarding step={onboarding.state.step}
      replaying={onboarding.replaying}
      onClose={onboarding.replaying ? () => { onboarding.close(); reloadIfLanguageChanged(); } : undefined}
      onStepChange={onboarding.changeStep}
      onFinish={async (status) => { await onboarding.save({ status, step: onboarding.state?.step ?? "connect" }); navigate("#/"); reloadIfLanguageChanged(); }} />;
  }
  if (route.page === "home" && !onboarding.state) {
    return onboarding.error
      ? <OnboardingLoadError error={onboarding.error} onRetry={onboarding.retry} />
      : <PageFrame active="home" onNavigate={navigateToSidebarPage}><OnboardingLoading /></PageFrame>;
  }
  if (route.page === "plugin-builder") return <Suspense fallback={<RouteLoading />}><PluginBuilder key={route.sessionId} sessionId={route.sessionId} conversationId={route.conversationId}
    onOpenConversation={(conversationId, replace) => navigate(pluginBuilderHash(route.sessionId, conversationId), { replace })} onNavigate={navigateToSidebarPage} onTryPlugin={tryPlugin} /></Suspense>;
  if (route.page === "settings") {
    return <Suspense fallback={<PageFrame>{null}</PageFrame>}><SettingsPage section={route.section} agent={route.agent} providersLink={route} onSectionChange={navigateToSettingsSection} onLeave={navigation.leaveSettings} onOpenOnboarding={onboarding.open} /></Suspense>;
  }
  if (route.page === "skills") return <SidebarPageLayout active="skills" onNavigate={navigateToSidebarPage}>
    <Suspense fallback={null}><SkillsPage skill={route.skill} tab={route.tab} onOpenSkill={(skill) => navigate(skillsHash(skill), { state: historyState() })}
      onTabChange={(tab) => navigate(skillsTabHash(tab), { replace: true, state: historyState() })}
      onOpenPlugin={(pluginId) => navigate(pluginHash(pluginId, "installed"))} onTryPlugin={tryPlugin} /></Suspense>
  </SidebarPageLayout>;
  if (route.page === "plugins") return <SidebarPageLayout active="plugins" onNavigate={navigateToSidebarPage}>
    <Suspense fallback={null}><PluginsSettings pluginId={route.pluginId} section={route.section} tab={route.tab} onPluginChange={navigateToPlugin}
      onTabChange={tab => navigate(pluginsTabHash(tab), { replace: true, state: historyState() })} onTryPlugin={tryPlugin} /></Suspense>
  </SidebarPageLayout>;
  if (route.page === "home") {
    return <Home onNavigate={navigateToSidebarPage} onOpen={openProject} onOpenGame={openGameFromHome} />;
  }
  if (route.page === "community") {
    return <Suspense fallback={sidebarFallback("community")}><GamesPage onNavigate={navigateToSidebarPage} onOhMyGame={ohMyGame} /></Suspense>;
  }
  if (route.page === "community-profile") return <Suspense fallback={sidebarFallback("community")}><CommunityProfilePage authorId={route.authorId} onNavigate={navigateToSidebarPage} onBack={goToGames} onOpenGame={ohMyGame} /></Suspense>;
  if (route.page === "game") {
    const fromHome = historyState().gameReturnTo === "home";
    return <Suspense fallback={sidebarFallback(fromHome ? "home" : "community")}><GamePlayer gameId={route.gameId} onBack={fromHome ? goHome : goToGames} backTo={fromHome ? "home" : undefined} onNavigate={navigateToSidebarPage} onOhMyGame={ohMyGame} /></Suspense>;
  }
  if (route.page === "projects") return <Suspense fallback={sidebarFallback("projects")}><ProjectsPage projectType={route.projectType} query={route.query} sort={route.sort} onFiltersChange={(filters, replace) => navigate(projectsHash(filters), { replace })} onNavigate={navigateToSidebarPage} onOpenProject={openProject} /></Suspense>;
  if (route.page !== "project") return null;
  return (
    <Suspense fallback={<RouteLoading />}><ProjectShell
      key={route.projectId}
      projectId={route.projectId}
      conversationId={route.conversationId}
      view={route.view}
      onViewChange={(view, options) => {
        const nextView = view === "design" ? "design" : undefined;
        const hash = route.conversationId ? conversationHash(route.projectId, route.conversationId, nextView) : projectHash(route.projectId, nextView);
        navigate(hash, { replace: options?.replace });
      }}
      initialPrompt={initialPrompt && initialPrompt.conversationId === route.conversationId ? initialPrompt : undefined}
      initialDraft={initialDraft && initialDraft.conversationId === route.conversationId ? initialDraft.draft : undefined}
      onInitialPromptHandled={clearInitialPrompt}
      onInitialDraftHandled={() => setInitialDraft(undefined)}
      onOpenConversation={(conversationId, replace = false) => navigateToConversation(route.projectId, conversationId, replace)}
      onNavigate={navigateToSidebarPage}
      onHome={() => navigate(projectReturnTo)}
      homeLabel={projectBackLabel}
    /></Suspense>
  );
  }

  // 边栏在边栏的块负载时保持边栏的设置。
  function sidebarFallback(active: SidebarActive) {
    return <PageFrame active={active} onNavigate={navigateToSidebarPage}>{null}</PageFrame>;
  }

  function openCreatedProject(project: ProjectState, conversationId: string, prompt: string, mentions: PluginMention[], images: PromptImage[], mode: PromptMode, attachments?: PromptAttachment[]): void {
    const connection = runtimeConnection();
    setInitialPrompt({ generation: connection.status === "ready" ? connection.generation : -1, conversationId, prompt, mentions, images, mode, attachments });
    navigateToConversation(project.id, conversationId, false, createdProjectView(project.type));
  }

  function openProject(projectId: string, view?: "design"): void {
    setInitialPrompt(undefined);
    setInitialDraft(undefined);
    navigate(projectHash(projectId, view));
  }

  async function tryPlugin({ mention, turnOn, skillRequest }: PluginTryTarget, prompt: string, projectId?: string): Promise<void> {
    const project = projectId ? await getProject(projectId) : await createProject(creationInput(defaultCreation));
    const blocked = turnOn && (projectId || project.pluginType?.plugin !== turnOn) ? await turnOnProjectPlugin(project.id, turnOn) : undefined;
    if (blocked) throw new Error(blocked === "not-offered" ? t("pluginStore.doesNotSuitProject") : t(`projectPlugins.status.${blocked}`));
    const conversation = await createConversation(project.id);
    setInitialPrompt(undefined);
    setInitialDraft({
      conversationId: conversation.id,
      draft: {
        ...mention ? { prompt: `${pluginMentionToken(mention)} ${prompt}`, mentions: [mention] } : { prompt, mentions: [] },
        ...skillRequest ? { skillRequest } : {},
      },
    });
    navigateToConversation(project.id, conversation.id, false, createdProjectView(project.type));
  }

  function clearInitialPrompt(): void {
    setInitialPrompt(undefined);
  }

  function navigateToConversation(projectId: string, conversationId: string, replace = false, initialView?: "design"): void {
    const current = parseAppRoute(window.location.hash);
    const view = initialView ?? (current.page === "project" && current.projectId === projectId ? current.view : undefined);
    navigate(conversationHash(projectId, conversationId, view), { replace });
  }

  function ohMyGame(gameId: string): void {
    navigate(gameHash(gameId));
  }

  // 游戏从Home的社区架回乡时打开。
  function openGameFromHome(gameId: string): void {
    navigate(gameHash(gameId), { state: { gameReturnTo: "home" } });
  }

  function goHome(): void {
    navigate(sidebarHash("home"), { replace: true });
  }

  function goToGames(): void {
    const hash = communityHash();
    navigate(hash, { replace: true });
  }

  function navigateToSidebarPage(page: AppNavigationTarget): void {
    const hash = page === "settings" ? settingsHash(DEFAULT_SETTINGS_SECTION) : sidebarHash(page);
    if (window.location.hash === hash) return;
    navigate(hash);
  }

  function navigateToSettingsSection(section: SettingsSection, agent?: string): void {
    // 智能体的页面是进入其部分的一个步骤，所以返回列表。
    navigate(settingsHash(section, agent), agent ? { state: historyState() } : { replace: true, state: historyState() });
  }

  function navigateToPlugin(pluginId?: string, tab?: PluginListTab): void {
    navigate(pluginHash(pluginId, tab), { replace: true, state: historyState() });
  }

}

function RouteLoading() {
  return <main className="route-loading" aria-busy="true"><WindowDragRegion /></main>;
}
