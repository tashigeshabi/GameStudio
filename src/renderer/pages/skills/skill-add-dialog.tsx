import { useState, type FormEvent, type ReactNode } from "react";
import type { ProjectState } from "@/shared/contracts/contracts.js";
import type { InspectSkillsResult, InstalledSkill, SkillInstallSource } from "@/shared/agent/skills.js";
import { inspectSkillArchive, inspectSkills, installSkillArchive, installSkills, type SkillTarget } from "@/renderer/api/api.js";
import { skillDisplayName } from "@/renderer/features/chat/composer-mentions.js";
import { formatBytes } from "@/renderer/utils/format-bytes.js";
import { t } from "@/renderer/i18n.js";
import { PluginFilePicker } from "@/renderer/features/plugin/plugin-file-picker.js";
import { Alert, Button, Checkbox, Dialog, Field, Input, Select, Spinner, Tabs } from "@/renderer/ui/index.js";

export type SkillAddKind = "github" | "local";

const EVERY_PROJECT = "*";

/**
 * 添加来自 GitHub 、 目录或 ZIP 的技能：读取源，选择要安装的哪些技能，以及安装在哪里。
 */
export function SkillAddDialog({ kind: initialKind, projects, project: initialProject, onClose, onInstalled }: {
  kind: SkillAddKind;
  projects: ProjectState[];
  /** 除非当事人选择了别的地方，否则要安装到此项目中。 */
  project?: string;
  onClose: () => void;
  onInstalled: (installed: InstalledSkill[], target: SkillTarget) => void;
}): ReactNode {
  const [kind, setKind] = useState(initialKind);
  const [url, setUrl] = useState("");
  const [folder, setFolder] = useState("");
  const [file, setFile] = useState<File>();
  const [where, setWhere] = useState(initialProject ?? EVERY_PROJECT);
  const [found, setFound] = useState<InspectSkillsResult>();
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const desktop = typeof window !== "undefined" ? window.ohMyGameDesktop : undefined;
  const choices = projects.filter((each) => each.type !== "plugin");
  const target: SkillTarget = where === EVERY_PROJECT ? { scope: "global" } : { scope: "project", project: where };
  const source: SkillInstallSource | undefined = kind === "github"
    ? (url.trim() ? { type: "github", url: url.trim() } : undefined)
    : (folder.trim() ? { type: "directory", path: folder.trim() } : undefined);

  async function run(work: () => Promise<void>): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await work();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  const read = () => run(async () => {
    const result = file && kind === "local" && !folder.trim() ? await inspectSkillArchive(file, target)
      : source ? await inspectSkills(source, target) : undefined;
    if (!result) return;
    setFound(result);
    setChosen(new Set(result.skills.map(({ name }) => name)));
  });

  const install = () => run(async () => {
    if (!found) return;
    // 总是名：源头又读了，现在可能持有更多。
    const names = [...chosen];
    const options = {
      names,
      ...(names.some((name) => found.taken.includes(name)) ? { replace: true } : {}),
    };
    const result = file && kind === "local" && !folder.trim() ? await installSkillArchive(file, target, options)
      : source ? await installSkills(source, target, options) : undefined;
    if (result) onInstalled(result.installed, target);
  });

  function submit(event: FormEvent): void {
    event.preventDefault();
    void (found ? install() : read());
  }

  async function chooseFolder(): Promise<void> {
    const selected = await desktop?.selectPluginDirectory();
    if (!selected) return;
    setFolder(selected);
    setFile(undefined);
    setError(undefined);
  }

  const canContinue = found ? chosen.size > 0 : Boolean(source || (kind === "local" && file));
  const replacing = found ? [...chosen].filter((name) => found.taken.includes(name)) : [];
  return <Dialog open onClose={() => { if (!busy) onClose(); }}
    title={found ? t("skillAdd.reviewTitle", { count: found.skills.length }) : t("skillAdd.title")}
    description={found ? undefined : t("skillAdd.description")}
    footer={<>
      <Button disabled={busy} onClick={() => { if (found) { setFound(undefined); setError(undefined); } else onClose(); }}>
        {found ? t("skillAdd.back") : t("common.cancel")}
      </Button>
      <Button variant="primary" type="submit" form="skill-add-form" disabled={busy || !canContinue} icon={busy ? <Spinner size={14} /> : undefined}>
        {found ? (replacing.length ? t("skillAdd.replace") : t("skillAdd.install", { count: chosen.size })) : t("skillAdd.continue")}
      </Button>
    </>}>
    <form id="skill-add-form" className="skill-add-form" onSubmit={submit}>
      {found ? <>
        <p className="skill-add-where">{where === EVERY_PROJECT ? t("skillAdd.toEveryProject") : t("skillAdd.toProject", { project: choices.find(({ id }) => id === where)?.name ?? "" })}</p>
        <ul className="skill-add-list">
          {found.skills.map((skill) => {
            const facts = [formatBytes(skill.size), skill.scripts ? t("skillAdd.hasScripts") : "", found.taken.includes(skill.name) ? t("skillAdd.replaces") : ""].filter(Boolean).join(" · ");
            const label = <span className="skill-add-item"><strong>{skillDisplayName(skill.name)}</strong><span>{skill.description || t("skills.noDescription")}</span><small>{facts}</small></span>;
            return <li key={skill.name}>{found.skills.length > 1
              ? <Checkbox checked={chosen.has(skill.name)} disabled={busy} label={label} onChange={(on) => setChosen((current) => {
                const next = new Set(current);
                if (on) next.add(skill.name);
                else next.delete(skill.name);
                return next;
              })} />
              : label}</li>;
          })}
        </ul>
        {found.notes.length ? <ul className="skill-add-notes">{found.notes.map((note) => <li key={note}>{note}</li>)}</ul> : null}
      </> : <>
        <Tabs<SkillAddKind> variant="pills" label={t("skillAdd.source")} value={kind} onChange={(next) => { if (!busy) { setKind(next); setError(undefined); } }} tabs={[
          { value: "github", label: "GitHub" },
          { value: "local", label: t("skillAdd.local") },
        ]} />
        {kind === "github" ? <Field label={t("skillAdd.address")} hint={t("skillAdd.addressHint")}>{(props) => <Input {...props} autoFocus disabled={busy} type="url"
          value={url} placeholder="https://github.com/owner/skills" spellCheck={false} onChange={(event) => { setUrl(event.target.value); setError(undefined); }} />}</Field> : null}
        {kind === "local" ? <>
          {desktop ? <div className="plugin-file-picker">
            <span className="plugin-file-picker-label">{t("skillAdd.folder")}</span>
            <div className="plugin-file-picker-control">
              <button className="plugin-file-picker-button" type="button" disabled={busy} onClick={() => void chooseFolder()}>{t("skillAdd.chooseFolder")}</button>
              <span className={`plugin-file-picker-name${folder ? "" : " is-empty"}`} title={folder || undefined}>{folder || t("skillAdd.noFolder")}</span>
            </div>
          </div> : <Field label={t("skillAdd.folder")} hint={t("skillAdd.folderHint")}>{(props) => <Input {...props} disabled={busy} value={folder}
            placeholder="/Users/me/skills/pixel-16" spellCheck={false} onChange={(event) => { setFolder(event.target.value); if (event.target.value) setFile(undefined); setError(undefined); }} />}</Field>}
          <PluginFilePicker label={t("skillAdd.zip")} inputLabel={t("skillAdd.zip")} chooseLabel={t("skillAdd.chooseZip")} emptyLabel={t("skillAdd.noZip")}
            file={file} accept=".zip,application/zip" disabled={busy} onChange={(selected) => { setFile(selected); if (selected) setFolder(""); setError(undefined); }} />
        </> : null}
        <Field label={t("skillAdd.where")}>{({ id }) => <Select id={id} label={t("skillAdd.where")} value={where} onChange={setWhere} disabled={busy} options={[
          { value: EVERY_PROJECT, label: t("skills.everyProject") },
          ...choices.map((each) => ({ value: each.id, label: each.name })),
        ]} />}</Field>
      </>}
      {error ? <Alert tone="danger" title={error} /> : null}
    </form>
  </Dialog>;
}
