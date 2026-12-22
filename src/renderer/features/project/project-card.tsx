import { useNearViewport } from "@/renderer/features/asset/asset-gallery.js";
import { Check, Download, FolderOpen, Spinner, MoreHorizontal, Pencil, Play, Trash2, Duplicate } from "@/renderer/icons.js";
import { useState, type MouseEvent, type ReactNode } from "react";
import type { ProjectAgentActivity, ProjectState } from "@/shared/contracts/contracts.js";
import { deleteProject, duplicateProject, renameProject, saveProjectDownload } from "@/renderer/api/api.js";
import { ProjectTypeIcon, projectTypeLabel } from "./project-types.js";
import { projectRemoval } from "./project-deletion.js";
import { ProjectRenameDialog } from "./project-rename-dialog.js";
import { Button, ContextMenu, Dialog, DropdownMenu, IconButton, Tooltip, type MenuEntry } from "@/renderer/ui/index.js";
import { language, t } from "@/renderer/i18n.js";
import { attentionLabel, ProjectAttentionMark, useProjectAttention } from "./project-attention.js";
import { ProjectPlaceholder } from "./project-placeholder.js";
import { useProjectImagePreview } from "@/renderer/hooks/use-project-image-preview.js";
import "./project-card.css";

export interface ProjectCardActions {
  onRename: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}

/** 一张卡如何参与项目页面上的若干项目的选择。 */
export interface ProjectSelection {
  /** 正在选择几个项目，因此点击切换而不是打开。 */
  selecting: boolean;
  selected: boolean;
  /** 切换此项目；Shift 从上次切换的选中范围扩展选中范围。 */
  onToggle: (range: boolean) => void;
}

interface ProjectCardProps {
  project: ProjectState;
  onOpen: () => void;
  actions?: ProjectCardActions;
  agentStatus?: ProjectAgentActivity["status"];
  selection?: ProjectSelection;
  /** 是否标注了项目类型；关闭每张牌都是同类型。 */
  showType?: boolean;
}

/** 点击打开项目，或在选择时选择，或按住QQ/Ctrl或Shift。 */
function openOrToggle(event: MouseEvent, onOpen: () => void, selection?: ProjectSelection): void {
  if (selection && (selection.selecting || event.metaKey || event.ctrlKey || event.shiftKey)) {
    event.preventDefault();
    selection.onToggle(event.shiftKey);
    return;
  }
  onOpen();
}

/** 一个项目封面上的复选框：显示在悬浮上，在选择时总是显示。 */
function SelectMark({ project, selection }: { project: ProjectState; selection: ProjectSelection }) {
  return (
    <button type="button" role="checkbox" aria-checked={selection.selected}
      className={`project-select-mark${selection.selected ? " is-selected" : ""}`}
      aria-label={t("projects.selectProject", { name: project.name })}
      onClick={(event) => { event.stopPropagation(); selection.onToggle(event.shiftKey); }}>
      {selection.selected ? <Check size="xs" /> : null}
    </button>
  );
}

/**
 * 每个项目的菜单无论在什么地方列出：打开，重命名，复制，打开目录，导出和删除。 `error` 是运行于这里的项目（打开目录，导出）的最后一次失败。
 */
