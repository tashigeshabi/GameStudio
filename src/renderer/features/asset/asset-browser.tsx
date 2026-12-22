import { useEffect, useRef, useState, type ReactNode } from "react";
import type { LibraryAssetOrigin, LibraryAssetPurpose, WorkspaceFile } from "@/shared/contracts/contracts.js";
import { Box, Code2, ExternalLink, Film, Image as ImageIcon, Spinner, MoreHorizontal, Music2, Play, X } from "@/renderer/icons.js";
import { useWorkspaceAssetUrl, useWorkspaceImagePreview } from "@/renderer/hooks/use-workspace-asset-url.js";
import { AssetDialogShell, AssetMedia } from "./asset-gallery.js";
import { useAssetThumbnailCache, type AssetThumbnailCache } from "./asset-thumbnail-cache.js";
import { ModelThumbnail } from "@/renderer/features/model/model-thumbnail.js";
import { VideoTrimmer } from "./video-trimmer.js";
import type { VideoTrim } from "./video-trim.js";
import { assetDateTime, assetShortDate, inAssetPeriod, type AssetPeriod, type AssetSort } from "./asset-sort.js";
import { t } from "@/renderer/i18n.js";

export type MediaFilter = "all" | NonNullable<WorkspaceFile["mediaType"]>;

export interface ProjectAssetFilters {
  origin?: "all" | LibraryAssetOrigin;
  purpose?: "all" | LibraryAssetPurpose;
  period?: AssetPeriod;
}

export interface BrowsableAsset extends Omit<WorkspaceFile, "mediaType"> {
  mediaType: NonNullable<WorkspaceFile["mediaType"]>;
  audio?: import("@/shared/media/audio.js").AudioAssetData;
  projectId?: string;
  assetId?: string;
  projectName?: string;
  revision?: number;
  origin?: LibraryAssetOrigin;
  purpose?: LibraryAssetPurpose;
}

export function libraryAssetOriginLabel(origin: LibraryAssetOrigin | undefined): string {
  return t(`assets.origin.${origin ?? "unknown"}`);
}

/** 何等的瓦片显示它所排序的值，所以可以读取顺序。 */
export function assetSortDetail(asset: BrowsableAsset & { createdAt?: string }, sort: AssetSort): string | undefined {
  if (sort === "name") return undefined;
  return sort === "largest" || sort === "smallest" ? fileSize(asset.size) : assetShortDate(asset);
}

/** 素材缩略图：图像，视频的第一个帧，或仍然是3D模型，加载过一次 `visible`。缩略图坐在打开的按钮内，所以没有带控制器。 */
export function AssetThumbnail({ asset, visible, large = true }: { asset: BrowsableAsset; visible: boolean; large?: boolean }) {
  if (asset.mediaType === "model") return <ModelThumbnail project={asset.projectId} path={asset.path} asset={asset.assetId} revision={asset.revision} label={fileName(asset.path)} large={large} />;
  return <FileThumbnail asset={asset} visible={visible} />;
}

function FileThumbnail({ asset, visible }: { asset: BrowsableAsset; visible: boolean }) {
  const [failedUrl, setFailedUrl] = useState<string>();
  const thumbnails = useAssetThumbnailCache();
  const preview = useAssetPreview(asset, visible && asset.mediaType !== "audio", thumbnails);
  const previewFailed = Boolean(preview.url && failedUrl === preview.url);
  const showPreview = Boolean(preview.url) && !previewFailed;
  const FallbackIcon = asset.mediaType === "video" ? Film : asset.mediaType === "audio" ? Music2 : preview.error || previewFailed ? X : ImageIcon;
  return <>
    {showPreview ? <img src={preview.url} alt="" onError={() => setFailedUrl(preview.url)} /> : null}
    {!showPreview ? <FallbackIcon size={FallbackIcon === X ? 22 : 28} /> : null}
  </>;
}

function useAssetPreview(asset: BrowsableAsset, enabled = true, thumbnails?: AssetThumbnailCache) {
  const image = asset.mediaType === "image" || (Boolean(thumbnails) && asset.mediaType === "video");
  const projectId = enabled ? asset.projectId : undefined;
  const assetId = enabled ? asset.assetId : undefined;
  const revision = asset.modifiedAt ? `${asset.modifiedAt}:${asset.size}` : asset.revision;
  const picture = useWorkspaceImagePreview(image ? projectId : undefined, asset.path, revision, image ? assetId : undefined, thumbnails);
  const other = useWorkspaceAssetUrl(image ? undefined : projectId, asset.path, asset.revision, image ? undefined : assetId, enabled && !image, asset.mediaType === "model");
  return image ? { ...picture, source: undefined } : other;
}

/** 缩略图上的角徽章，因为媒体的静框并不明显。 */
export function assetTypeBadge(mediaType: BrowsableAsset["mediaType"]): ReactNode {
  if (mediaType === "video") return <><Play size="xs" />{t("assets.video")}</>;
  if (mediaType === "model") return <><Box size="xs" />3D</>;
  return undefined;
}

