import type { SkillMarketListing, InstallSkillsResult, SkillUpdate } from "@/shared/agent/skills.js";
import { request } from "@/renderer/api/core/request.js";
import { language } from "@/renderer/i18n.js";
import { apiUrl, runtimeHeaders } from "@/renderer/api/core/runtime.js";
import { responseError } from "@/renderer/api/core/errors.js";
import type { SkillTarget } from "@/renderer/api/skill/skill.js";

/** 技能市场列出的，用 UI 语言。 */
export function listMarketSkills(): Promise<SkillMarketListing> {
  return request(`/skills/market?locale=${encodeURIComponent(language)}`);
}

/** 封面或移动预览市场列表。 */
export async function readMarketAsset(file: string, signal?: AbortSignal): Promise<Blob> {
  const response = await fetch(apiUrl(`/skills/market/asset?path=${encodeURIComponent(file)}`), { headers: runtimeHeaders(), ...(signal ? { signal } : {}) });
  if (!response.ok) throw await responseError(response);
  return response.blob();
}

/** 安装市场技能，与技能连接还没有。 */
export function installMarketSkill(name: string, target: SkillTarget, replace = false): Promise<InstallSkillsResult> {
  return request("/skills/market/install", { method: "POST", body: JSON.stringify({ name, ...target, ...(replace ? { replace } : {}) }) });
}

/** 更新市场技能；其中文件在此仅更改一次 `confirmed` ( `skill-changed` 除外)。 */
export function updateMarketSkill(name: string, target: SkillTarget, confirmed = false): Promise<InstallSkillsResult> {
  return request("/skills/market/update", { method: "POST", body: JSON.stringify({ name, ...target, ...(confirmed ? { confirmed } : {}) }) });
}

/** 市场有新版的市场技能。 */
export function listSkillUpdates(): Promise<SkillUpdate[]> {
  return request("/skills/market/updates");
}
