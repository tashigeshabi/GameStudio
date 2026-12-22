import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { ProjectState } from "@/shared/contracts/contracts.js";
import { mediaFileInfo } from "@/shared/media/media-files.js";
import type { InstalledSkill, SkillFileEntry } from "@/shared/agent/skills.js";
import { listSkillFiles, readSkillFile } from "@/renderer/api/api.js";
import { skillDisplayName } from "@/renderer/features/chat/composer-mentions.js";
import { appliesToLabels } from "@/renderer/pages/plugins/plugin-catalog.js";
import { formatBytes } from "@/renderer/utils/format-bytes.js";
import { language, t } from "@/renderer/i18n.js";
import { ExternalLink, FileText, Folder, MoreHorizontal, Play } from "@/renderer/icons.js";
import { MarkdownContent } from "@/renderer/components/markdown-content.js";
import { usePluginTry, type TryPlugin } from "@/renderer/features/plugin/plugin-try.js";
import { PluginHead } from "@/renderer/features/plugin/plugin-summary.js";
import { resolveSkillPath, SkillIcon, SkillMedia, skillSourceLabel, type SkillRef } from "./skill-media.js";
import { Alert, Badge, Button, DropdownMenu, IconButton, Spinner, Tabs, type MenuEntry } from "@/renderer/ui/index.js";

/** SKILL.md 的前题，页面显示为名称和描述。 */
const FRONTMATTER = /^---[ \t]*\r?\n(?:[\s\S]*?\r?\n)??---[ \t]*(?:\r?\n|$)/;
/** 文本大于此值被列出，不显示。 */
const TEXT_PREVIEW_BYTES = 512 * 1024;
const TEXT_FILE = /\.(?:md|markdown|txt|json|ya?ml|toml|csv|py|m?js|cjs|ts|sh|gd|cs|lua|html|css|xml)$/i;
/** 本地图像和其他媒体 a README 显示，Markdown 或 HTML。 */
const README_MEDIA = /!\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)|<(?:img|video|source|audio)\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi;

type Section = "about" | "files";

/**
 * 安装的 Skill 页面，被设置为插件的：其名称和下一步，图片， README 和文档，以及它旁边的东西。
 */
