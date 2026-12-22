import { useEffect, useState } from "react";
import type { GameRecordingBridge, GameRecordingState } from "@/shared/contracts/game-recording.js";
import { t } from "@/renderer/i18n.js";
import { Circle, Spinner, Stop } from "@/renderer/icons.js";
import { Button, IconButton, useToast, type MenuItem } from "@/renderer/ui/index.js";

function recordingBridge(): GameRecordingBridge | undefined {
  return globalThis.window?.ohMyGameDesktop?.webGamePlayer?.recording;
}

function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

function shortcut(): string {
  return navigator.platform.toLowerCase().includes("mac") ? "\u2318\u21E7R" : "Ctrl+Shift+R";
}

/** 项目的游戏录制：游戏是否可以在这里录制，其状态，以及如何开始或停止。 */
export interface GameRecording {
  available: boolean;
  state: GameRecordingState;
  starting: boolean;
  start: () => void;
  stop: () => void;
}

/** 遵循项目的游戏记录；无法记录游戏的地方。 */
export function useGameRecording(projectId: string | undefined): GameRecording {
  const bridge = recordingBridge();
  const toast = useToast();
  const [state, setState] = useState<GameRecordingState>({ projectId: projectId ?? "", status: "idle" });
  const [starting, setStarting] = useState(false);
  useEffect(() => {
    if (!bridge || !projectId) return;
    let current = true;
    setState({ projectId, status: "idle" });
    void bridge.state(projectId).then((next) => { if (current) setState(next); }, () => undefined);
    const unsubscribe = bridge.onState((next) => { if (next.projectId === projectId) setState(next); });
    return () => { current = false; unsubscribe(); };
  }, [bridge, projectId]);
  const failed = (cause: unknown) => toast({ title: t("gameRecording.failed"), description: desktopError(cause), tone: "danger" });
  return {
    available: !!bridge && !!projectId,
    state,
    starting,
    start: () => {
      if (!bridge || !projectId) return;
      setStarting(true);
      void bridge.start(projectId).catch(failed).finally(() => setStarting(false));
    },
    stop: () => {
      if (bridge && projectId) void bridge.stop(projectId).catch(failed);
    },
  };
}

/**
 * 游戏菜单项目开始录制：没有游戏无法录制的地方，直到运行，同时录制在途中。
 */
export function recordMenuItem(recording: GameRecording, gameRunning: boolean): MenuItem | undefined {
  if (!recording.available || !gameRunning || recording.starting || recording.state.status !== "idle") return undefined;
  return { label: t("gameRecording.start"), description: t("gameRecording.shortcutHint", { shortcut: shortcut() }), icon: <Circle size="sm" />, onSelect: recording.start };
}

/** 记录在路上：开始，然后是时间（停止），然后是储蓄。 */
export function GameRecordStatus({ recording }: { recording: GameRecording }) {
  const { available, state, starting, stop } = recording;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (state.status !== "recording") return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [state.status]);
  if (!available) return null;
  if (state.status === "saving") {
    return <Button size="sm" variant="ghost" className="preview-record-button" disabled icon={<Spinner size="sm" />}>{t("gameRecording.saving")}</Button>;
  }
  if (state.status === "recording") {
    const time = clock((now - (state.startedAt ?? now)) / 1000);
    return <Button size="sm" variant="ghost" className="preview-record-button is-recording" aria-label={t("gameRecording.recordingStatus", { time })} data-tooltip={t("gameRecording.stop")}
      icon={<Stop size="xs" fill="currentColor" />} onClick={stop}>{time}</Button>;
  }
  return starting ? <IconButton size="sm" className="preview-record-button" label={t("gameRecording.start")} disabled><Spinner size="sm" /></IconButton> : null;
}

/** 说录制是怎样出来的，无论他转到哪个页面。 */
export function GameRecordingNotices() {
  const toast = useToast();
  useEffect(() => recordingBridge()?.onState((state) => {
    if (state.saved) {
      toast({
        title: t("gameRecording.saved"),
        description: state.saved.name,
      });
    } else if (state.error) {
      toast({ title: t("gameRecording.failed"), description: state.error, tone: "danger" });
    }
  }), [toast]);
  return null;
}

/** Electron 包罗主进程在文本中投射的关于 IPC 调用的内容。 */
function desktopError(cause: unknown): string {
  const message = cause instanceof Error ? cause.message : String(cause);
  return message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
}
