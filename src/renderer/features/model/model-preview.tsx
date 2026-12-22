import { Box, Spinner, Pause, Play, TriangleAlert } from "@/renderer/icons.js";
import { createElement, useEffect, useLayoutEffect, useRef, useState } from "react";
import { t } from "@/renderer/i18n.js";
import { Button } from "@/renderer/ui/button.js";
import { useSeenOnScreen } from "@/renderer/hooks/use-seen-on-screen.js";

export interface ModelFrame {
  readonly isConnected: boolean;
  readonly modelIsVisible: boolean;
  toBlob(options: { mimeType: string }): Promise<Blob>;
}
export interface ThumbnailCapture {
  settled(): void;
  failed(): void;
  capture(frame: ModelFrame): void;
}

type ModelViewerElement = HTMLElement & ModelFrame & {
  loaded: boolean;
  availableAnimations: string[];
  paused: boolean;
  play: () => void;
  pause: () => void;
};

type ModelViewerError = CustomEvent<{
  type?: "loadfailure" | "webglcontextlost";
  sourceError?: unknown;
}>;

type ModelViewerProgress = CustomEvent<{
  totalProgress?: number;
}>;

/**
 * 一个模型剖析并到达主线上的 GPU，因此一个板或聊天会同时加载它们会拖住窗口。屏幕上的查看器轮流进行。
 */
const MODEL_LOADS_AT_ONCE = 2;
let modelLoads = 0;
const waitingModels: Array<() => void> = [];

/** 当此模型可能加载时，拨打 `start`；回传函数结束其转动，或者离开队列。 */
export function takeModelLoadTurn(start: () => void, priority = false): () => void {
  let state: "waiting" | "loading" | "done" = "waiting";
  const begin = () => { state = "loading"; modelLoads++; start(); };
  if (modelLoads < MODEL_LOADS_AT_ONCE) begin();
  else if (priority) waitingModels.unshift(begin);
  else waitingModels.push(begin);
  return () => {
    if (state === "waiting") waitingModels.splice(waitingModels.indexOf(begin), 1);
    else if (state === "loading") { modelLoads--; waitingModels.shift()?.(); }
    state = "done";
  };
}

/** 同样的静静的占位符，当一个瓦片等待字节，查看器，或者它的第一帧时。 */
export function ModelPlaceholder({ error }: { error?: string }) {
  return error
    ? <span className="model-placeholder" role="img" aria-label={error} title={error}><TriangleAlert size="lg" aria-hidden="true" /></span>
    : <Box className="model-placeholder" size="lg" aria-hidden="true" />;
}