export function SkillDetail({ skill, project, logo, error, actions, update, onTryPlugin }: {
  skill: InstalledSkill;
  /** 它的收藏标志，代替了技能标志。 */
  logo?: ReactNode;
  /** 属于项目本身的技巧。 */
  project?: ProjectState;
  error?: string;
  actions: MenuEntry[];
  /** 它从市场更新，当有：头部的第一个按钮。 */
  update?: ReactNode;
  onTryPlugin: TryPlugin;
}): ReactNode {
  const refTo: SkillRef = useMemo(() => ({ skill, project: project?.id }), [skill.scope, skill.name, project?.id]);
  const name = skillDisplayName(skill.name);
  const [files, setFiles] = useState<{ entries: SkillFileEntry[]; truncated: boolean }>();
  const [about, setAbout] = useState<{ text: string; file: string }>();
  const [loadError, setLoadError] = useState<string>();
  const [section, setSection] = useState<Section>("about");
  const [shown, setShown] = useState<string>();
  const [file, setFile] = useState<string>();

  // 当Skill被替换时再次读取，因为安装可以添加或降下它的 README。
  useEffect(() => {
    let current = true;
    setLoadError(undefined);
    void (async () => {
      const listed = await listSkillFiles(skill, project?.id);
      // README 作为图书馆找到的，无论写作中的情况如何。
      const readme = listed.entries.find((entry) => entry.kind === "file" && entry.path.toLowerCase() === "readme.md")?.path ?? "SKILL.md";
      const text = await readSkillFile(skill, project?.id, readme).then((blob) => blob.text());
      if (!current) return;
      setFiles(listed);
      setAbout({ text: readme === "SKILL.md" ? text.replace(FRONTMATTER, "") : text, file: readme });
    })().catch((cause: unknown) => {
      if (current) setLoadError(cause instanceof Error ? cause.message : String(cause));
    });
    return () => { current = false; };
  }, [refTo, skill.installedAt, skill.size]);

  // 封面，然后 README 显示，然后 `preview/` 的其余部分。
  const gallery = useMemo(() => {
    const paths = new Set<string>();
    const add = (path: string | undefined) => {
      const kind = path ? mediaFileInfo(path)?.mediaType : undefined;
      if (path && kind && kind !== "audio") paths.add(path);
    };
    add(skill.cover);
    if (about && about.file !== "SKILL.md") for (const match of about.text.matchAll(README_MEDIA)) add(resolveSkillPath("", match[1] ?? match[2]));
    for (const entry of files?.entries ?? []) if (entry.kind === "file" && entry.path.startsWith("preview/")) add(entry.path);
    return [...paths].slice(0, 12);
  }, [skill.cover, about, files]);
  const big = shown && gallery.includes(shown) ? shown : gallery[0];

  const tryIn = usePluginTry({
    displayName: name,
    suits: (each) => each.type !== "plugin",
    emptyLabel: t("skills.noProjects"),
    target: {},
    onTry: onTryPlugin,
  });
  const prompt = `$${skill.name} `;
  const source = skillSourceLabel(skill.source);
  const sourceLink = skill.source?.type === "github"
    ? `https://github.com/${skill.source.repository}${skill.source.path ? `/tree/${skill.source.commit}/${skill.source.path}` : ""}`
    : undefined;

  return <div className="plugin-page skill-page">
    <PluginHead tile={logo ?? <SkillIcon large />} title={name} description={skill.description || t("skills.noDescription")}
      badges={skill.on === false ? <Badge tone="outline">{t("skills.off")}</Badge> : undefined}>
      <div className="plugin-head-actions" ref={tryIn.anchor}>
        {update}
        <Button variant={update ? "secondary" : "primary"} icon={<Play size="sm" />} onClick={() => {
          if (project) void onTryPlugin({}, prompt, project.id);
          else tryIn.open(prompt);
        }}>{project ? t("skills.tryInProject") : t("skills.tryIn")}</Button>
        <DropdownMenu placement="bottom-end" items={actions} trigger={(props) => (
          <IconButton {...props} label={t("skills.more", { name })}><MoreHorizontal size="md" /></IconButton>
        )} />
        {tryIn.popover}
      </div>
    </PluginHead>
    {error ? <Alert tone="danger" title={error} /> : null}
    {big ? <div className="skill-gallery">
      <div className="skill-gallery-stage"><SkillMedia key={big} refTo={refTo} path={big} /></div>
      {gallery.length > 1 ? <div className="skill-gallery-strip" role="listbox" aria-label={t("skills.pictures")}>
        {gallery.map((path) => <button key={path} type="button" role="option" aria-selected={path === big}
          className="skill-gallery-thumb" title={path} onClick={() => setShown(path)}>
          <SkillMedia refTo={refTo} path={path} compact />
          {mediaFileInfo(path)?.mediaType === "video" ? <span className="skill-gallery-badge"><Play size="xs" /></span> : null}
        </button>)}
      </div> : null}
    </div> : null}
    <div className="plugin-layout">
      <div className="plugin-main">
        <Tabs<Section> variant="pills" label={name} value={section} onChange={setSection} tabs={[
          { value: "about", label: t("skills.about") },
          { value: "files", label: t("skills.files"), ...(files ? { count: files.entries.filter((entry) => entry.kind === "file").length } : {}) },
        ]} />
        {loadError ? <Alert tone="danger" title={loadError} /> : null}
        {!loadError && !about ? <div className="skills-state"><Spinner size={14} label={t("skills.loading")} />{t("skills.loading")}</div> : null}
        {about && section === "about" ? <SkillMarkdown refTo={refTo} base="" text={about.text} /> : null}
        {files && section === "files" ? <SkillFiles refTo={refTo} entries={files.entries} truncated={files.truncated} selected={file ?? about?.file ?? "SKILL.md"} onSelect={setFile} /> : null}
      </div>
      <aside className="plugin-side" aria-label={t("pluginCatalog.information")}>
        <h2>{t("pluginCatalog.information")}</h2>
        <dl className="plugin-props">
          <dt>{t("skills.usedIn")}</dt><dd>{project ? project.name : t("skills.everyProject")}</dd>
          {skill.projectTypes ? <><dt>{t("skills.worksWith")}</dt><dd>{appliesToLabels(skill.projectTypes).join(" · ")}</dd></> : null}
          <dt>{t("skills.call")}</dt><dd className="plugins-mono">${skill.name}</dd>
          {source ? <><dt>{t("skills.source")}</dt><dd>{sourceLink
            ? <a href={sourceLink} target="_blank" rel="noreferrer">{source}<ExternalLink size="xs" /></a> : <span title={source}>{source}</span>}</dd></> : null}
          {skill.installedAt ? <><dt>{t("skills.installed")}</dt><dd>{new Date(skill.installedAt).toLocaleDateString(language, { year: "numeric", month: "short", day: "numeric" })}</dd></> : null}
          <dt>{t("skills.size")}</dt><dd>{formatBytes(skill.size)}</dd>
          {skill.scripts ? <><dt>{t("skills.scripts")}</dt><dd>{t("skills.scriptsHint")}</dd></> : null}
        </dl>
      </aside>
    </div>
  </div>;
}

