import { useEffect, useState, type FormEvent } from "react";
import { PLUGIN_DOWNLOAD_SOURCES, type PluginDownloadSource, type PluginMarketListing, type PluginMarketSettings } from "@/shared/plugins/plugins.js";
import { getPluginMarketSettings, setPluginMarketSettings } from "@/renderer/api/api.js";
import { t } from "@/renderer/i18n.js";
import { Plus, Trash2 } from "@/renderer/icons.js";
import { useReadyRuntimeGeneration } from "@/renderer/features/desktop/runtime-connection.js";
import { Alert, Badge, Button, Dialog, Disclosure, Field, IconButton, Input, Select } from "@/renderer/ui/index.js";

/** 索引之外，如守护进程允许（`PLUGIN_MARKET_EXTRA_MAX`）。 */
const EXTRA_MAX = 5;

/**
 * 发现的设置，从它的侧列表脚下：它的插件从哪里列出，从哪里下载。主索引可以从另一个地址读取，例如镜像，更多的索引可以添加它不列出的插件。
 */
export function PluginMarketSourcesDialog({ sources, onClose, onSaved }: {
  /** 是否可以从上一个列表读取每个索引。 */
  sources?: PluginMarketListing["sources"];
  onClose: () => void;
  onSaved: () => void;
}) {
  const generation = useReadyRuntimeGeneration();
  const [saved, setSaved] = useState<PluginMarketSettings>();
  const [index, setIndex] = useState("");
  const [extra, setExtra] = useState<string[]>([]);
  const [adding, setAdding] = useState("");
  const [download, setDownload] = useState<PluginDownloadSource>("auto");
  const [proxy, setProxy] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: "success" | "danger"; text: string }>();

  useEffect(() => {
    let live = true;
    void getPluginMarketSettings().then((settings) => {
      if (!live) return;
      setSaved(settings);
      setIndex(settings.index);
      setExtra(settings.extra);
      setDownload(settings.download);
      setProxy(settings.proxy);
    }, (cause) => { if (live) setNote({ tone: "danger", text: errorText(cause) }); });
    return () => { live = false; };
  }, [generation]);

  const unreadable = (url: string) => sources?.find((source) => source.url === url)?.status === "unavailable";
  const pending = adding.trim();
  const changed = saved !== undefined && (index.trim() !== saved.index || pending !== "" || extra.join("\n") !== saved.extra.join("\n")
    || download !== saved.download || proxy.trim() !== saved.proxy);

  async function save(event?: FormEvent) {
    event?.preventDefault();
    setBusy(true);
    setNote(undefined);
    try {
      // 输入但尚未添加的地址也意味着。
      const next = await setPluginMarketSettings({ index: index.trim(), extra: pending ? [...extra, pending] : extra, download, proxy: proxy.trim() });
      setSaved(next);
      setIndex(next.index);
      setExtra(next.extra);
      setDownload(next.download);
      setProxy(next.proxy);
      setAdding("");
      setNote({ tone: "success", text: t("pluginMarketSettings.saved") });
      onSaved();
    } catch (cause) {
      setNote({ tone: "danger", text: errorText(cause) });
    } finally {
      setBusy(false);
    }
  }

  function add() {
    if (!pending || extra.includes(pending)) return;
    setExtra([...extra, pending]);
    setAdding("");
    setNote(undefined);
  }

  const loading = saved === undefined;
  // 大多数人只选择下载来自何处；索引被更改，或者失败的索引，留在视线内。
  const customIndexes = Boolean(saved && (saved.index !== saved.defaultIndex || saved.extra.length || [saved.index, ...saved.extra].some(unreadable)));
  return (
    <Dialog open size="md" onClose={onClose} title={t("pluginMarketSettings.title")}>
      <form className="plugin-market-settings" onSubmit={(event) => void save(event)}>
        <Field label={t("pluginMarketSettings.download")} hint={t("pluginMarketSettings.downloadHint")}>
          {(props) => <Select {...props} label={t("pluginMarketSettings.download")} value={download} disabled={busy || loading}
            onChange={(next) => { setDownload(next); setNote(undefined); }}
            options={PLUGIN_DOWNLOAD_SOURCES.map((value) => ({ value, label: t(`pluginMarketSettings.downloads.${value}`), description: t(`pluginMarketSettings.downloadNotes.${value}`) }))} />}
        </Field>
        {download === "proxy" ? <Field label={t("pluginMarketSettings.proxy")} hint={t("pluginMarketSettings.proxyHint")}>
          {(props) => <Input {...props} type="url" required value={proxy} placeholder="https://proxy.example.com/" disabled={busy || loading}
            onChange={(event) => { setProxy(event.target.value); setNote(undefined); }} spellCheck={false} autoComplete="off" />}
        </Field> : null}
        <Disclosure summary={t("pluginMarketSettings.indexes")} defaultOpen={customIndexes}>
          <div className="plugin-market-settings">
            <Field label={t("pluginMarketSettings.main")} hint={t("pluginMarketSettings.mainHint")}>
              {(props) => (
                <div className="plugin-market-settings-row">
                  <Input {...props} type="url" value={index} placeholder={saved?.defaultIndex} disabled={busy || loading}
                    onChange={(event) => { setIndex(event.target.value); setNote(undefined); }} spellCheck={false} autoComplete="off" />
                  {saved && index.trim() !== saved.defaultIndex ? (
                    <Button variant="ghost" size="sm" disabled={busy} onClick={() => { setIndex(saved.defaultIndex); setNote(undefined); }}>
                      {t("pluginMarketSettings.useDefault")}
                    </Button>
                  ) : null}
                  {saved && unreadable(saved.index) ? <Badge tone="danger">{t("pluginMarketSettings.unreadable")}</Badge> : null}
                </div>
              )}
            </Field>
            <Field label={t("pluginMarketSettings.extra")} hint={t("pluginMarketSettings.extraHint")}>
              {(props) => (
                <div className="plugin-market-settings-list">
                  {extra.map((url) => (
                    <div key={url} className="plugin-market-settings-row">
                      <span className="plugin-market-settings-url" title={url}>{url}</span>
                      {unreadable(url) ? <Badge tone="danger">{t("pluginMarketSettings.unreadable")}</Badge> : null}
                      <IconButton size="sm" label={t("pluginMarketSettings.remove", { url })} disabled={busy}
                        onClick={() => { setExtra(extra.filter((item) => item !== url)); setNote(undefined); }}>
                        <Trash2 size="sm" />
                      </IconButton>
                    </div>
                  ))}
                  {extra.length < EXTRA_MAX ? (
                    <div className="plugin-market-settings-row">
                      <Input {...props} type="url" value={adding} placeholder="https://example.com/plugins/index.json" disabled={busy || loading}
                        onChange={(event) => { setAdding(event.target.value); setNote(undefined); }}
                        onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); add(); } }}
                        spellCheck={false} autoComplete="off" />
                      <Button size="sm" icon={<Plus size="sm" />} disabled={busy || !pending} onClick={add}>{t("pluginMarketSettings.add")}</Button>
                    </div>
                  ) : null}
                </div>
              )}
            </Field>
          </div>
        </Disclosure>
        {note ? <Alert tone={note.tone === "success" ? "success" : "danger"} title={note.text} /> : null}
        <div className="plugin-market-settings-actions">
          <Button variant="primary" type="submit" disabled={busy || !changed}>
            {busy ? t("common.saving") : t("common.save")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
