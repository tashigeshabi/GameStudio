import type { PostHog } from "posthog-js/dist/module.no-external.js";
import { AnalyticsUrlScrubber } from "./analytics-url.js";

const USAGE_DATA_STORAGE_KEY = "ohmygame:usage-data";
let configured = false;
let enabled = storedUsageDataEnabled();
let client: PostHog | undefined;
let loading: Promise<void> | undefined;
// 在签名状态已知之前未定义； null 同时签名退出。
let accountId: string | null | undefined;

export function initializeAnalytics(): void {
  configured = true;
  if (enabled) void loadClient();
}

export function readUsageDataEnabled(): boolean {
  return enabled;
}

function storedUsageDataEnabled(): boolean {
  try {
    return localStorage.getItem(USAGE_DATA_STORAGE_KEY) !== "off";
  } catch {
    return true;
  }
}

export async function initializeUsageData(mainWindow = true): Promise<void> {
  const desktop = window.ohMyGameDesktop;
  if (!desktop) return;
  try {
    if (mainWindow && desktop.updateUsageData) {
      applyUsageDataEnabled(await desktop.updateUsageData(enabled, true));
    } else if (!mainWindow && desktop.readUsageData) {
      let receivedChange = false;
      desktop.onUsageDataChanged?.((value) => {
        receivedChange = true;
        applyUsageDataEnabled(value, false);
      });
      const stored = await desktop.readUsageData();
      if (!receivedChange) applyUsageDataEnabled(stored, false);
    }
  } catch {
    // 如果桌面存储失败，保留下一次发射的存储选择。
    enabled = false;
  }
}

export async function setUsageDataEnabled(value: boolean): Promise<void> {
  const update = window.ohMyGameDesktop?.updateUsageData;
  applyUsageDataEnabled(update ? await update(value, false) : value);
}

function applyUsageDataEnabled(value: boolean, persist = true): void {
  enabled = value;
  if (persist) {
    try {
      localStorage.setItem(USAGE_DATA_STORAGE_KEY, value ? "on" : "off");
    } catch { /* 浏览器存储无法访问。 */ }
  }
  if (!value) client?.opt_out_capturing();
  else if (configured) void loadClient().then(synchronize);
}

/** 将使用数据链接到已签名的 OhMyGame 账户，仅通过账户 id。 */
export function setAnalyticsAccount(id: string | null): void {
  accountId = id;
  synchronize();
}

function loadClient(): Promise<void> {
  if (client) return Promise.resolve();
  if (loading) return loading;
  const key = import.meta.env.VITE_POSTHOG_KEY?.trim();
  const host = import.meta.env.VITE_POSTHOG_HOST?.trim();
  if (!enabled || !key || !host) return Promise.resolve();
  const scrubber = new AnalyticsUrlScrubber(window.location.pathname);
  // 将 PostHog 保留在启动捆绑中，并且永远不加载远程脚本。
  loading = import("posthog-js/dist/module.no-external.js").then(({ posthog }) => {
    // 该人可能在进口待决期间关闭了使用数据。
    if (!enabled) return;
    posthog.init(key, {
      api_host: host,
      autocapture: true,
      capture_pageview: { hash: true },
      capture_pageleave: true,
      disable_session_recording: true,
      person_profiles: "identified_only",
      capture_exceptions: false,
      before_send: (event) => {
        if (!event || !enabled) return null;
        scrubber.scrub(event, window.location.href);
        event.properties.app_version = __APP_VERSION__;
        return event;
      },
    });
    client = posthog;
    synchronize();
  }).finally(() => { loading = undefined; });
  return loading;
}

function synchronize(): void {
  if (!enabled || !client) return;
  if (client.has_opted_out_capturing()) client.opt_in_capturing({ captureEventName: false });
  if (accountId) {
    if (client.get_distinct_id() !== accountId) client.identify(accountId);
  } else if (accountId === null && client.get_property("$user_state") === "identified") {
    // 新的匿名身份证明将下一个人的用途除此账户外。
    client.reset();
  }
}
