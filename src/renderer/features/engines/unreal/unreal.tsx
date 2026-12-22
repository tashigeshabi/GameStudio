import { useEffect, useState } from "react";
import type { BlueprintTemplate, UnrealEnvironment } from "@/shared/contracts/unreal.js";
import { detectUnreal, openUnrealProject } from "@/renderer/api/engines/unreal.js";
import { Button, Dialog, Field, Input, Select } from "@/renderer/ui/index.js";
import { t } from "@/renderer/i18n.js";

export function useUnrealOptions(active: boolean, name: string, disabled: boolean, initialTemplate:BlueprintTemplate="third-person") {
  const [env, setEnv] = useState<UnrealEnvironment>();
  const [failed, setFailed] = useState(false);
  const [version, setVersion] = useState("");
  const [template, setTemplate] = useState<BlueprintTemplate>(initialTemplate);
  const [custom, setCustom] = useState<string>();
  useEffect(() => {
    if (!active) return;
    let mounted = true;
    setFailed(false);
    void detectUnreal().then(value => {
      if (mounted) setEnv(value);
    }).catch(() => { if (mounted) setFailed(true); });
    return () => { mounted = false; };
  }, [active]);
  const engines = env?.engines.filter(e => e.templates.length) ?? [];
  const engine = engines.find(e => e.version === version) ?? engines.find(e => e.templates.includes(template)) ?? engines[0];
  const choice = engine?.templates.includes(template) ? template : engine?.templates[0];
  const suggestion = name.replace(/[^A-Za-z0-9_]/g, "").replace(/^[^A-Za-z]+/, "").slice(0, 20);
  const projectName = custom ?? (suggestion || "MyGame");
  const valid = /^[A-Za-z][A-Za-z0-9_]{0,19}$/.test(projectName) && !/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(projectName);
  const options = engine && choice && valid && !failed ? { version: engine.version, template: choice, projectName } : undefined;
  const fields = active && (failed || !engine || !choice ?
    <p role="status">{failed || env ? t("unreal.missing") : t("unreal.detect")}</p> :
    <>
      <Field label={t("unreal.name")}>{props => <Input {...props} value={projectName} disabled={disabled}
        onChange={event => setCustom(event.target.value)} />}</Field>
      {!valid && <p role="alert">{t("unreal.invalid")}</p>}
      <Field label={t("unreal.version")}>{props => <Select<string> id={props.id} label={t("unreal.version")}
        value={engine.version} options={engines.map(e => ({ value: e.version, label: "UE " + e.version }))}
        disabled={disabled} onChange={setVersion} />}</Field>
      <Field label={t("unreal.template")}>{props => <Select<BlueprintTemplate> id={props.id} label={t("unreal.template")}
        value={choice} disabled={disabled} onChange={setTemplate} options={engine.templates.map(value => ({
          value, label: value === "blank" ? t("unreal.blank") : t("unreal.third"),
        }))} />}</Field>
      <small>{env?.blender ? t("unreal.blender") : t("unreal.noBlender")}</small>
    </>);
  return { fields, options };
}

export function UnrealLauncher({ id, version }: { id: string; version: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function launch() {
    setBusy(true);
    try { await openUnrealProject(id); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  }
  return <>
    <Button size="sm" disabled={busy} onClick={() => void launch()}>{t("unreal.open")} {version}</Button>
    {error && <Dialog open title={t("unreal.open")} onClose={() => setError("")}><p role="alert">{error}</p></Dialog>}
  </>;
}
