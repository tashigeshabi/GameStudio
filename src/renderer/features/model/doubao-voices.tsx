import { useEffect, useRef, useState } from "react";
import {
  findVolcengineTtsVoice,
  VOLCENGINE_TTS_VOICES,
  type VolcengineTtsVoice,
} from "@/shared/media/audio.js";
import { language as uiLanguage, t } from "@/renderer/i18n.js";
import { Spinner, Play, Stop } from "@/renderer/icons.js";

const languageNames = new Intl.DisplayNames([uiLanguage], { type: "language" });
const voicesByLanguage = VOLCENGINE_TTS_VOICES.reduce((groups, voice) => {
  groups.set(voice.language, [...(groups.get(voice.language) ?? []), voice]);
  return groups;
}, new Map<string, VolcengineTtsVoice[]>());

/** 按语言分组的预设声音，按目录顺序排列。 */
export function DoubaoVoiceOptions() {
  return (
    <>
      {[...voicesByLanguage].map(([language, voices]) => (
        <optgroup key={language} label={languageNames.of(language) ?? language}>
          {voices.map((voice) => (
            <option key={voice.id} value={voice.id}>
              {voice.name}
            </option>
          ))}
        </optgroup>
      ))}
    </>
  );
}

/** 播放Volcengine主机样片，用于预设语音，而不使用合成配额。 */
export function DoubaoVoiceSample({
  voiceId,
  className,
}: {
  voiceId?: string;
  className?: string;
}) {
  return <VoiceSample url={findVolcengineTtsVoice(voiceId)?.trialUrl} className={className} />;
}

/** 播放一个提供者的托管语音样本；它没有花费生成配额。 */
export function VoiceSample({
  url,
  className,
}: {
  url?: string;
  className?: string;
}) {
  const audio = useRef<HTMLAudioElement>(undefined);
  // 样本下载在第一版的媒体上，可以花一段时间，所以按钮说是这样，而不是看似什么都没发生过。
  const [state, setState] = useState<"idle" | "loading" | "playing" | "failed">("idle");
  useEffect(
    () => () => {
      audio.current?.pause();
      audio.current = undefined;
      setState("idle");
    },
    [url],
  );
  if (!url) return null;
  const label = t(
    state === "playing" ? "audioStudio.stopSample"
      : state === "loading" ? "audioStudio.loadingSample"
      : state === "failed" ? "audioStudio.sampleFailed"
      : "audioStudio.playSample",
  );
  return (
    <button
      type="button"
      className={className}
      aria-label={label}
      title={label}
      aria-busy={state === "loading" || undefined}
      data-state={state}
      onClick={() => {
        // 装弹或播放时的媒体会阻止它。
        if (state === "playing" || state === "loading") {
          audio.current?.pause();
          setState("idle");
          return;
        }
        const sample = (audio.current ??= new Audio(url));
        sample.currentTime = 0;
        sample.onended = () => setState("idle");
        setState("loading");
        void sample.play().then(
          () => { if (audio.current === sample && !sample.paused) setState("playing"); },
          (cause: unknown) => {
            if (audio.current !== sample) return;
            // 被人阻止了，在开始前：不是失败。
            if (cause instanceof DOMException && cause.name === "AbortError") return setState("idle");
            // 失败的元素仍然失败，因此重新尝试下载。
            audio.current = undefined;
            setState("failed");
          },
        );
      }}
    >
      {state === "playing" ? <Stop size="sm" /> : state === "loading" ? <Spinner size="sm" /> : <Play size="sm" />}
    </button>
  );
}
