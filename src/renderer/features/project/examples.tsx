import { useReadyRuntimeGeneration } from "@/renderer/features/desktop/runtime-connection.js";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ExampleSummary } from "@/shared/types/examples.js";
import { EXAMPLE_DOWNLOAD_UNAVAILABLE } from "@/shared/types/examples.js";
import { ApiError, createProject, getExampleCover, listExamples, playExample, waitForRuntime } from "@/renderer/api/api.js";
import { Spinner, Maximize, Pencil, Play, X } from "@/renderer/icons.js";
import { projectTypeLabel } from "./project-types.js";
import { t } from "@/renderer/i18n.js";
import { Button } from "@/renderer/ui/index.js";

function exampleActionError(cause: unknown): string {
  if (cause instanceof ApiError && cause.code === EXAMPLE_DOWNLOAD_UNAVAILABLE) {
    return t("examples.downloadFailed");
  }
  return cause instanceof Error ? cause.message : String(cause);
}

/** 套装了被套装的示例和对象 URLs，并被吊销。 */
export function useExamples() {
  const [loading,setLoading]=useState(true);
  const [attempt,setAttempt]=useState(0);
  const serviceGeneration = useReadyRuntimeGeneration();
  const [examples, setExamples] = useState<ExampleSummary[]>([]);
  const [covers, setCovers] = useState<Record<string, string>>({});

  useEffect(() => {
    let disposed = false;
    const coverUrls: string[] = [];
    setLoading(true);
    setCovers({});
    void waitForRuntime().then(listExamples).then(async (list) => {
      if (disposed) return;
      setExamples(list);
      setLoading(false);
      for (const example of list) {
        const cover = await getExampleCover(example.id).catch(() => undefined);
        if (disposed || !cover) continue;
        const url = URL.createObjectURL(cover);
        coverUrls.push(url);
        setCovers((current) => ({ ...current, [example.id]: url }));
      }
    }).catch(() => {if(!disposed){setExamples([]);setLoading(false)}});
    return () => {
      disposed = true;
      for (const url of coverUrls) URL.revokeObjectURL(url);
    };
  }, [serviceGeneration,attempt]);

  return { examples, covers,loading,retry:()=>setAttempt(n=>n+1) };
}

/**
 * 一行例牌：点击一卡弹出一例，Remix将其复制到新项目中并打开。 `children` 是该行的额外牌，卡片显示该例名； `showType` 为混合类型行添加了项目类型。
 */
export function ExampleShelf({ blockCreation=false, examples, covers, showType = false, startOnClick=false,onBusy,onOpenProject, children }: {
  examples: readonly ExampleSummary[];
  covers: Record<string, string>;
  showType?: boolean;
  blockCreation?: boolean;
  startOnClick?:boolean;
  onBusy?:(busy:boolean)=>void;
  onOpenProject: (projectId: string) => void;
  children?: ReactNode;
}) {
  const [playing, setPlaying] = useState<ExampleSummary>();
  const playTrigger = useRef<HTMLButtonElement>(null);
  const [remixingId, setRemixingId] = useState<string>();
  const [remixError, setRemixError] = useState<{ id: string; message: string }>();

  const creating=useRef(false);
  async function remix(example: ExampleSummary) {
    if (blockCreation) { setRemixError({id:example.id,message:t("agentHome.remoteDisconnected")}); return; }
    if (creating.current) return;
    creating.current=true;onBusy?.(true);
    setRemixingId(example.id);
    setRemixError(undefined);
    try {
      const project = await createProject({ type: example.type, exampleId: example.id, name: example.name });
      onOpenProject(project.id);
    } catch (cause) {
      setRemixError({ id: example.id, message: exampleActionError(cause) });
    } finally {
      creating.current=false;onBusy?.(false);
      setRemixingId(undefined);
    }
  }

  return (
    <>
      <div className="home-whats-new-grid">
        {examples.map((example) => (
          <div className="home-explore-card" key={example.id}>
            <button className="home-whats-new-item" type="button" disabled={startOnClick&&(blockCreation||!!remixingId)} aria-busy={startOnClick&&remixingId===example.id} onClick={(event) => {
              if(startOnClick)return void remix(example);
              playTrigger.current = event.currentTarget;
              setPlaying(example);
            }} aria-label={t(startOnClick?"home.createTemplate":"examples.playName", { name: example.name })} title={blockCreation?t("agentHome.remoteDisconnected"):example.description}>
              <span className="home-whats-new-icon home-explore-cover" aria-hidden="true">
                {covers[example.id] ? <img src={covers[example.id]} alt="" /> : null}
                <span className="home-explore-play">{startOnClick?<>{remixingId===example.id?<Spinner size="sm"/>:<Pencil size="sm"/>}{t(remixingId===example.id?"examples.preparingRemix":"home.startFromTemplate")}</>:<><Play size="sm"/>{t("examples.play")}</>}</span>
              </span>
              <span className="home-whats-new-copy">
                <strong>{example.name}</strong>
                {showType ? <small>{projectTypeLabel(example.type)}</small> : null}
              </span>
            </button>
            {startOnClick?<button type="button" className="home-explore-remix" aria-label={t("examples.playName",{name:example.name})} disabled={!!remixingId} onClick={event=>{playTrigger.current=event.currentTarget;setPlaying(example)}}><Play size="sm"/>{t("examples.play")}</button>:<button className="home-explore-remix" type="button" disabled={remixingId !== undefined} aria-busy={remixingId === example.id} onClick={() => void remix(example)} title={t("examples.remixTitle")}>
              {remixingId === example.id ? <Spinner size="sm" /> : <Pencil size="sm" />}
              {t(remixingId === example.id ? "examples.preparingRemix" : "examples.remix")}
            </button>}
          </div>
        ))}
        {children}
      </div>
      {remixError && remixError.id !== playing?.id ? <p className="home-notice" role="alert">{remixError.message}</p> : null}
      {playing ? (
        <ExamplePlayer
          example={playing}
          coverUrl={covers[playing.id]}
          remixingId={remixingId}
          error={remixError?.id === playing.id ? remixError.message : undefined}
          onRemix={() => void remix(playing)}
          onClose={() => { setPlaying(undefined); playTrigger.current?.focus(); }}
        />
      ) : null}
    </>
  );
}