/** 由Skill公司制作的标记：其图片、视频和声音来自其目录，从未从网络上出现。 */
function SkillMarkdown({ refTo, base, text }: { refTo: SkillRef; base: string; text: string }): ReactNode {
  return <MarkdownContent className="skill-markdown" text={text} renderImage={(src, alt) => {
    const path = resolveSkillPath(base, src);
    if (!path) return <span className="skill-media-missing" title={src}>{alt || src}</span>;
    return <SkillMedia refTo={refTo} path={path} alt={alt} />;
  }} />;
}

function SkillFiles({ refTo, entries, truncated, selected, onSelect }: {
  refTo: SkillRef;
  entries: SkillFileEntry[];
  truncated: boolean;
  selected: string;
  onSelect: (path: string) => void;
}): ReactNode {
  const entry = entries.find(({ path }) => path === selected);
  return <div className="skill-files">
    <ul className="skill-files-tree" aria-label={t("skills.files")}>
      {entries.map((each) => {
        const depth = each.path.split("/").length - 1;
        const label = each.path.split("/").pop();
        return <li key={each.path} style={{ "--skill-file-depth": depth } as React.CSSProperties}>
          {each.kind === "folder"
            ? <span className="skill-files-folder"><Folder size="sm" />{label}</span>
            : <button type="button" aria-current={each.path === selected ? "true" : undefined} onClick={() => onSelect(each.path)}>
              <FileText size="sm" /><span>{label}</span>
            </button>}
        </li>;
      })}
      {truncated ? <li className="skill-files-more">{t("skills.moreFiles")}</li> : null}
    </ul>
    <div className="skill-files-view">{entry ? <SkillFileView key={entry.path} refTo={refTo} entry={entry} /> : null}</div>
  </div>;
}

function SkillFileView({ refTo, entry }: { refTo: SkillRef; entry: SkillFileEntry }): ReactNode {
  const media = mediaFileInfo(entry.path);
  const text = !media && TEXT_FILE.test(entry.path) && (entry.size ?? 0) <= TEXT_PREVIEW_BYTES;
  const [content, setContent] = useState<string>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    if (!text) return;
    const controller = new AbortController();
    readSkillFile(refTo.skill, refTo.project, entry.path, controller.signal).then((blob) => blob.text()).then(setContent, (cause: unknown) => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause));
    });
    return () => controller.abort();
  }, [refTo, entry.path, text]);
  const head = <div className="skill-files-head"><strong>{entry.path}</strong>{entry.size !== undefined ? <span>{formatBytes(entry.size)}</span> : null}</div>;
  if (media) return <>{head}<SkillMedia refTo={refTo} path={entry.path} /></>;
  if (!text) return <>{head}<p className="skill-files-none">{t("skills.noPreview")}</p></>;
  if (error) return <>{head}<Alert tone="danger" title={error} /></>;
  if (content === undefined) return <>{head}<Spinner size={14} label={t("skills.loading")} /></>;
  const folder = entry.path.includes("/") ? entry.path.slice(0, entry.path.lastIndexOf("/")) : "";
  return <>{head}{/\.(?:md|markdown)$/i.test(entry.path)
    ? <SkillMarkdown refTo={refTo} base={folder} text={entry.path === "SKILL.md" ? content.replace(FRONTMATTER, "") : content} />
    : <pre className="skill-files-text">{content}</pre>}</>;
}
