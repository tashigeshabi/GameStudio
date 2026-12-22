import { useState } from "react";
import type { PluginDraft, PluginDraftRun } from "@/shared/plugins/plugin-setup.js";
import { runPluginDraft } from "@/renderer/api/api.js";
import type { StorePlugin } from "@/shared/plugins/plugins.js";
import { Bell, Check, CircleX, Spinner, Play, Plug, Terminal, Toolbox } from "@/renderer/icons.js";
import { t } from "@/renderer/i18n.js";
import { NativeCodeWarning, PluginCapabilityList } from "@/renderer/features/plugin/plugin-consent-dialog.js";
import { PluginGlyph } from "@/renderer/features/plugin/plugin-icons.js";
import { StorePluginSettings, storePluginEnabled, useStorePluginTry, type useEveryProjectSwitch } from "./plugin-store.js";
import type { TryPlugin } from "@/renderer/features/plugin/plugin-try.js";
import { PluginAddsList, pluginAddRows, PluginHead, type PluginAddRow } from "@/renderer/features/plugin/plugin-summary.js";
import { Alert, Badge, Button, Dialog, Disclosure, Field, Switch, Textarea } from "@/renderer/ui/index.js";

type DraftCheck = "failed" | "untested" | "passed";

function currentResult(draft: PluginDraft, server: string) {
  const check = draft.checks?.[server];
  return check?.revision === draft.revision ? check?.result : undefined;
}

/** 草稿所在之处：一项服务只有在与本修订案有关联时才算数。 */
export function draftCheck(draft: PluginDraft): DraftCheck {
  if (draft.errors.length) return "failed";
  const results = (draft.plugin?.mcpServers ?? []).map(server => currentResult(draft, server.id));
  if (results.some(result => result && result.status !== "connected")) return "failed";
  return results.every(Boolean) ? "passed" : "untested";
}

export function draftCheckLabel(check: DraftCheck): string {
  return t(check === "failed" ? "pluginBuilder.needsChanges" : check === "untested" ? "pluginBuilder.servicesNotTested" : "pluginBuilder.checksPassed");
}

/**
 * 草稿作为插件页将读作：它添加和要求的，安装后的设置，以及检查，检查只有在需要您时才打开。
 */
