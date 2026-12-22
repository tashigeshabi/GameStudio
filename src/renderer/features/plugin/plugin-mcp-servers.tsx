import { useState } from "react";
import type { PluginMcpResult, StorePlugin } from "@/shared/plugins/plugins.js";
import { testPluginMcpServer } from "@/renderer/api/api.js";
import { language, t } from "@/renderer/i18n.js";
import { ExternalLink } from "@/renderer/icons.js";
import { Button } from "@/renderer/ui/index.js";

/**
 * 插件的 MCP 服务器在其设置中：如何运行每个服务器，以及一个测试，与保存的设置连接，并按代理服务器会话的顺序列出其工具。无法启动的服务器会说明原因。
 */
export function PluginMcpServers({ plugin, enabled }: { plugin: StorePlugin; enabled: boolean }) {
  if (!plugin.mcpServers?.length) return null;
  return (
    <section className="plugin-connection plugin-mcp-servers" aria-label={t("pluginControls.mcpServices")}>
      <h2>{t("pluginControls.mcpServices")}</h2>
      {!enabled ? <p>{t("pluginControls.enableStatus")}</p> : null}
      {/* 一个新的地址或软件包开始时没有最后的结果。 */}
      {plugin.mcpServers.map((server) => <McpServer key={`${server.id}:${server.url ?? ""}:${plugin.revision}`} plugin={plugin} server={server} enabled={enabled} />)}
    </section>
  );
}

function McpServer({ plugin, server, enabled }: { plugin: StorePlugin; server: NonNullable<StorePlugin["mcpServers"]>[number]; enabled: boolean }) {
  const [result, setResult] = useState<PluginMcpResult>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function test() {
    setBusy(true);
    setError(undefined);
    try {
      setResult(await testPluginMcpServer(plugin.id, server.id));
    } catch (cause) {
      setResult(undefined);
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="plugin-mcp-server">
      <div className="plugin-mcp-server-heading">
        <strong>{server.title}</strong>
        {server.url ? <code>{server.url}</code> : null}
      </div>
      {server.setup ? <p className="plugins-note">{server.setup}</p> : null}
      <div className="plugin-connection-actions">
        <Button size="sm" disabled={busy || !enabled} onClick={() => void test()}>
          {busy ? t("pluginControls.testing") : t("pluginControls.testConnection")}
        </Button>
        {server.docs ? <a href={server.docs} target="_blank" rel="noreferrer">{t("pluginControls.mcpDocs")}<ExternalLink size="xs" /></a> : null}
      </div>
      {result ? (
        <div className="plugin-mcp-result" role="status">
          <strong>{result.status === "connected" ? t("pluginControls.connectedTools", { count: result.toolCount }) : result.status === "needs-auth" ? t("pluginControls.authorizationRequired") : t("providers.status.failed")}</strong>
          {result.missingSettings?.length ? <p>{t("pluginControls.fillInSettings", { fields: result.missingSettings.join(language === "zh-CN" ? "、" : ", ") })}</p>
            : result.message ? <pre>{result.message}</pre> : null}
        </div>
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
    </div>
  );
}
