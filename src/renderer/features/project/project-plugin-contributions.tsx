import { createContext, useContext, useEffect, useState, useSyncExternalStore } from "react";
import type { ProjectState } from "@/shared/contracts/contracts.js";
import { matchesWhen, type WhenContext } from "@/shared/plugins/plugin-when.js";
import type { ProjectInputMap, ProjectPluginChange, ProjectPluginCommand, ProjectPluginPreview, ProjectPreviewDevice, ProjectPreviewFilter } from "@/shared/plugins/plugins.js";
import { getPluginPanels, getProjectPluginPreview, getProjectPlugins, listProjectPluginChanges, listProjectPluginCommands, undoProjectPluginChange, type PluginPanel } from "@/renderer/api/api.js";
import { language, t } from "@/renderer/i18n.js";
import { Spinner, MoreHorizontal } from "@/renderer/icons.js";
import { useReadyRuntimeGeneration } from "@/renderer/features/desktop/runtime-connection.js";
import { Alert, Button, Empty, IconButton, Skeleton } from "@/renderer/ui/index.js";
import { PanelTool, PanelToolsMenu } from "@/renderer/features/workspace/panel-tools.js";
import type { PanelId } from "@/renderer/layouts/workspace-layout.js";
import "@/renderer/features/plugin/plugin-frame.css";

// 项目的插件会给其工作区添加什么：内置的外观板，在槽中命令其显示的列表名称，以及预览设备、 过滤器和游戏板地图。项目 shell 每当其插件可能改变时都会再次读取它们。

export const pluginPanelId = (panel: Pick<PluginPanel, "plugin" | "id">): PanelId => `plugin:${panel.plugin}:${panel.id}`;

/** `when` 在一个项目中看到的；这里什么都不知道的名字都留在 undefined。 */
export function projectWhenContext(project: Pick<ProjectState, "type" | "pluginType"> & { preview?: Pick<ProjectState["preview"], "status"> }, plugins: Iterable<string>): WhenContext {
  return {
    values: {
      "project.type": project.pluginType?.id ?? project.type,
      ...(project.preview?.status ? { "preview.status": project.preview.status } : {}),
      platform: typeof window === "undefined" ? undefined : window.ohMyGameDesktop?.platform ?? "web",
    },
    plugins: new Set(plugins),
  };
}

/** 命令发出得多么迅速，在它拥有技能时首先命名它的技能。 */
export function commandPrompt(run: { prompt: string; skill?: string }): string {
  return run.skill ? `Use the ${run.skill} skill.\n\n${run.prompt}` : run.prompt;
}

/**
 * 插件页的 `command.run` 是如何运行的。工具与本地命令运行在插件中。页面从不发送消息：提示只填充作曲者，并且只允许页；其他应用命令以菜单的形式运行。
 */
export function pageCommand(panel: Pick<PluginPanel, "plugin" | "capabilities">, command: ProjectPluginCommand | undefined):
  | { kind: "plugin" }
  | { kind: "fill"; text: string }
  | { kind: "app"; command: ProjectPluginCommand } {
  if (!command || "tool" in command.run || "native" in command.run) return { kind: "plugin" };
  if (!("prompt" in command.run)) return { kind: "app", command };
  if (!panel.capabilities.composer) throw new Error(`${panel.plugin} can't use the composer`);
  return { kind: "fill", text: commandPrompt(command.run) };
}

/** 命令显示一个插槽，以显示顺序。 */
export function commandsForSlot(commands: readonly ProjectPluginCommand[], slot: string, context: WhenContext): ProjectPluginCommand[] {
  return commands.filter((command) => command.slots.some((entry) => entry.slot === slot && matchesWhen(entry.when, context)));
}

/**
 * 命令从项目中的某个地方运行，比如画布节点。提示不需要任何命令：作曲家已经发送了画布选择。
 */
export interface PluginCommandTarget {
  /** 传递给一个宣布 `run.input` 的本地命令；其他命令则从菜单中运行。 */
  input?: unknown;
}

/**
 * 项目的插件命令和如何运行一个，用于显示自己一个插槽的工作区深处的视图（游戏工具栏，画布），在项目之外，没有。
 */
export interface PluginSlots {
  commands: readonly ProjectPluginCommand[];
  when: WhenContext;
  run: (command: ProjectPluginCommand, target?: PluginCommandTarget) => Promise<unknown>;
  /** 插件中打开的目录文件等待允许，如引擎文件。 */
  waiting?: readonly WaitingPlugin[];
  /** 允许此项目中的 `waiting` 之一。 */
  allow?: (id: string) => Promise<void>;
}

/** 打开目录文件的插件，等待允许。 */
export interface WaitingPlugin {
  id: string;
  displayName: string;
}

export const PluginSlotsContext = createContext<PluginSlots | undefined>(undefined);