export function useProjectMenu(project: ProjectState, onOpen: () => void, actions?: ProjectCardActions): { menu?: MenuEntry[]; error?: string } {
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string>();
  const openProjectFile = typeof window !== "undefined" ? window.ohMyGameDesktop?.openProjectFile : undefined;

  async function openFolder(): Promise<void> {
    if (!openProjectFile) return;
    setError(undefined);
    try {
      await openProjectFile(project.id, ".", "default");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  async function exportArchive(): Promise<void> {
    if (exporting) return;
    setExporting(true);
    setError(undefined);
    try {
      await downloadProjectArchive(project);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setExporting(false);
    }
  }

  const menu: MenuEntry[] | undefined = actions ? [
    { label: t("projectCard.openItem"), icon: <Play size="sm" />, onSelect: onOpen },
    { label: t("common.rename"), icon: <Pencil size="sm" />, onSelect: actions.onRename },
    { label: t("common.duplicate"), icon: <Duplicate size="sm" />, onSelect: actions.onDuplicate },
    ...(openProjectFile ? [{ label: t("projectCard.openFolder"), icon: <FolderOpen size="sm" />, onSelect: () => void openFolder() }] : []),
    { label: exporting ? t("projectCard.exporting") : t("projectCard.export"), icon: <Download size="sm" />, disabled: exporting, onSelect: () => void exportArchive() },
    "separator",
    {
      label: t("projectCard.remove"),
      icon: <Trash2 size="sm" />,
      danger: true,
      onSelect: actions.onDelete,
    },
  ] : undefined;
  return { menu, error };
}

function ProjectMenuButton({ project, menu }: { project: ProjectState; menu: MenuEntry[] }) {
  return (
    <DropdownMenu placement="bottom-end" items={menu} trigger={(props) => (
      <IconButton {...props} size="sm" className="project-card-menu" label={t("projectCard.actions", { name: project.name })}>
        <MoreHorizontal size="md" />
      </IconButton>
    )} />
  );
}

/** 当项目被编辑，或者它的智能体正在工作。 */
function ProjectStatus({ project, agentStatus }: { project: ProjectState; agentStatus?: ProjectAgentActivity["status"] }) {
  if (!agentStatus) return <span className="project-card-time">{projectTime(project.updatedAt)}</span>;
  return (
    <span className="project-card-activity" role="status">
      <Spinner size="xs" aria-hidden="true" />
      {agentStatus === "cancelling" ? t("projectCard.stopping") : t("projectCard.working")}
    </span>
  );
}

// 封面是卡片，文字坐落在它下面。一个菜单，从“...”开始，在悬浮时显示，然后右键点击。
export function ProjectCard({ project, onOpen, actions, agentStatus, selection, showType = true }: ProjectCardProps) {
  const { menu, error } = useProjectMenu(project, onOpen, actions);
  const attention = useProjectAttention(project.id);
  // 在选择时，一个项目的菜单将执行若干项目中的一个。
  const selecting = !!selection?.selecting;
  const card = (
    <article className={`project-card${selectionClass(selection)}`}>
      <div className="project-card-body">
      <button className="project-card-open" type="button" onClick={(event) => openOrToggle(event, onOpen, selection)}
        aria-label={t("projectCard.open", { name: project.name })} aria-description={attentionLabel(attention)}>
        <ProjectCover project={project} />
        <span className="project-card-meta">
          {showType ? <ProjectTypeMark type={project.type} /> : null}
          <span className="project-card-copy">
            <span className="project-card-title">
              <span className="project-card-name" title={project.name}>{project.name}{project.unreal && <small> · UE {project.unreal.version}</small>}</span>
              <ProjectAttentionMark attention={attention} />
            </span>
            <span className="project-card-details" title={projectTimestamp(project.updatedAt)}>
              <ProjectStatus project={project} agentStatus={agentStatus} />
            </span>
          </span>
        </span>
      </button>
      {selection ? <SelectMark project={project} selection={selection} /> : null}
      {menu && !selecting ? <span className="project-card-actions"><ProjectMenuButton project={project} menu={menu} /></span> : null}
      </div>
      {error ? <p className="project-card-error" role="alert">{error}</p> : null}
    </article>
  );
  return menu ? <ContextMenu items={menu} disabled={selecting}>{card}</ContextMenu> : card;
}

/** 一个项目作为项目列表的一行：封面，名称，类型和编辑时，其菜单与其卡相同。 */
export function ProjectRow({ project, onOpen, actions, agentStatus, selection }: ProjectCardProps) {
  const { menu, error } = useProjectMenu(project, onOpen, actions);
  const attention = useProjectAttention(project.id);
  const selecting = !!selection?.selecting;
  const row = (
    <div className={`project-row${selectionClass(selection)}`}>
      <button className="project-row-open" type="button" onClick={(event) => openOrToggle(event, onOpen, selection)}
        aria-label={t("projectCard.open", { name: project.name })} aria-description={attentionLabel(attention)}>
        <ProjectCover project={project} />
        <span className="project-card-title">
          <span className="project-card-name" title={project.name}>{project.name}{project.unreal && <small> · UE {project.unreal.version}</small>}</span>
          <ProjectAttentionMark attention={attention} />
        </span>
        <span className="project-row-type">
          <ProjectTypeIcon type={project.type} size={14} />
          {projectTypeLabel(project.type)}
        </span>
        <span className="project-row-time" title={projectTimestamp(project.updatedAt)}>
          <ProjectStatus project={project} agentStatus={agentStatus} />
        </span>
      </button>
      {selection ? <SelectMark project={project} selection={selection} /> : null}
      {menu && !selecting ? <span className="project-row-actions"><ProjectMenuButton project={project} menu={menu} /></span> : null}
      {error ? <p className="project-card-error" role="alert">{error}</p> : null}
    </div>
  );
  return menu ? <ContextMenu items={menu} disabled={selecting}>{row}</ContextMenu> : row;
}

function selectionClass(selection?: ProjectSelection): string {
  if (!selection?.selecting) return "";
  return selection.selected ? " is-selecting is-selected" : " is-selecting";
}

/** 输出一个项目并将其保存为 `<name>.zip`。如果被取消保存，则决定将其保存为 false。 */
export async function downloadProjectArchive(project: ProjectState): Promise<boolean> {
  return saveProjectDownload("project", project.id, `${project.name}.zip`);
}

/** 项目类型为图标，在工具提示中命名。 */
function ProjectTypeMark({ type }: { type: ProjectState["type"] }) {
  const label = projectTypeLabel(type);
  return (
    <Tooltip content={label}>
      <span className="project-card-type" aria-label={label} role="img">
        <ProjectTypeIcon type={type} size={14} />
      </span>
    </Tooltip>
  );
}

/**
 * 重命名，复制和删除任意项目卡列表。 `reload` 每次更改后运行； `error` 是最后一个失败，用于显示页面。
 */
export function useProjectActions(reload: () => Promise<unknown>): {
  actionsFor: (project: ProjectState) => ProjectCardActions;
  dialogs: ReactNode;
  error?: string;
} {
  const [renaming, setRenaming] = useState<ProjectState>();
  const [removing, setRemoving] = useState<ProjectState>();
  const [error, setError] = useState<string>();

  async function run(action: () => Promise<unknown>): Promise<void> {
    setError(undefined);
    try {
      await action();
      await reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  const actionsFor = (project: ProjectState): ProjectCardActions => ({
    onRename: () => setRenaming(project),
    onDuplicate: () => void run(() => duplicateProject(project.id)),
    onDelete: () => setRemoving(project),
  });

  const dialogs = (
    <>
      {renaming ? <ProjectRenameDialog name={renaming.name} onClose={() => setRenaming(undefined)} onConfirm={(input) => {
        const project = renaming;
        setRenaming(undefined);
        const name = input.trim();
        if (name && name !== project.name) void run(() => renameProject(project.id, name));
      }} /> : null}
      <ProjectRemovalDialog project={removing} onClose={() => setRemoving(undefined)} onConfirm={(project) => {
        setRemoving(undefined);
        void run(() => deleteProject(project.id));
      }} />
    </>
  );
  return { actionsFor, dialogs, error };
}

/** 询问项目删除前，并说其文件是否也删除。 */
export function ProjectRemovalDialog({ project, onClose, onConfirm }: {
  project?: ProjectState;
  onClose: () => void;
  onConfirm: (project: ProjectState) => void;
}) {
  const removal = project ? projectRemoval(project) : undefined;
  return <Dialog open={!!project} onClose={onClose} size="sm"
    title={removal?.title ?? ""} description={removal?.description}
    footer={<>
      <Button onClick={onClose}>{t("common.cancel")}</Button>
      <Button variant={removal?.deletes ? "danger" : "primary"} onClick={() => onConfirm(project!)}>
        {removal?.deletes ? t("common.delete") : t("projectCard.removeConfirm")}
      </Button>
    </>} />;
}

/** 项目的封面，或者没有或选择模板时的默认模板。 */
export function ProjectCover({ project }: { project: ProjectState }) {
  const [failedUrl, setFailedUrl] = useState<string>();
  const [cover, near] = useNearViewport<HTMLSpanElement>();
  const template = project.appearance?.cover === "template";
  const { url } = useProjectImagePreview(project, !template && near ? "cover" : undefined);

  return (
    <span ref={cover} className="project-card-preview" aria-hidden="true">
      {url && url !== failedUrl ? <img src={url} alt="" onError={() => setFailedUrl(url)} /> : <ProjectPlaceholder projectId={project.id} appearance={project.appearance} />}
    </span>
  );
}

export function projectTime(value: string, now = new Date()): string {
  const updatedAt = new Date(value);
  const elapsed = now.getTime() - updatedAt.getTime();
  if (!Number.isFinite(elapsed) || elapsed < 60_000) return t("projectCard.editedJustNow");
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 60) return t("projectCard.editedMinutes", { count: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t("projectCard.editedHours", { count: hours });
  const days = Math.floor(hours / 24);
  if (days < 7) return t("projectCard.editedDays", { count: days });
  const includeYear = updatedAt.getFullYear() !== now.getFullYear();
  return t("projectCard.editedOn", {
    date: updatedAt.toLocaleDateString(language, {
      month: "short",
      day: "numeric",
      ...(includeYear ? { year: "numeric" } : {}),
    }),
  });
}

function projectTimestamp(value: string): string | undefined {
  const updatedAt = new Date(value);
  if (!Number.isFinite(updatedAt.getTime())) return undefined;
  return updatedAt.toLocaleString(language, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}