export function PluginOverview({ draft, setupId, stored, disabled, operation, everyProject, onEditIcon, onOpenFile, onTest, onAllowRun, onTry }: {
  draft: PluginDraft;
  setupId: string;
  /** 安装的版本，当有一个。 */
  stored?: StorePlugin;
  disabled: boolean;
  operation?: string;
  everyProject: ReturnType<typeof useEveryProjectSwitch>;
  onEditIcon?: () => void;
  onOpenFile: (file: string) => void;
  onTest: (server: string) => void;
  /** 允许草稿的本地代码运行在这里，因为它要求 `key`。 */
  onAllowRun: (key: string) => void;
  /** 在项目中尝试已安装的插件；一旦草稿是安装的，就会给定。 */
  onTry?: TryPlugin;
}) {
  const plugin = draft.plugin;
  const checks = <DraftChecks draft={draft} disabled={disabled} operation={operation} onTest={onTest} />;
  if (!plugin) return <div className="plugins-page plugin-builder-overview">{checks}</div>;
  const rows: PluginAddRow[] = [
    ...plugin.skills.map(skill => ({ id: `skill:${skill.id}`, kind: t("plugins.skills"), title: <button className="plugin-builder-link" type="button" title={skill.description} onClick={() => onOpenFile(skill.id)}>{skill.name}</button> })),
    ...pluginAddRows({ ...plugin.adds, skills: 0 }),
  ];
  const tile = <span className="plugin-tile plugin-tile-large"><PluginGlyph plugin={plugin} size={40} setupId={setupId} /></span>;
  return <div className="plugins-page plugin-builder-overview">
    <PluginHead title={plugin.displayName} description={plugin.description} badges={plugin.version ? <Badge tone="outline">v{plugin.version}</Badge> : null}
      tile={onEditIcon ? <button className="plugin-builder-icon-button" type="button" aria-label={t("pluginIconPicker.change")} title={t("pluginIconPicker.change")} disabled={disabled} onClick={onEditIcon}>{tile}</button> : tile}>
      {onTry && stored && storePluginEnabled(stored) ? <TryInProject plugin={stored} disabled={disabled} onTry={onTry} /> : null}
    </PluginHead>
    <p className="plugin-long">{t(plugin.appWide ? "pluginBuilder.scopeAppWide" : "pluginBuilder.scopePerProject")}</p>
    {rows.length ? <section className="plugins-section" aria-label={t("pluginStore.adds")}>
      <h2>{t("pluginStore.adds")}</h2>
      <PluginAddsList rows={rows} />
    </section> : null}
    {plugin.asks.length ? <section className="plugins-section" aria-label={t("pluginStore.asksFor")}>
      <h2>{t("pluginStore.asksFor")}</h2>
      <PluginCapabilityList capabilities={plugin.asks} newAsks={stored ? draft.update?.asks.added : undefined} />
      <NativeCodeWarning asks={plugin.asks} />
    </section> : null}
    {stored && draft.update ? <DraftUpdate update={draft.update} onOpenFile={onOpenFile} /> : null}
    {stored?.settings.length ? <fieldset className="plugin-builder-config" disabled={disabled}><StorePluginSettings key={stored.revision} plugin={stored} /></fieldset>
      : plugin.settings ? <section className="plugins-section" aria-label={t("common.settings")}>
        <h2>{t("common.settings")}</h2>
        <p className="plugins-note">{t("pluginBuilder.settingsAfterInstall")}</p>
      </section> : null}
    {stored && storePluginEnabled(stored) ? <section className="plugins-section" aria-label={t("plugins.management")}>
      <h2>{t("plugins.management")}</h2>
      <dl className="plugin-props">
        <dt>{t("plugins.everyProject")}</dt>
        <dd className="plugin-state">
          <Switch size="sm" checked={stored.everyProject} disabled={disabled || Boolean(everyProject.busy)}
            label={t("plugins.everyProjectSwitch", { name: stored.displayName })} onChange={on => everyProject.toggle(stored, on)} />
          <span>{stored.everyProject ? t("plugins.scopeEveryProject") : t("plugins.scopeSomeProjects")}</span>
        </dd>
      </dl>
    </section> : null}
    {checks}
    <DraftCode draft={draft} setupId={setupId} disabled={disabled} operation={operation} onAllow={onAllowRun} />
  </div>;
}

/** 在安装的插件中安装草稿的更改是什么：它的版本，它要求的，它的文件。 */
function DraftUpdate({ update, onOpenFile }: { update: NonNullable<PluginDraft["update"]>; onOpenFile: (file: string) => void }) {
  const { version, asks, files } = update;
  const rows = files ? [
    ...files.added.map(file => ({ file, mark: "+", label: t("pluginBuilder.fileAdded") })),
    ...files.changed.map(file => ({ file, mark: "~", label: t("pluginBuilder.fileChanged") })),
    ...files.removed.map(file => ({ file, mark: "−", label: t("pluginBuilder.fileRemoved") })),
  ] : [];
  return <section className="plugins-section" aria-label={t("pluginBuilder.thisUpdate")}>
    <h2>{t("pluginBuilder.thisUpdate")}</h2>
    <dl className="plugin-props">
      <dt>{t("pluginBuilder.version")}</dt>
      <dd>{version.from === version.to ? `v${version.to}` : `v${version.from} → v${version.to}`}</dd>
    </dl>
    {version.from === version.to ? <Alert tone="info" title={t("pluginBuilder.sameVersion")} /> : null}
    {asks.added.length ? <Alert tone="danger" title={t("pluginBuilder.asksMore", { count: asks.added.length })}>
      <PluginCapabilityList capabilities={asks.added} newAsks={asks.added} />
    </Alert> : null}
    {asks.removed.length ? <p className="plugins-note">{t("pluginBuilder.asksLess", { count: asks.removed.length })}</p> : null}
    {files ? <Disclosure summary={t("pluginBuilder.changedFiles", { count: rows.length })}>
      <ul className="plugin-builder-update-files">{rows.map(row => <li key={`${row.mark}${row.file}`}>
        <span className="plugin-builder-update-mark" aria-label={row.label}>{row.mark}</span>
        {row.mark === "−" ? <span>{row.file}</span> : <button className="plugin-builder-link" type="button" onClick={() => onOpenFile(row.file)}>{row.file}</button>}
      </li>)}</ul>
    </Disclosure> : null}
  </section>;
}