/** 插件在此项目中的命令，以及如何运行一个；需要等待允许的插件，可能添加一些。 */
export function usePluginSlot(slot: string): { commands: ProjectPluginCommand[]; run: PluginSlots["run"]; waiting: readonly WaitingPlugin[]; allow: (id: string) => Promise<void> } {
  const slots = useContext(PluginSlotsContext);
  return {
    commands: slots ? commandsForSlot(slots.commands, slot, slots.when) : [],
    run: slots?.run ?? (async () => undefined),
    waiting: slots?.waiting ?? [],
    allow: slots?.allow ?? (async () => undefined),
  };
}

/** "/"列表：带有 `slash` 名称的命令，以及 `composer.slash` 位中的命令。 */
export function slashCommands(commands: readonly ProjectPluginCommand[], context: WhenContext): ProjectPluginCommand[] {
  const slotted = new Set(commandsForSlot(commands, "composer.slash", context));
  return commands.filter((command) => slotted.has(command) || (command.slash && !command.slots.some((entry) => entry.slot === "composer.slash")));
}

// 当打开的项目插件改变时跳出，所以像画布一样在外壳上查看，再读一遍。
let pluginsRevision = 0;
const pluginsListeners = new Set<() => void>();
export function announceProjectPluginsChanged(): void {
  pluginsRevision += 1;
  for (const listener of pluginsListeners) listener();
}
const readPluginsRevision = () => pluginsRevision;
export function useProjectPluginsRevision(): number {
  return useSyncExternalStore((listener) => { pluginsListeners.add(listener); return () => pluginsListeners.delete(listener); }, readPluginsRevision, readPluginsRevision);
}

/**
 * `filesRevision` 只读过面板再次：一个项目自己的插件是其中的文件，智能体可以任意转动添加，更改或删除。
 */
export function useProjectPluginContributions(project: Pick<ProjectState, "id" | "type" | "pluginType"> & { preview?: Pick<ProjectState["preview"], "status"> } | undefined, revision: number, filesRevision = 0): {
  panels: PluginPanel[];
  commands: ProjectPluginCommand[];
  previewDevices: ProjectPreviewDevice[];
  previewFilters: ProjectPreviewFilter[];
  inputMaps: ProjectInputMap[];
  when: WhenContext;
  waiting: WaitingPlugin[];
} {
  const generation = useReadyRuntimeGeneration();
  const [loaded, setLoaded] = useState<{ projectId: string; commands: ProjectPluginCommand[]; preview: ProjectPluginPreview; active: string[]; waiting: WaitingPlugin[] }>();
  const [panels, setPanels] = useState<{ projectId: string; panels: PluginPanel[] }>();
  const projectId = project?.id;
  useEffect(() => {
    if (!projectId) return;
    let disposed = false;
    // 无法读取插件的项目只显示内置面板。
    void getPluginPanels(projectId, language).catch((): PluginPanel[] => []).then((next) => {
      if (!disposed) setPanels({ projectId, panels: next });
    });
    return () => { disposed = true; };
  }, [projectId, revision, generation, filesRevision]);
  useEffect(() => {
    if (!projectId) return;
    let disposed = false;
    void Promise.all([
      listProjectPluginCommands(projectId).catch((): ProjectPluginCommand[] => []),
      getProjectPluginPreview(projectId).catch((): ProjectPluginPreview => ({ devices: [], filters: [], inputMaps: [] })),
      // `project.plugin('<id>')` 询问每个活动插件，无论是否有面板。
      getProjectPlugins(projectId).then((view) => Array.isArray(view?.plugins) ? view.plugins : []).catch(() => []),
    ]).then(([commands, preview, plugins]) => {
      const active = plugins.flatMap((plugin) => plugin.status === "active" ? [plugin.id] : []);
      // 游戏板上只提供一个像引擎一样启动游戏的游戏。
      const waiting = plugins.flatMap((plugin) => plugin.detected && plugin.startsGame && plugin.status === "needs-consent"
        ? [{ id: plugin.id, displayName: plugin.displayName }] : []);
      if (!disposed) setLoaded({ projectId, commands, preview, active, waiting });
    });
    return () => { disposed = true; };
  }, [projectId, revision, generation]);
  if (!project || loaded?.projectId !== project.id || panels?.projectId !== project.id) return { panels: [], commands: [], previewDevices: [], previewFilters: [], inputMaps: [], when: { values: {}, plugins: new Set() }, waiting: [] };
  const when = projectWhenContext(project, [...loaded.active, ...[...panels.panels, ...loaded.commands].map((item) => item.plugin)]);
  return {
    // 页面需要它的地址；一个没有它就不能显示。
    panels: panels.panels.filter((panel) => panel.url && matchesWhen(panel.when, when)),
    commands: loaded.commands,
    previewDevices: loaded.preview.devices,
    previewFilters: loaded.preview.filters,
    inputMaps: loaded.preview.inputMaps,
    when,
    waiting: loaded.waiting,
  };
}

