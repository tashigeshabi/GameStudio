import { previewPageUrl as isolatedPreviewUrl } from "@/shared/preview/preview-page.js";
import {
  Check,
  Copy,
  Gamepad2,
  MoreHorizontal,
  MousePointer2,
  ChevronDown,
  ChevronRight,
  Code2,
  ExternalLink,
  FileCode2,
  FileDocument,
  FilePlain,
  FileStyle,
  FileText,
  Folder,
  FolderOpen,
  Globe2,
  Music2,
  FolderPlus,
  Image as ImageIcon,
  TriangleAlert,
  Layers3,
  Spinner,
  Monitor,
  Pencil,
  Plus,
  Play,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Palette,
  Smartphone,
  Server,
  Tablet,
  Terminal,
  Plug,
  Trash2,
  X,
  type IconComponent,
} from "@/renderer/icons.js";
import { usePluginSlot, useProjectPluginsRevision } from "@/renderer/features/project/project-plugin-contributions.js";
import { Fragment, lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState, type ComponentProps, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Tree, type NodeRendererProps, type TreeApi } from "react-arborist";
import { isBuiltinPreviewViewport, PREVIEW_VIEWPORTS, PROJECT_FILE_EDITORS } from "@/shared/contracts/contracts.js";
import type { LibrarySource, PreviewViewport, ProjectFileEditor, ProjectFileOpenMode, ProjectState, WorkspaceFile, WorkspaceFileContent } from "@/shared/contracts/contracts.js";
import { AssetSourceBrowser } from "@/renderer/features/asset/asset-source-browser.js";
import { trimmedVideoFile } from "@/renderer/features/asset/video-trimmer.js";
import { forgetSourceSearches } from "@/renderer/features/asset/library-source-searches.js";
import type { GameRename } from "@/shared/contracts/publish-v1.js";
import type { ProjectInputMap, ProjectPreviewDevice, ProjectPreviewFilter } from "@/shared/plugins/plugins.js";
import { colorMatrixValues, type PreviewColorFilter } from "@/shared/preview/preview-filter.js";
import type { GamepadKeyMap } from "@/shared/preview/preview-input.js";
import type { PlaytestWatchState } from "@/shared/preview/playtest.js";
import { buildsWebPreview, projectEngaged, supportsWebPreview } from "@/shared/project/project-runtime.js";
import { isProjectDataPath, isProjectMediaPath } from "@/shared/project/project-layout.js";
import type { GameTuningState } from "@/shared/contracts/game-tuning.js";
import { GameTuningPanel } from "@/renderer/features/workspace/game-tuning-panel.js";
import { uploadProjectMedia, createWorkspaceEntry, deleteWorkspaceEntry, setPreviewInputMap, setPreviewPicking, getProjectCover, getProjectCoverState, getWorkspaceFile, listWorkspaceFiles, renameWorkspaceEntry, setProjectCover, listLibrarySources } from "@/renderer/api/api.js";
import { captureElementImage } from "@/renderer/features/preview/page-capture.js";
import { AssetThumbnailProvider } from "@/renderer/features/asset/asset-thumbnail-cache.js";
import { AssetThumbnail, WorkspaceAssetDialog, assetSortDetail, fileExtension, fileName, filterAssets, hasMediaType, libraryAssetOriginLabel, mediaTypeLabel, type BrowsableAsset, type MediaFilter, type ProjectAssetFilters } from "@/renderer/features/asset/asset-browser.js";
import { sortAssets, type AssetSort } from "@/renderer/features/asset/asset-sort.js";
import { useNearViewport } from "@/renderer/features/asset/asset-gallery.js";
import { AssetSortSelect, ProjectAssetFilterRow, useAssetSort } from "@/renderer/features/asset/library-filters.js";
import "@/renderer/features/asset/library.css";
import { ProjectRenameDialog } from "@/renderer/features/project/project-rename-dialog.js";
import { HighlightedCode } from "@/renderer/features/workspace/highlighted-code.js";
import { MarkdownContent } from "@/renderer/components/markdown-content.js";
import { PublishDialog, type PublishDetails } from "@/renderer/features/publish/publish-dialog.js";
import { ProjectPreviewSettings } from "@/renderer/pages/settings/project-preview-settings.js";
import type { ProjectSettingsSlot } from "@/renderer/pages/settings/project-settings.js";
import { AssetMedia } from "@/renderer/features/asset/asset-gallery.js";
import { useWorkspaceAssetUrl, useWorkspaceImagePreview } from "@/renderer/hooks/use-workspace-asset-url.js";
import { useWorkspaceFiles } from "@/renderer/hooks/use-workspace-files.js";
import { useWebGamePlayer } from "@/renderer/hooks/use-web-game-player.js";
import { GameRecordStatus, recordMenuItem, useGameRecording } from "@/renderer/features/preview/game-recording.js";
import { ErrorBoundary } from "@/renderer/app/error-boundary.js";
import { gamePanelAddable, panelTitle } from "@/renderer/layouts/workspace-layout.js";
import { useReadyRuntimeGeneration, useRuntimeConnection } from "@/renderer/features/desktop/runtime-connection.js";
import { DesktopGamePreview } from "@/renderer/features/preview/desktop-game-preview.js";
import { t } from "@/renderer/i18n.js";
import { GitChangesList, useWorkspaceGitChanges, WorkspaceGitDiff } from "@/renderer/features/workspace/workspace-git-changes.js";
import type { PanelNodes } from "@/renderer/layouts/panel-layout.js";
import { PanelTool, PanelTools, PanelToolsMenu } from "@/renderer/features/workspace/panel-tools.js";
import { useCanvasDocuments } from "@/renderer/hooks/use-canvas-documents.js";
import { Button, CategoryMark, Disclosure, Empty, ErrorDetails, IconButton, Loading, MediaTile, MenuAtPoint, SearchInput, Tabs, useConfirm, type MenuEntry, type MenuItem } from "@/renderer/ui/index.js";
import { GameIcon } from "@/renderer/components/game-icon.js";

const CanvasWorkspace = lazy(() => import("@/renderer/features/canvas/canvas-workspace.js").then((module) => ({ default: module.CanvasWorkspace })));
const DesignDocumentPanel = lazy(() => import("@/renderer/features/workspace/design-document-panel.js").then((module) => ({ default: module.DesignDocumentPanel })));
type WorkspaceContextMenu = { path: string; directory: boolean; x: number; y: number };
type WorkspaceFileChange = { from?: string; to?: string };
type WorkspaceEntryAction = "new-file" | "new-folder" | "rename" | "delete" | "copy-path";

export function workspacePathAfterChange(selectedPath: string | undefined, change: WorkspaceFileChange): string | undefined {
  if (!change.from) return change.to ?? selectedPath;
  if (!selectedPath || (selectedPath !== change.from && !selectedPath.startsWith(`${change.from}/`))) return selectedPath;
  return change.to ? `${change.to}${selectedPath.slice(change.from.length)}` : undefined;
}
interface CodingWorkspaceProps {
  project?: ProjectState;
  publishing: boolean;
  workspaceRevision: number;
  /** 最新调制解调器值为守护进程所宣布。 */
  gameTuning?: GameTuningState;
  previewPaused?: boolean;
  onPublish: (details: PublishDetails) => Promise<boolean>;
  publishDialog?: "open" | "success";
  onClosePublish: () => void;
  onRestart: (project?: ProjectState, reinstall?: boolean) => void;
  onStop?: () => Promise<void>;
  onAskAgent?: (text: string) => void;
  /** 在没有面板时显示第一个视图的显示布。 */
  canvasOpen?: boolean;
  onDesignSaveReady?: (save: (() => Promise<void>) | undefined) => void;
  onDesignContextChange?: (context: import("@/shared/contracts/contracts.js").PromptContext | undefined) => void;
  /** 请智能体将画布上选中的图像的外观保存为 Skill。 */
  onSaveStyleSkill?: () => void;
  onProjectUpdated?: (project: ProjectState) => void;
  /** 出版游戏的页面从出版对话框中改名为。 */
  onGameRenamed?: (renamed: GameRename) => void;
  openFileRequest?: { path: string; id: number };
  /** 设计文件下一条信息参考，以工作区路径进行。 */
  referencedDocument?: string;
  /** 下一封消息中引用设计文件，或停止引用。 */
  onReferenceDocument?: (document: { id: string; title: string } | undefined) => void;
  /** 引用设计文件中选取的文本输入下一条信息。 */
  onQuoteDocument?: (text: string) => void;
  /** 选择下一个消息元素的预览页。 */
  pickingClient?: string;
  onPickingChange?: (client: string | undefined) => void;
  /** 预览设备是项目插件添加的。 */
  previewDevices?: readonly ProjectPreviewDevice[];
  /** 颜色过滤项目插件添加。 */
  previewFilters?: readonly ProjectPreviewFilter[];
  /** 游戏板映射了项目插件添加的图案。 */
  inputMaps?: readonly ProjectInputMap[];
  /** 显示此工作区的标签时显示此项目设置。 */
  settingsSlot?: ProjectSettingsSlot;
  /** 打开此工作区标签上的项目设置。 */
  onOpenSettings?: () => void;
  /**
   * 将观点变成的面板，没有这些面板（在测试中），第一种观点就已经形成。
   */
  panels?: CodingPanels;
}

/** 工作区的观点，每个面板自己的。 */
export type CodingView = "preview" | "design" | "canvas" | "code" | "assets";

export interface CodingPanels {
  /** 每个视图都使：其面板的体和在标签条中的控制。 */
  nodes: Record<CodingView, PanelNodes>;
  /** 人现在能看见的视角。 */
  visible: ReadonlySet<CodingView>;
  /** 将视图带向前，如果关闭则打开其面板。 */
  onShow: (view: CodingView) => void;
  /** 顶部栏的Play槽，它从任何视图中打开了自己的窗口中的游戏。 */
  play?: HTMLElement | null;
}

