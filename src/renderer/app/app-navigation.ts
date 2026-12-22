import { useCallback, useEffect, useRef, useState } from "react";
import {
  parseAppRoute,
  pluginHash,
  pluginsTabHash,
  projectsHash,
  settingsHash,
  type AppRoute,
} from "./routes.js";
import { t } from "@/renderer/i18n.js";

// 项目导航报告保存当前页面上的失败。创建对话框等待同样的保存，并显示自身重试流程中的失败。
type LeaveGuard = { save: () => Promise<void> | undefined; onError: (cause: unknown) => void };
let activeGuard: { current: LeaveGuard } | undefined;

export function useLeaveGuard(save: LeaveGuard["save"], onError: LeaveGuard["onError"]): void {
  const guard = useRef({ save, onError });
  guard.current = { save, onError };
  useEffect(() => {
    activeGuard = guard;
    return () => { if (activeGuard === guard) activeGuard = undefined; };
  }, []);
}

export function saveBeforeLeaving(): Promise<void> | undefined {
  return activeGuard?.current.save();
}

export function leave(go: () => void): void {
  const guard = activeGuard?.current;
  const saving = guard?.save();
  if (guard && saving) void saving.then(go).catch(guard.onError);
  else go();
}

interface NavigationLocation {
  hash: string;
  route: AppRoute;
  state: Record<string, unknown>;
  /** 由 `readLocation` 读取，所以散列已经修剪，状态完成。 */
  read?: true;
}

export function historyState(): Record<string, unknown> {
  return window.history.state && typeof window.history.state === "object"
    ? (window.history.state as Record<string, unknown>)
    : {};
}

function returnHash(hash: unknown): string | undefined {
  if (typeof hash !== "string" || !hash.startsWith("#/")) return;
  const route = parseAppRoute(hash);
  if (
    ["project", "plugin-builder"].includes(route.page)
  )
    return;
  if (route.page === "home" && hash !== "#/" && hash !== "#/home") return;
  if (route.page === "plugins") return pluginsPageHash(route);
  if (route.page === "settings") return settingsHash(route.section, route.agent);
  return hash;
}

/** 一个插件页面链接，而不包含它只说一次，如 `section`；它的标签会保留。 */
function pluginsPageHash(route: Extract<AppRoute, { page: "plugins" }>): string {
  if (route.pluginId) return pluginHash(route.pluginId, route.tab === "discover" ? undefined : route.tab);
  return route.tab ? pluginsTabHash(route.tab) : pluginHash();
}

function projectReturnHash(state: Record<string, unknown>): string {
  return returnHash(state.projectReturnTo) ?? projectsHash();
}

function entryHash(location: NavigationLocation): string {
  // 从设置返回设置所在的项目打开，因此两个都不再将您送回或送出彼此之间。
  if (location.route.page === "settings" && isReturn(location.state.settingsReturnTo)) {
    const from = location.state.settingsReturnTo;
    return entryHash({ hash: from.hash, route: parseAppRoute(from.hash), state: from.state });
  }
  return location.route.page === "project"
    ? projectReturnHash(location.state)
    : (returnHash(location.hash || "#/") ?? projectsHash());
}

function readLocation(previous: NavigationLocation): NavigationLocation {
  let hash = window.location.hash;
  // 散列变化会引发流行状态，然后发生散列变化。在插件和设置上，第一个已剪切链接中所说的内容（`section` 或 `kind`），所以第二个会保留第一个读到的内容。
  if (previous.read && (previous.route.page === "plugins" || previous.route.page === "settings") && hash === previous.hash) return { ...previous, state: historyState() };
  const route = parseAppRoute(hash);
  let state = historyState();
  if (
    route.page === "plugins" &&
    hash !== pluginsPageHash(route)
  ) {
    hash = pluginsPageHash(route);
    window.history.replaceState(state, "", hash);
  } else if (route.page === "settings" && route.kind) {
    hash = settingsHash(route.section, route.agent);
    window.history.replaceState(state, "", hash);
  }
  if (route.page === "project" && !returnHash(state.projectReturnTo)) {
    state = {
      ...state,
      projectReturnTo: entryHash(previous),
    };
    window.history.replaceState(state, "", window.location.href);
  }
  // 设置会记住它从打开的页面，并带有该页面自己的历史状态，用于它的 Back to app；移动到各节之间保存它。
  if (route.page === "settings" && !isReturn(state.settingsReturnTo)) {
    const from: SettingsReturn = previous.route.page === "settings"
      ? (isReturn(previous.state.settingsReturnTo) ? previous.state.settingsReturnTo : { hash: "#/", state: {} })
      : { hash: previous.hash || "#/", state: previous.state };
    state = { ...state, settingsReturnTo: from };
    window.history.replaceState(state, "", window.location.href);
  }
  return { hash, route, state, read: true };
}

interface SettingsReturn {
  hash: string;
  state: Record<string, unknown>;
}

function isReturn(value: unknown): value is SettingsReturn {
  return !!value && typeof value === "object" && typeof (value as SettingsReturn).hash === "string"
    && (value as SettingsReturn).hash.startsWith("#/") && !!(value as SettingsReturn).state && typeof (value as SettingsReturn).state === "object";
}

function returnPageLabel(hash: string): string {
  const route = parseAppRoute(hash);
  switch (route.page) {
    case "home":
      return t("sidebar.home");
    case "community":
      return t("sidebar.community");
    case "game":
      return t("community.game");
    case "skills":
      return t("sidebar.skills");
    case "plugins":
      return t("sidebar.plugins");
    case "settings":
      return t("common.settings");
    default:
      return t("sidebar.projects");
  }
}

/** 保留每个历史条目的项目条目页，包括散列链接。 */
export function useAppNavigation() {
  const [location, setLocation] = useState<NavigationLocation>(() => ({
    hash: window.location.hash,
    route: parseAppRoute(window.location.hash),
    state: historyState(),
  }));
  const current = useRef(location);
  const syncLocation = useCallback(() => {
    const next = readLocation(current.current);
    current.current = next;
    setLocation(next);
  }, []);

  useEffect(() => {
    syncLocation();
    window.addEventListener("hashchange", syncLocation);
    window.addEventListener("popstate", syncLocation);
    return () => {
      window.removeEventListener("hashchange", syncLocation);
      window.removeEventListener("popstate", syncLocation);
    };
  }, [syncLocation]);

  const navigate = useCallback(
    (
      hash: string,
      options: { replace?: boolean; state?: Record<string, unknown> } = {},
    ) => {
      window.history[options.replace ? "replaceState" : "pushState"](
        options.state ?? {},
        "",
        hash,
      );
      current.current = { hash: current.current.hash, route: current.current.route, state: current.current.state };
      syncLocation();
    },
    [syncLocation],
  );

  const projectReturnTo = projectReturnHash(location.state);
  const settingsReturn = isReturn(location.state.settingsReturnTo) ? location.state.settingsReturnTo : { hash: "#/", state: {} };
  return {
    route: location.route,
    navigate,
    /** 打开的页面的叶片设置。 */
    leaveSettings: () => navigate(settingsReturn.hash, { state: settingsReturn.state }),
    projectReturnTo,
    projectBackLabel: t("navigation.backTo", {
      page: returnPageLabel(projectReturnTo),
    }),
  };
}
