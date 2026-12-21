import path from "node:path";
import { app } from "electron";
import { getClient, init, makeElectronTransport } from "@sentry/electron/main";
import { UsageDataPreference } from "./services/usage-data-preference.js";

let preference: UsageDataPreference;
let crashClient: ReturnType<typeof getClient>;

export function initializeCrashReporting(dsn: string | undefined): void {
  preference = new UsageDataPreference(
    path.join(app.getPath("userData"), "usage-data.json"),
  );
  if (!dsn) {
    init({ enabled: false, sendDefaultPii: false });
    return;
  }

  init({
    dsn,
    sendDefaultPii: false,
    integrations: (defaults) => [
      {
        name: "OhMyGameUsageData",
        // 即便上传功能被禁用，也让 Sentry 设置其崩溃处理器。它的小型泵加载器在客户端被禁用时会丢弃。Name。
        beforeSetup: (client) => {
          client.getOptions().enabled = preference.enabled;
        },
      },
      ...defaults,
    ],
    transport: (options) => {
      // 使用直播传输，排队的信封无法超过选择退出。
      const transport = makeElectronTransport(options);
      return {
        send: async (envelope) => {
          await app.whenReady();
          return preference.enabled ? transport.send(envelope) : {};
        },
        flush: (timeout) => transport.flush(timeout),
      };
    },
  });
  crashClient = getClient();
}

export function readUsageData(): boolean {
  return preference.enabled;
}

export function updateUsageData(
  enabled: boolean,
  initialize: boolean,
): boolean {
  if (initialize) preference.initialize(enabled);
  else preference.set(enabled);
  if (crashClient) crashClient.getOptions().enabled = preference.enabled;
  return preference.enabled;
}
