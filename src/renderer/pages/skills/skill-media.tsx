import { useEffect, useState, type ReactNode } from "react";
import { mediaFileInfo } from "@/shared/media/media-files.js";
import type { InstalledSkill, SkillSource } from "@/shared/agent/skills.js";
import { readSkillFile } from "@/renderer/api/api.js";
import { t } from "@/renderer/i18n.js";
import { Skill } from "@/renderer/icons.js";
import { ModelPreview } from "@/renderer/features/model/model-preview.js";
import { useReadyRuntimeGeneration } from "@/renderer/features/desktop/runtime-connection.js";
import "@/renderer/pages/plugins/plugins.css";

/** 安装的Skill，与项目它在一个项目中的自己。 */
export interface SkillRef {
  skill: Pick<InstalledSkill, "scope" | "name">;
  project?: string;
}

/**
 * 斯屈尔目录中的文件，由相对于 `base` 的路径（包含一个目录，或“ ”）。目录的链接，网络或磁盘上的另一个位置，没有：页面只显示斯屈尔带来的内容。
 */
export function resolveSkillPath(base: string, link: string | undefined): string | undefined {
  if (!link) return undefined;
  const bare = link.split(/[?#]/)[0]!;
  if (!bare || /^[a-z][a-z0-9+.-]*:/i.test(bare) || bare.startsWith("/") || bare.startsWith("\\")) return undefined;
  let decoded: string;
  try {
    decoded = decodeURIComponent(bare);
  } catch {
    return undefined;
  }
  const parts: string[] = base ? base.split("/") : [];
  for (const part of decoded.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (!parts.length) return undefined;
      parts.pop();
    } else parts.push(part);
  }
  return parts.length && !parts.some((part) => part.startsWith(".")) ? parts.join("/") : undefined;
}

/** 作为 URL 页面可以显示的 Skill 的文件，同时在屏幕上显示。 */
export function useSkillFileUrl({ skill, project }: SkillRef, path: string | undefined): { url?: string; error?: string } {
  const runtime = useReadyRuntimeGeneration();
  const [state, setState] = useState<{ key?: string; url?: string; error?: string }>({});
  const key = path ? JSON.stringify([skill.scope, skill.name, project, path, runtime]) : undefined;
  useEffect(() => {
    if (!path || !key) return;
    const controller = new AbortController();
    let objectUrl: string | undefined;
    readSkillFile(skill, project, path, controller.signal).then((blob) => {
      if (controller.signal.aborted) return;
      objectUrl = URL.createObjectURL(blob);
      setState({ key, url: objectUrl });
    }, (cause: unknown) => {
      if (!controller.signal.aborted) setState({ key, error: cause instanceof Error ? cause.message : String(cause) });
    });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [key]);
  return state.key === key ? { url: state.url, error: state.error } : {};
}

/** 一个Skill的图像，视频，声音或3D模型，在其目录中的路径上。 */
export function SkillMedia({ refTo, path, alt, compact = false }: { refTo: SkillRef; path: string; alt?: string; compact?: boolean }): ReactNode {
  const kind = mediaFileInfo(path)?.mediaType;
  const { url, error } = useSkillFileUrl(refTo, kind ? path : undefined);
  if (!kind) return <span className="skill-media-missing">{alt || path}</span>;
  if (error) return <span className="skill-media-missing" title={error}>{alt || path}</span>;
  if (!url) return <span className={`skill-media-loading skill-media-${kind}`} aria-busy="true" />;
  if (kind === "image") return <img className="skill-media skill-media-image" src={url} alt={alt ?? ""} />;
  if (kind === "video") return compact
    ? <video className="skill-media skill-media-video" src={url} muted loop autoPlay playsInline aria-label={alt || path} />
    : <video className="skill-media skill-media-video" src={url} controls playsInline aria-label={alt || path} />;
  if (kind === "audio") return <audio className="skill-media skill-media-audio" src={url} controls aria-label={alt || path} />;
  return <div className="skill-media skill-media-model"><ModelPreview source={url} label={alt || path} minHeight={compact ? 120 : 320} interactive={!compact} controls={!compact} /></div>;
}

/**
 * 一个技能的或收藏的标记：插件的图标的瓦片坐落其中，里面有技能标记或 `icon`；其图片留在页面上。
 */
export function SkillIcon({ large = false, icon }: { large?: boolean; icon?: ReactNode }): ReactNode {
  return <span className={`plugin-tile skill-icon${large ? " plugin-tile-large" : ""}`} aria-hidden="true">{icon ?? <Skill size={large ? "lg" : "md"} />}</span>;
}

/** 一种装机的Skill从哪里来，几句话说。 */
export function skillSourceLabel(source: SkillSource | undefined): string | undefined {
  if (!source) return undefined;
  if (source.type === "github") return `GitHub · ${source.repository}`;
  if (source.type === "directory") return t("skills.sourceFolder", { name: source.path.split(/[\\/]/).filter(Boolean).pop() ?? source.path });
  if (source.type === "market") return t("skills.sourceMarket");
  return source.name ? t("skills.sourceZipNamed", { name: source.name }) : t("skills.sourceZip");
}
