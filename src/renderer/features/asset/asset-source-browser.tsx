import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { LibrarySource, LibrarySourceItem } from "@/shared/contracts/contracts.js";
import { addSourceItemToProject, searchLibrarySource } from "@/renderer/api/api.js";
import { cachedSourceBrowse, runSourceSearch, sourceMedia, sourceMediaKey, updateSourceBrowse } from "./library-source-searches.js";
import { isPixelArt } from "./media-assets.js";
import { mediaTypeLabel } from "./asset-browser.js";
import { Box, Check, ExternalLink, Layers3, Spinner, Plus, RefreshCw } from "@/renderer/icons.js";
import { AudioTile, sourcePreviewAudio, useTileAudio } from "./library-tile-audio.js";
import { Alert, Button, CategoryMark, Empty, MediaTile, Sheet, Skeleton, Tabs } from "@/renderer/ui/index.js";
import { t } from "@/renderer/i18n.js";

type Media = LibrarySource["media"][number];

/**
 * 插件在项目“素材”中的源头：其搜索结果，一次一个页面，然后添加到项目中。在添加之前，没有下载。
 */
export function AssetSourceBrowser({ source, query, search, projectId, added, onAdded, onShow }: {
  source: LibrarySource;
  query: string;
  /** 搜索框，显示在刷新旁。 */
  search: ReactNode;
  projectId: string;
  /** 在面板打开时添加了此源的每个项目的项目文件。 */
  added: ReadonlyMap<string, string>;
  onAdded: (itemId: string, path: string) => void;
  /** 在项目本身中显示添加的项目文件。 */
  onShow: (path: string) => void;
}) {
  // 拥有自己收藏的源头被它们浏览，取代了媒体种类。
  const collections = source.collections;
  const mediaKey = sourceMediaKey(projectId, source.id);
  const [media, setMedia] = useState<Media | "all">(() => {
    const chosen = sourceMedia.get(mediaKey);
    return source.media.length === 1 ? source.media[0]! : (source.media as string[]).includes(chosen ?? "") ? chosen as Media : "all";
  });
  const [collection, setCollection] = useState<string | undefined>(() => {
    const chosen = sourceMedia.get(mediaKey);
    return collections?.some((candidate) => candidate.id === chosen) ? chosen : collections?.[0]?.id;
  });
  const request = {
    projectId,
    source: source.id,
    query: query.trim(),
    ...(collection ? { collection } : media === "all" ? {} : { media }),
  };
  const shown = cachedSourceBrowse(request);
  const [items, setItems] = useState<LibrarySourceItem[]>(shown?.items ?? []);
  const [next, setNext] = useState<string | undefined>(shown?.next);
  const [phase, setPhase] = useState<"loading" | "ready" | "error">(shown ? "ready" : "loading");
  const [error, setError] = useState<string>();
  const [more, setMore] = useState(false);
  // 一个没有带来新内容的页面：下一个等待 Show 更多，所以一个源重现自己无法在循环中加载。
  const [stalled, setStalled] = useState(false);
  const [selected, setSelected] = useState<LibrarySourceItem>();
  const [adding, setAdding] = useState<string>();
  const [addError, setAddError] = useState<string>();
  // 由 Retrich 和resh 升起，重新搜索插件，以查看保存的插件。
  const [attempt, setAttempt] = useState(0);
  const refreshing = useRef<string>(undefined);
  const audio = useTileAudio();
  const current = useRef(request);
  current.current = request;
  const panel = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const key = JSON.stringify(request);

  // 浏览显示在它恢复原样之前；其他的都等待打字暂停。
  useEffect(() => {
    const asked = current.current;
    const force = refreshing.current === key;
    refreshing.current = undefined;
    const kept = force ? undefined : cachedSourceBrowse(asked);
    if (kept) {
      setItems(kept.items);
      setNext(kept.next);
      setError(undefined);
      setPhase("ready");
      return;
    }
    let live = true;
    setStalled(false);
    setPhase("loading");
    setError(undefined);
    const timer = window.setTimeout(() => {
      runSourceSearch(asked, source.cacheSeconds).then((results) => {
        if (!live) return;
        setItems(results.items);
        setNext(results.next);
        setPhase("ready");
      }, (cause: unknown) => {
        if (!live) return;
        setError(errorMessage(cause));
        setPhase("error");
      });
    }, 300);
    return () => { live = false; window.clearTimeout(timer); };
  }, [key, attempt]);

  // 在 React 解析标签或项目切换器前读取 scrollTop。
  useLayoutEffect(() => {
    const scroller = panel.current?.closest(".assets-view");
    if (!scroller) return;
    const asked = current.current;
    scroller.scrollTop = cachedSourceBrowse(asked)?.scrollTop ?? 0;
    return () => updateSourceBrowse(asked, { scrollTop: scroller.scrollTop });
  }, [key]);

  function searchAgain(): void {
    refreshing.current = key;
    setAttempt((count) => count + 1);
  }

  function chooseMedia(kind: Media | "all"): void {
    sourceMedia.set(mediaKey, kind);
    setMedia(kind);
  }

  function chooseCollection(id: string): void {
    sourceMedia.set(mediaKey, id);
    setCollection(id);
  }

  async function loadMore(): Promise<void> {
    if (!next || more) return;
    const asked = current.current;
    setMore(true);
    setError(undefined);
    try {
      const { projectId: project, ...rest } = asked;
      const results = await searchLibrarySource(project, { ...rest, cursor: next });
      if (JSON.stringify(asked) !== JSON.stringify(current.current)) return;
      setItems((shownItems) => {
        const added = results.items.filter((item) => !shownItems.some((existing) => existing.id === item.id));
        setStalled(added.length === 0);
        const all = [...shownItems, ...added];
        updateSourceBrowse(asked, { items: all, next: results.next });
        return all;
      });
      setNext(results.next);
    } catch (cause) {
      if (JSON.stringify(asked) === JSON.stringify(current.current)) setError(errorMessage(cause));
    } finally {
      setMore(false);
    }
  }

  // 和本地标签一样，列表结尾被查看时，下一页会加载。在一个失败的页面之后，它会等待按钮，所以它不会在循环中重试。
  useEffect(() => {
    const node = end.current;
    if (!node || !next || more || error || stalled || typeof IntersectionObserver === "undefined") return;
    // 已排队的通知在断开后仍然到达，并带有此参数的查询和光标。
    let gone = false;
    const observer = new IntersectionObserver(([entry]) => {
      if (gone || !entry?.isIntersecting) return;
      observer.disconnect();
      void loadMore();
    }, { rootMargin: "160px" });
    observer.observe(node);
    return () => { gone = true; observer.disconnect(); };
  });

  async function add(item: LibrarySourceItem): Promise<void> {
    setAdding(item.id);
    setAddError(undefined);
    try {
      onAdded(item.id, (await addSourceItemToProject(projectId, source.id, item)).path);
    } catch (cause) {
      setAddError(errorMessage(cause));
    } finally {
      setAdding(undefined);
    }
  }

  const addedPath = selected ? added.get(selected.id) : undefined;
  return <>
    <div className="library-filter-row" ref={panel}>
      {collections && collection ? <Tabs<string> variant="pills" label={t("assetSources.sourceCollections", { title: source.title })} value={collection} onChange={chooseCollection}
        tabs={collections.map((candidate) => ({ value: candidate.id, label: candidate.title }))} />
      : source.media.length > 1 ? <Tabs<Media | "all"> variant="pills" label={t("assets.mediaTypes")} value={media} onChange={chooseMedia} tabs={[
        { value: "all", label: t("assets.filter.all"), icon: <Layers3 size="sm" /> },
        ...source.media.map((kind) => ({ value: kind, label: t(`assets.filter.${kind}`), icon: <CategoryMark category={kind} /> })),
      ]} /> : null}
      <span className="library-filter-spacer" />
      {search}
      <Button size="sm" variant="ghost" icon={<RefreshCw size="sm" />} disabled={phase === "loading"} onClick={searchAgain}>{t("common.refresh")}</Button>
    </div>
    {source.description ? <p className="library-source-description">{source.description} · {t("assetSources.sourceBy", { plugin: source.pluginName })}</p> : null}
    {phase === "loading" ? <div className="library-tiles" aria-busy="true" aria-label={t("assetSources.loading")}>{Array.from({ length: 8 }, (_, index) => <span className="library-skeleton" key={index}><Skeleton height="auto" radius={12} /><Skeleton width="60%" /></span>)}</div>
      : phase === "error" ? <Empty title={t("assetSources.sourceFailed", { title: source.title })} description={error} action={<Button size="sm" onClick={searchAgain}>{t("common.retry")}</Button>} />
      : items.length === 0 && !next ? <Empty title={t("assetSources.sourceEmpty")} />
      : <>
        <div className="library-tiles">{items.map((item) => {
          const tile = <MediaTile key={item.id} category={item.mediaType} name={item.name} meta={itemMeta(item)} selected={selected?.id === item.id}
            onClick={() => { audio.stop(); setAddError(undefined); setSelected(item); }}
            preview={<SourcePreview item={item} />}
            badge={added.has(item.id) ? <Check size="xs" aria-label={t("assetSources.added")} /> : undefined} />;
          const preview = item.mediaType === "audio" ? item.preview : undefined;
          return preview ? <AudioTile key={item.id} name={item.name} state={audio.playing?.id === item.id ? audio.playing.state : undefined}
            onToggle={() => audio.toggle(item.id, async () => sourcePreviewAudio(preview))}>{tile}</AudioTile> : tile;
        })}</div>
        {error ? <Alert tone="danger" title={error} /> : null}
        {next ? <div ref={end} className="library-source-more"><Button size="sm" variant="ghost" disabled={more} icon={more ? <Spinner size="sm" /> : undefined} onClick={() => void loadMore()}>{t("common.showMore")}</Button></div> : null}
      </>}

    <Sheet open={Boolean(selected)} onClose={() => setSelected(undefined)} title={selected?.name ?? ""}
      footer={selected ? <>
        {selected.url ? <Button variant="ghost" icon={<ExternalLink size="sm" />} onClick={() => window.open(selected.url, "_blank", "noopener,noreferrer")}>{t("assetSources.openSourcePage")}</Button> : null}
        <span className="library-filter-spacer" />
        {addedPath
          ? <Button variant="primary" onClick={() => onShow(addedPath)}>{t("assetSources.show")}</Button>
          : <Button variant="primary" disabled={adding !== undefined} icon={adding === selected.id ? <Spinner size="sm" /> : <Plus size="sm" />} onClick={() => void add(selected)}>{adding === selected.id ? t("assetSources.adding") : t("assetSources.add")}</Button>}
      </> : undefined}>
      {selected ? <>
        <div className={`library-sheet-preview is-${selected.mediaType}${isPixelArt(selected) ? " is-pixel-art" : ""}${selected.embed ? " is-embed" : ""}`}>
          {selected.embed ? <SourceEmbed key={selected.id} item={selected} embed={selected.embed} /> : <SourcePreview item={selected} />}
        </div>
        {selected.mediaType === "audio" && selected.preview ? <SourceListen key={selected.id} preview={selected.preview} name={selected.name} /> : null}
        <dl className="library-sheet-props">
          <dt>{t("assets.type")}</dt><dd>{mediaTypeLabel(selected.mediaType)}</dd>
          {selected.width && selected.height ? <><dt>{t("assetSources.dimensions")}</dt><dd>{selected.width} × {selected.height}</dd></> : null}
          <dt>{t("assets.source")}</dt><dd>{source.title}</dd>
          {selected.author ? <><dt>{t("assetSources.author")}</dt><dd>{selected.author}</dd></> : null}
          {selected.license ? <><dt>{t("assetSources.license")}</dt><dd>{selected.license}</dd></> : null}
        </dl>
        {addError ? <p className="library-page-dialog-error" role="alert">{addError}</p> : null}
      </> : null}
    </Sheet>
  </>;
}

