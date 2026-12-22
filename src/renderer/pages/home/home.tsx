import {getDefaultEnvironment} from "@/shared/config/environments.js";
import {ExampleShelf,useExamples} from "@/renderer/features/project/examples.js";
import { features } from "@/shared/config/index.js";
import {AgentStart} from "./agent-start.js";
import { RefreshCw } from "@/renderer/icons.js";
import { listProjects, waitForRuntime } from "@/renderer/api/api.js";
import { useReadyRuntimeGeneration } from "@/renderer/features/desktop/runtime-connection.js";
import { lazy, Suspense, useEffect, useState } from "react";
import type { ProjectState } from "@/shared/contracts/contracts.js";
import { PROJECTS_CHANGED_EVENT, publishSidebarProjects } from "@/renderer/layouts/sidebar-projects.js";
import { PageFrame } from "@/renderer/layouts/page-frame.js";
import { ProjectCard, useProjectActions } from "@/renderer/features/project/project-card.js";
import type { AppNavigationTarget } from "@/renderer/app/routes.js";
import { WindowDragRegion } from "@/renderer/layouts/window-drag-region.js";
import { useProjectShelfLayout } from "@/renderer/hooks/use-project-shelf-layout.js";
import { useProjectActivity } from "@/renderer/hooks/use-project-activity.js";

import { Button } from "@/renderer/ui/index.js";
import "./home.css";
import { t } from "@/renderer/i18n.js";

// 社区模块懒加载
const HomeCommunity = lazy(() => import("./home-community.js").then((module) => ({ default: module.HomeCommunity })));

interface HomeProps {
  onNavigate: (page: AppNavigationTarget) => void;
  onOpen: (projectId: string, view?: "design") => void;
  /** 从首页打开社区游戏，返回时回到首页。 */
  onOpenGame: (gameId: string) => void;
}

export function Home({ onNavigate, onOpen, onOpenGame }: HomeProps) {
  const [environment,setEnvironment] = useState(()=>getDefaultEnvironment()?.id);
  const serviceGeneration = useReadyRuntimeGeneration();
  const [projects, setProjects] = useState<ProjectState[]>([]);
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const activity = useProjectActivity(phase === "ready" && projects.length > 0, setProjects);
  // 项目改名、删除或自动命名时，同步更新侧边栏。
  useEffect(() => { if (phase === "ready") publishSidebarProjects(projects); }, [phase, projects]);
  const [loadError, setLoadError] = useState<string>();
  const { sectionRef, columns } = useProjectShelfLayout();
  const projectActions = useProjectActions(loadProjects);

  async function loadProjects() {
    setPhase("loading");
    setLoadError(undefined);
    try {
      await waitForRuntime();
      const loaded = await listProjects();
      setProjects(loaded);
      setPhase("ready");
    } catch (error) {
      setLoadError(errorMessage(error));
      setPhase("error");
    }
  }

  useEffect(() => { void loadProjects(); }, [serviceGeneration]);
  // 通过侧边栏菜单修改项目后，静默刷新列表。
  useEffect(() => {
    const refresh = () => void listProjects().then(setProjects, () => undefined);
    window.addEventListener(PROJECTS_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(PROJECTS_CHANGED_EVENT, refresh);
  }, []);

  const [recent,setRecent]=useState(false);
  const [copying,setCopying]=useState(false);
  const templates=useExamples();
  const showRecent=recent && projects.length>0;
  return (
    <PageFrame active="home" onNavigate={onNavigate}>
      <main className="home-page">
        <WindowDragRegion />
        <div className="home-body">


          {phase === "error" ? <p className="home-notice" role="alert">
            {loadError}{" "}
            <Button size="sm" variant="ghost" icon={<RefreshCw size="sm" />} onClick={() => void loadProjects()}>{t("common.retry")}</Button>
          </p> : null}

          <section ref={sectionRef} className="home-section home-new" aria-labelledby="home-new-heading">
            <AgentStart environment={environment} setEnvironment={setEnvironment} projects={projects} onOpen={onOpen}/>
          </section>

          <section className={showRecent?"home-section home-continue":"home-section home-explore"} aria-label={showRecent?t("home.continue"):t("home.startFromTemplate")}>
            <header className="home-section-head home-shelf-switch">
              <button type="button" aria-pressed={!showRecent} disabled={copying} onClick={()=>setRecent(false)}>{t("home.startFromTemplate")}</button>
              {projects.length>0&&<button type="button" aria-pressed={showRecent} disabled={copying} onClick={()=>setRecent(true)}>{t("home.continue")}</button>}
              {showRecent&&projects.length>1&&<Button size="sm" variant="ghost" onClick={()=>onNavigate("projects")}>{t("home.allProjects")}</Button>}
            </header>
            {showRecent ? <ContinueSection projects={projects} columns={columns} activity={activity} actionsFor={projectActions.actionsFor} onOpen={onOpen}/> :
              templates.loading ? <div className="home-continue-skeleton" role="status" aria-label={t("projects.loading")}/> :
              templates.examples.length ? <ExampleShelf blockCreation={environment!=="local"} examples={templates.examples} covers={templates.covers} showType onOpenProject={onOpen} startOnClick onBusy={setCopying}/> :
              <div className="home-notice">{t("home.noTemplates")} <Button size="sm" onClick={templates.retry}>{t("common.retry")}</Button></div>}
          </section>
          {projectActions.error ? <p className="home-notice" role="alert">{projectActions.error}</p> : null}

          {/* 在页面底部展示社区热门游戏，并提供查看更多游戏的入口。 */}
          {features.communityEntry && <Suspense fallback={null}>
            <HomeCommunity columns={columns} onCommunity={() => onNavigate("community")} onOpenGame={onOpenGame} />
          </Suspense>}
        </div>
      </main>
      {projectActions.dialogs}
    </PageFrame>
  );
}

function ContinueSection({ projects, columns, activity, actionsFor, onOpen }: {
  projects: ProjectState[];
  /** 下方每行可容纳的卡片数量，用于对齐继续创作区和下方卡片。 */
  columns: number;
  activity: ReturnType<typeof useProjectActivity>;
  actionsFor: ReturnType<typeof useProjectActions>["actionsFor"];
  onOpen: (projectId: string) => void;

}) {
  const shown = projects.slice(0, columns);
  // 与项目页保持一致，仅当项目类型不同时显示类型标签。
  const mixedTypes = new Set(shown.map((project) => project.type)).size > 1;
  return (
      <div className="home-continue-body">
        {shown.map((project) => (
          <ProjectCard key={project.id} project={project} agentStatus={activity.get(project.id)} showType={mixedTypes}
            onOpen={() => onOpen(project.id)} actions={actionsFor(project)} />
        ))}
      </div>
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