/** `autoPlay` 在加载时开始一个模型的剪辑：对于一个模型的视图，而不是一个板或者聊天。 */
export function ModelPreview({ source, label, minHeight = 320, interactive = true, controls = true, autoPlay = false, thumbnail }: { source: string; label: string; minHeight?: number; interactive?: boolean; controls?: boolean; autoPlay?: boolean; thumbnail?: ThumbnailCapture }) {
  const viewerRef = useRef<ModelViewerElement | null>(null);
  const [componentReady, setComponentReady] = useState(Boolean(customElements.get("model-viewer")));
  const [componentError, setComponentError] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [progress, setProgress] = useState(0);
  const [modelError, setModelError] = useState<string>();
  const [clips, setClips] = useState<string[]>([]);
  const [clip, setClip] = useState<string>();
  const [playing, setPlaying] = useState(autoPlay);
  const [frame, setFrame] = useState<HTMLDivElement | null>(null);
  const compact = !interactive && !controls;
  const seen = useSeenOnScreen(thumbnail ? null : frame);
  // 轮到它的源头：一个新的源头必须等待自己的源头。
  const [turnSource, setTurnSource] = useState<string>();
  const turn = Boolean(thumbnail) || turnSource === source;
  const endTurn = useRef(() => {});

  useEffect(() => {
    if (componentReady) return;
    let active = true;
    void import("@google/model-viewer").then(() => {
      if (active) setComponentReady(true);
    }).catch((error: unknown) => {
      console.error("3D viewer failed to load", error);
      if (active) setComponentError(true);
    });
    return () => { active = false; };
  }, [componentReady]);

  useEffect(() => {
    setLoaded(false);
    setProgress(0);
    setModelError(undefined);
    setClips([]);
    setClip(undefined);
    setPlaying(autoPlay);
  }, [source, autoPlay]);

  useEffect(() => {
    if (componentError) thumbnail?.failed();
  }, [componentError, thumbnail]);

  useEffect(() => {
    if (!seen || thumbnail) return;
    const end = takeModelLoadTurn(() => setTurnSource(source), autoPlay);
    endTurn.current = end;
    return () => { end(); setTurnSource(undefined); };
  }, [seen, source, thumbnail, autoPlay]);

  // 观众在被放入页面时，在它可能失败之前，请听：一个误差会使其轮次远离其他的模型。
  useLayoutEffect(() => {
    const viewer = viewerRef.current;
    if (!componentReady || !viewer) return;

    const captureVisible = () => {
      if (viewer.loaded && viewer.modelIsVisible && document.visibilityState !== "hidden") thumbnail?.capture(viewer);
    };
    const handleLoad = () => {
      endTurn.current();
      thumbnail?.settled();
      captureVisible();
      setProgress(1);
      setLoaded(true);
      // 固定模型每动一次带一个剪辑；让人选择玩哪一个。
      if (controls) setClips([...(viewer.availableAnimations ?? [])]);
    };
    const handleProgress = (event: Event) => {
      const nextProgress = (event as ModelViewerProgress).detail?.totalProgress;
      if (typeof nextProgress === "number") setProgress(nextProgress);
    };
    const handleError = (event: Event) => {
      endTurn.current();
      thumbnail?.failed();
      const detail = (event as ModelViewerError).detail;
      console.error("3D preview failed", detail?.sourceError);
      const type = detail?.type;
      setModelError(type === "webglcontextlost"
        ? t("modelPreview.contextLost")
        : t("modelPreview.displayFailed"));
    };

    if (thumbnail) {
      viewer.addEventListener("model-visibility", captureVisible);
      document.addEventListener("visibilitychange", captureVisible);
    }
    viewer.addEventListener("load", handleLoad);
    if (!compact) viewer.addEventListener("progress", handleProgress);
    viewer.addEventListener("error", handleError);
    if (viewer.loaded) handleLoad();

    return () => {
      viewer.removeEventListener("model-visibility", captureVisible);
      document.removeEventListener("visibilitychange", captureVisible);
      viewer.removeEventListener("load", handleLoad);
      viewer.removeEventListener("progress", handleProgress);
      viewer.removeEventListener("error", handleError);
    };
  }, [componentReady, source, turn, thumbnail, compact, controls]);

  useEffect(() => {
    const viewer = viewerRef.current;
    if (!componentReady || !viewer) return;
    // 保留当前相机和帧。仅自动播放= false 无法暂停一个已经播放的模型，所以也使用查看器的回放 API。播放绝不会让模型转动：人拖动它看另一边。
    if (!controls) { viewer.pause(); return; }
    const syncPlayback = () => {
      const active = playing && !modelError && viewer.modelIsVisible && document.visibilityState !== "hidden";
      if (active && viewer.paused) viewer.play();
      else if (!active) viewer.pause();
    };
    viewer.addEventListener("load", syncPlayback);
    viewer.addEventListener("model-visibility", syncPlayback);
    document.addEventListener("visibilitychange", syncPlayback);
    syncPlayback();
    return () => {
      viewer.removeEventListener("load", syncPlayback);
      viewer.removeEventListener("model-visibility", syncPlayback);
      document.removeEventListener("visibilitychange", syncPlayback);
      viewer.pause();
    };
  }, [componentReady, source, controls, playing, modelError, turn]);

  if (!componentReady) {
    if (compact) return <ModelPlaceholder error={componentError ? t("modelPreview.viewerFailed") : undefined} />;
    return <span className={`model-preview-standalone${componentError ? " model-preview-error" : ""}`} role={componentError ? "alert" : undefined}>
      {!componentError ? <Spinner size="md" /> : null}
      {componentError ? t("modelPreview.viewerFailed") : t("modelPreview.loadingViewer")}
    </span>;
  }

  return (
    <div ref={setFrame} className="model-preview" style={{ minHeight: `${minHeight}px` }}>
      {turn ? createElement("model-viewer", {
        key: source,
        ref: (element: ModelViewerElement | null) => { viewerRef.current = element; },
        src: source,
        alt: label,
        // 轮次已经等屏幕了。
        loading: "eager",
        "camera-controls": interactive || undefined,
        // 默认的交互提示会永远地摇动相机，甚至暂停。
        "interaction-prompt": "none",
        "animation-name": clip,
        "shadow-intensity": "1",
        tabIndex: interactive ? undefined : -1,
        "aria-hidden": interactive ? undefined : true,
      }) : null}
      {compact && (!loaded || modelError) ? <span className="model-preview-state"><ModelPlaceholder error={modelError} /></span> : null}
      {!compact && !loaded && !modelError ? (
        <span className="model-preview-state">
          <Spinner size="md" />
          {progress > 0 ? t("modelPreview.loadingProgress", { percent: Math.round(progress * 100) }) : t("modelPreview.loading")}
        </span>
      ) : null}
      {!compact && modelError ? <span className="model-preview-state model-preview-error" role="alert">{modelError}</span> : null}
      {controls && loaded && !modelError && clips.length > 0 ? (
        // 一个没有可玩的模型是静态：它没有控制。 nodrag/nowheel 保持画布节点，不要将控制器当作拖放或缩放处理。
        <div className="model-preview-controls nodrag nowheel">
          <Button size="sm" icon={playing ? <Pause size="sm" fill="currentColor" /> : <Play size="sm" fill="currentColor" />} aria-label={t(playing ? "modelPreview.pause" : "modelPreview.play")} title={t(playing ? "modelPreview.pause" : "modelPreview.play")} aria-pressed={playing || undefined} onClick={() => setPlaying((value) => !value)}>
            {t(playing ? "modelPreview.pauseAction" : "modelPreview.playAction")}
          </Button>
          {clips.length > 1 ? <select
            className="model-preview-clips"
            aria-label={t("modelPreview.clip")}
            value={clip ?? clips[0]}
            onChange={(event) => setClip(event.target.value)}
          >
            {clips.map((name) => <option key={name} value={name}>{name.replace(/_/g, " ")}</option>)}
          </select> : null}
        </div>
      ) : null}
    </div>
  );
}
