import { useId, useState, type Ref } from "react";
import { createPortal } from "react-dom";
import type { ProjectState } from "@/shared/contracts/contracts.js";
import { t } from "@/renderer/i18n.js";
import { X } from "@/renderer/icons.js";
import { ProjectGeneralSettings } from "./project-appearance-settings.js";
import { IconButton, Tabs, useModal } from "@/renderer/ui/index.js";

export type ProjectSettingsTab = "general" | "workspace";

/** 工作区显示自己的标签，而项目的设置是打开的。 */
export interface ProjectSettingsSlot {
  node: HTMLElement;
  onBusyChange: (busy: boolean) => void;
  onClose: () => void;
}

/**
 * 从项目菜单中可以找到的项目设置，用于每个项目类型：常规，以及工作区本身的标签。标签会挂载，因此一个未保存的表格会存活在它们之间。
 */
export function ProjectSettings({ project, initialTab, workspaceTab, workspaceRef, busy, onRename, onClose }: {
  project: ProjectState;
  initialTab: ProjectSettingsTab;
  /** 工作区标签的名称；没有标签，它就没有标签。 */
  workspaceTab?: string;
  /** 标签的体格，工作区所制造的。 */
  workspaceRef: Ref<HTMLDivElement>;
  /** 工作区的标签是保存的，所以设置保持开放。 */
  busy: boolean;
  onRename: (name: string) => void;
  onClose: () => void;
}) {
  const titleId = useId();
  const [chosen, setTab] = useState(initialTab);
  // 当项目改变时，工作区在设置打开时会丢失标签。
  const tab = chosen === "workspace" && !workspaceTab ? "general" : chosen;
  const close = () => { if (!busy) onClose(); };
  const panel = useModal(true, close);
  return createPortal(
    <div className="ui-backdrop" onPointerDown={(event) => { if (event.target === event.currentTarget) close(); }}>
      <div ref={panel} className="ui-dialog ui-dialog-md project-settings" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
        <div className="ui-dialog-head">
          <h2 id={titleId} className="ui-dialog-title">{t("projectSettings.title")}</h2>
          <IconButton size="sm" label={t("common.close")} className="ui-dialog-close" disabled={busy} onClick={close}><X size="md" /></IconButton>
        </div>
        {workspaceTab ? <div className="project-settings-tabs">
          <Tabs<ProjectSettingsTab> variant="pills" label={t("projectSettings.title")} value={tab} onChange={setTab} tabs={[
            { value: "general", label: t("projectSettings.tab.general") },
            { value: "workspace", label: workspaceTab },
          ]} />
        </div> : null}
        <div className="project-settings-tab ui-dialog-body" hidden={tab !== "general"}><ProjectGeneralSettings project={project} onRename={onRename} /></div>
        {workspaceTab ? <div className="project-settings-tab" ref={workspaceRef} hidden={tab !== "workspace"} /> : null}
      </div>
    </div>,
    document.body,
  );
}
