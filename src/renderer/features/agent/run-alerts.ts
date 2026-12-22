import { appName } from "@/shared/config/index.js";
import { useEffect, useRef } from "react";
import { streamProjectActivity } from "@/renderer/api/api.js";
import { GENERAL_PREFERENCES_EVENT, readGeneralPreferences } from "@/renderer/pages/settings/general-preferences.js";
import { t } from "@/renderer/i18n.js";
import { parseAppRoute } from "@/renderer/app/routes.js";

/**
 * 设置 → 普通，当应用打开时：智能体工作时没有系统睡眠，当一个任务完成时没有通知和声音：背景有窗口，或者在另一个页面或项目上。
 * 等待批准或问题的人仍在运行，因此在轮次结束时会发出警报，而不是在等待时发出警报。
 */
export function useRunAlerts(onOpenProject: (projectId: string) => void): void {
  const open = useRef(onOpenProject);
  open.current = onOpenProject;
  useEffect(() => {
    const controller = new AbortController();
    let running: ReadonlySet<string> | undefined;
    // 起初未知，所以第一个快照以两种方式告诉桌面应用。
    let awake: boolean | undefined;
    const keepAwake = () => {
      const wanted = Boolean(running?.size) && readGeneralPreferences().keepAwake;
      if (wanted === awake) return;
      awake = wanted;
      void window.ohMyGameDesktop?.setKeepAwake?.(wanted).catch(() => undefined);
    };
    void streamProjectActivity(controller.signal, ({ activity, names }) => {
      const current = new Set(activity.map(({ projectId }) => projectId));
      for (const projectId of running ?? []) {
        if (!current.has(projectId)) alertFinished(projectId, names.find((project) => project.id === projectId)?.name, (id) => open.current(id));
      }
      running = current;
      keepAwake();
    });
    window.addEventListener(GENERAL_PREFERENCES_EVENT, keepAwake);
    return () => {
      controller.abort();
      window.removeEventListener(GENERAL_PREFERENCES_EVENT, keepAwake);
      running = undefined;
      keepAwake();
    };
  }, []);
}

function alertFinished(projectId: string, name: string | undefined, onOpen: (projectId: string) => void): void {
  if (document.hasFocus() && watching(projectId)) return;
  const preferences = readGeneralPreferences();
  if (preferences.runSound) playChime();
  // 桌面主进程拥有系统通知，包括当此窗口关闭时。
  if (window.ohMyGameDesktop?.notifications || !preferences.runNotifications || typeof Notification === "undefined") return;
  const show = () => {
    const notification = new Notification(name ?? appName, { body: t("runAlerts.finished"), tag: `run:${projectId}` });
    notification.onclick = () => {
      void window.ohMyGameDesktop?.focusWindow?.().catch(() => undefined);
      window.focus();
      onOpen(projectId);
    };
  };
  if (Notification.permission === "granted") show();
  else if (Notification.permission === "default") void Notification.requestPermission().then((permission) => { if (permission === "granted") show(); });
}

/** 窗口是否显示项目，其聊天内容是否完成。 */
function watching(projectId: string): boolean {
  const route = parseAppRoute(window.location.hash);
  return route.page === "project" && route.projectId === projectId;
}

/** 软升音符两首。 */
function playChime(): void {
  const AudioContextClass = window.AudioContext ?? (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioContextClass) return;
  try {
    const context = new AudioContextClass();
    const start = context.currentTime;
    [660, 880].forEach((frequency, index) => {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      const at = start + index * 0.12;
      oscillator.type = "sine";
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(0.12, at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.3);
      oscillator.connect(gain).connect(context.destination);
      oscillator.start(at);
      oscillator.stop(at + 0.32);
    });
    window.setTimeout(() => void context.close().catch(() => undefined), 800);
  } catch {
    // 没有音频设备：通知仍然显示。
  }
}