export function WorkspaceAssetDialog({ asset, onClose, onOpenProject, onRename, onDelete, onShowInCode, trimmer, trimmedFrom }: {
  asset: BrowsableAsset;
  onClose: () => void;
  onOpenProject?: () => void;
  onRename?: () => void;
  onDelete?: () => void;
  onShowInCode?: () => void;
  /** 显示带有手柄的视频进行剪切，将保留部分保存为新视频。 */
  trimmer?: { onSave: (video: Blob, trim: VideoTrim) => Promise<void> };
  /** 视频的名字是剪辑出来的。 */
  trimmedFrom?: string;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const actions = useRef<HTMLDivElement>(null);
  const preview = useAssetPreview(asset);
  const source = preview.source;
  useEffect(() => {
    if (!menuOpen) return;
    const close = (event: MouseEvent) => {
      if (!actions.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [menuOpen]);

  return <AssetDialogShell
    title={asset.prompt ?? fileName(asset.path)}
    subtitle={<><span title={fileName(asset.path)}>{fileName(asset.path)}</span>{asset.projectName ? <span>{asset.projectName}</span> : null}</>}
    labelledBy="asset-dialog-title"
    onClose={onClose}
    onEscape={() => { if (menuOpen) setMenuOpen(false); else onClose(); }}
    headerActionsRef={actions}
    headerActions={onRename || onDelete ? <>
      <button type="button" aria-label={t("assets.actions", { name: fileName(asset.path) })} aria-expanded={menuOpen} aria-haspopup="menu" onClick={() => setMenuOpen((open) => !open)}><MoreHorizontal size="md" /></button>
      {menuOpen ? <div className="library-dialog-actions-menu" role="menu">
        {onRename ? <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); onRename(); }}>{t("common.rename")}</button> : null}
        {onDelete ? <button className="library-action-delete" type="button" role="menuitem" onClick={() => { setMenuOpen(false); onDelete(); }}>{t("common.delete")}</button> : null}
      </div> : null}
    </> : undefined}
    preview={<>
          {!preview.url && !preview.error ? <span className="library-dialog-state"><Spinner size="md" />{t("assets.loading")}</span> : null}
          {!preview.url && preview.error ? <span className="library-dialog-state library-dialog-error" role="alert"><X size="md" />{preview.error}</span> : null}
          {preview.url && source && trimmer && asset.mediaType === "video"
            ? <VideoTrimmer key={preview.url} url={preview.url} label={fileName(asset.path)} loadSource={() => Promise.resolve(source)} onSave={trimmer.onSave} />
            : preview.url ? <AssetMedia type={asset.mediaType} url={preview.url} label={fileName(asset.path)} /> : null}
        </>}
    footer={<footer className={`library-dialog-footer${onOpenProject ? "" : " library-dialog-footer-compact"}${asset.origin ? " library-dialog-footer-library" : ""}`}>
          <dl>
            <div><dt>{t("assets.type")}</dt><dd>{mediaTypeLabel(asset.mediaType)}</dd></div>
            <div><dt>{t("assets.size")}</dt><dd>{fileSize(asset.size)}</dd></div>
            {asset.modifiedAt ? <div><dt>{t("libraryFilters.modified")}</dt><dd>{assetDateTime(asset)}</dd></div> : null}
            {asset.origin ? <div><dt>{t("assets.source")}</dt><dd>{libraryAssetOriginLabel(asset.origin)}</dd></div> : null}
            {trimmedFrom ? <div><dt>{t("assets.trimmedFrom")}</dt><dd title={trimmedFrom}>{trimmedFrom}</dd></div> : null}
            {asset.purpose === "reference" ? <div><dt>{t("assets.use")}</dt><dd>{t("assets.reference")}</dd></div> : null}
            {asset.projectName ? <div><dt>{t("assets.project")}</dt><dd title={asset.projectName}>{asset.projectName}</dd></div> : null}
            <div className="library-dialog-path"><dt>{t("assets.path")}</dt><dd title={asset.path}>{asset.path}</dd></div>
          </dl>
          <div className="library-dialog-footer-actions">
            {onOpenProject ? <button type="button" onClick={onOpenProject}><ExternalLink size="sm" />{t("assets.openProject")}</button> : null}
            {onShowInCode ? <button type="button" onClick={onShowInCode}><Code2 size="sm" />{t("assets.showInCode")}</button> : null}
          </div>
        </footer>}
  />;
}

export function filterAssets<T extends BrowsableAsset>(assets: readonly T[], media: MediaFilter, query: string, filters: ProjectAssetFilters = {}, now = Date.now()): T[] {
  const normalizedQuery = query.trim().toLowerCase();
  return assets.filter((asset) => (
    (media === "all" || asset.mediaType === media) &&
    (!filters.origin || filters.origin === "all" || (asset.origin ?? "workspace") === filters.origin) &&
    (!filters.purpose || filters.purpose === "all" || (asset.purpose ?? "asset") === filters.purpose) &&
    inAssetPeriod(asset, filters.period, now) &&
    (!normalizedQuery || `${asset.path} ${asset.prompt ?? ""} ${asset.projectName ?? ""}`.toLowerCase().includes(normalizedQuery))
  ));
}

export function hasMediaType(file: WorkspaceFile): file is WorkspaceFile & { mediaType: NonNullable<WorkspaceFile["mediaType"]> } {
  return file.mediaType !== undefined;
}

export function fileName(filePath: string): string {
  return filePath.split("/").at(-1) ?? filePath;
}

export function fileExtension(filePath: string): string {
  const name = fileName(filePath);
  const index = name.lastIndexOf(".");
  return index > 0 ? name.slice(index) : "";
}

export function mediaTypeLabel(mediaType: BrowsableAsset["mediaType"]): string {
  return t(`assets.mediaType.${mediaType}`);
}

export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
