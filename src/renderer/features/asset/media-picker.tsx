import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Spinner, Search, Upload, X } from "@/renderer/icons.js";
import type { ProjectState } from "@/shared/contracts/contracts.js";
import { mediaFileInfo } from "@/shared/media/media-files.js";
import { listProjects, listWorkspaceFiles } from "@/renderer/api/api.js";
import { useNearViewport } from "./asset-gallery.js";
import { AssetThumbnailProvider } from "./asset-thumbnail-cache.js";
import { AssetThumbnail, assetTypeBadge, fileName, type BrowsableAsset } from "./asset-browser.js";
import { Button, IconButton, Select } from "@/renderer/ui/index.js";
import { t } from "@/renderer/i18n.js";

/** 一个项目中的媒体文件，由采摘者提供。 */
export interface ProjectMedia extends BrowsableAsset {
  projectId: string;
  contentType?: string;
}

/**
 * 媒体选择画布共享：项目媒体，或另一个项目，以及后面的上传。只提供 `includeReferences` 对话中发送的参考。
 */
export function MediaPicker({ title, projectId, accept, includeReferences = false, uploading, multiple, onUpload, onClose, onSelect }: {
  title: string;
  /** 这个项目是开工的，其他项目则是一个选择。 */
  projectId: string;
  /** 它提供的文件；每一个媒体文件缺席时。 */
  accept?: (file: ProjectMedia) => boolean;
  includeReferences?: boolean;
  /** 提供上传到媒体旁边，换成一个新的文件。 */
  onUpload?: () => void;
  uploading?: boolean;
  /** 选择几个：项切换，脚脚的按钮在至少有 `min` 时，将抓取的手握起来。 */
  multiple?: { min: number; max: number; action: (count: number) => string; onSubmit: (files: ProjectMedia[]) => void };
  onClose: () => void;
  onSelect?: (file: ProjectMedia) => void;
}) {
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState(projectId);
  const [projects, setProjects] = useState<ProjectState[]>([]);
  const [listing, setListing] = useState<{ projectId: string; files?: ProjectMedia[]; error?: string }>();
  const [picked, setPicked] = useState<ProjectMedia[]>([]);
  const same = (left: ProjectMedia, right: ProjectMedia) => left.projectId === right.projectId && left.path === right.path;
  const toggle = (file: ProjectMedia) => setPicked((current) => current.some((item) => same(item, file))
    ? current.filter((item) => !same(item, file))
    : current.length >= (multiple?.max ?? Infinity) ? current : [...current, file]);
  const dialog = useRef<HTMLElement>(null);
  // 父母可以通过一个新鲜的 onClose 每次渲染；取决于它会重播这种效果，并窃取搜索的焦点。
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    dialog.current?.focus();
    // 抓取到的，像 ui/ 覆盖，因此打开的对话框会保持它的逃逸。
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") { event.stopPropagation(); onCloseRef.current(); } };
    document.addEventListener("keydown", closeOnEscape, true);
    return () => document.removeEventListener("keydown", closeOnEscape, true);
  }, []);

  useEffect(() => {
    let stopped = false;
    void listProjects().then((list) => {
      if (!stopped) setProjects(list.filter((project) => project.workspaceAvailable !== false).sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)));
    }, () => undefined);
    return () => { stopped = true; };
  }, []);

  useEffect(() => {
    let stopped = false;
    setListing({ projectId: shown });
    void listWorkspaceFiles(shown).then((files) => {
      if (stopped) return;
      const media = files.flatMap((file): ProjectMedia[] => file.mediaType && !file.directory && (includeReferences || file.purpose !== "reference")
        ? [{ ...file, mediaType: file.mediaType, projectId: shown, contentType: mediaFileInfo(file.path)?.contentType }]
        : []);
      setListing({ projectId: shown, files: media.sort((left, right) => (right.modifiedAt ?? "").localeCompare(left.modifiedAt ?? "")) });
    }, (cause: unknown) => {
      if (!stopped) setListing({ projectId: shown, error: cause instanceof Error ? cause.message : String(cause) });
    });
    return () => { stopped = true; };
  }, [shown, includeReferences]);

  const offered = useMemo(() => (listing?.files ?? []).filter((file) => accept?.(file) ?? true), [listing, accept]);
  const visible = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return normalized ? offered.filter((file) => `${file.path} ${file.prompt ?? ""}`.toLowerCase().includes(normalized)) : offered;
  }, [offered, query]);

  return createPortal(
    <div className="canvas-video-picker-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="canvas-video-picker" ref={dialog} role="dialog" aria-modal="true" aria-labelledby="canvas-video-picker-title" tabIndex={-1}>
        <header>
          <h2 id="canvas-video-picker-title">{title}</h2>
          {onUpload ? <Button size="sm" className="canvas-video-picker-upload" disabled={uploading} icon={uploading ? <Spinner size="sm" /> : <Upload size="sm" />} onClick={onUpload}>{t("assetCanvas.upload")}</Button> : null}
          <IconButton size="sm" label={t("libraryPicker.closePicker")} onClick={onClose}><X size="md" /></IconButton>
        </header>
        <div className="library-picker-toolbar">
          <label><Search size="sm" /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("libraryPicker.search")} /></label>
          {projects.length > 1 ? <Select size="sm" label={t("libraryFilters.project")} value={shown} onChange={setShown}
            options={projects.map((project) => ({ value: project.id, label: project.id === projectId ? t("libraryPicker.thisProject", { name: project.name }) : project.name }))} /> : null}
        </div>
        <AssetThumbnailProvider key={shown}><div className="canvas-video-picker-list">
          {!listing?.files && !listing?.error ? <p><Spinner size="sm" /></p> : null}
          {listing?.error ? <p role="alert">{listing.error}</p> : null}
          {listing?.files && visible.length === 0 ? <p>{offered.length ? t("libraryPicker.noMatch") : t("libraryPicker.empty")}</p> : null}
          {visible.map((file) => <MediaPickerItem key={file.path} file={file} {...(multiple ? { selected: picked.some((item) => same(item, file)) } : {})} onSelect={() => multiple ? toggle(file) : onSelect?.(file)} />)}
        </div></AssetThumbnailProvider>
        {multiple ? <footer className="library-picker-footer">
          <span>{t("libraryPicker.pickedCount", { count: picked.length, max: multiple.max })}</span>
          <Button variant="primary" disabled={picked.length < multiple.min} onClick={() => multiple.onSubmit(picked)}>{multiple.action(picked.length)}</Button>
        </footer> : null}
      </section>
    </div>,
    document.body,
  );
}

/** 拾取器中的一个文件：它的缩略图，一旦在近视处滚动就加载，以及它的名字。 */
function MediaPickerItem({ file, selected, onSelect }: { file: ProjectMedia; selected?: boolean; onSelect: () => void }) {
  const [item, visible] = useNearViewport<HTMLButtonElement>(file.mediaType !== "model", true);
  const badge = assetTypeBadge(file.mediaType);
  const name = fileName(file.path);
  const title = file.prompt ?? name;
  return <button type="button" ref={item} onClick={onSelect} title={title} aria-pressed={selected} className={selected ? "is-selected" : undefined}>
    <span className="canvas-video-picker-thumbnail">
      <AssetThumbnail asset={file} visible={visible} large={false} />
      {badge ? <span className="canvas-video-picker-badge">{badge}</span> : null}
    </span>
    <span><strong>{title}</strong>{file.prompt ? <small>{name}</small> : null}</span>
  </button>;
}