/** 一个面板的工具栏命令中有多少个显示为按钮；其余的则在菜单中。 */
export const PLUGIN_TOOLBAR_BUTTONS = 3;

/**
 * 插件面板的命令在工具栏中，以显示顺序排列。应用在它自己的控制器旁绘制它们，而插件无法隐藏或移动。命令一次运行。
 */
export function PluginPanelToolbar({ commands, onRun }: {
  commands: readonly ProjectPluginCommand[];
  onRun: (command: ProjectPluginCommand) => Promise<unknown>;
}) {
  const [running, setRunning] = useState<ReadonlySet<string>>(new Set());
  const run = (command: ProjectPluginCommand) => {
    if (running.has(command.id)) return;
    setRunning((current) => new Set(current).add(command.id));
    void onRun(command).finally(() => setRunning((current) => {
      const next = new Set(current);
      next.delete(command.id);
      return next;
    }));
  };
  if (!commands.length) return null;
  const rest = commands.slice(PLUGIN_TOOLBAR_BUTTONS);
  return <div className="plugin-toolbar">
    {/* 在狭义的区域内，按钮从最后一个折叠成QQ。 */}
    {commands.slice(0, PLUGIN_TOOLBAR_BUTTONS).map((command) => {
      const busy = running.has(command.id);
      return <PanelTool key={command.id} id={`command:${command.id}`} menu={[{ label: command.title, disabled: busy, onSelect: () => run(command) }]}>
        <Button variant="ghost" size="sm" title={command.title} aria-busy={busy} disabled={busy}
          icon={busy ? <Spinner size="sm" /> : undefined} onClick={() => run(command)}>
          <span className="plugin-toolbar-label">{command.title}</span>
        </Button>
      </PanelTool>;
    })}
    {rest.length ? <PanelToolsMenu placement="bottom-end" items={rest.map((command) => ({ label: command.title, disabled: running.has(command.id), onSelect: () => run(command) }))}
      trigger={(props) => <IconButton {...props} size="sm" label={t("pluginCommands.more")}><MoreHorizontal size="sm" /></IconButton>} /> : null}
  </div>;
}

/** 项目插件在轮次外的改变，每个插件都有自己的 Undo。标签为项目插件。 */
export function PluginChanges({ projectId, busy, onUndone }: {
  projectId: string;
  /** 智能体正在工作；撤销等待完成。 */
  busy: boolean;
  onUndone?: () => void;
}) {
  const [changes, setChanges] = useState<ProjectPluginChange[]>();
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState<string>();
  const load = () => listProjectPluginChanges(projectId).then((next) => { setChanges(next); setError(undefined); });
  useEffect(() => {
    setChanges(undefined);
    void load().catch((cause: unknown) => setError(message(cause)));
  }, [projectId]);

  async function undo(change: ProjectPluginChange): Promise<void> {
    setPending(change.id);
    setError(undefined);
    try {
      await undoProjectPluginChange(projectId, change.id);
      onUndone?.();
      await load();
    } catch (cause) {
      setError(message(cause));
    } finally {
      setPending(undefined);
    }
  }

  return <>
    <p className="project-plugins-intro">{t("pluginChanges.hint")}</p>
    {error ? <Alert tone="danger" title={error} /> : null}
    {busy ? <Alert title={t("pluginChanges.busy")} /> : null}
    {!changes && !error ? <Skeleton height={120} /> : null}
    {changes && !changes.length ? <Empty title={t("pluginChanges.empty")} /> : null}
    {changes?.map((change) => <div className="project-plugin" key={change.id}>
      <span className="project-plugin-text">
        <strong>{change.title}</strong>
        <small>
          {change.plugin} · {new Date(change.at).toLocaleString(language)}
          {change.unrecorded ? null : <>{" · "}{t("pluginChanges.files", { count: change.changed.length })}</>}
        </small>
        {change.failed ? <small className="project-plugin-note">{t("pluginChanges.failed", { error: change.failed })}</small> : null}
        {change.unrecorded ? <small className="project-plugin-note">{t("pluginChanges.unrecorded")}</small> : null}
        {change.late ? <small className="project-plugin-note">{t("pluginChanges.late")}</small> : null}
        {change.cleared ? <small className="project-plugin-note">{t("pluginChanges.cleared")}</small> : null}
      </span>
      {change.undone ? <span className="project-plugins-count">{t("pluginChanges.undone")}</span>
        : change.cleared ? null
        : change.changed.length ? <Button size="sm" disabled={busy || pending !== undefined} onClick={() => void undo(change)}>{t("pluginChanges.undo")}</Button> : null}
    </div>)}
  </>;
}

function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