/** 玩一个实例的静态构建到位，并有将它重新混合到一个项目的方法。 */
function ExamplePlayer({ example, coverUrl, remixingId, error, onRemix, onClose }: {
  example: ExampleSummary;
  coverUrl?: string;
  remixingId?: string;
  error?: string;
  onRemix: () => void;
  onClose: () => void;
}) {
  const preparingRemix = remixingId === example.id;
  const playerRef = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const [url, setUrl] = useState<string>();
  const [loadError, setLoadError] = useState<string>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => { closeButton.current?.focus(); }, []);

  useEffect(() => {
    let disposed = false;
    void playExample(example.id)
      .then((result) => { if (!disposed) setUrl(result.url); })
      .catch((cause) => { if (!disposed) setLoadError(exampleActionError(cause)); });
    return () => { disposed = true; };
  }, [attempt, example.id]);

  useEffect(() => {
    const handleKeyboard = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !document.fullscreenElement) onClose();
    };
    window.addEventListener("keydown", handleKeyboard);
    return () => window.removeEventListener("keydown", handleKeyboard);
  }, [onClose]);

  async function toggleFullscreen() {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await playerRef.current?.requestFullscreen();
  }

  return (
    <div className="example-player-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="example-player" ref={playerRef} role="dialog" aria-modal="true" aria-label={t("examples.playName", { name: example.name })}>
        <div className="example-player-stage">
          {url ? (
            <iframe
              src={url}
              title={example.name}
              sandbox="allow-forms allow-modals allow-pointer-lock allow-same-origin allow-scripts"
              allow="autoplay; fullscreen"
            />
          ) : loadError ? (
            <div className="example-player-status">
              <span role="alert">{loadError}</span>
              <Button size="sm" onClick={() => {
                closeButton.current?.focus();
                setLoadError(undefined);
                setAttempt((current) => current + 1);
              }}>{t("common.retry")}</Button>
            </div>
          ) : (
            <div className="example-player-status" role="status">
              <Spinner size="md" /><span>{t("examples.loadingName", { name: example.name })}</span>
            </div>
          )}
        </div>
        <div className="example-player-toolbar">
          <div className="example-player-summary">
            {coverUrl ? <img src={coverUrl} alt="" /> : null}
            <div>
              <strong>{example.name}</strong>
              <span>{t("examples.exampleType", { type: projectTypeLabel(example.type) })}</span>
              {error ? <p className="example-player-error" role="alert">{error}</p> : <p>{example.description}</p>}
            </div>
          </div>
          <div className="example-player-actions">
            <button className="example-player-remix" type="button" disabled={remixingId !== undefined} aria-busy={preparingRemix} onClick={onRemix} title={t("examples.remixTitle")}>
              {preparingRemix ? <Spinner size="sm" /> : <Pencil size="sm" />}
              {t(preparingRemix ? "examples.preparingRemix" : "examples.remix")}
            </button>
            <button type="button" onClick={() => void toggleFullscreen()} title={t("common.fullscreen")} aria-label={t("common.fullscreen")}><Maximize size="md" /></button>
            <button type="button" ref={closeButton} onClick={onClose} title={t("common.close")} aria-label={t("common.close")}><X size="md" /></button>
          </div>
        </div>
      </section>
    </div>
  );
}
