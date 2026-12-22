import type { ReactNode } from "react";
import type { useSidebarLayout } from "@/renderer/layouts/app-sidebar.js";
import { BrandLogo } from "@/renderer/components/brand-logo.js";
import {
  ArrowLeft,
  ArrowRight,
  PanelToggle,
  Search,
} from "@/renderer/icons.js";
import { t } from "@/renderer/i18n.js";
import { openCommandMenu, shortcut } from "@/renderer/app/command-menu.js";
import { leave } from "@/renderer/app/app-navigation.js";
import "./app-toolbar.css";

interface ToolbarProps {
  sidebar: ReturnType<typeof useSidebarLayout>;
  onHome: () => void;
  actions?: ReactNode;
}

export function AppToolbar({ sidebar, onHome, actions }: ToolbarProps) {
  const toggle = t(sidebar.hidden ? "sidebar.showNavigation" : "sidebar.hideNavigation");
  const key = shortcut("k");
  return (
    <header className="app-toolbar">
      <div className="app-toolbar-start">
        <button
          type="button"
          aria-label={t("sidebar.brandHome")}
          onClick={onHome}
        >
          <BrandLogo size={24} />
        </button>
        <button
          type="button"
          aria-label={toggle}
          aria-expanded={!sidebar.hidden}
          title={
            sidebar.narrow ? toggle : toggle + " · " + t("sidebar.compactHint")
          }
          onClick={(event) =>
            event.shiftKey && !sidebar.narrow
              ? sidebar.compact()
              : sidebar.toggle()
          }
        >
          <PanelToggle size="md" />
        </button>
        <button
          type="button"
          className="toolbar-history"
          aria-label={t("sidebar.goBack")}
          title={t("sidebar.goBack")}
          onClick={() => leave(() => window.history.back())}
        >
          <ArrowLeft size="md" />
        </button>
        <button
          type="button"
          className="toolbar-history"
          aria-label={t("sidebar.goForward")}
          title={t("sidebar.goForward")}
          onClick={() => leave(() => window.history.forward())}
        >
          <ArrowRight size="md" />
        </button>
      </div>
      <button
        type="button"
        className="app-toolbar-search"
        aria-label={t("sidebar.search")}
        title={t("sidebar.search") + " " + key}
        onClick={openCommandMenu}
      >
        <Search size="sm" />
        <span>{t("sidebar.searchAll")}</span>
        <kbd>{key}</kbd>
      </button>
      <div className="app-toolbar-end">{actions}</div>
    </header>
  );
}