/**
 * 一旦安装，插件将尝试它使用的地方：在一个项目中它适合，或者一个新的，其示例之一作为提示。
 */
function TryInProject({ plugin, disabled, onTry }: { plugin: StorePlugin; disabled: boolean; onTry: TryPlugin }) {
  const tryIt = useStorePluginTry(plugin, onTry);
  return <div className="plugin-head-actions" ref={tryIt.anchor}>
    <Button variant="primary" icon={<Play size="sm" />} disabled={disabled} aria-haspopup="dialog" aria-expanded={Boolean(tryIt.prompt)}
      onClick={() => tryIt.open(plugin.examples[0] ?? t("pluginBuilder.tryPrompt", { name: plugin.displayName }))}>{t("pluginBuilder.tryInProject")}</Button>
    {tryIt.popover}
  </div>;
}

type RunTarget = { kind: "tool" | "command" | "hook"; name: string; title: string; input?: unknown; takesInput: boolean };

/**
 * 草稿的本土代码，在安装之前尝试：一旦人允许它所要求的，每个工具，命令和钩子都在这里运行，以工作区的操场作为其项目。
 */
function DraftCode({ draft, setupId, disabled, operation, onAllow }: {
  draft: PluginDraft; setupId: string; disabled: boolean; operation?: string; onAllow: (key: string) => void;
}) {
  const [target, setTarget] = useState<RunTarget>();
  const plugin = draft.plugin;
  const native = plugin?.native;
  if (!plugin || !native || draft.errors.length) return null;
  const targets: Array<RunTarget & { Icon: typeof Toolbox }> = [
    ...native.tools.map(tool => ({ kind: "tool" as const, name: tool.name, title: tool.name, input: tool.input, takesInput: true, Icon: Toolbox })),
    ...native.commands.map(command => ({ kind: "command" as const, name: command.id, title: command.title, input: command.input, takesInput: command.input !== undefined, Icon: Terminal })),
    ...native.hooks.map(hook => ({ kind: "hook" as const, name: hook, title: hook, takesInput: true, Icon: Bell })),
  ];
  return <section className="plugins-section" aria-label={t("pluginBuilder.tryCode")}>
    <h2>{t("pluginBuilder.tryCode")}</h2>
    {draft.runAllowed ? <>
      <p className="plugins-note">{t("pluginBuilder.tryCodeHint")}</p>
      {targets.map(({ Icon, ...item }) => <div className="plugin-builder-check" key={`${item.kind}:${item.name}`}>
        <Icon size={16} /><strong>{item.title}</strong><small>{t(`pluginBuilder.runKind.${item.kind}`)}</small>
        <Button size="sm" icon={<Play size="xs" />} disabled={disabled} aria-label={t("pluginBuilder.runNamed", { name: item.title })} onClick={() => setTarget(item)}>{t("pluginBuilder.run")}</Button>
      </div>)}
    </> : <>
      <p className="plugins-note">{t("pluginBuilder.allowRunHint")}</p>
      <PluginCapabilityList capabilities={plugin.asks} />
      <NativeCodeWarning asks={plugin.asks} />
      <div><Button size="sm" disabled={disabled} icon={operation === "allowing-run" ? <Spinner size="xs" /> : undefined}
        onClick={() => onAllow(native.key)}>{t("pluginBuilder.allowRun")}</Button></div>
    </>}
    {target ? <DraftRunDialog setupId={setupId} target={target} onClose={() => setTarget(undefined)} /> : null}
  </section>;
}

