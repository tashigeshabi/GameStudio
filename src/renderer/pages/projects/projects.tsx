import { useListPage } from "@/renderer/hooks/use-list-page.js";
import { GameIcon } from "@/renderer/components/game-icon.js";
import { useReadyRuntimeGeneration } from "@/renderer/features/desktop/runtime-connection.js";
import { Archive, FilePlus, Import, LayoutGrid, List, Spinner, Plus, RefreshCw, Search, TriangleAlert } from "@/renderer/icons.js";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ProjectState, ProjectType } from "@/shared/contracts/contracts.js";
import { importProject, listProjects, waitForRuntime } from "@/renderer/api/api.js";
import { PROJECT_ARCHIVE_MAX_BYTES } from "@/shared/project/project-archive.js";
import { hasTransferredFiles } from "@/renderer/utils/file-transfer.js";
import { ProjectCard, ProjectRow, useProjectActions } from "@/renderer/features/project/project-card.js";
import { useProjectsSelection } from "./projects-selection.js";
import { pickProjectFolder, projectFolder, ProjectCreateDialog } from "@/renderer/features/project/project-create-dialog.js";
import { createdProjectView, type AppNavigationTarget, type ProjectListFilters, type ProjectSort } from "@/renderer/app/routes.js";
import { PROJECTS_CHANGED_EVENT, publishSidebarProjects } from "@/renderer/layouts/sidebar-projects.js";
import { SidebarPageHeader, SidebarPageLayout } from "@/renderer/layouts/sidebar-page.js";
import { useProjectActivity } from "@/renderer/hooks/use-project-activity.js";
import { Button, DropdownMenu, Empty, SearchInput, SegmentedControl, Select, Tooltip, type MenuEntry } from "@/renderer/ui/index.js";
import { t } from "@/renderer/i18n.js";
import "./projects.css";

interface ProjectsPageProps {
  projectType?: ProjectType | "all";
  query?: string;
  sort?: ProjectSort;
  onFiltersChange: (filters: ProjectListFilters, replace?: boolean) => void;
  onNavigate: (page: AppNavigationTarget) => void;
  onOpenProject: (projectId: string, view?: "design") => void;
}

type Layout = "grid" | "list";
const LAYOUT_STORAGE_KEY = "ohmygame:projects-layout";

/** 新项目对话框打开时会打开什么。 */
interface CreateRequest {
  workspacePath?: string;
}

