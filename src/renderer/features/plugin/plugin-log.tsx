import { useEffect, useRef, useState } from "react";
import type { PluginLogEntry, PluginLogView } from "@/shared/plugins/plugins.js";
import { readPluginLog, restartStorePlugin, setStorePluginEveryProject } from "@/renderer/api/api.js";
import { t } from "@/renderer/i18n.js";
import { Sparkles } from "@/renderer/icons.js";
import { fixPluginPrompt, openPluginBuilder } from "@/renderer/pages/plugins/plugin-builder-navigation.js";
import { PERSONAL_PUBLISHER } from "@/shared/plugins/plugin-manifest.js";
import { Alert, Button, Dialog, Skeleton } from "@/renderer/ui/index.js";
import "./plugin-log.css";

// 自应用启动以来，插件日志：它的代码打印了哪些，哪些失败。守护进程会在它到来之前编辑证书，因此复制共享就安全了。

export function PluginLogDialog({ plugin, displayName, onClose, onChanged, onFix }: {
  plugin: string;
  displayName: string;
  onClose: () => void;
  /** 关了，或者又开着。 */
  onChanged?: () => void;
  /**
   * 询问插件的 AI 工作区来修正日志中的内容。默认情况下，被制作人得到的插件：其工作区会随着在作曲器中等待的请求而打开。
   */
  onFix?: (prompt: string) => void;
}) {
  const [view, setView] = useState<PluginLogView>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const lines = useRef<HTMLPreElement>(null);
  const load = () => readPluginLog(plugin).then(setView, (cause: unknown) => setError(message(cause)));
  useEffect(() => { void load(); }, [plugin]);

  // 关闭每个项目，停止后再启动。
  async function switchTo(enabled: boolean): Promise<void> {
    setBusy(true);
    setError(undefined);
    try {
      await (enabled ? restartStorePlugin(plugin) : setStorePluginEveryProject(plugin, false));
      onChanged?.();
      if (!enabled) onClose();
      else await load();
    } catch (cause) {
      setError(message(cause));
    } finally {
      setBusy(false);
    }
  }

  const text = view?.entries.map(logLine).join("\n") ?? "";
  // 它的错在于它有什么可以修复的；仅记录它印刷的东西就没有什么。
  const errors = view?.entries.filter((entry) => entry.level === "error") ?? [];
  // 只有个人自己的插件有工作区来固定它们。
  const fix = onFix ?? (plugin.startsWith(`${PERSONAL_PUBLISHER}/`)
    ? (prompt: string) => void openPluginBuilder(plugin, { prompt }).then(onClose, (cause: unknown) => setError(message(cause)))
    : undefined);
  // 最新一行，说出了刚刚出错的，就是所看到的。
  useEffect(() => { if (lines.current) lines.current.scrollTop = lines.current.scrollHeight; }, [text]);
  return <Dialog open size="lg" title={t("pluginLog.title", { name: displayName })} onClose={onClose}
    footer={<>
      <Button variant="ghost" disabled={busy} onClick={() => void switchTo(false)}>{t("pluginLog.turnOff")}</Button>
      <Button disabled={!text} onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(true), (cause: unknown) => setError(message(cause)))}>
        {copied ? t("pluginLog.copied") : t("pluginLog.copy")}
      </Button>
      {fix && errors.length ? <Button icon={<Sparkles size="sm" />} onClick={() => fix(fixPluginPrompt(errors.map(logLine)))}>{t("pluginLog.fixWithAi")}</Button> : null}
      <Button variant="primary" onClick={onClose}>{t("common.close")}</Button>
    </>}>
    <div className="plugin-log">
      {error ? <Alert tone="danger" title={error} /> : null}
      {view?.quarantined ? <Alert tone="danger" title={t("pluginLog.quarantined")} action={
        <Button size="sm" disabled={busy} onClick={() => void switchTo(true)}>{t("pluginLog.turnOnAgain")}</Button>
      }>{t("pluginLog.quarantinedHint")}</Alert> : null}
      {!view && !error ? <Skeleton height={120} /> : null}
      {view ? view.entries.length
        ? <pre ref={lines} className="plugin-log-lines" aria-label={t("pluginLog.title", { name: displayName })}>{text}</pre>
        : <p className="plugin-log-note">{t("pluginLog.empty")}</p> : null}
      <p className="plugin-log-note">{t("pluginLog.redacted")}</p>
    </div>
  </Dialog>;
}

function logLine(entry: PluginLogEntry): string {
  return `${entry.at} ${entry.level.toUpperCase()} [${entry.source}] ${entry.text}`;
}

function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