/** 运行一个工具，命令或钩子，并输入个人所写的输入，并显示返回的内容。 */
function DraftRunDialog({ setupId, target, onClose }: { setupId: string; target: RunTarget; onClose: () => void }) {
  const [text, setText] = useState(() => JSON.stringify(inputSkeleton(target.input), null, 2));
  const [running, setRunning] = useState(false);
  const [outcome, setOutcome] = useState<PluginDraftRun>();
  const [error, setError] = useState<string>();
  async function run() {
    let input: unknown;
    if (target.takesInput) {
      try { input = JSON.parse(text); }
      catch { setError(t("pluginBuilder.inputNotJson")); return; }
    }
    setRunning(true); setError(undefined); setOutcome(undefined);
    try { setOutcome(await runPluginDraft(setupId, { [target.kind]: target.name } as { tool: string }, input)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setRunning(false); }
  }
  return <Dialog open onClose={onClose} title={t("pluginBuilder.runNamed", { name: target.title })} description={t("pluginBuilder.runDescription")}
    footer={<>
      <Button onClick={onClose}>{t("common.close")}</Button>
      <Button variant="primary" disabled={running} icon={running ? <Spinner size="sm" /> : <Play size="sm" />} onClick={() => void run()}>{t("pluginBuilder.run")}</Button>
    </>}>
    <div className="plugin-builder-run">
      {target.takesInput ? <Field label={t(target.kind === "hook" ? "pluginBuilder.hookEvent" : "pluginBuilder.input")}>
        {props => <Textarea {...props} className="plugin-builder-run-input" rows={6} spellCheck={false} value={text} onChange={event => setText(event.target.value)} />}
      </Field> : null}
      {error ? <Alert tone="danger" title={error} /> : null}
      {outcome ? outcome.ok
        ? <Field label={t("pluginBuilder.result")}>{() => <pre className="plugin-builder-run-output">{JSON.stringify(outcome.result ?? null, null, 2)}</pre>}</Field>
        : <Alert tone="danger" title={outcome.error ?? t("pluginBuilder.runFailed")} /> : null}
      {outcome?.log.length ? <Field label={t("pluginBuilder.runLog")}>{() => <pre className="plugin-builder-run-output">{outcome.log.map(entry => `${entry.level}: ${entry.text}`).join("\n")}</pre>}</Field> : null}
    </div>
  </Dialog>;
}

/** JSON Schema 的起始输入：每个属性需要其类型的空值。 */
function inputSkeleton(schema: unknown): unknown {
  const value = schema as { type?: string; properties?: Record<string, { type?: string; default?: unknown }>; required?: string[] } | undefined;
  if (!value || value.type !== "object" || !value.properties) return {};
  const empty: Record<string, unknown> = { string: "", number: 0, integer: 0, boolean: false, array: [], object: {} };
  return Object.fromEntries((value.required ?? []).map(name => {
    const property = value.properties![name];
    return [name, property?.default ?? empty[property?.type ?? "string"] ?? null];
  }));
}

function DraftChecks({ draft, disabled, operation, onTest }: {
  draft: PluginDraft; disabled: boolean; operation?: string; onTest: (server: string) => void;
}) {
  const check = draftCheck(draft);
  // 直到你选择，它遵循结果：一个新的问题打开它。
  const [open, setOpen] = useState<boolean>();
  return <Disclosure variant="section" className="plugin-builder-checks" open={open ?? check !== "passed"} onOpenChange={setOpen}
    summary={<>{t("pluginBuilder.checks")}<small className={`plugin-builder-check-result is-${check}`}>{draftCheckLabel(check)}</small></>}>
    <div className={`plugin-builder-check ${draft.errors.length ? "has-error" : "is-passed"}`}>
      {draft.errors.length ? <CircleX size="md" /> : <Check size="md" />}<strong>{t("pluginBuilder.packageStructure")}</strong>
      <small>{draft.errors.length ? t("pluginBuilder.needsChanges") : t("pluginBuilder.passed")}</small>
    </div>
    {draft.errors.map(error => <p className="plugin-builder-error" role="alert" key={error}>{error}</p>)}
    {draft.plugin?.mcpServers.map(server => {
      const result = currentResult(draft, server.id);
      return <div key={server.id}>
        <div className="plugin-builder-check">
          <Plug size="md" /><strong>{server.title}</strong>
          <small>{result?.status === "connected" ? t("pluginBuilder.connectedTools", { count: result.toolCount }) : result?.status === "needs-auth" ? t("pluginControls.authorizationRequired") : result?.status === "failed" ? t("providers.status.failed") : draft.checks?.[server.id] ? t("pluginBuilder.outdated") : t("pluginBuilder.notTested")}</small>
          <Button size="sm" aria-label={t("pluginBuilder.testServer", { name: server.title })} disabled={disabled || Boolean(draft.errors.length)}
            icon={operation === `test:${server.id}` ? <Spinner size="xs" /> : undefined} onClick={() => onTest(server.id)}>{t("pluginControls.test")}</Button>
        </div>
        {result?.message && result.status !== "connected" ? <Disclosure summary={t("common.details")}><pre>{result.message}</pre></Disclosure> : null}
      </div>;
    })}
  </Disclosure>;
}