/** 详细显示结果的 `preview` 的播放器，在添加前。 */
function SourceListen({ preview, name }: { preview: string; name: string }) {
  const [source, setSource] = useState<{ url: string; revoke: boolean }>();
  useEffect(() => {
    let made: { url: string; revoke: boolean } | undefined;
    try {
      made = sourcePreviewAudio(preview);
      setSource(made);
    } catch {
      setSource(undefined);
    }
    return () => { if (made?.revoke) URL.revokeObjectURL(made.url); };
  }, [preview]);
  return source ? <audio className="library-source-listen" controls src={source.url} aria-label={t("assets.playAudio", { name })} /> : null;
}

/** 一个结果的图片，整个：一个搜索显示它得到了什么添加。 */
function SourcePreview({ item }: { item: LibrarySourceItem }) {
  const [failed, setFailed] = useState(false);
  if (item.thumbnail && !failed) return <img className={`library-source-thumb${isPixelArt(item) ? " library-pixel-art" : ""}`} src={item.thumbnail} alt="" draggable={false} referrerPolicy="no-referrer" onError={() => setFailed(true)} />;
  return <span className="library-file-mark"><CategoryMark category={item.mediaType} size={22} /></span>;
}

/**
 * 结果的自页，如3D查看器，只有在被人问到时才加载：直到那时，没有任何东西到达它的站点。它运行沙盒，没有交给它的特性，不能发送应用的地址，在桌面应用中会留在自己的站点。
 */
