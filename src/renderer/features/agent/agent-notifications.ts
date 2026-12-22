import { appName } from "@/shared/config/index.js";
import { useEffect, useRef, useState } from "react";
import type { AgentNotificationPermission, AgentNotificationTarget } from "@/shared/agent/agent-notifications.js";
import { readGeneralPreferences } from "@/renderer/pages/settings/general-preferences.js";
import { t } from "@/renderer/i18n.js";

const NOTIFICATIONS_STORAGE_KEY = "ohmygame:notifications";

export interface NotificationSettings {
  enabled: boolean;
}

export function readNotificationSettings(): NotificationSettings {
  try {
    // 改进时保留现有的一般通知选择。
    const saved = localStorage.getItem(NOTIFICATIONS_STORAGE_KEY);
    if (saved === null) return { enabled: readGeneralPreferences().runNotifications };
    const stored = JSON.parse(saved) as Partial<NotificationSettings>;
    return { enabled: stored.enabled !== false };
  } catch {
    return { enabled: true };
  }
}

export function setNotificationSettings(settings: NotificationSettings): void {
  localStorage.setItem(NOTIFICATIONS_STORAGE_KEY, JSON.stringify(settings));
  sendNotificationPreferences(settings);
}

/**
 * 告诉桌面应用 UI 语言中的设置和措辞。应用保留它们，所以在窗口关闭时通知仍然跟随它们。
 */
export function sendNotificationPreferences(settings = readNotificationSettings()): void {
  void window.ohMyGameDesktop?.notifications?.setPreferences({
    ...settings,
    text: {
      fallbackTitle: appName,
      approval: t("notifications.approval"),
      question: t("notifications.question"),
      plan: t("notifications.plan"),
      completed: t("notifications.completed"),
      failed: t("notifications.failed"),
      waiting: t("notifications.waiting"),
      unread: t("notifications.unread"),
    },
  }).catch(() => undefined);
}

/** 每次发射的第一提示时询问系统许可，而用户则在应用中。 */
export function notifyPromptSent(): void {
  if (!readNotificationSettings().enabled) return;
  void window.ohMyGameDesktop?.notifications?.promptSent().catch(() => undefined);
}

/** 系统权限，每当窗口回到前方时，如从系统设置中读取。 */
export function useNotificationPermission(): [AgentNotificationPermission | undefined, (next: AgentNotificationPermission) => void] {
  const [permission, setPermission] = useState<AgentNotificationPermission>();
  useEffect(() => {
    const notifications = window.ohMyGameDesktop?.notifications;
    if (!notifications) return undefined;
    let current = true;
    const refresh = () => {
      void notifications.permission().then((next) => { if (current) setPermission(next); }, () => undefined);
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      current = false;
      window.removeEventListener("focus", refresh);
    };
  }, []);
  return [permission, setPermission];
}

/** 告诉屏幕上哪个对话的桌面应用，因此当窗口位于前方时，它的通知不会显示。 */
export function useNotificationView(projectId: string | undefined, conversationId: string | undefined): void {
  useEffect(() => {
    const notifications = window.ohMyGameDesktop?.notifications;
    if (!notifications || !projectId || !conversationId) return undefined;
    void notifications.setView({ projectId, conversationId }).catch(() => undefined);
    return () => { void notifications.setView(null).catch(() => undefined); };
  }, [projectId, conversationId]);
}

/** 打开点击的通知的对白，包括窗口关闭时点击的一次。 */
export function useNotificationTargets(open: (target: AgentNotificationTarget) => void): void {
  const latest = useRef(open);
  latest.current = open;
  useEffect(() => {
    const notifications = window.ohMyGameDesktop?.notifications;
    if (!notifications) return undefined;
    const take = () => {
      void notifications.takeTarget().then((target) => { if (target) latest.current(target); }, () => undefined);
    };
    take();
    return notifications.onTarget(take);
  }, []);
}