export function CodingWorkspace({
  project,
  publishing,
  workspaceRevision,
  gameTuning,
  previewPaused = false,
  onPublish,
  publishDialog,
  onClosePublish,
  onRestart,
  onStop,
  onAskAgent,
  canvasOpen = false,
  onDesignSaveReady,
  onDesignContextChange,
  onSaveStyleSkill,
  onProjectUpdated,
  onGameRenamed,
  openFileRequest,
  referencedDocument,
  onReferenceDocument,
  onQuoteDocument,
  pickingClient,
  onPickingChange,
  previewDevices = NO_DEVICES,
  previewFilters = NO_FILTERS,
  inputMaps = NO_INPUT_MAPS,
  settingsSlot,
  onOpenSettings,
  panels,
}: CodingWorkspaceProps) {
  const supportsPreview = supportsWebPreview(project);
  const hasPreview = supportsWebPreview(project);
  const visible = panels?.visible ?? new Set<CodingView>([canvasOpen ? "canvas" : hasPreview ? "preview" : "code"]);
  const shows = (view: CodingView) => visible.has(view);
  const show = (view: CodingView) => panels?.onShow(view);
  // 一个视图的主体在它第一次显示然后停留时挂载，所以隐藏面板保留它的位置（设计画布，打开的文件）。
  const opened = useRef(new Set<CodingView>());
  for (const view of visible) opened.current.add(view);
  const [designHeaderActions, setDesignHeaderActions] = useState<HTMLDivElement | null>(null);
  const [documentToolbar, setDocumentToolbar] = useState<HTMLDivElement | null>(null);
  // 设计文件和画布显示同样的文件，所以它们共享。加载会创建项目的画布，所以它等待两个都打开。
  const documentsOpened = !!project && (opened.current.has("design") || opened.current.has("canvas"));
  const documents = useCanvasDocuments(project?.id ?? "", documentsOpened);
  const documentsRef = useRef(documents);
  documentsRef.current = documents;
  // 保存设计会保存画布，它也会保存文档，或者在画布尚未打开的情况下单独保存文档。
  const canvasSave = useRef<(() => Promise<void>) | undefined>(undefined);
  const registerCanvasSave = useCallback((save: (() => Promise<void>) | undefined) => { canvasSave.current = save; }, []);
  const saveDesign = useCallback(() => canvasSave.current ? canvasSave.current() : documentsRef.current.flush(), []);
  useEffect(() => {
    if (!documentsOpened) return;
    onDesignSaveReady?.(saveDesign);
    return () => onDesignSaveReady?.(undefined);
  }, [documentsOpened, onDesignSaveReady, saveDesign]);
  const [chosenViewport, setViewport] = useState<PreviewViewport>(project?.previewViewport ?? "fit");
  const { viewport, device } = shownViewport(chosenViewport, previewDevices);
  // 仅此访问；插件已消失的过滤器已关闭。
  const [filterId, setFilterId] = useState<string>();
  const filter = previewFilters.find((item) => item.id === filterId);
  const [tuningOpen, setTuningOpen] = useState(false);
  const [previewPath, setPreviewPath] = useState(project?.previewPath ?? "/");
  const [previewClient] = useState(() => crypto.randomUUID());
  const [actualPreviewPath, setActualPreviewPath] = useState(project?.previewPath ?? "/");
  const [logsOpen, setLogsOpen] = useState(false);
  const [knownPaths, setKnownPaths] = useState<string[]>(["/"]);
  const [files, setFiles] = useState<WorkspaceFile[]>([]);
  const [codeFileRequest, setCodeFileRequest] = useState(openFileRequest);
  const codeRequestId = useRef(0);
  const [filesLoading, setFilesLoading] = useState(false);
  const [filesError, setFilesError] = useState<string>();
  const [filesRevision, setFilesRevision] = useState(0);
  const [reload, setReload] = useState(0);
  const [agentPlaytestWatch, setAgentPlaytestWatch] = useState<PlaytestWatchState | undefined>(() => (
    typeof window !== "undefined" && window.ohMyGameDesktop?.agentPlaytests ? { visible: false, activeSessions: 0 } : undefined
  ));
  const [agentPlaytestWatchPending, setAgentPlaytestWatchPending] = useState(false);
  const preview = project?.preview;
  const previewBaseUrl = preview?.status === "ready" ? preview.url : undefined;
  const player = useWebGamePlayer(supportsPreview ? project?.id : undefined, previewBaseUrl, preview?.revision, preview?.pages?.find((page) => page.source === "player")?.path);
  const nativePreview = typeof window !== "undefined" && window.ohMyGameDesktop?.webGamePlayer?.preview;
  const gameClient = nativePreview ? player.client ?? previewClient : previewClient;
  const previewPageUrl = previewBaseUrl ? isolatedPreviewUrl(new URL(previewPath, previewBaseUrl).toString(), "editor", gameClient) : undefined;
  const currentPreviewUrl = previewBaseUrl ? isolatedPreviewUrl(new URL(actualPreviewPath, previewBaseUrl).toString(), "editor", gameClient) : undefined;
  const previewStage = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const page = preview?.pages?.find((page) => nativePreview ? page.client === gameClient : player.open ? page.source === "player" : page.client === previewClient);
    if (!page) return;
    setActualPreviewPath(page.path);
    setKnownPaths((current) => current.includes(page.path) ? current : [...current, page.path]);
  }, [preview?.pages, gameClient, previewClient, player.open, nativePreview]);

  useEffect(() => {
    setPreviewPath(project?.previewPath ?? "/");
    setActualPreviewPath(project?.previewPath ?? "/");
  }, [project?.id, project?.previewPath]);

  useEffect(() => {
    if (preview?.status !== "ready") setPreviewPath(actualPreviewPath);
  }, [preview?.status]);
  const previousPlayerOpen = useRef(false);
  useEffect(() => {
    if (!nativePreview && previousPlayerOpen.current && !player.open) {
      const page = preview?.pages?.find((page) => page.source === "player");
      if (page) { setPreviewPath(page.path); setActualPreviewPath(page.path); }
    }
    previousPlayerOpen.current = player.open;
  }, [player.open]);

  useEffect(() => {
    setViewport(project?.previewViewport ?? "fit");
  }, [project?.id, project?.previewViewport]);

  useEffect(() => setFilterId(undefined), [project?.id]);
  // 关闭直到人选择一个；记住这个设备上的每个项目。
  const [inputMapId, setInputMapId] = useState(() => savedInputMap(project?.id));
  useEffect(() => setInputMapId(savedInputMap(project?.id)), [project?.id]);
  // 读取插件再次给出新的对象；只有不同的地图会改变任何事物。
  const inputMap = inputMaps.find((item) => item.id === inputMapId);
  const inputMapJson = inputMap && JSON.stringify(inputMap.map);
  const runtimeGeneration = useReadyRuntimeGeneration();
  useEffect(() => {
    if (!project?.id || !inputMapJson) return;
    const projectId = project.id;
    sendInputMap(projectId, JSON.parse(inputMapJson) as GamepadKeyMap);
    return () => sendInputMap(projectId, null);
  }, [project?.id, inputMapJson, runtimeGeneration]);
  const chooseInputMap = (id: string | undefined) => {
    setInputMapId(id);
    if (project?.id) saveInputMap(project.id, id);
  };
  // 桌面游戏自画自画的过滤器，在预览和播放中都是一样。
  const setNativeFilter = typeof window !== "undefined" ? window.ohMyGameDesktop?.webGamePlayer?.setFilter : undefined;
  const filterJson = filter && JSON.stringify(gameFilter(filter));
  useEffect(() => {
    if (!setNativeFilter || !project?.id || !filterJson) return;
    const projectId = project.id;
    void setNativeFilter(projectId, JSON.parse(filterJson) as PreviewColorFilter).catch(() => {});
    return () => { void setNativeFilter(projectId, null).catch(() => {}); };
  }, [setNativeFilter, project?.id, filterJson]);

  useEffect(() => {
    setKnownPaths(["/"]);
  }, [project?.id]);

  useEffect(() => {
    const watch = window.ohMyGameDesktop?.agentPlaytests;
    if (!watch) return;
    let disposed = false;
    const unsubscribe = watch.onState((state) => { if (!disposed) setAgentPlaytestWatch(state); });
    void watch.state().then((state) => { if (!disposed) setAgentPlaytestWatch(state); }).catch(() => undefined);
    return () => { disposed = true; unsubscribe(); };
  }, []);

  useEffect(() => {
    setFiles([]);
    setFilesError(undefined);
    setCodeFileRequest(undefined);
  }, [project?.id]);

  useEffect(() => {
    if (!project || !shows("assets")) return;
    let disposed = false;
    setFilesLoading(true);
    setFilesError(undefined);
    void listWorkspaceFiles(project.id).then((result) => {
      if (disposed) return;
      setFiles(result);
    }).catch((cause) => {
      if (!disposed) setFilesError(errorMessage(cause));
    }).finally(() => {
      if (!disposed) setFilesLoading(false);
    });
    return () => { disposed = true; };
  }, [project?.id, shows("assets"), workspaceRevision, filesRevision]);

  useEffect(() => {
    if (!openFileRequest) return;
    setCodeFileRequest({ path: openFileRequest.path, id: ++codeRequestId.current });
    show("code");
  }, [openFileRequest?.id]);

  function navigatePreview(path: string): void {
    if (!previewBaseUrl) return;
    const nextPath = normalizePreviewPath(path);
    setPreviewPath(nextPath);
    setActualPreviewPath(nextPath);
    setKnownPaths((current) => current.includes(nextPath) ? current : [...current, nextPath]);
  }

  function refreshPreview(): void {
    if (player.open) {
      void player.reload();
      return;
    }
    if (!nativePreview) setPreviewPath(actualPreviewPath);
    setReload((value) => value + 1);
  }

  function playGame(): void {
    void player.play({ path: actualPreviewPath, viewport: playerViewport(viewport, device) });
  }

  async function toggleAgentPlaytestWatch(): Promise<void> {
    const watch = window.ohMyGameDesktop?.agentPlaytests;
    if (!watch || agentPlaytestWatchPending) return;
    setAgentPlaytestWatchPending(true);
    try { setAgentPlaytestWatch(await watch.setVisible(!agentPlaytestWatch?.visible)); }
    catch { try { setAgentPlaytestWatch(await watch.state()); } catch {} }
    finally { setAgentPlaytestWatchPending(false); }
  }

  const picking = pickingClient !== undefined && pickingClient === gameClient;
  async function setPicking(active: boolean): Promise<void> {
    if (!project) return;
    onPickingChange?.(active ? gameClient : undefined);
    try { await setPreviewPicking(project.id, gameClient, active); }
    catch { if (active) onPickingChange?.(undefined); }
  }
  // 选择结束的时候，它在页面消失。
  useEffect(() => {
    if (pickingClient !== undefined && (pickingClient !== gameClient || preview?.status !== "ready" || !shows("preview"))) {
      if (project) void setPreviewPicking(project.id, pickingClient, false).catch(() => undefined);
      onPickingChange?.(undefined);
    }
  }, [pickingClient, gameClient, preview?.status, shows("preview")]);
  useEffect(() => {
    if (!picking) return;
    const onKey = (event: globalThis.KeyboardEvent) => { if (event.key === "Escape") void setPicking(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [picking]);

  const canPlay = !player.open && (!project || preview?.status === "waiting" || preview?.status === "starting");
  // 只有标题栏中的图标， Windows 与其窗口按钮共享；标签名称。
  const playButton = supportsPreview ? <IconButton
    size="sm"
    active={player.open}
    label={player.pending ? t("workspace.openingGame") : player.open ? t("workspace.returnToGame") : t("workspace.playInWindow")}
    disabled={player.pending || (player.checking && !player.error) || canPlay}
    onClick={playGame}
  >{player.pending ? <Spinner size="sm" /> : <Play size="sm" />}</IconButton> : null;
  // 录音从游戏的QQ菜单开始；只有一次正在播放，除了Play。
  const recording = useGameRecording(supportsPreview ? project?.id : undefined);
  const recordItem = recordMenuItem(recording, player.open || preview?.status === "ready");
  const recordButton = <GameRecordStatus recording={recording} />;
  // 完成的录音是项目媒体中的新文件。
  useEffect(() => { if (recording.state.saved) setFilesRevision((value) => value + 1); }, [recording.state.saved]);
  const [codeToolbar, setCodeToolbar] = useState<HTMLDivElement | null>(null);
  const openCode = (path: string) => {
    setCodeFileRequest({ path, id: ++codeRequestId.current });
    show("code");
  };

  const views: Record<CodingView, { toolbar?: ReactNode; body: ReactNode } | undefined> = {
    preview: hasPreview ? {
      toolbar: supportsPreview ? <>
        <PreviewControls
          path={actualPreviewPath}
          paths={knownPaths}
          status={preview?.status}
          previewUrl={currentPreviewUrl}
          viewport={viewport}
          devices={previewDevices}
          filters={previewFilters}
          filter={filter?.id}
          onFilterChange={setFilterId}
          inputMaps={inputMaps}
          inputMap={inputMap?.id}
          onInputMapChange={chooseInputMap}
          agentPlaytestWatch={agentPlaytestWatch}
          agentPlaytestWatchPending={agentPlaytestWatchPending}
          picking={picking}
          pickDisabled={!project || preview?.status !== "ready" || player.open}
          tuningOpen={tuningOpen}
          onToggleTuning={buildsWebPreview(project) ? undefined : () => setTuningOpen((open) => !open)}
          recordItem={recordItem}
          logsOpen={logsOpen}
          onLogs={() => setLogsOpen((open) => !open)}
          onNavigate={navigatePreview}
          onRefresh={refreshPreview}
          onRestart={() => onRestart()}
          onTogglePicking={() => void setPicking(!picking)}
          onToggleAgentPlaytestWatch={() => void toggleAgentPlaytestWatch()}
          onViewportChange={setViewport}
        />
        {panels ? null : recordButton}
        {panels ? null : playButton}
      </> : undefined,
      body: <>
        {supportsPreview ? (
          <div className="coding-workspace-preview-panel">
            <ErrorBoundary label={t("errorBoundary.label.preview")} resetKey={previewPageUrl}>
            <PreviewView
              project={project} client={gameClient} onAskAgent={onAskAgent} onLogs={() => setLogsOpen(true)} onOpenFile={openCode} reload={reload} revision={workspaceRevision} url={previewPageUrl} viewport={viewport} device={device} filter={filter}
              pausedAfterRecovery={previewPaused}
              active={shows("preview")} playerOpen={player.open} suspended={player.suspended} pending={player.pending || player.checking}
              error={player.error} onPlay={playGame} stageRef={previewStage}
              onRetry={() => onRestart()} onSettings={onOpenSettings}
            />
            </ErrorBoundary>
            {picking ? <span className="preview-pick-hint" role="status">{t("workspace.pickHint")}</span> : null}
            {tuningOpen && project && !buildsWebPreview(project) ? <GameTuningPanel projectId={project.id} previewReady={preview?.status === "ready"} announced={gameTuning} revision={workspaceRevision} onAskAgent={onAskAgent} onClose={() => setTuningOpen(false)} /> : null}
          </div>
        ) : null}
      </>,
    } : project && gamePanelAddable(project) ? {
      // 一个没有网络预览的通用项目：它的引擎插件会说如何播放，否则开关在项目设置中。
      body: <GameStartEmpty onOpenSettings={onOpenSettings} />,
    } : undefined,
    design: project ? {
      toolbar: <div className="viewer-publish design-doc-toolbar" ref={setDocumentToolbar} />,
      body: <Suspense fallback={<Loading />}><DesignDocumentPanel
        project={project} documents={documents} toolbarTarget={documentToolbar} referenced={referencedDocument}
        onReference={(document) => onReferenceDocument?.(document)} onQuote={(text) => onQuoteDocument?.(text)} onAskAgent={onAskAgent}
      /></Suspense>,
    } : undefined,
    canvas: project ? {
      toolbar: <div className="viewer-publish design-header-actions" ref={setDesignHeaderActions} />,
      body: <Suspense fallback={<Loading />}><CanvasWorkspace
        project={project} documents={documents} onProjectUpdated={onProjectUpdated} headerActionsTarget={designHeaderActions} onSaveReady={registerCanvasSave} onContextChange={onDesignContextChange} onSaveStyleSkill={onSaveStyleSkill}
      /></Suspense>,
    } : undefined,
    code: {
      toolbar: <div className="code-toolbar" ref={setCodeToolbar} />,
      body: project ? <WorkspaceCodeView
        key={project.id}
        toolbarTarget={codeToolbar}
        projectId={project.id}
        revision={workspaceRevision + filesRevision}
        enabled={shows("code")}
        openFileRequest={codeFileRequest}
        onFilesChanged={() => setFilesRevision((value) => value + 1)}
      /> : null,
    },
    assets: {
      body: <AssetsView
        key={project?.id}
        projectId={project?.id}
        files={files.filter((file) => file.mediaType && !file.directory)}
        loading={filesLoading}
        error={filesError}
        revision={workspaceRevision + filesRevision}
        onShowInCode={openCode}
        onFilesChanged={() => setFilesRevision((value) => value + 1)}
      />,
    },
  };

  // 每个视图都保留工作区的课目，因此其样式在任意面板内都坚守不下，预览日志覆盖了视觉中的视图底部，是游戏的第一。
  const logsView = (["preview", "code", "assets", "canvas", "design"] as const).find((view) => views[view] && shows(view));
  const viewPane = (view: CodingView, body: ReactNode, header?: ReactNode) => (
    <section className="viewer-pane coding-workspace" data-active-tab={view} aria-label={t("workspace.label")}>
      {header}
      {body}
      {supportsPreview && logsOpen && view === logsView ? <PreviewLogs project={project} onClose={() => setLogsOpen(false)} /> : null}
    </section>
  );
  const topPlay = panels?.play && playButton ? createPortal(<>{recordButton}{playButton}</>, panels.play) : null;
  const placed = (Object.keys(views) as CodingView[]).map((view) => {
    const content = views[view];
    if (!content) return null;
    if (!panels) {
      // 即位：只显示什么，其控制器在标题中。
      return shows(view) ? <Fragment key={view}>{viewPane(view, content.body, content.toolbar ? <header className="pane-header viewer-header"><div className="viewer-publish">{content.toolbar}</div></header> : null)}</Fragment> : null;
    }
    if (!opened.current.has(view)) return null;
    const nodes = panels.nodes[view];
    // 每个面板本身都失效，而其他的则不起作用。
    return <Fragment key={view}>
      {content.toolbar ? createPortal(<PanelTools from={nodes.toolbar}><div className="viewer-publish">{content.toolbar}</div></PanelTools>, nodes.toolbar) : null}
      {createPortal(<ErrorBoundary label={panelTitle(view === "preview" ? "game" : view)} resetKey={project?.id}>{viewPane(view, content.body)}</ErrorBoundary>, nodes.body)}
    </Fragment>;
  });

  return (
    <>
      {placed}
      {topPlay}
      {project && publishDialog ? <PublishDialog project={project} publishing={publishing} justPublished={publishDialog === "success"} onClose={onClosePublish} onPublish={onPublish} onRenamed={onGameRenamed} /> : null}
      {project && settingsSlot ? createPortal(<ProjectPreviewSettings
        project={project}
        previewDevices={previewDevices}
        previewActions={supportsPreview ? {
          onReinstall: () => onRestart(undefined, true),
          onStop: onStop ? () => { void player.close().catch(() => {}).then(onStop); } : undefined,
        } : undefined}
        onClose={settingsSlot.onClose}
        onBusyChange={settingsSlot.onBusyChange}
        onSaved={(updated) => onProjectUpdated?.(updated)}
      />, settingsSlot.node) : null}
    </>
  );
}

function PreviewControls({
  path,
  paths,
  status,
  previewUrl,
  viewport,
  devices,
  filters,
  filter,
  onFilterChange,
  inputMaps,
  inputMap,
  onInputMapChange,
  agentPlaytestWatch,
  agentPlaytestWatchPending,
  picking,
  pickDisabled,
  tuningOpen,
  onToggleTuning,
  recordItem,
  logsOpen,
  onLogs,
  onNavigate,
  onRefresh,
  onRestart,
  onTogglePicking,
  onToggleAgentPlaytestWatch,
  onViewportChange,
}: {
  path: string;
  paths: string[];
  status?: ProjectState["preview"]["status"];
  previewUrl?: string;
  viewport: PreviewViewport;
  devices: readonly ProjectPreviewDevice[];
  filters: readonly ProjectPreviewFilter[];
  filter?: string;
  onFilterChange: (filter: string | undefined) => void;
  inputMaps: readonly ProjectInputMap[];
  inputMap?: string;
  onInputMapChange: (map: string | undefined) => void;
  agentPlaytestWatch?: PlaytestWatchState;
  agentPlaytestWatchPending: boolean;
  picking: boolean;
  pickDisabled: boolean;
  tuningOpen: boolean;
  /** 游戏无法调谐时缺席。 */
  onToggleTuning?: () => void;
  /** 开始录制；当游戏现在无法录制时缺席。 */
  recordItem?: MenuItem;
  logsOpen: boolean;
  onLogs: () => void;
  onNavigate: (path: string) => void;
  onRefresh: () => void;
  onRestart: () => void;
  onTogglePicking: () => void;
  onToggleAgentPlaytestWatch: () => void;
  onViewportChange: (viewport: PreviewViewport) => void;
}) {
  const gameMore = usePluginSlot("game.more");
  return (
    <div className="preview-controls">
      <PreviewLocation disabled={!previewUrl} path={path} paths={paths} onNavigate={onNavigate} />
      <PanelTool id="pick" menu={[{ label: t("workspace.pickElement"), icon: <MousePointer2 size="sm" />, checked: picking, disabled: pickDisabled && !picking, onSelect: onTogglePicking }]}>
        <IconButton size="sm" className="preview-pick-button" label={picking ? t("workspace.stopPicking") : t("workspace.pickElement")}
          active={picking} disabled={pickDisabled && !picking} onClick={onTogglePicking}><MousePointer2 size="sm" /></IconButton>
      </PanelTool>
      {/* 只有当智能体玩游戏，或窗口被要求时，切换才做任何事情。 */}
      {agentPlaytestWatch && (agentPlaytestWatch.activeSessions > 0 || agentPlaytestWatch.visible) ? (
        <PanelTool id="playtest" priority={2} menu={[{ label: t("workspace.agentPlaytest"), icon: <Gamepad2 size="sm" />, checked: agentPlaytestWatch.visible,
          disabled: agentPlaytestWatchPending, onSelect: onToggleAgentPlaytestWatch }]}>
          <Button size="sm" variant="ghost" className={`preview-agent-watch-button${agentPlaytestWatch.visible ? " is-active" : ""}`}
            aria-pressed={agentPlaytestWatch.visible} disabled={agentPlaytestWatchPending}
            title={agentPlaytestWatch.visible ? t("workspace.hidePlaytest") : t("workspace.showPlaytest")}
            icon={<Gamepad2 size="sm" />} onClick={onToggleAgentPlaytestWatch}>{t("workspace.agentPlaytest")}</Button>
        </PanelTool>
      ) : null}
      <PanelTool id="refresh" priority={3} menu={[{ label: t("workspace.reloadPreview"), icon: <RefreshCw size="sm" />, disabled: status !== "ready", onSelect: onRefresh }]}>
        <IconButton size="sm" label={t("workspace.reloadPreview")} disabled={status !== "ready"} onClick={onRefresh}><RefreshCw size="sm" /></IconButton>
      </PanelTool>
      <PanelToolsMenu placement="bottom-end" trigger={(props) => <IconButton {...props} size="sm" label={t("workspace.moreActions")}><MoreHorizontal size="sm" /></IconButton>} items={[
        ...(onToggleTuning ? [{ label: t("gameTuning.title"), icon: <SlidersHorizontal size="sm" />, checked: tuningOpen, onSelect: onToggleTuning }] : []),
        ...(recordItem ? [recordItem] : []),
        ...(onToggleTuning || recordItem ? ["separator" as const] : []),
        ...(previewUrl ? [{ label: t("workspace.openInBrowser"), icon: <ExternalLink size="sm" />, onSelect: () => openPreviewInBrowser(previewUrl) }] : []),
        { label: t("projectSettings.restartPreview"), icon: <Server size="sm" />, disabled: status === "waiting" || status === "starting", onSelect: onRestart },
        { label: logsOpen ? t("workspace.closeLogs") : t("workspace.logs"), icon: <Terminal size="sm" />, onSelect: onLogs },
        "separator",
        ...viewportMenu({ value: viewport, devices, onChange: onViewportChange, filters, filter, onFilterChange, inputMaps, inputMap, onInputMapChange }),
        // 项目的插件的游戏条目，在应用之后。
        ...(gameMore.commands.length ? ["separator" as const, ...gameMore.commands.map((command) => ({ label: command.title, icon: <Plug size="sm" />, onSelect: () => void gameMore.run(command) }))] : []),
      ]} />
    </div>
  );
}

/**
 * 人物浏览器中的页面，作为自己的客户端：共享编辑器的ID会接管编辑器的重装流和元素选择。桌面应用向浏览器发送一个新的窗口网页；其 openExternal 是用于登录页面，拒绝游戏本地地址。
 */
function openPreviewInBrowser(url: string): void {
  window.open(isolatedPreviewUrl(url, "external"), "_blank", "noopener,noreferrer");
}

function PreviewLocation({
  disabled,
  path,
  paths,
  onNavigate,
}: {
  disabled: boolean;
  path: string;
  paths: string[];
  onNavigate: (path: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const popoverId = useId();
  const normalizedQuery = query.trim() ? normalizePreviewPath(query) : undefined;
  const matchingPaths = paths.filter((knownPath) => knownPath.toLowerCase().includes(query.trim().toLowerCase()));
  const options = normalizedQuery && !matchingPaths.includes(normalizedQuery)
    ? [...matchingPaths, normalizedQuery]
    : matchingPaths;

  useEffect(() => {
    if (!open) return;
    search.current?.focus();
    const onPointerDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  function navigate(nextPath: string): void {
    onNavigate(nextPath);
    setOpen(false);
    setQuery("");
    trigger.current?.focus();
  }

  // 根部有一个页面的游戏不需要地址。
  if (path === "/" && paths.every((knownPath) => knownPath === "/")) return null;
  return (
    <div className="preview-location" ref={root}>
      <button
        ref={trigger}
        className="preview-location-trigger"
        type="button"
        aria-controls={popoverId}
        aria-expanded={open}
        aria-haspopup="dialog"
        disabled={disabled}
        onClick={() => {
          setQuery("");
          setOpen((current) => !current);
        }}
        title={path}
      >
        <span className="preview-location-path">{path}</span>
        <ChevronDown className={open ? "preview-location-chevron-open" : undefined} size="sm" />
      </button>
      {open ? (
        <div className="preview-location-popover" id={popoverId} role="dialog" aria-label={t("workspace.previewPages")}>
          <form
            className="preview-location-search"
            onSubmit={(event) => {
              event.preventDefault();
              if (normalizedQuery) navigate(normalizedQuery);
            }}
          >
            <Search size="md" />
            <input
              ref={search}
              aria-label={t("workspace.findPage")}
              placeholder={t("workspace.findPage")}
              spellCheck={false}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || !normalizedQuery) return;
                event.preventDefault();
                navigate(normalizedQuery);
              }}
            />
          </form>
          <div className="preview-location-options">
            {options.map((option) => (
              <button
                className="preview-location-option"
                type="button"
                aria-current={option === path ? "page" : undefined}
                key={option}
                onClick={() => navigate(option)}
              >
                <span>{option === path ? <Check size="sm" /> : null}</span>
                <strong>{option}</strong>
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

interface ViewportChoices {
  value: PreviewViewport; devices: readonly ProjectPreviewDevice[]; onChange: (value: PreviewViewport) => void;
  filters: readonly ProjectPreviewFilter[]; filter?: string; onFilterChange: (filter: string | undefined) => void;
  inputMaps: readonly ProjectInputMap[]; inputMap?: string; onInputMapChange: (map: string | undefined) => void;
}

function viewportMenu({ value, devices, onChange, filters, filter, onFilterChange, inputMaps, inputMap, onInputMapChange }: ViewportChoices): MenuEntry[] {
  return [
    { heading: t("workspace.viewportLabel") },
    ...[...PREVIEW_VIEWPORTS, ...devices.map((device) => device.id)].map((viewport) => ({
      label: viewportLabel(viewport, devices), icon: <ViewportIcon viewport={viewport} devices={devices} />,
      radio: true, checked: viewport === value, onSelect: () => onChange(viewport),
    })),
    ...(filters.length ? [{ heading: t("workspace.filterLabel") }, ...[undefined, ...filters].map((item) => ({
      label: item?.title ?? t("workspace.noFilter"), icon: <Palette size="sm" />, radio: true, checked: item?.id === filter, onSelect: () => onFilterChange(item?.id),
    }))] : []),
    ...(inputMaps.length ? [{ heading: t("workspace.gamepadLabel") }, ...[undefined, ...inputMaps].map((item) => ({
      label: item?.title ?? t("workspace.noGamepad"), icon: <Gamepad2 size="sm" />, radio: true, checked: item?.id === inputMap, onSelect: () => onInputMapChange(item?.id),
    }))] : []),
  ];
}

function ViewportIcon({ viewport, devices }: { viewport: PreviewViewport; devices: readonly ProjectPreviewDevice[] }) {
  const device = devices.find((item) => item.id === viewport);
  if (device) return <Smartphone size="sm" style={device.width > device.height ? { transform: "rotate(90deg)" } : undefined} />;
  if (viewport === "tablet") return <Tablet size="sm" />;
  if (viewport === "mobile") return <Smartphone size="sm" />;
  if (viewport === "mobile-landscape") return <Smartphone size="sm" style={{ transform: "rotate(90deg)" }} />;
  return <Monitor size="sm" />;
}

function viewportLabel(viewport: PreviewViewport, devices: readonly ProjectPreviewDevice[]): string {
  const device = devices.find((item) => item.id === viewport);
  if (device) return t("workspace.viewport.device", { title: device.title, width: device.width, height: device.height });
  if (viewport === "tablet") return t("workspace.viewport.tablet");
  if (viewport === "mobile") return t("workspace.viewport.mobile");
  if (viewport === "mobile-landscape") return t("workspace.viewport.mobileLandscape");
  return t("projectSettings.device.fit");
}

const NO_DEVICES: readonly ProjectPreviewDevice[] = [];
const NO_FILTERS: readonly ProjectPreviewFilter[] = [];
const NO_INPUT_MAPS: readonly ProjectInputMap[] = [];
const inputMapKey = (projectId: string) => `ohmygame:input-map:${projectId}`;

// 一次一个，所以关闭地图和再次到达不能另一条路。
let inputMapRequests = Promise.resolve();
function sendInputMap(projectId: string, map: GamepadKeyMap | null): void {
  inputMapRequests = inputMapRequests.then(() => setPreviewInputMap(projectId, map)).catch(() => {});
}

/** 被选中的人为此设备上的项目绘制的游戏板映射图；可能无法保存。 */
export function savedInputMap(projectId: string | undefined): string | undefined {
  if (!projectId) return undefined;
  try { return localStorage.getItem(inputMapKey(projectId)) ?? undefined; } catch { return undefined; }
}

function saveInputMap(projectId: string, id: string | undefined): void {
  try {
    if (id) localStorage.setItem(inputMapKey(projectId), id);
    else localStorage.removeItem(inputMapKey(projectId));
  } catch { /* 只能为这次访问而努力。 */ }
}

/** 用来画一个过滤器的，用于桌面游戏主机。 */
const gameFilter = ({ colorSpace, matrix, offset }: PreviewColorFilter): PreviewColorFilter => ({ colorSpace, matrix, ...(offset ? { offset } : {}) });

/**
 * 预览的视图显示，插件设备就是。插件丢失或尚未读取的设备显示为“ 适合”。
 */
export function shownViewport(viewport: PreviewViewport, devices: readonly ProjectPreviewDevice[]): { viewport: PreviewViewport; device?: ProjectPreviewDevice } {
  if (isBuiltinPreviewViewport(viewport)) return { viewport };
  const device = devices.find((item) => item.id === viewport);
  return device ? { viewport, device } : { viewport: "fit" };
}

export function playerViewport(viewport: PreviewViewport, device?: Pick<ProjectPreviewDevice, "width" | "height">): { width: number; height: number } {
  if (device) return { width: device.width, height: device.height };
  if (viewport === "mobile") return { width: 375, height: 667 };
  if (viewport === "mobile-landscape") return { width: 667, height: 375 };
  if (viewport === "tablet") return { width: 768, height: 1024 };
  return { width: 1280, height: 720 };
}

export function PreviewView({ project, client, onAskAgent, onOpenFile, onLogs, reload, revision, url, viewport, device, filter, active = true, playerOpen = false, suspended = false, pending = false, pausedAfterRecovery = false, error, onPlay, onRetry, onSettings, stageRef }: {
  client?: string; onAskAgent?: (text: string) => void; onOpenFile?: (path: string) => void; onLogs?: () => void;
  project?: ProjectState; reload: number; revision: number; url?: string; viewport: PreviewViewport;
  /** 插件设备 `viewport` 名称，当它命名为。 */
  device?: Pick<ProjectPreviewDevice, "width" | "height">;
  /** 游戏上方的彩色过滤器；封面没有同时取用，所以它会保持游戏外观。 */
  filter?: PreviewColorFilter;
  active?: boolean; playerOpen?: boolean; suspended?: boolean; pending?: boolean; error?: string; onPlay?: () => void;
  pausedAfterRecovery?: boolean;
  stageRef?: React.Ref<HTMLDivElement>;
  onRetry?: () => void; onSettings?: () => void;
}) {
  const runtime = useRuntimeConnection();
  const preview = project?.preview;
  const frame = useRef<HTMLElement | null>(null);
  const native = typeof window !== "undefined" ? window.ohMyGameDesktop?.webGamePlayer?.preview : undefined;
  const captureTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [started, setStarted] = useState(active && !suspended);
  const [cover, setCover] = useState<string>();
  const diagnostic = preview?.diagnostics?.length
    ? preview.diagnostics.find((item) => native ? item.client === client : playerOpen ? item.source === "player" : item.client === client)
    : preview?.diagnostic;
  const [failedCopyDiagnostic, setFailedCopyDiagnostic] = useState<typeof diagnostic>();
  const copyAttempt = useRef(0);
  const captureBlocked = useRef(false);
  captureBlocked.current = !!diagnostic || runtime.status !== "ready" || !!filter;
  const filterId = useId().replaceAll(":", "");

  useEffect(() => {
    if (diagnostic || runtime.status !== "ready") clearTimeout(captureTimer.current);
  }, [diagnostic, runtime.status]);

  useEffect(() => {
    if (suspended) { if (!native) setStarted(false); clearTimeout(captureTimer.current); }
    else if (active) setStarted(true);
  }, [suspended, active]);

  useEffect(() => {
    setCover(undefined);
    if (!project || !playerOpen) return;
    let disposed = false;
    let objectUrl: string | undefined;
    void getProjectCover(project.id).then((blob) => {
      if (disposed || !blob) return;
      objectUrl = URL.createObjectURL(blob);
      setCover(objectUrl);
    }).catch(() => {});
    return () => { disposed = true; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [project?.id, playerOpen]);

  useEffect(() => () => clearTimeout(captureTimer.current), []);
  useEffect(() => {
    if (revision > 0 && frame.current) scheduleCoverCapture(frame.current);
  }, [revision]);

  function scheduleCoverCapture(element: HTMLElement): void {
    frame.current = element;
    clearTimeout(captureTimer.current);
    if (!project || !window.ohMyGameDesktop?.capturePage) return;
    captureTimer.current = setTimeout(() => {
      if (captureBlocked.current) return;
      void captureProjectCover(project.id, element, native ? () => native.capture(project.id) : undefined).catch(() => {});
    }, 1_000);
  }

  const showFrame = (active || started || (native && playerOpen)) && (native || !suspended) && preview?.status === "ready" && url;
  return (
    <div ref={stageRef} className={`viewer-stage viewer-stage-${device ? "device" : viewport}`}
      style={device ? { "--preview-device-width": `${device.width}px`, "--preview-device-ratio": `${device.width} / ${device.height}` } as React.CSSProperties : undefined}>
      {showFrame ? <div className="preview-frame-wrap" hidden={suspended}>
        {native && project ? <DesktopGamePreview
          bridge={native} refresh={window.ohMyGameDesktop!.webGamePlayer!.refresh} projectId={project.id} url={url!} reload={reload}
          visible={active && !suspended && !diagnostic && !error && runtime.status === "ready"}
          onReady={scheduleCoverCapture}
        /> : <iframe
          ref={(element) => { frame.current = element; }}
          key={`${url}:${reload}`} className="preview-frame" src={url}
          title={t("workspace.previewTitle", { name: project?.name ?? t("workspace.project") })}
          sandbox="allow-downloads allow-forms allow-modals allow-pointer-lock allow-same-origin allow-scripts"
          allow="gamepad; clipboard-write"
          style={filter ? { filter: `url(#${filterId})` } : undefined}
          onLoad={(event) => scheduleCoverCapture(event.currentTarget)}
        />}
        {filter && !native ? <svg className="preview-filter-definition" aria-hidden="true">
          <filter id={filterId} colorInterpolationFilters={filter.colorSpace}>
            <feColorMatrix type="matrix" values={colorMatrixValues(filter)} />
          </filter>
        </svg> : null}
      </div> : null}
      {suspended ? <div className="preview-player-state">
        {cover ? <img className="preview-player-cover" src={cover} alt="" /> : null}
        <Empty fill icon={pending ? <Spinner size="md" /> : <Play size="md" />}
          title={pending ? t("workspace.openingGame") : t("workspace.gameInWindow")}
          description={t("workspace.closeWindowHint")}
          action={playerOpen && onPlay ? <Button disabled={pending} onClick={onPlay}>{t("workspace.returnToGame")}</Button> : undefined} />
      </div> : !showFrame && project?.type === "general" && preview?.issue === "no-web-project" && preview.status === "waiting" ? <div className="preview-status-panel">
        <GameStartEmpty noWebProject onOpenSettings={onSettings} />
      </div> : !showFrame ? <div className="preview-status-panel">
        <PreviewState status={preview?.status} error={preview?.error} phase={preview?.phase} startedAt={preview?.startedAt} />
        {(pausedAfterRecovery || preview?.stopReason === "recovery") && preview?.status === "stopped" ? <p>{t("workspace.pausedAfterRecovery")}</p> : null}
        {preview?.status === "stopped" && preview.stopReason === "manual" ? <p>{t("workspace.stoppedManual")}</p> : preview?.status === "stopped" && preview.stopReason === "idle" ? <p>{t("workspace.stoppedIdle")}</p> : preview?.status === "stopped" && project && !projectEngaged(project) ? <p>{t("workspace.fromElsewhere")}</p> : preview?.status === "stopped" && project?.previewAutoStart === false ? <p>{t("workspace.autoDisabled")}</p> : null}
        {/* 一条出路，插件自己（如在引擎中运行）在其中；日志和设置比较安静，下面。 */}
        {onRetry && (preview?.status === "error" || preview?.status === "stopped") ? <div className="preview-recovery-actions">
          <Button variant="primary" disabled={runtime.status !== "ready"} onClick={onRetry}>{preview.status === "stopped" ? t("projectSettings.startPreview") : t("workspace.retryPreview")}</Button>
          {preview?.error && onAskAgent ? <Button onClick={() => onAskAgent(previewRepairPrompt(project, preview.error!))}>{t("workspace.askAgent")}</Button> : null}
          {preview.status === "error" ? <GameStartActions /> : null}
        </div> : preview?.status === "error" ? <div className="preview-recovery-actions"><GameStartActions /></div> : null}
        {(preview?.status === "error" || preview?.status === "stopped") && (onLogs || onSettings) ? <div className="preview-recovery-links">
          {onLogs ? <Button variant="ghost" size="sm" onClick={onLogs}>{t("workspace.viewLogs")}</Button> : null}
          {onSettings ? <Button variant="ghost" size="sm" onClick={onSettings}>{t("projectSettings.title")}</Button> : null}
        </div> : null}
        {preview?.status === "error" && preview.error ? <PreviewErrorDetails error={preview.error} /> : null}
      </div> : null}
      {diagnostic ? <div className="preview-diagnostic" role="alert">
        <strong>{diagnostic.kind === "compile" ? t("workspace.compileFailed") : diagnostic.kind === "runtime" ? t("workspace.runtimeError") : t("workspace.loadFailed")}</strong>
        <Disclosure summary={t("common.errorDetails")}><pre>{diagnostic.message}</pre></Disclosure>
        <p>{diagnostic.source === "playtest" ? t("workspace.source.playtest") : diagnostic.source === "player" ? t("workspace.source.player") : t("workspace.previewSource")}{diagnostic.path ? ` · ${diagnostic.path}` : ""}</p>
        <div className="preview-recovery-actions">
          <Button size="sm" onClick={async () => {
            const attempt = ++copyAttempt.current;
            setFailedCopyDiagnostic(undefined);
            try {
              await navigator.clipboard.writeText(diagnostic.message);
            } catch {
              if (attempt === copyAttempt.current) setFailedCopyDiagnostic(diagnostic);
            }
          }}>{t("workspace.copyError")}</Button>
          {failedCopyDiagnostic === diagnostic ? <span role="status">{t("common.copyFailed")}</span> : null}
          {onLogs ? <Button size="sm" onClick={onLogs}>{t("workspace.viewLogs")}</Button> : null}
          {onAskAgent ? <Button size="sm" onClick={() => onAskAgent(previewRepairPrompt(project, diagnostic.message))}>{t("workspace.askAgent")}</Button> : null}
          {onOpenFile && previewErrorFile(project, diagnostic.message) ? <Button size="sm" onClick={() => onOpenFile(previewErrorFile(project, diagnostic.message)!)}>{t("workspace.openSource")}</Button> : null}
        </div>
      </div> : null}
      {error ? <div className="preview-player-error" role="alert">{error}</div> : null}
    </div>
  );
}

async function captureProjectCover(projectId: string, frame: HTMLElement, capture?: () => Promise<Uint8Array>): Promise<void> {
  if ((await getProjectCoverState(projectId)).mode === "custom") return;
  // 发布对话框可以覆盖桌面窗口截图中的预览。
  if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
  const cover = await captureElementImage(frame, 800, undefined, capture);
  if (cover) await setProjectCover(projectId, cover, "auto");
}

export function normalizePreviewPath(value: string): string {
  const path = value.trim().replaceAll("\\", "/").replace(/^\/+/, "");
  return path ? `/${path}` : "/";
}

/**
 * 文件树既不拖动也不掉，因此它不会在页面拖动和掉落中出现。reaction-dnd的 HTML5 后端允许每个窗口一个，两个最终会自己（一个打开，另一个仍然挂载）的树会扔出"不能同时有两个 HTML5 后端"。
 */
const NO_DRAG_AND_DROP: NonNullable<ComponentProps<typeof Tree>["dndBackend"]> = () => ({
  setup() {},
  teardown() {},
  connectDragSource: () => () => {},
  connectDragPreview: () => () => {},
  connectDropTarget: () => () => {},
  profile: () => ({}),
});

export function WorkspaceFileBrowser({
  files,
  selectedPath,
  selectedFile,
  loading,
  error,
  onSelect,
  onOpenExternal,
  projectId,
  revision = 0,
  filesRevision = 0,
  imageRevision = revision + filesRevision,
  openFileRequestId,
  onFilesChanged = () => {},
  fileActions,
  renderFile,
  toolbarTarget,
  onDirectoryToggle,
  onSearchChange,
  onRefresh,
  treeLoading = false,
}: {
  files: WorkspaceFile[];
  selectedPath?: string;
  selectedFile?: WorkspaceFileContent;
  loading: boolean;
  error?: string;
  onSelect: (path: string) => void;
  onOpenExternal?: (path: string, mode: ProjectFileOpenMode) => Promise<void>;
  projectId?: string;
  revision?: number;
  filesRevision?: number;
  imageRevision?: number;
  openFileRequestId?: number;
  onFilesChanged?: (change: WorkspaceFileChange) => void;
  fileActions?: ReactNode;
  renderFile?: (file: WorkspaceFileContent) => ReactNode;
  /** 面板工具栏，打开文件的路径和行动所在。没有它，它们就会得到一个标题。 */
  toolbarTarget?: HTMLElement | null;
  onDirectoryToggle?: (directory: string, expanded: boolean) => void;
  onSearchChange?: (term: string) => void;
  onRefresh?: () => void;
  treeLoading?: boolean;
}) {
  // 一个刷新可以在新文件到达前移动选中内容。屏幕上所保留的内容只有所选文件。
  const openFile = selectedFile?.path === selectedPath ? selectedFile : undefined;
  const [searchTerm, setSearchTerm] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => onSearchChange?.(searchTerm), searchTerm.trim() ? 200 : 0);
    return () => clearTimeout(timer);
  }, [searchTerm, onSearchChange]);
  const [browserView, setBrowserView] = useState<"files" | "changes">("files");
  const [selectedGitPath, setSelectedGitPath] = useState<string>();
  const git = useWorkspaceGitChanges(projectId, revision, filesRevision);
  const showChanges = browserView === "changes" && git.data?.available;
  useEffect(() => { setBrowserView("files"); }, [projectId, openFileRequestId]);
  useEffect(() => {
    if (!git.data?.available) return;
    const items = git.data.changes;
    setSelectedGitPath((current) => items.some((item) => item.path === current) ? current : items[0]?.path);
  }, [git.data]);
  const tree = useMemo(() => workspaceFileTree(files), [files]);
  const selectedEntry = selectedPath ? files.find((file) => file.path === selectedPath && !file.directory) : undefined;
  const selectedMedia = selectedEntry && hasMediaType(selectedEntry) ? selectedEntry : undefined;
  const [treeElement, setTreeElement] = useState<HTMLDivElement | null>(null);
  const [contextMenu, setContextMenu] = useState<WorkspaceContextMenu>();
  const editors = useInstalledEditors();
  // 树会让孩子成为行组件，因此每个渲染物上的新功能会重新挂载每行。菜单会读取最新的状态。
  const rowMenu = useRef({ busy: false, onSelect });
  const renderTreeRow = useCallback((props: NodeRendererProps<WorkspaceFileNode>) => <WorkspaceTreeNode {...props} onContextMenu={projectId ? (node, event) => {
    event.preventDefault();
    event.stopPropagation();
    if (rowMenu.current.busy) return;
    if (node.data.path && !node.data.directory) rowMenu.current.onSelect(node.data.path);
    setContextMenu({
      path: node.data.path ?? node.data.id,
      directory: Boolean(node.data.directory || !node.isLeaf),
      x: event.clientX,
      y: event.clientY,
    });
  } : undefined} />, [projectId]);
  const [entryDialog, setEntryDialog] = useState<{ kind: "rename" | "file" | "folder"; path: string }>();
  const [actionError, setActionError] = useState<string>();
  const [busy, setBusy] = useState(false);
  rowMenu.current = { busy, onSelect };
  const codeElement = useRef<HTMLDivElement>(null);
  const [explorerWidth, setExplorerWidth] = useState(240);
  const explorerResize = useRef<{ clientX: number; width: number; maximum: number; current: number }>(null);
  const treeHeight = useElementHeight(treeElement);
  const fileTree = useRef<TreeApi<WorkspaceFileNode>>(null);
  const revealed = useRef<{ tree: TreeApi<WorkspaceFileNode>; path: string; request?: number }>(null);

  function finishExplorerResize(): void {
    if (explorerResize.current) setExplorerWidth(explorerResize.current.current);
    explorerResize.current = null;
  }

  // 选择文件时或从更改返回时将文件带入视图中构建新树。滚动也会打开其目录，所以刷新只带来新列表，将树留给个人拥有它的地方。
  useEffect(() => {
    const tree = fileTree.current;
    if (!selectedPath) revealed.current = null;
    if (!tree || treeLoading || !selectedPath || !files.some((file) => file.path === selectedPath)) return;
    const last = revealed.current;
    if (last?.tree === tree && last.path === selectedPath && last.request === openFileRequestId) return;
    const reveal = { tree, path: selectedPath, request: openFileRequestId };
    let disposed = false;
    let frame: number | undefined;
    void tree.scrollTo(selectedPath)?.then(() => {
      if (disposed) return;
      // 打开父目录可以加载孩子并移动行。只有在渲染完成后才能完成显示；等待的目录加载会取消此尝试。
      frame = requestAnimationFrame(() => {
        if (disposed) return;
        revealed.current = reveal;
        void tree.scrollTo(selectedPath);
        tree.select(selectedPath, { focus: false });
      });
    });
    return () => { disposed = true; if (frame !== undefined) cancelAnimationFrame(frame); };
  }, [files, selectedPath, openFileRequestId, treeHeight, showChanges, treeLoading]);

  async function mutate(operation: () => Promise<WorkspaceFileChange>): Promise<void> {
    if (busy) return;
    setBusy(true);
    setActionError(undefined);
    try { onFilesChanged(await operation()); }
    catch (cause) { setActionError(errorMessage(cause)); }
    finally { setBusy(false); }
  }

  const [confirm, confirmDialog] = useConfirm();
  async function entryAction(action: WorkspaceEntryAction, entry: WorkspaceContextMenu): Promise<void> {
    setContextMenu(undefined);
    setActionError(undefined);
    if (!projectId || busy) return;
    if (action === "rename") { setEntryDialog({ kind: "rename", path: entry.path }); return; }
    if (action === "new-file" || action === "new-folder") {
      const parent = entry.directory ? entry.path : entry.path.split("/").slice(0, -1).join("/");
      setEntryDialog({ kind: action === "new-file" ? "file" : "folder", path: parent });
      return;
    }
    if (action === "copy-path") {
      void navigator.clipboard.writeText(entry.path).catch((cause) => setActionError(errorMessage(cause)));
      return;
    }
    if (!(await confirm({
      title: entry.directory ? t("workspace.deleteFolderTitle") : t("workspace.deleteFileTitle"),
      description: entry.directory ? t("workspace.confirmDeleteFolder", { path: entry.path }) : t("workspace.confirmDelete", { path: entry.path }),
      confirmLabel: t("common.delete"),
      danger: true,
    }))) return;
    void mutate(async () => { await deleteWorkspaceEntry(projectId, entry.path); return { from: entry.path }; });
  }
  // 右键点击条目的动作；树上的空格给出前两个。
  function entryMenu(entry: WorkspaceContextMenu): MenuEntry[] {
    const act = (action: WorkspaceEntryAction) => () => void entryAction(action, entry);
    const openExternal = entry.path ? onOpenExternal : undefined;
    const openOptions = openExternal ? projectEntryOpenOptions(entry.directory, editors) : [];
    return [
      { label: t("workspace.newFile"), icon: <Plus size="sm" />, onSelect: act("new-file") },
      { label: t("workspace.newFolder"), icon: <FolderPlus size="sm" />, onSelect: act("new-folder") },
      ...(entry.path ? [
        "separator" as const,
        { label: t("common.rename"), icon: <Pencil size="sm" />, onSelect: act("rename") },
        { label: t("workspace.copyPath"), icon: <Copy size="sm" />, onSelect: act("copy-path") },
      ] : []),
      ...(openOptions.length ? ["separator" as const] : []),
      ...openOptions.map(({ mode, label, icon: Icon }) => ({ label, icon: <Icon size="sm" />, onSelect: () => {
        setActionError(undefined);
        void openExternal!(entry.path, mode).catch((cause: unknown) => setActionError(errorMessage(cause)));
      } })),
      ...(entry.path ? ["separator" as const, { label: t("common.delete"), icon: <Trash2 size="sm" />, danger: true, onSelect: act("delete") }] : []),
    ];
  }
  const shownFile = openFile && !showChanges ? openFile : undefined;
  const fileTools = shownFile ? <>
    {fileActions}
    {onOpenExternal ? <FileOpenActions path={shownFile.path} onOpen={onOpenExternal} /> : null}
  </> : null;
  const fileHeader = shownFile ? <>
    <span className="file-content-path" title={shownFile.path}>
      {shownFile.path.split("/").map((part, index, parts) => index === parts.length - 1
        ? <span key={index} className="file-content-name">{part}</span>
        : <span key={index}>{part}<span className="file-content-separator">/</span></span>)}
      {shownFile.truncated ? ` ${t("workspace.truncated")}` : ""}
    </span>
    {fileTools}
  </> : null;
  // 在面板的标签条中，文件树已经标记了打开的文件，所以该条条只保留其动作，并说文件被剪短时。
  const toolbar = toolbarTarget ? createPortal(<>
    <span className="file-content-note">{shownFile?.truncated ? t("workspace.truncated") : null}</span>
    {fileTools}
  </>, toolbarTarget) : null;
  if (loading && files.length === 0) return <WorkspaceState loading label={t("workspace.loadingCode")} />;
  if (error && !selectedPath && files.length === 0) return <WorkspaceState error={error} />;
  return <>
    {toolbar}
    {confirmDialog}
    <div className="code-view" ref={codeElement} style={{ "--file-explorer-width": `${explorerWidth}px` } as CSSProperties}>
      <div className="file-explorer">
        {git.data?.available || git.error ? <div className="file-explorer-views">
          {git.data?.available ? <nav aria-label={t("workspace.gitViews")}>
            <button type="button" aria-pressed={!showChanges} onClick={() => setBrowserView("files")}>{t("workspace.gitFiles")}</button>
            <button type="button" aria-pressed={Boolean(showChanges)} onClick={() => { setBrowserView("changes"); git.refresh(); }}>
              {t("workspace.gitChanges")}<span className="git-change-count">{git.data.changes.length}</span>
            </button>
          </nav> : <span className="git-changes-note" role="alert">{t("workspace.gitFailed")}</span>}
          <button type="button" className="icon-button" disabled={git.loading} onClick={git.refresh}
            title={t("workspace.gitRefresh")} aria-label={t("workspace.gitRefresh")}>
            <RefreshCw size="xs" className={git.loading ? "spin" : undefined} />
          </button>
        </div> : null}
        {onRefresh && error ? <p className="file-action-error" role="alert">{error}</p> : null}
        <div className="file-explorer-filter">
        <label className="file-filter">
          <Search size="sm" aria-hidden="true" />
          <input
            type="search"
            value={searchTerm}
            onChange={(event) => setSearchTerm(event.target.value)}
            placeholder={t("workspace.filterFiles")}
            aria-label={t("workspace.filterFilesLabel")}
          />
        </label>
        {onRefresh ? <IconButton size="sm" label={t("workspace.refreshFiles")} onClick={onRefresh} disabled={loading}><RefreshCw size="xs" className={loading ? "spin" : undefined} /></IconButton> : null}
        </div>
        {actionError ? <p className="file-action-error" role="alert">{actionError}</p> : null}
        {showChanges ? <GitChangesList data={git.data} loading={git.loading} error={git.error} search={searchTerm}
          selectedPath={selectedGitPath} onSelect={setSelectedGitPath} /> : <div className="file-tree" ref={setTreeElement} onContextMenu={(event) => {
          event.preventDefault();
          if (projectId && !busy) setContextMenu({ path: "", directory: true, x: event.clientX, y: event.clientY });
        }}>
          {treeHeight > 0 ? (
            <Tree
              ref={fileTree}
              data={tree}
              width="100%"
              height={treeHeight}
              rowHeight={24}
              indent={12}
              openByDefault={false}
              selection={selectedPath}
              searchTerm={searchTerm}
              searchMatch={(node, term) => node.data.name.toLocaleLowerCase().includes(term.toLocaleLowerCase())}
              onToggle={(id) => { if (!searchTerm.trim()) onDirectoryToggle?.(id, fileTree.current?.isOpen(id) ?? false); }}
              disableDrag
              disableDrop
              dndBackend={NO_DRAG_AND_DROP}
              disableEdit
              disableMultiSelection
              onActivate={(node) => {
                if (node.data.path && !node.data.directory) onSelect(node.data.path);
                else node.toggle();
              }}
              aria-label={t("workspace.files")}
            >
              {renderTreeRow}
            </Tree>
          ) : null}
        </div>}
      </div>
      <div
        className="file-explorer-resizer"
        role="separator"
        aria-label={t("workspace.resizeExplorer")}
        aria-orientation="vertical"
        onPointerDown={(event) => {
          if (!event.isPrimary || event.button !== 0) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          const width = event.currentTarget.previousElementSibling!.getBoundingClientRect().width;
          const maximum = Math.min(480, codeElement.current!.clientWidth - 241);
          explorerResize.current = { clientX: event.clientX, width, maximum, current: width };
          setContextMenu(undefined);
        }}
        onPointerMove={(event) => {
          const resize = explorerResize.current;
          if (!resize || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
          resize.current = Math.round(Math.max(140, Math.min(resize.maximum, resize.width + event.clientX - resize.clientX)));
          codeElement.current?.style.setProperty("--file-explorer-width", `${resize.current}px`);
        }}
        onPointerUp={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
          finishExplorerResize();
        }}
        onPointerCancel={finishExplorerResize}
        onLostPointerCapture={finishExplorerResize}
      />
      <div className="file-content" aria-label={shownFile?.path}>
        {showChanges && projectId ? <WorkspaceGitDiff key={`${projectId}:${selectedGitPath}`} projectId={projectId} path={selectedGitPath} changes={git.data} />
          // 刷新保存打开的文件在屏幕上，也是当它失败时：下一次尝试。
          : openFile ? (
          <>
            {toolbarTarget ? null : <div className="file-content-header">{fileHeader}</div>}
            {selectedMedia && projectId
              ? <WorkspaceMediaPreview projectId={projectId} file={selectedMedia} revision={revision} imageRevision={imageRevision} />
              : openFile.binary
              ? <WorkspaceState label={t("workspace.binaryUnavailable")} />
              : renderFile ? renderFile(openFile)
              : isMarkdownFile(openFile.path) ? <WorkspaceMarkdownPreview projectId={projectId} revision={imageRevision} file={openFile} onOpenFile={onSelect} />
              : <HighlightedCode path={openFile.path} content={openFile.content ?? ""} />}
          </>
        ) : error ? <WorkspaceState error={error} /> : loading ? <WorkspaceState loading label={t("workspace.loadingFile")} /> : <WorkspaceState icon={<FolderOpen size="md" />} label={t("workspace.selectFile")} />}
      </div>
    </div>
    <MenuAtPoint point={contextMenu} items={contextMenu ? entryMenu(contextMenu) : []} onClose={() => setContextMenu(undefined)} />
    {entryDialog ? <ProjectRenameDialog title={entryDialog.kind === "rename" ? t("workspace.renameEntry", { name: fileName(entryDialog.path) }) : entryDialog.kind === "file" ? t("workspace.newFile") : t("workspace.newFolder")} name={entryDialog.kind === "rename" ? fileName(entryDialog.path) : ""} onClose={() => setEntryDialog(undefined)} onConfirm={(name) => {
      const entry = entryDialog;
      setEntryDialog(undefined);
      if (!projectId || !name.trim()) return;
      void mutate(async () => {
        if (entry.kind === "rename") return { from: entry.path, to: (await renameWorkspaceEntry(projectId, entry.path, name)).path };
        const created = await createWorkspaceEntry(projectId, entry.path, name, entry.kind);
        return entry.kind === "file" ? { to: created.path } : {};
      });
    }} /> : null}
  </>;
}

interface WorkspaceCodeViewProps {
  projectId: string;
  revision: number;
  openFileRequest?: { path: string; id: number };
  toolbarTarget?: HTMLElement | null;
  enabled?: boolean;
  onFilesChanged?: () => void;
}

export function WorkspaceCodeView(props: WorkspaceCodeViewProps) {
  return <WorkspaceCodeContent key={props.projectId} {...props} />;
}

function WorkspaceCodeContent({ projectId, revision, openFileRequest, toolbarTarget, enabled = true, onFilesChanged }: WorkspaceCodeViewProps) {
  const [filesRevision, setFilesRevision] = useState(0);
  const [selectedPath, setSelectedPath] = useState(openFileRequest?.path);
  const listing = useWorkspaceFiles(projectId, revision + filesRevision, selectedPath, enabled);
  const files = listing.files;
  const [selectedFile, setSelectedFile] = useState<WorkspaceFileContent>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const request = useRef(0);
  const handledOpenFileRequest = useRef(openFileRequest?.id);

  useEffect(() => {
    if (!enabled || listing.loading) return;
    let disposed = false;
    const currentRequest = ++request.current;
    setLoading(true);
    setError(undefined);
    void (async () => {
      const result = files;
      const requestedPath = openFileRequest?.path;
      const nextPath = selectedPath && result.some((file) => file.path === selectedPath)
        ? selectedPath
        : requestedPath && result.some((file) => file.path === requestedPath)
        ? requestedPath
        // 隐藏文件，如工具的标记，不是首先显示的。
        : (result.find((file) => !file.directory && !fileName(file.path).startsWith(".")) ?? result.find((file) => !file.directory))?.path;
      setSelectedPath(nextPath);
      if (!nextPath) {
        setSelectedFile(undefined);
        return;
      }
      const content = await loadWorkspaceFile(projectId, nextPath, result);
      if (!disposed && request.current === currentRequest) setSelectedFile(content);
    })().catch((cause) => {
      if (!disposed && request.current === currentRequest) setError(errorMessage(cause));
    }).finally(() => {
      if (!disposed && request.current === currentRequest) setLoading(false);
    });
    return () => { disposed = true; };
  }, [projectId, files, listing.loading, enabled]);

  async function selectFile(path: string): Promise<void> {
    const currentRequest = ++request.current;
    setSelectedPath(path);
    setSelectedFile(undefined);
    setLoading(true);
    setError(undefined);
    try {
      const content = await loadWorkspaceFile(projectId, path, files);
      if (request.current === currentRequest) setSelectedFile(content);
    } catch (cause) {
      if (request.current === currentRequest) setError(errorMessage(cause));
    } finally {
      if (request.current === currentRequest) setLoading(false);
    }
  }

  useEffect(() => {
    if (!openFileRequest || handledOpenFileRequest.current === openFileRequest.id) return;
    handledOpenFileRequest.current = openFileRequest.id;
    void selectFile(openFileRequest.path);
  }, [openFileRequest?.id]);

  return <WorkspaceFileBrowser
    files={files}
    selectedPath={selectedPath}
    selectedFile={selectedFile}
    loading={loading || listing.loading}
    error={error ?? listing.error}
    onSelect={(path) => void selectFile(path)}
    projectId={projectId}
    revision={revision}
    filesRevision={filesRevision}
    imageRevision={revision + filesRevision + listing.refreshRevision}
    openFileRequestId={openFileRequest?.id}
    toolbarTarget={toolbarTarget}
    onDirectoryToggle={listing.toggle}
    onSearchChange={listing.search}
    onRefresh={listing.refresh}
    treeLoading={listing.loading}
    onFilesChanged={(change) => {
      request.current += 1;
      setSelectedPath((current) => workspacePathAfterChange(current, change));
      setSelectedFile((current) => current && workspacePathAfterChange(current.path, change) === current.path ? current : undefined);
      setFilesRevision((value) => value + 1);
      onFilesChanged?.();
    }}
    onOpenExternal={typeof window !== "undefined" && window.ohMyGameDesktop?.openProjectFile
      ? (path, mode) => window.ohMyGameDesktop!.openProjectFile(projectId, path, mode)
      : undefined}
  />;
}

function FileOpenActions({ path, onOpen }: { path: string; onOpen: (path: string, mode: ProjectFileOpenMode) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const actions = useRef<HTMLDivElement>(null);
  const options = projectEntryOpenOptions(false, useInstalledEditors());
  const opener = useProjectEntryOpener(path, onOpen, () => setOpen(false), () => setOpen(true));

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      if (!actions.current?.contains(event.target as Node)) setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", close);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);

  return (
    <div className="file-open-actions" ref={actions}>
      <button type="button" disabled={opener.opening} onClick={() => void opener.choose("default")} title={t("workspace.openDefault")} aria-label={t("workspace.openDefaultLabel")}>
        <ExternalLink size="sm" />
      </button>
      <button className="file-open-menu-button" type="button" onClick={() => setOpen((value) => !value)} title={t("workspace.chooseOpen")} aria-label={t("workspace.chooseOpenLabel")} aria-expanded={open} aria-haspopup="menu">
        <ChevronDown size="xs" />
      </button>
      {open ? (
        <div className="file-open-menu" role="menu">
          {options.map(({ mode, label, icon: Icon }) => (
            <button type="button" role="menuitem" disabled={opener.opening} key={mode} onClick={() => void opener.choose(mode)}><Icon size={13} />{label}</button>
          ))}
          {opener.error ? <p className="file-open-error" role="alert">{opener.error}</p> : null}
        </div>
      ) : null}
    </div>
  );
}

function useProjectEntryOpener(
  path: string,
  onOpen: ((path: string, mode: ProjectFileOpenMode) => Promise<void>) | undefined,
  onOpened: () => void,
  onFailed?: () => void,
) {
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string>();

  async function choose(mode: ProjectFileOpenMode): Promise<void> {
    if (opening || !onOpen) return;
    setOpening(true);
    setError(undefined);
    try {
      await onOpen(path, mode);
      onOpened();
    } catch (cause) {
      setError(errorMessage(cause));
      onFailed?.();
    } finally {
      setOpening(false);
    }
  }

  return { opening, error, choose };
}

// 在应用外打开文件或目录。文件管理器本身打开一个目录；文件默认的应用打开或目录显示。
function projectEntryOpenOptions(directory: boolean, editors: readonly ProjectFileEditor[]): Array<{ mode: ProjectFileOpenMode; label: string; icon: IconComponent }> {
  const platform = window.ohMyGameDesktop?.platform;
  return [
    ...(directory ? [{ mode: "default" as const, label: t("workspace.openFolder"), icon: FolderOpen }] : [
      { mode: "default" as const, label: t("workspace.openDefault"), icon: ExternalLink },
      { mode: "reveal" as const, label: t("workspace.showInFolder"), icon: FolderOpen },
    ]),
    ...editors.map((editor) => ({ mode: editor, label: t("workspace.openIn", { app: PROJECT_FILE_EDITORS[editor] }), icon: Code2 })),
    ...(!directory && (platform === "darwin" || platform === "win32") ? [{
      mode: "text-editor" as const,
      label: platform === "darwin" ? t("workspace.openInTextEdit") : t("workspace.openInNotepad"),
      icon: FileText,
    }] : []),
  ];
}

/** 电脑上安装的代码编辑器，由桌面应用找到。 */
function useInstalledEditors(): readonly ProjectFileEditor[] {
  const [editors, setEditors] = useState<readonly ProjectFileEditor[]>([]);
  useEffect(() => {
    let live = true;
    void window.ohMyGameDesktop?.installedEditors?.().then((found) => { if (live) setEditors(found); }, () => undefined);
    return () => { live = false; };
  }, []);
  return editors;
}

function WorkspaceMediaPreview({ projectId, file, revision, imageRevision }: {
  projectId: string;
  file: WorkspaceFile & { mediaType: NonNullable<WorkspaceFile["mediaType"]> };
  revision: number;
  imageRevision: number;
}) {
  const image = useWorkspaceImagePreview(file.mediaType === "image" ? projectId : undefined, file.path, imageRevision);
  const other = useWorkspaceAssetUrl(projectId, file.path, revision, undefined, file.mediaType !== "image");
  const preview = file.mediaType === "image" ? image : other;
  return (
    <div className="workspace-media-preview">
      {!preview.url ? (preview.error
        ? <span className="workspace-media-state workspace-media-error" role="alert"><X size="md" />{preview.error}</span>
        : <span className="workspace-media-state"><Spinner size="md" />{t("workspace.loadingPreview")}</span>) : null}
      {preview.url ? <AssetMedia type={file.mediaType} url={preview.url} label={fileName(file.path)} /> : null}
    </div>
  );
}

function WorkspaceMarkdownPreview({ projectId, revision, file, onOpenFile }: {
  projectId?: string;
  revision: number;
  file: WorkspaceFileContent;
  onOpenFile: (path: string) => void;
}) {
  const baseDir = file.path.split("/").slice(0, -1).join("/");
  return <MarkdownContent className="file-content-markdown" text={file.content ?? ""} projectId={projectId} baseDir={baseDir} imageRevision={revision} onOpenWorkspaceFile={onOpenFile} />;
}

function loadWorkspaceFile(projectId: string, filePath: string, files: WorkspaceFile[]): Promise<WorkspaceFileContent> {
  const file = files.find((candidate) => candidate.path === filePath);
  if (file?.directory) return Promise.reject(new Error("Path is a directory"));
  if (file && hasMediaType(file)) {
    return Promise.resolve({ path: file.path, size: file.size, binary: true });
  }
  return getWorkspaceFile(projectId, filePath);
}

export interface WorkspaceFileNode {
  id: string;
  name: string;
  path?: string;
  directory?: true;
  children?: WorkspaceFileNode[];
}

interface MutableWorkspaceFileNode {
  id: string;
  name: string;
  path?: string;
  directory?: true;
  children: Map<string, MutableWorkspaceFileNode>;
}

function isMarkdownFile(path: string): boolean {
  const ext = path.split(".").at(-1)?.toLocaleLowerCase();
  return ext === "md" || ext === "markdown";
}

export function workspaceFileTree(files: readonly WorkspaceFile[]): WorkspaceFileNode[] {
  const roots = new Map<string, MutableWorkspaceFileNode>();
  for (const file of files) {
    const parts = file.path.split("/").filter(Boolean);
    let children = roots;
    let currentPath = "";
    for (const [index, name] of parts.entries()) {
      currentPath = currentPath ? `${currentPath}/${name}` : name;
      let node = children.get(name);
      if (!node) {
        node = { id: currentPath, name, children: new Map() };
        children.set(name, node);
      }
      if (index === parts.length - 1) {
        node.path = file.directory ? undefined : file.path;
        if (file.directory) node.directory = true;
      }
      children = node.children;
    }
  }
  return finalizeWorkspaceNodes(roots);
}

function finalizeWorkspaceNodes(nodes: Map<string, MutableWorkspaceFileNode>): WorkspaceFileNode[] {
  return [...nodes.values()]
    .sort((left, right) => Number(Boolean(left.path)) - Number(Boolean(right.path)) || left.name.localeCompare(right.name))
    .map((node) => ({
      id: node.id,
      name: node.name,
      ...(node.path ? { path: node.path } : {}),
      ...(node.directory ? { directory: true as const } : {}),
      ...(node.directory || node.children.size > 0 ? { children: finalizeWorkspaceNodes(node.children) } : {}),
    }));
}

/** 扩展名中的文件图标，以它的那种文件涂上锡。 */
function fileIcon(name: string): { icon: IconComponent; tone: string } {
  const extension = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  if (["ts", "tsx", "js", "jsx", "mjs", "cjs", "gd", "cs", "py"].includes(extension)) return { icon: FileCode2, tone: "code" };
  if (["css", "scss"].includes(extension)) return { icon: FileStyle, tone: "video" };
  if (["html", "htm"].includes(extension)) return { icon: Globe2, tone: "data" };
  if (["json", "toml", "yaml", "yml"].includes(extension)) return { icon: FileCode2, tone: "audio" };
  if (["md", "txt"].includes(extension)) return { icon: FileDocument, tone: "document" };
  if (["png", "jpg", "jpeg", "webp", "svg", "gif"].includes(extension)) return { icon: ImageIcon, tone: "image" };
  if (["mp3", "ogg", "wav"].includes(extension)) return { icon: Music2, tone: "audio" };
  return { icon: FilePlain, tone: "text" };
}

function WorkspaceTreeNode({ node, style, onContextMenu }: NodeRendererProps<WorkspaceFileNode> & {
  onContextMenu?: (node: NodeRendererProps<WorkspaceFileNode>["node"], event: React.MouseEvent<HTMLDivElement>) => void;
}) {
  const folder = Boolean(node.data.directory || !node.isLeaf);
  const expandable = folder;
  return (
    <div className={`file-tree-node${node.isSelected ? " file-tree-node-selected" : ""}`} style={style} title={node.id} onContextMenu={(event) => onContextMenu?.(node, event)}>
      {expandable ? <button
        className={`file-tree-toggle${node.isOpen ? " file-tree-toggle-open" : ""}`}
        type="button"
        tabIndex={-1}
        aria-label={node.isOpen ? t("workspace.collapse", { name: node.data.name }) : t("workspace.expand", { name: node.data.name })}
        onClick={(event) => {
          event.stopPropagation();
          node.toggle();
        }}
      >
        <ChevronRight size="sm" aria-hidden="true" />
      </button> : <span className="file-tree-spacer" />}
      {folder ? (
        node.isOpen
          ? <FolderOpen className="file-tree-folder-icon" size="sm" aria-hidden="true" />
          : <Folder className="file-tree-folder-icon" size="sm" aria-hidden="true" />
      ) : (() => {
        const { icon: Icon, tone } = fileIcon(node.data.name);
        return <Icon className={`file-tree-file-icon tone-${tone}`} size={14} aria-hidden="true" />;
      })()}
      <span>{node.data.name}</span>
    </div>
  );
}

function useElementHeight(element: HTMLElement | null): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    if (!element) return;
    // 隐藏，它测量 0。保留它所持有的大小，如文件树的打开目录。
    const update = () => {
      if (element.clientHeight) setHeight(element.clientHeight);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return height;
}

/** 项目自己的媒体；每个插件来源的标签是它的ID，作为 `publisher/name:source`，它从未读过这个。 */
const PROJECT_ASSETS = "project";

/** 素材旁边的画布，它没有游戏工作区来列出文件：每次显示时都会再次列出。 */
export function AssetsPanel({ projectId, shown, revision, onShowInCode, onFilesChanged }: { projectId: string; shown: boolean; revision: number; onShowInCode: (path: string) => void; onFilesChanged: () => void }) {
  const [files, setFiles] = useState<WorkspaceFile[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    if (!shown) return;
    let disposed = false;
    setLoading(true);
    setError(undefined);
    void listWorkspaceFiles(projectId)
      .then((result) => { if (!disposed) setFiles(result); }, (cause: unknown) => { if (!disposed) setError(errorMessage(cause)); })
      .finally(() => { if (!disposed) setLoading(false); });
    return () => { disposed = true; };
  }, [projectId, shown, revision]);
  return <section className="viewer-pane coding-workspace" data-active-tab="assets" aria-label={t("workspace.label")}>
    <AssetsView projectId={projectId} files={files.filter((file) => file.mediaType && !file.directory)} loading={loading} error={error}
      revision={revision} onShowInCode={onShowInCode} onFilesChanged={onFilesChanged} />
  </section>;
}

/**
 * 项目的媒体，当插件提供时，为源代码设置标签：搜索一个并添加结果将其放入项目。
 */
export function AssetsView(props: {
  projectId?: string;
  files: WorkspaceFile[];
  loading: boolean;
  error?: string;
  revision: number;
  onShowInCode: (path: string) => void;
  /** 重新列出项目文件，如添加或修剪后。 */
  onFilesChanged?: () => void;
}) {
  const generation = useReadyRuntimeGeneration();
  // 打开或关闭项目中的插件会添加或拿走其来源。
  const pluginsRevision = useProjectPluginsRevision();
  const [sources, setSources] = useState<LibrarySource[]>([]);
  const [tab, setTab] = useState(PROJECT_ASSETS);
  const [query, setQuery] = useState("");
  // 每一个来源的结果在此逐项添加，只要面板开放。
  const [added, setAdded] = useState<ReadonlyMap<string, ReadonlyMap<string, string>>>(new Map());
  const [shown, setShown] = useState<{ path: string }>();
  // 未列出的源被忽略；项目的自制标签仍然有效。
  useEffect(() => {
    const projectId = props.projectId;
    if (!projectId) { setSources([]); return; }
    let current = true;
    listLibrarySources(projectId).then((next) => {
      if (!current) return;
      setSources(next);
      // 源头的插件在返回时会爆炸或消失，重新搜索。
      forgetSourceSearches(projectId, (id) => next.some((candidate) => candidate.id === id));
    }, () => { if (current) setSources([]); });
    return () => { current = false; };
  }, [generation, pluginsRevision, props.projectId]);
  // 插件被关闭或移除的源将面板带回项目。
  const source = props.projectId ? sources.find((candidate) => candidate.id === tab) : undefined;
  const tabs = sources.length && props.projectId ? <Tabs label={t("assetSources.tabs")} value={source ? source.id : PROJECT_ASSETS} onChange={setTab} tabs={[
    { value: PROJECT_ASSETS, label: t("assetSources.thisProject") },
    ...sources.map((candidate) => ({ value: candidate.id, label: candidate.title })),
  ]} /> : null;
  if (!source) return <ProjectAssets {...props} tabs={tabs} shown={shown} />;
  return (
    <div className="assets-view">
      <div className="library-filter-row assets-filter-row">{tabs}</div>
      <AssetSourceBrowser key={source.id} source={source} query={query} projectId={props.projectId!}
        search={<div className="assets-search"><SearchInput size="sm" value={query} onChange={setQuery} label={t("assets.search")} placeholder={t("assets.search")} /></div>}
        added={added.get(source.id) ?? new Map()}
        onAdded={(item, path) => {
          setAdded((current) => new Map(current).set(source.id, new Map(current.get(source.id)).set(item, path)));
          props.onFilesChanged?.();
        }}
        onShow={(path) => {
          // 被添加后删除的文件会被重新添加。
          if (!props.loading && !props.files.some((file) => file.path === path)) {
            setAdded((current) => new Map(current).set(source.id, new Map([...current.get(source.id) ?? []].filter(([, kept]) => kept !== path))));
            return;
          }
          setTab(PROJECT_ASSETS);
          setShown({ path });
        }} />
    </div>
  );
}

function ProjectAssets({
  projectId,
  files,
  loading,
  error,
  revision,
  onShowInCode,
  tabs,
  shown,
  onFilesChanged,
}: {
  projectId?: string;
  files: WorkspaceFile[];
  loading: boolean;
  error?: string;
  revision: number;
  onShowInCode: (path: string) => void;
  tabs: ReactNode;
  /** 要打开的素材，如刚刚从源中添加的；一个新对象再次打开它。 */
  shown?: { path: string };
  onFilesChanged?: () => void;
}) {
  const [mediaFilter, setMediaFilter] = useState<MediaFilter>("all");
  const [query, setQuery] = useState("");
  const [selectedPath, setSelectedPath] = useState<string>();
  const [filters, setFilters] = useState<ProjectAssetFilters>({});
  const [sort, setSort] = useAssetSort("ohmygame:project-assets-sort");
  // OhMyGame 的自有目录中，只有它的媒体和对话中发送的图像是素材；项目面板显示在代码中。
  const assets = useMemo(() => files.filter(hasMediaType).filter((file) => !isProjectDataPath(file.path) || isProjectMediaPath(file.path)).map((file) => ({ ...file, projectId: projectId ?? "", revision })), [files, projectId, revision]);
  // 将标签作为库页：以计数为分数的分数、 源头和旁边的过滤器以及下面的牌。
  const narrowed = useMemo(() => filterAssets(assets, "all", query, filters), [assets, query, filters]);
  const visibleAssets = useMemo(() => sortAssets(mediaFilter === "all" ? narrowed : narrowed.filter((asset) => asset.mediaType === mediaFilter), sort), [narrowed, mediaFilter, sort]);
  const selectedAsset = assets.find((asset) => asset.path === selectedPath);
  const filtered = Boolean(query.trim()) || (filters.origin ?? "all") !== "all" || (filters.purpose ?? "all") !== "all" || (filters.period ?? "all") !== "all";
  const resetFilters = () => { setQuery(""); setFilters({}); };
  // 刚刚从源头添加的，一旦文件被列出，就会打开，超过任何过滤器。
  useEffect(() => {
    if (!shown) return;
    setMediaFilter("all");
    resetFilters();
    setSelectedPath(shown.path);
  }, [shown]);

  const empty = loading && files.length === 0 ? <WorkspaceState loading label={t("workspace.loadingAssets")} />
    : error ? <WorkspaceState error={error} />
    : !projectId || assets.length === 0 ? <WorkspaceState art={<GameIcon name="palette" tone="neutral" size={40} />} label={t("workspace.noMedia")} description={t("workspace.noMediaHint")} />
    : undefined;
  if (empty) return tabs ? <div className="assets-view"><div className="library-filter-row assets-filter-row">{tabs}</div>{empty}</div> : empty;
  // 只有项目有标签的种类，一种不需要；只有素材不同时，才需要其类型和来源的牌子名称。
  const kinds = ASSET_KINDS.filter((kind) => kind === mediaFilter || assets.some((asset) => asset.mediaType === kind));
  const showKind = mediaFilter === "all" && kinds.length > 1;
  const showOrigin = new Set(assets.map((asset) => asset.origin ?? "workspace")).size > 1;
  return (
    <div className="assets-view">
      {tabs ? <div className="library-filter-row assets-filter-row">{tabs}</div> : null}
      <div className="library-filter-row assets-filter-row">
        {kinds.length > 1 || mediaFilter !== "all" ? <Tabs variant="pills" label={t("assets.mediaTypes")} value={mediaFilter} onChange={setMediaFilter} tabs={[
          { value: "all", label: t("assets.filter.all"), icon: <Layers3 size="sm" />, count: narrowed.length },
          ...kinds.map((kind) => ({ value: kind, label: t(`assets.filter.${kind}`), icon: <CategoryMark category={kind} />, count: narrowed.filter((asset) => asset.mediaType === kind).length })),
        ]} /> : null}
        <span className="library-filter-spacer" />
        <div className="assets-search"><SearchInput size="sm" value={query} onChange={setQuery} label={t("assets.search")} placeholder={t("assets.search")} /></div>
        <ProjectAssetFilterRow assets={assets} filters={filters} onChange={setFilters} />
        {filtered ? <Button size="sm" variant="ghost" onClick={resetFilters}>{t("libraryFilters.reset")}</Button> : null}
        <AssetSortSelect value={sort} onChange={setSort} />
      </div>
      {visibleAssets.length ? <AssetThumbnailProvider key={projectId}><div className="library-tiles">{visibleAssets.map((asset) => (
        <ProjectAssetTile key={asset.path} asset={asset} sort={sort} showKind={showKind} showOrigin={showOrigin} selected={selectedPath === asset.path} onOpen={() => setSelectedPath(asset.path)} />
      ))}</div></AssetThumbnailProvider> : <Empty title={t("assets.noMatch")} action={filtered ? <Button size="sm" onClick={resetFilters}>{t("libraryFilters.reset")}</Button> : undefined} />}
      {selectedAsset ? <WorkspaceAssetDialog
        asset={selectedAsset}
        onClose={() => setSelectedPath(undefined)}
        onShowInCode={() => { setSelectedPath(undefined); onShowInCode(selectedAsset.path); }}
        // 录音或任何录像都在这里被剪下来；保存的部分是旁边的新录像。
        trimmer={selectedAsset.mediaType === "video" && projectId ? {
          onSave: async (video) => {
            const { file, mediaType } = trimmedVideoFile(video, fileName(selectedAsset.path));
            const saved = await uploadProjectMedia(projectId, file, mediaType);
            onFilesChanged?.();
            setSelectedPath(saved.path);
          },
        } : undefined}
      /> : null}
    </div>
  );
}

const ASSET_KINDS = ["image", "video", "audio", "model"] as const;

/**
 * 以库牌为项目素材：它按预览下面排序的值，然后是清单混合时的同类和来源。一个参考文献总是这么说的。
 */
function ProjectAssetTile({ asset, sort, showKind, showOrigin, selected, onOpen }: { asset: BrowsableAsset; sort: AssetSort; showKind: boolean; showOrigin: boolean; selected: boolean; onOpen: () => void }) {
  const [tile, visible] = useNearViewport<HTMLButtonElement>(asset.mediaType !== "model", true);
  const extension = fileExtension(asset.path).slice(1).toUpperCase();
  const meta = [
    assetSortDetail(asset, sort),
    showKind ? mediaTypeLabel(asset.mediaType) : undefined,
    asset.purpose === "reference" ? t("assets.reference") : showOrigin ? libraryAssetOriginLabel(asset.origin) : undefined,
  ].filter(Boolean).join(" · ");
  return <MediaTile ref={tile} category={asset.mediaType} name={fileName(asset.path)} selected={selected} onClick={onOpen}
    meta={meta || undefined}
    preview={asset.mediaType === "audio"
      ? <span className="library-file-mark"><CategoryMark category="audio" size={22} />{extension ? <small>{extension}</small> : null}</span>
      : <AssetThumbnail asset={asset} visible={visible} />} />;
}

/** 面板的加载，失败，或无任何状态 - 这里状态； `art` 是尚未有面板的游戏图标。 */
function WorkspaceState({ title, label, description, error, loading, icon, art, detailsApart }: { title?: string; label?: string; description?: string; error?: string; loading?: boolean; icon?: ReactNode; art?: ReactNode; detailsApart?: boolean }) {
  // 长信息，如一个建筑的输出，显示了它的第一行；其余的则在细节中。
  const text = error ?? label ?? "";
  const [first, details] = splitMessage(text);
  // 带有自己的标题，如失败的预览版，消息在它下面而不是像它一样读。
  return <Empty fill tone={error ? "error" : undefined} art={art}
    icon={loading ? <Spinner size="md" /> : error ? <TriangleAlert size="md" /> : icon}
    title={title ?? (details ? first : text)}
    description={title ? first : description}
    details={detailsApart ? undefined : details} />;
}

function PreviewErrorDetails({ error }: { error: string }) {
  const details = splitMessage(error)[1];
  return details ? <ErrorDetails text={details} /> : null;
}

/** 长信息，如建业产出：其第一行，其余详。 */
function splitMessage(text: string): [string, string | undefined] {
  const [first = "", ...rest] = text.split("\n");
  return [first, rest.join("\n").trim() || undefined];
}

/**
 * 如何玩游戏面板不能：它的插件的 `game.start` 命令，比如在引擎中运行，以及项目的设置。一个引擎的插件，打开目录的文件，等待允许，则提供首先允许。没有任何一种，网络预览的切换就是方法。
 */
function GameStartEmpty({ noWebProject = false, onOpenSettings }: { noWebProject?: boolean; onOpenSettings?: () => void }) {
  const start = usePluginSlot("game.start");
  const [allowing, setAllowing] = useState<string>();
  const [failed, setFailed] = useState<string>();
  // 为何不能像一个还在工作的智能体那样过一段时间就去原因可能就是如此。
  useEffect(() => {
    if (!failed) return;
    const timer = window.setTimeout(() => setFailed(undefined), 8000);
    return () => window.clearTimeout(timer);
  }, [failed]);
  const waiting = start.commands.length ? [] : start.waiting;
  const engine = start.commands.length > 0 || waiting.length > 0;
  const allow = (id: string) => {
    setAllowing(id);
    setFailed(undefined);
    void start.allow(id).catch((cause: unknown) => setFailed(cause instanceof Error ? cause.message : String(cause))).finally(() => setAllowing(undefined));
  };
  return <Empty icon={engine ? <Play size="lg" /> : <Globe2 size="lg" />}
    title={engine ? t("workspace.playInEngine") : noWebProject ? t("workspace.noWebProject") : t("workspace.webPreviewOff")}
    description={<>
      {waiting.length ? t("workspace.allowEngineHint", { name: waiting[0]!.displayName }) : engine ? t("workspace.playInEngineHint") : noWebProject ? t("workspace.noWebProjectHint") : t("workspace.webPreviewOffHint")}
      {failed ? <span className="game-start-error" role="alert">{failed}</span> : null}
    </>}
    action={<>
      {start.commands.map((command, index) => <Button key={command.id} variant={index === 0 ? "primary" : "secondary"} onClick={() => void start.run(command)}>{command.title}</Button>)}
      {waiting.map((plugin, index) => <Button key={plugin.id} variant={index === 0 ? "primary" : "secondary"} disabled={allowing !== undefined}
        onClick={() => allow(plugin.id)}>{t("workspace.allowPlugin", { name: plugin.displayName })}</Button>)}
      {onOpenSettings ? <Button variant={engine ? "ghost" : "secondary"} onClick={onOpenSettings}>{t("workspace.openProjectSettings")}</Button> : null}
    </>} />;
}

/** 一个失败的构建从项目插件中退出，比如安装构建所需的东西或者在它的引擎中运行。 */
function GameStartActions() {
  const start = usePluginSlot("game.start");
  return <>{start.commands.map((command) => <Button key={command.id} onClick={() => void start.run(command)}>{command.title}</Button>)}</>;
}

function PreviewState({ status, error, phase, startedAt }: { status?: ProjectState["preview"]["status"]; error?: string; phase?: ProjectState["preview"]["phase"]; startedAt?: string }) {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (status !== "starting" || !startedAt) return;
    const update = () => setElapsed(Math.max(0, Math.floor((Date.now() - Date.parse(startedAt)) / 1_000)));
    update(); const timer = setInterval(update, 1_000); return () => clearInterval(timer);
  }, [status, startedAt]);
  switch (status) {
    // 其细节由小组的行动决定。
    case "error": return <WorkspaceState title={t("workspace.previewFailed")} error={error ?? t("workspace.processStopped")} detailsApart />;
    case "starting": return <div className="preview-starting" role="status"><Spinner size="sm" /><span>{t(`workspace.phase.${phase ?? "launching"}`)} · {elapsed}s</span></div>;
    case "waiting": return error ? <WorkspaceState label={error} /> : <PreviewEmptyState />;
    case undefined: return <PreviewEmptyState />;
    case "stopped": case "ready": return null;
    default: status satisfies never; return null;
  }
}

function PreviewLogs({ project, onClose }: { project?: ProjectState; onClose: () => void }) {
  const preview = project?.preview;
  // 桌面游戏是页面上方的本土视图，因此它会为日志单步前进。
  return <aside className="preview-logs" aria-label={t("workspace.logs")} data-native-preview-overlay="">
    <header><strong>{t("workspace.logs")}</strong><button type="button" onClick={onClose} aria-label={t("workspace.closeLogs")}><X size="sm" /></button></header>
    <p>{preview?.directory ?? project?.startupDirectory ?? "."} · {preview?.command ?? t("workspace.notStarted")}</p>
    {preview?.manager ? <p>{preview.manager} · {preview.managerSource}</p> : null}
    <pre>{preview?.logs || preview?.error || t("workspace.noOutput")}</pre>
    {preview?.diagnostics?.map((diagnostic, index) => <Disclosure key={`${diagnostic.client}:${index}`} summary={`${diagnostic.source ?? t("workspace.previewSource")} · ${diagnostic.path ?? "/"}`}><pre>{diagnostic.message}</pre></Disclosure>)}
  </aside>;
}

function previewRepairPrompt(project: ProjectState | undefined, message: string): string {
  return `Please diagnose and fix this project's preview error. Preserve the configured runtime and package manager, and verify the result.\n\nStartup directory: ${project?.startupDirectory ?? "."}\nCommand: ${project?.preview.command ?? project?.startupScript ?? "dev"}\n\n${message}\n\nRecent output:\n${project?.preview.logs ?? "(none)"}`;
}

function previewErrorFile(project: ProjectState | undefined, message: string): string | undefined {
  const match = message.match(/from ["']([^"']+\.(?:[jt]sx?|css|vue|svelte))["']/) ?? message.match(/(?:^|\n)([^\n]+\.(?:[jt]sx?|css|vue|svelte|html)):\d+/);
  if (!match) return;
  const file = match[1].trim().replaceAll("\\", "/");
  const root = project?.workspacePath.replaceAll("\\", "/");
  const relative = root && file.startsWith(`${root}/`) ? file.slice(root.length + 1) : file.replace(/^\.\//, "");
  return relative.startsWith("/") || relative.split("/").includes("..") ? undefined : relative;
}

function PreviewEmptyState() {
  return <Empty fill art={<GameIcon name="controller" tone="neutral" size={40} />} title={t("workspace.emptyTitle")} description={t("workspace.emptyDescription")} />;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