export function SourceEmbed({ item, embed }: { item: LibrarySourceItem; embed: string }) {
  const [state, setState] = useState<"idle" | "loading" | "shown">("idle");
  const [error, setError] = useState<string>();
  const host = new URL(embed).hostname;
  async function load() {
    setState("loading");
    setError(undefined);
    try {
      await window.ohMyGameDesktop?.allowLibraryEmbed?.(embed);
      setState("shown");
    } catch (cause) {
      setError(errorMessage(cause));
      setState("idle");
    }
  }
  if (state === "shown")
    return <iframe className="library-source-embed" src={embed} title={t("assetSources.embedTitle", { name: item.name })}
      sandbox="allow-scripts allow-same-origin allow-popups" allow="" referrerPolicy="no-referrer" />;
  return <div className="library-source-embed-offer">
    <SourcePreview item={item} />
    <div className="library-source-embed-action">
      <Button size="sm" icon={state === "loading" ? <Spinner size="sm" /> : <Box size="sm" />} disabled={state === "loading"} onClick={() => void load()}>{t("assetSources.loadEmbed")}</Button>
      <span>{t("assetSources.embedFrom", { host })}</span>
      {error ? <Alert tone="danger" title={error} /> : null}
    </div>
  </div>;
}

function itemMeta(item: LibrarySourceItem): string {
  return [item.author, item.license].filter(Boolean).join(" · ") || mediaTypeLabel(item.mediaType);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
