import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Spinner, Pause, Play } from "@/renderer/icons.js";
import { t } from "@/renderer/i18n.js";

export type TileAudioState = "loading" | "playing" | "paused";

/** 瓦片音响播放的，为它制作的 `blob:` URL 在停止时被撤销。 */
export interface TileAudioSource {
  url: string;
  revoke: boolean;
}

interface TilePlayer {
  id: string;
  element: HTMLAudioElement;
  source?: TileAudioSource;
  /** 将这个单元的听众带走，因为它是放手的。 */
  release(): void;
}

/**
 * 图书馆的一副音频瓦片一次播放，在本地或插件的源头播放；其声音负载在第一话剧上。
 */
export function useTileAudio() {
  const [playing, setPlaying] = useState<{
    id: string;
    state: TileAudioState;
  }>();
  const player = useRef<TilePlayer>(undefined);
  const stop = useCallback(() => {
    const current = player.current;
    player.current = undefined;
    if (current) {
      current.element.pause();
      // 如果没有这个，元素会保留它给它的文件的解码器和缓冲器。
      current.element.removeAttribute("src");
      current.element.load();
      current.release();
      if (current.source?.revoke) URL.revokeObjectURL(current.source.url);
    }
    setPlaying(undefined);
  }, []);
  useEffect(() => stop, [stop]);
  const toggle = useCallback(
    (id: string, load: () => Promise<TileAudioSource>) => {
      const current = player.current;
      if (current?.id === id) {
        if (!current.source) return;
        if (current.element.paused)
          void current.element.play().catch(() => undefined);
        else current.element.pause();
        return;
      }
      stop();
      const element = new Audio();
      const next: TilePlayer = { id, element, release: () => {} };
      player.current = next;
      const update = (state: TileAudioState) => {
        if (player.current === next) setPlaying({ id, state });
      };
      const onPlay = () => update("playing");
      const onPause = () => update("paused");
      element.addEventListener("play", onPlay);
      element.addEventListener("pause", onPause);
      next.release = () => {
        element.removeEventListener("play", onPlay);
        element.removeEventListener("pause", onPause);
      };
      update("loading");
      void load()
        .then((source) => {
          if (player.current !== next) {
            if (source.revoke) URL.revokeObjectURL(source.url);
            return;
          }
          next.source = source;
          element.src = source.url;
          return element.play();
        })
        .catch(() => {
          if (player.current === next) stop();
        });
    },
    [stop],
  );
  return { playing, toggle, stop };
}

/** 其按钮在预览的角部演奏其声音的瓦片；其余部分打开细节。 */
export function AudioTile({
  name,
  state,
  onToggle,
  children,
}: {
  name: string;
  state?: TileAudioState | undefined;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <div className={`library-audio-tile${state ? ` is-${state}` : ""}`}>
      {children}
      <span className="library-audio-controls">
        <button
          type="button"
          className="library-audio-play"
          aria-label={
            state === "playing"
              ? t("assets.pauseAudio", { name })
              : t("assets.playAudio", { name })
          }
          onClick={onToggle}
        >
          {state === "loading" ? (
            <Spinner size="md" />
          ) : state === "playing" ? (
            <Pause size="md" />
          ) : (
            <Play size="md" />
          )}
        </button>
      </span>
    </div>
  );
}

/**
 * 源代码的 `preview` 作为页面可能播放的东西：原 `https:` URL，以及该页面的政策不允许媒体加载的 `data:` URL，作为 `blob:` URL。
 */
export function sourcePreviewAudio(preview: string): TileAudioSource {
  if (preview.startsWith("https://")) return { url: preview, revoke: false };
  const comma = preview.indexOf(",");
  const type = preview.slice(5, preview.indexOf(";"));
  const binary = atob(preview.slice(comma + 1));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++)
    bytes[index] = binary.charCodeAt(index);
  return {
    url: URL.createObjectURL(new Blob([bytes], { type })),
    revoke: true,
  };
}
