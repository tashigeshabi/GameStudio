import { useEffect, useState } from "react";
import { Spinner } from "@/renderer/icons.js";
import {
  externalClientAddArguments,
  type ExternalAgentClientId,
  type ExternalAgentSettings,
  type ExternalMcpClientActivity,
  type ExternalMcpLauncher,
} from "@/shared/contracts/external-mcp.js";
import { getExternalAgentSettings, updateExternalAgentSettings } from "@/renderer/api/api.js";
import { language, t } from "@/renderer/i18n.js";
import { Badge, CodeBlock, Switch } from "@/renderer/ui/index.js";
import { SettingsGroup, SettingsNote, SettingsRow } from "./settings-parts.js";

/**
 * 设置 → MCP 服务器：允许 OhMyGame 以外的编码智能体通过 `ohmygame-studio` MCP 服务器使用其工具。开关发布服务器；人们会像在实验室一样，用显示的命令添加到每个客户端中。
 */
export function ExternalAgentsSettings() {
  const [settings, setSettings] = useState<ExternalAgentSettings>();
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let active = true;
    void getExternalAgentSettings()
      .then((loaded) => active && setSettings(loaded))
      .catch((cause) => active && setError(errorMessage(cause)));
    return () => {
      active = false;
    };
  }, []);
  async function setEnabled(enabled: boolean): Promise<void> {
    setSaving(true);
    setError(undefined);
    try {
      setSettings(await updateExternalAgentSettings({ enabled }));
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  }
  return (
    <>
      {!settings && !error ? (
        <div className="settings-loading-row">
          <Spinner size="md" />
          {t("externalAgents.loading")}
        </div>
      ) : null}
      {settings ? (
        <SettingsGroup>
          <SettingsRow title={t("externalAgents.title")} description={t("externalAgents.description")}>
            <Switch
              label={t("externalAgents.title")}
              checked={settings.enabled}
              disabled={saving}
              onChange={(enabled) => void setEnabled(enabled)}
            />
          </SettingsRow>
        </SettingsGroup>
      ) : null}
      {settings?.enabled && !settings.launcher ? (
        <SettingsNote>{t("externalAgents.desktopOnly")}</SettingsNote>
      ) : null}
      {settings?.enabled && settings.launcher ? <Connect launcher={settings.launcher} skillDirectory={settings.skillDirectory} /> : null}
      {settings?.enabled && settings.recent?.length ? <RecentClients clients={settings.recent} /> : null}
      {error ? <SettingsNote tone="danger">{error}</SettingsNote> : null}
    </>
  );
}

/** 每个客户端的 `mcp add` 命令，每个其他客户端的发射装置，以及技能复制。 */
function Connect({ launcher, skillDirectory }: { launcher: ExternalMcpLauncher; skillDirectory?: string }) {
  const command = (id: ExternalAgentClientId, cli: string) => [cli, ...externalClientAddArguments(id, launcher)].map(quote).join(" ");
  // 其他客户端在自己的字段中要求命令，其参数和环境，所以每个字段都显示为：一行 shell 需要引用不同贝壳的字段（`NAME=value command` 和引用的路径在 PowerShell 中都失败）。
  const environment = Object.entries(launcher.env).map(([name, value]) => `${name}=${value}`);
  const other = (part: string) => `${t("externalAgents.otherClients")} · ${part}`;
  return (
    <SettingsGroup title={t("externalAgents.manual")}>
      <div className="settings-pad settings-form">
        <CodeBlock title="Claude Code" code={command("claude-code", "claude")} />
        <CodeBlock title="Codex" code={command("codex", "codex")} />
        <CodeBlock title={other(t("externalAgents.otherClientsCommand"))} code={launcher.command} />
        {launcher.args.length ? <CodeBlock title={other(t("externalAgents.otherClientsArguments"))} code={launcher.args.join("\n")} /> : null}
        {environment.length ? <CodeBlock title={other(t("externalAgents.otherClientsEnvironment"))} code={environment.join("\n")} /> : null}
        {skillDirectory ? <CodeBlock title={t("externalAgents.skill")} code={skillDirectory} /> : null}
      </div>
    </SettingsGroup>
  );
}

/** OhMyGame 启动后使用服务器的客户端。 */
function RecentClients({ clients }: { clients: ExternalMcpClientActivity[] }) {
  return (
    <SettingsGroup title={t("externalAgents.recent")}>
      {clients.map((client) => (
        <SettingsRow key={client.name} title={clientLabel(client.name)} description={t("externalAgents.recentDetail", { time: usedAgo(client.lastUsedAt), count: client.calls })}>
          <Badge tone={client.active ? "success" : "outline"}>{t(client.active ? "externalAgents.online" : "externalAgents.offline")}</Badge>
        </SettingsRow>
      ))}
    </SettingsGroup>
  );
}

/** 以产品名称为客户；其他人则自称自己。 */
function clientLabel(name: string): string {
  const id = name.toLowerCase();
  if (id.includes("claude")) return "Claude Code";
  if (id.includes("codex")) return "Codex";
  return name;
}

function usedAgo(value: string, now = Date.now()): string {
  const seconds = Math.round((new Date(value).getTime() - now) / 1000);
  const format = new Intl.RelativeTimeFormat(language, { numeric: "auto" });
  for (const [unit, size] of [["day", 86_400], ["hour", 3_600], ["minute", 60]] as const) {
    if (Math.abs(seconds) >= size) return format.format(Math.round(seconds / size), unit);
  }
  return format.format(0, "second");
}

function quote(value: string): string {
  return /[\s"']/.test(value) ? `"${value.replaceAll('"', '\\"')}"` : value;
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
