import { app } from "electron";
import { readFileSync } from "node:fs";
import path from "node:path";
import { initializeCrashReporting } from "./usage-data.cjs";

const brand = require("../../config/brand.json") as typeof import("../../config/brand.json");
// 保持产品重命名的剖面图稳定，并尊重明确的测试剖面图。
if (app.isPackaged && !app.commandLine.hasSwitch("user-data-dir")) {
  app.setPath("userData", path.join(app.getPath("appData"), brand.desktop.userDataDirectory));
}
app.setName(brand.displayName.trim() || brand.name);

// 重新启动隐藏在托盘中的应用必须恢复它，而不是启动第二个守护进程。
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  initializeCrashReporting(readSentryDsn());
  void import("./main.js").catch((error) => {
    console.error(error);
    app.exit(1);
  });
}

function readSentryDsn(): string | undefined {
  const configured = process.env.SENTRY_DSN?.trim();
  if (configured) return configured;
  if (!app.isPackaged) return undefined;

  try {
    const config = JSON.parse(readFileSync(path.join(process.resourcesPath, "desktop-config.json"), "utf8")) as {
      sentryDsn?: unknown;
    };
    return typeof config.sentryDsn === "string" && config.sentryDsn ? config.sentryDsn : undefined;
  } catch (error) {
    console.warn("Could not read Sentry configuration; error monitoring is disabled.", error);
    return undefined;
  }
}
