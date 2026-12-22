import { Cpu, History, Globe2, InfoCircle, Key, Palette as PaletteIcon, Plug, Routing, Server, SettingsMinimal, User } from "@/renderer/icons.js";
import type { SettingsSection } from "@/renderer/app/routes.js";
import { t } from "@/renderer/i18n.js";

// 分组，如实验室：应用本身， AI，其他工具通过哪些连接，然后是账户。账单在它发货之前一直隐藏；其页面仍然解答其链接。
export const SETTINGS_NAV: Array<{ heading?: string; items: Array<{ section: SettingsSection; label: string; icon: typeof SettingsMinimal }> }> = [
  { items: [
    { section: "general", label: t("settings.nav.general"), icon: SettingsMinimal },
    { section: "appearance", label: t("settings.nav.appearance"), icon: PaletteIcon },
  ] },
  { heading: t("settings.nav.ai"), items: [
    { section: "agents", label: t("settings.nav.agents"), icon: Cpu },
    { section: "providers", label: t("settings.nav.providers"), icon: Key },
    { section: "web-search", label: t("settings.nav.webSearch"), icon: Globe2 },
    { section: "usage", label: t("settings.nav.usage"), icon: History },
  ] },
  { heading: t("settings.nav.connections"), items: [
    { section: "connections", label: t("settings.nav.mcpConnections"), icon: Plug },
    { section: "mcp-server", label: t("settings.nav.mcpServer"), icon: Server },
    { section: "network", label: t("settings.nav.network"), icon: Routing },
  ] },
  { heading: t("settings.nav.accountGroup"), items: [
    { section: "account", label: t("settings.nav.account"), icon: User },
    { section: "about", label: t("settings.nav.about"), icon: InfoCircle },
  ] },
];