// 每个项目，作为封面或列表。搜索、键入和排序都活在路由中；布局是个人的，并停留在这个浏览器中。
export function ProjectsPage({ query = "", sort = "updated", onFiltersChange, onNavigate, onOpenProject }: ProjectsPageProps) {
  const serviceGeneration = useReadyRuntimeGeneration();
  const [projects, setProjects] = useState<ProjectState[]>([]);
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const activity = useProjectActivity(phase === "ready" && projects.length > 0, setProjects);
  // 项目改名、删除或自动命名时，同步更新侧边栏。
  useEffect(() => { if (phase === "ready") publishSidebarProjects(projects); }, [phase, projects]);
  const [error, setError] = useState<string>();
  const [layout, setLayout] = useState<Layout>(readLayout);
  const [actionError, setActionError] = useState<string>();
  const [creating, setCreating] = useState<CreateRequest>();
  const [importing, setImporting] = useState(false);
  // 在 React 执行繁忙状态前，封禁另一个导入。
  const importPending = useRef(false);
  const [dropActive, setDropActive] = useState(false);
  const dragDepth = useRef(0);
  const importInput = useRef<HTMLInputElement>(null);
  const projectActions = useProjectActions(load);
  const canImportFolder = !!window.ohMyGameDesktop?.selectProjectDirectory;

  async function load(): Promise<void> {
    setPhase("loading");
    setError(undefined);
    try {
      await waitForRuntime();
      const loaded = await listProjects();
      setProjects(loaded);
      setPhase("ready");
    } catch (cause) {
      setError(errorMessage(cause));
      setPhase("error");
    }
  }

  useEffect(() => { void load(); }, [serviceGeneration]);
  // 通过侧边栏菜单修改项目后，静默刷新列表。
  useEffect(() => {
    const refresh = () => void listProjects().then(setProjects, () => undefined);
    window.addEventListener(PROJECTS_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(PROJECTS_CHANGED_EVENT, refresh);
  }, []);

  const visibleProjects = useMemo(() => filterAndSortProjects(projects, query, sort, "all"), [projects, query, sort]);
  const filters = { query, sort };
  const filtered = !!query.trim();
  const selection = useProjectsSelection(visibleProjects, load);

  function changeLayout(next: Layout): void {
    setLayout(next);
    try { localStorage.setItem(LAYOUT_STORAGE_KEY, next); } catch {}
  }

  async function importArchive(file: File): Promise<void> {
    if (importPending.current) return;
    if (!/\.zip$/i.test(file.name)) {
      setActionError(t("projects.importDropOne"));
      return;
    }
    if (file.size > PROJECT_ARCHIVE_MAX_BYTES) {
      setActionError(t("projects.importTooLarge"));
      return;
    }
    importPending.current = true;
    setImporting(true);
    setActionError(undefined);
    try {
      await importProject(file);
      await load();
    } catch (cause) {
      setActionError(errorMessage(cause));
    } finally {
      importPending.current = false;
      setImporting(false);
    }
  }

  // 已有的目录打开其项目，如果它有一个，或者成为新项目的工作区。
  async function importFolder(dropped?: File): Promise<void> {
    setActionError(undefined);
    try {
      const picked = dropped ? await droppedFolder(dropped) : await pickProjectFolder();
      if (!picked) return;
      if ("owner" in picked) onOpenProject(picked.owner.id);
      else setCreating({ workspacePath: picked.path });
    } catch (cause) {
      setActionError(errorMessage(cause));
    }
  }

  async function droppedFolder(file: File): Promise<Awaited<ReturnType<typeof projectFolder>>> {
    const desktop = window.ohMyGameDesktop;
    const folder = desktop?.pathForFile?.(file);
    if (!folder) throw new Error(t(desktop ? "createDialog.restartForFolders" : "projects.dropFolderInApp"));
    return projectFolder(folder);
  }

  const newMenu: MenuEntry[] = [
    { label: t("projects.newItem"), icon: <FilePlus size="sm" />, onSelect: () => setCreating({}) },
    ...(canImportFolder ? [{ label: t("projects.importFolder"), icon: <Import size="sm" />, onSelect: () => void importFolder() }] : []),
    {
      label: importing ? t("projects.importing") : t("projects.importArchive"),
      description: t("projects.importHint"),
      icon: importing ? <Spinner size="sm" /> : <Archive size="sm" />,
      disabled: importing,
      onSelect: () => importInput.current?.click(),
    },
  ];

  const page = useListPage(visibleProjects.length);
  // 每张牌上都有一个类型标记，当牌都是一个类型时，就什么都不说。
  const mixedTypes = new Set(visibleProjects.map((project) => project.type)).size > 1;
  const lists = layout === "grid" ? (
    <div className={`projects-grid${selection.selecting ? " is-selecting" : ""}`}>
      {visibleProjects.slice(0, page.limit).map((project) => (
        <ProjectCard key={project.id} project={project} agentStatus={activity.get(project.id)} showType={mixedTypes}
          onOpen={() => onOpenProject(project.id)} actions={projectActions.actionsFor(project)} selection={selection.selectionFor(project)} />
      ))}
    </div>
  ) : (
    <div className={`projects-list${selection.selecting ? " is-selecting" : ""}`} role="list" aria-label={t("projects.title")}>
      <div className="projects-list-head" aria-hidden="true">
        <span />
        <span>{t("common.name")}</span>
        <span>{t("projects.type")}</span>
        <span>{t("projects.updated")}</span>
      </div>
      {visibleProjects.slice(0, page.limit).map((project) => (
        <div key={project.id} role="listitem">
          <ProjectRow project={project} agentStatus={activity.get(project.id)}
            onOpen={() => onOpenProject(project.id)} actions={projectActions.actionsFor(project)} selection={selection.selectionFor(project)} />
        </div>
      ))}
    </div>
  );

  return (
    <SidebarPageLayout active="projects" onNavigate={onNavigate}>
      <div
        className="projects-import-region page-wide"
        onDragEnter={(event) => {
          if (!hasTransferredFiles(event.dataTransfer)) return;
          event.preventDefault();
          dragDepth.current++;
          if (!importPending.current) setDropActive(true);
        }}
        onDragOver={(event) => {
          if (!hasTransferredFiles(event.dataTransfer)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = importPending.current ? "none" : "copy";
        }}
        onDragLeave={() => {
          dragDepth.current = Math.max(0, dragDepth.current - 1);
          if (!dragDepth.current) setDropActive(false);
        }}
        onDrop={(event) => {
          if (!hasTransferredFiles(event.dataTransfer)) return;
          event.preventDefault();
          dragDepth.current = 0;
          setDropActive(false);
          if (importPending.current) return;
          // 正在使用一个目录，如导入目录所使用； ZIP 文件被复制到新项目中。
          const { files, items } = event.dataTransfer;
          if (files.length !== 1) {
            setActionError(t("projects.importDropOne"));
            return;
          }
          if (items[0]?.webkitGetAsEntry?.()?.isDirectory) void importFolder(files[0]);
          else void importArchive(files[0]!);
        }}
      >
        <SidebarPageHeader
          title={t("projects.title")}
          lead={(
            <div className="projects-search">
              {/* 侧边栏的搜索以它的ID来聚焦这个字段。 */}
              <SearchInput id="projects-search-input" value={query} label={t("projects.search")} placeholder={t("projects.search")}
                onChange={(value) => onFiltersChange({ ...filters, query: value }, true)} />
            </div>
          )}
          actions={(
            <div className="projects-controls">
              <Select<ProjectSort> label={t("projects.sort")} value={sort}
                onChange={(next) => onFiltersChange({ ...filters, sort: next }, true)}
                options={[{ value: "updated", label: t("projects.recentlyUpdated") }, { value: "name", label: t("common.name") }]} />
              <SegmentedControl<Layout> label={t("projects.layout")} value={layout} onChange={changeLayout}
                options={[
                  { value: "grid", label: <LayoutIcon label={t("projects.grid")}><LayoutGrid size="sm" /></LayoutIcon> },
                  { value: "list", label: <LayoutIcon label={t("projects.list")}><List size="sm" /></LayoutIcon> },
                ]} />
              <DropdownMenu placement="bottom-end" items={newMenu} trigger={(props) => (
                <Button {...props} variant="primary" icon={<Plus size="sm" />}>{t("projects.new")}</Button>
              )} />
              <input ref={importInput} type="file" accept=".zip,application/zip" hidden aria-label={t("projects.importArchive")} onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void importArchive(file);
              }} />
            </div>
          )}
        />

        {actionError || projectActions.error ? <p className="projects-notice" role="alert">{actionError ?? projectActions.error}</p> : null}
        {phase === "loading" && !projects.length ? (
          <div className="projects-grid" aria-busy="true" aria-label={t("projects.loading")}>
            {Array.from({ length: 8 }, (_, index) => <span className="projects-skeleton" key={index} />)}
          </div>
        ) : null}
        {phase === "error" ? (
          <div className="projects-empty">
            <Empty tone="error" icon={<TriangleAlert size="md" />} title={error}
              action={<Button size="sm" icon={<RefreshCw size="sm" />} onClick={() => void load()}>{t("common.retry")}</Button>} />
          </div>
        ) : null}
        {phase === "ready" && visibleProjects.length === 0 ? (
          <div className="projects-empty">
            {projects.length
              ? <Empty icon={<Search size="md" />} title={t("projects.noMatch")}
                action={filtered ? <Button size="sm" onClick={() => onFiltersChange({ sort })}>{t("projects.clearFilters")}</Button> : null} />
              : <Empty art={<GameIcon name="controller" tone="neutral" size={40} />} title={t("projects.none")}
                action={<Button size="sm" icon={<Plus size="sm" />} onClick={() => setCreating({})}>{t("projects.new")}</Button>} />}
          </div>
        ) : null}
        {phase !== "error" && visibleProjects.length > 0 ? <>{lists}{page.next}</> : null}
        {dropActive ? <div className="projects-drop-overlay" role="status"><div className="projects-drop-message"><Import size={28} /><span>{t("projects.importDropHint")}</span></div></div> : null}
      </div>
      {selection.bar}
      {projectActions.dialogs}
      {selection.dialogs}
      {creating ? <ProjectCreateDialog
        initialWorkspacePath={creating.workspacePath}
        onClose={() => setCreating(undefined)}
        onOpenProject={(projectId) => { setCreating(undefined); onOpenProject(projectId); }}
        onCreated={(project) => {
          setCreating(undefined);
          onOpenProject(project.id, createdProjectView(project.type));
        }}
      /> : null}
    </SidebarPageLayout>
  );
}

/** 仅限图标的片段，为屏幕阅读器和工具提示命名。 */
function LayoutIcon({ label, children }: { label: string; children: ReactNode }) {
  return <Tooltip content={label}><span className="projects-layout-icon" role="img" aria-label={label}>{children}</span></Tooltip>;
}

function readLayout(): Layout {
  try {
    return localStorage.getItem(LAYOUT_STORAGE_KEY) === "list" ? "list" : "grid";
  } catch {
    return "grid";
  }
}

export function filterAndSortProjects(projects: ProjectState[], query: string, sort: ProjectSort, type: ProjectType | "all" = "all"): ProjectState[] {
  const normalized = query.trim().toLowerCase();
  return projects
    .filter((project) => type === "all" || project.type === type)
    .filter((project) => !normalized || project.name.toLowerCase().includes(normalized))
    .sort((left, right) => sort === "name"
      ? left.name.localeCompare(right.name)
      : right.updatedAt.localeCompare(left.updatedAt));
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
