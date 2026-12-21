import { createRoot } from "react-dom/client";
import { init as initSentry } from "@sentry/electron/renderer";
import { App } from "./app/app.js";
import { AuthProvider } from "./features/auth/auth.js";
import { projectHash } from "./app/routes.js";
import { applyAutoUpdate, launchProject } from "./pages/settings/general-preferences.js";
import { applyAppearance, applyChatFont, applyPalette, applyPluginTheme, readAppearance, readChatFont, readPalette, readPluginTheme, restoreZoom } from "./app/appearance.js";
import { sendNotificationPreferences } from "./features/agent/agent-notifications.js";
import { DesktopWindowFrame, sendApplicationMenuLabels } from "./layouts/desktop-window-frame.js";
import { initializeAnalytics, initializeUsageData } from "./utils/analytics.js";
import { initializeRuntimeConnection } from "./features/desktop/runtime-connection.js";
import { RuntimeNotice } from "./features/desktop/runtime-notice.js";
import { ErrorBoundary } from "./app/error-boundary.js";
import { ToastProvider, TooltipLayer } from "./ui/index.js";
import { DesktopCloseGuard } from "./features/desktop/desktop-close-guard.js";
import "./styles.css";
import "./features/desktop/runtime-recovery.css";
import { t } from "./i18n.js";

const root = document.getElementById("root");
if (!root) throw new Error("Renderer root was not found");
// 设置 – 一般 – 开放给：在家启动则转到最后一个项目。
const reopen = !window.location.hash || window.location.hash === "#/" ? launchProject() : undefined;
if (reopen) window.history.replaceState(window.history.state, "", projectHash(reopen));
await initializeUsageData(true);
if (window.ohMyGameDesktop) initSentry();
applyAppearance(readAppearance(), { desktop: true });
applyPalette(readPalette());
applyPluginTheme(readPluginTheme());
applyChatFont(readChatFont());
restoreZoom();
sendNotificationPreferences();
sendApplicationMenuLabels();
await initializeRuntimeConnection({ followService: true });
applyAutoUpdate();
if (window.ohMyGameDesktop?.platform === "darwin") {
  document.documentElement.classList.add("desktop-macos");
}
const content = (
  <ErrorBoundary
    label={t("errorBoundary.label.application")}
    onHome={() => { window.location.hash = "#/projects"; }}
  >
    <AuthProvider>
      <ToastProvider>
        <App />
        <TooltipLayer />
      </ToastProvider>
    </AuthProvider>
  </ErrorBoundary>
);
createRoot(root).render(
  <DesktopCloseGuard>
    <RuntimeNotice />
    <DesktopWindowFrame>{content}</DesktopWindowFrame>
  </DesktopCloseGuard>,
);
// 分析师们等待第一帧的到来。
requestIdleCallback(initializeAnalytics, { timeout: 2_000 });
