import { useEffect, useState } from "react";
import type { ProjectType } from "@/shared/contracts/contracts.js";
import { PLUGIN_PROJECT_KINDS } from "@/shared/project/project-runtime.js";
import { listProjectTypes, type AvailableProjectType } from "@/renderer/api/api.js";
import { Package } from "@/renderer/icons.js";
import { isAppProjectType, projectTypeDescription, projectTypeLabel, ProjectTypeMark } from "./project-types.js";
import type { SelectOption } from "@/renderer/ui/index.js";

/** 应用中包含的新项目选择，然后是可用的插件类型。 */
export const CORE_CREATION_TYPES = ["web-game", "general", "asset-canvas"] as const satisfies readonly ProjectType[];

/**
 * 安装和启用的插件类型。 `types` 是 undefined，直到它们加载，并且当加载失败时会保持它，因此一个插件的类型从不被忽略地换到另一个。
 */
export function usePluginProjectTypes(enabled = true): { types?: AvailableProjectType[]; failed: boolean; retry: () => void } {
  const [types, setTypes] = useState<AvailableProjectType[]>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setFailed(false);
    if (!enabled) { setTypes(undefined); return; }
    void listProjectTypes()
      .then((all) => { if (active) setTypes(all.filter((type) => type.plugin)); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [enabled, attempt]);
  return { types, failed, retry: () => setAttempt((value) => value + 1) };
}

/** 守护进程接受内置的种类或插件类型的名称。 */
export function projectCreationType(type: string): { type: ProjectType } | { projectType: string } {
  return isAppProjectType(type) ? { type } : { projectType: type };
}

/** 匹配守护进程在检查插件的 `appliesTo` 时指定的类型。 */
export function newProjectKind(type: string): { type: ProjectType; pluginType?: { id: string } } {
  if (isAppProjectType(type)) {
    const kinds: Record<string, string> = PLUGIN_PROJECT_KINDS;
    return kinds[type] ? { type, pluginType: { id: kinds[type] } } : { type };
  }
  const alias = Object.entries(PLUGIN_PROJECT_KINDS).find(([, id]) => id === type)?.[0] as ProjectType | undefined;
  return { type: alias ?? "general", pluginType: { id: type } };
}

/** 类型菜单的选项：app的种类，插件的种类。 */
export function projectTypeOptions(appTypes: readonly ProjectType[], pluginTypes: readonly AvailableProjectType[]): SelectOption<string>[] {
  return [
    ...appTypes.map((type) => ({ value: type, label: projectTypeLabel(type), description: projectTypeDescription(type), icon: <ProjectTypeMark type={type} /> })),
    ...pluginTypes.map((type) => ({ value: type.id, label: type.title, ...(type.description ? { description: type.description } : {}), icon: <PluginTypeMark /> })),
  ];
}

/** 选择类型，用于显示该类型按钮的标签。 */
export function projectTypeChoiceLabel(value: string, pluginTypes: readonly AvailableProjectType[]): string {
  return isAppProjectType(value) ? projectTypeLabel(value) : pluginTypes.find((type) => type.id === value)?.title ?? value;
}

function PluginTypeMark({ size = 20 }: { size?: number }) {
  return <span className="project-type-mark is-plugin" style={{ width: size, height: size }} aria-hidden="true">
    <Package size={Math.round(size * 0.65)} />
  </span>;
}
