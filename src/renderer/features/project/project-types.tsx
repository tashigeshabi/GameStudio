import type { CreationId } from "@/shared/config/index.js";
import { Gamepad2, GalleryWide, Globe2 } from "@/renderer/icons.js";
import { PROJECT_TYPE_IDS, type ProjectType } from "@/shared/contracts/contracts.js";
import { t } from "@/renderer/i18n.js";
export { defaultProjectName } from "@/shared/project/project-names.js";

export function creationLabel(id: CreationId) {
  return id === "wechat-game" ? t("wechat.title") : id === "unreal-game" ? t("unreal.title") : projectTypeLabel(id);
}

export function creationDescription(id: CreationId) {
  return id === "wechat-game" ? t("wechat.desc") : id === "unreal-game" ? t("unreal.desc") : projectTypeDescription(id);
}

export interface ProjectTypeOption {
  label: string;
  value: ProjectType;
}


export const PROJECT_TYPES: readonly ProjectTypeOption[] = [
  ...PROJECT_TYPE_IDS.filter((value) => value !== "general"),
  "general" as const,
].map((value) => ({ value, label: projectTypeLabel(value) }));

export function ProjectTypeIcon({ type, size = 14 }: { type: ProjectType; size?: number }) {
  if (type === "general") return <Gamepad2 size={size} aria-hidden="true" />;
  if (type === "web-game") return <Globe2 size={size} aria-hidden="true" />;
  if (type === "asset-canvas") return <GalleryWide size={size} aria-hidden="true" />;
  return <span className="project-type-godot-icon" style={{ width: size, height: size }} aria-hidden="true" />;
}

/** 一个类型在选择它的地方的标记：它的图标，大小与其他选择的标记一样。 */
export function ProjectTypeMark({ type, size = 20 }: { type: ProjectType; size?: number }) {
  return <span className={`project-type-mark is-${type}`} style={{ width: size, height: size }} aria-hidden="true">
    <ProjectTypeIcon type={type} size={Math.round(size * 0.65)} />
  </span>;
}

/** 一条线，关于类型是什么，以它的名称选择它。 */
export function projectTypeDescription(type: ProjectType): string {
  return isAppProjectType(type) ? t(`projectTypeDescription.${type}`) : "";
}

export function projectTypeLabel(type: ProjectType): string {
  return isAppProjectType(type) ? t(`projectType.${type}`) : type;
}

/** 应用的其中一个类型是让项目本身，而不是插件或插件工作区的。 */
export function isAppProjectType(value: string): value is (typeof PROJECT_TYPE_IDS)[number] {
  return (PROJECT_TYPE_IDS as readonly string[]).includes(value);
}
