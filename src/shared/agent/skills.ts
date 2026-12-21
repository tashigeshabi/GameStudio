// 技能个人在任何插件外安装自己：每个项目，保存在应用的数据目录中，或者一个项目，保存在它的 `.agents/skills/` 目录中。
// Skill是一个 `SKILL.md` 的 Agent 技能目录；一个 `README.md`，一个 `cover.*` 图像和一个 `preview/` 目录是供人使用和可选的。
// 见 docs/skills.md.

/** A Skill 名称及其目录的：小写单字符加在一起，按 Agent 技能要求。 */
export const SKILL_NAME_PATTERN = "^[a-z0-9]+(?:-[a-z0-9]+)*$";
export const SKILL_NAME_MAX_LENGTH = 64;

export function isSkillName(value: unknown): value is string {
  return typeof value === "string" && value.length <= SKILL_NAME_MAX_LENGTH && new RegExp(SKILL_NAME_PATTERN).test(value);
}

/** 图像格式 Skill 页面显示为封面。 */
export const SKILL_COVER_FILE = /^cover\.(?:png|jpe?g|gif|webp|avif|svg)$/i;

/** 某个项目只为它安装了技能。 Pi 、 Codex 和 OpenCode 自己读。 */
export const PROJECT_SKILLS_FOLDER = ".agents/skills";
/** 安装在已安装的“技能”旁边的临时安装和回滚目录。 */
export const SKILL_STAGING_PREFIX = ".ohmygame-staging-";

/** 最大下载或上传一个 Skill 是从它处安装的，并且是它中文件最多的。 */
export const SKILL_ARCHIVE_MAX_BYTES = 50 * 1024 * 1024;
export const SKILL_ARCHIVE_MAX_ENTRIES = 5_000;

/** 每个项目，或它安装在其中的一个项目。 */
export type SkillScope = "global" | "project";

/** 安装的Skill从哪里来，所以可以显示，然后更新。 */
export type SkillSource =
  | { type: "github"; repository: string; commit: string; ref?: string; path?: string }
  | { type: "directory"; path: string }
  | { type: "archive"; name?: string }
  /** 技能市场（WhiteTowerAI/ohmygame-skills），以其文件散列的版本。 */
  | { type: "market"; version: string };

/** 需要从何安装。 GitHub 地址可以命名分支或标记和一个目录： `…/tree/main/skills/pixel`。 */
export type SkillInstallSource =
  | { type: "github"; url: string }
  | { type: "directory"; path: string };

export interface InstallSkillsRequest {
  source: SkillInstallSource;
  scope: SkillScope;
  /** 这个项目，为 `scope: "project"`。 */
  project?: string;
  /** 只有这些技能来源掌握；所有没有技能者都拥有这些技能。 */
  names?: string[];
  /** 替换一个已安装的同名技能，而不是拒绝。 */
  replace?: boolean;
}

export interface InstalledSkill {
  name: string;
  description: string;
  scope: SkillScope;
  /** 缺少已经放在项目目录中的技能。 */
  source?: SkillSource;
  /** 寄存器或目录是和他人一起来的，当时它持有不止一个。 */
  collection?: string;
  installedAt?: string;
  /** 其文件的字节。 */
  size: number;
  /** 它有一个 `scripts/` 目录，它的智能体可以运行。 */
  scripts: boolean;
  /** 给人们的 `README.md`。 */
  readme: boolean;
  /** 它的封面图像在目录内的路径： `cover.*`，换句话说， README 的第一个本地图像。 */
  cover?: string;
  /** 在一个项目上看到的全项目技能：是否在项目上。 */
  on?: boolean;
  /** 从它的 `metadata.ohmygame-project-types`：它加载的唯一一类项目。 */
  projectTypes?: string[];
}

export interface SkillsView {
  global: InstalledSkill[];
  /** 项目的本作技能，当请求命名一个项目时。 */
  project?: InstalledSkill[];
  /** 与 `projects=all`：每一个拥有自己技能的项目，by id。 */
  projects?: { project: string; skills: InstalledSkill[] }[];
}

export interface InstallSkillsResult {
  installed: InstalledSkill[];
  /** 路上的改变，比如为这个人改名的Skill。 */
  notes: string[];
}

/** 原始资源在安装之前就已经存在。 */
export interface InspectSkillsResult {
  skills: InstalledSkill[];
  /** 其中那些已经安装了它们将去的地方；安装它们需要 `replace`。 */
  taken: string[];
  notes: string[];
}

export interface SkillFileEntry {
  /** 相对 Skill 的目录，带有 `/`。 */
  path: string;
  kind: "file" | "folder";
  size?: number;
  /** 对于媒体文件，应用预览。 */
  mediaType?: string;
}

/** 市场清单的Skill，如发现页面所显示。 */
export interface MarketSkill {
  name: string;
  description: string;
  categories: string[];
  /** 其所属之藏。 */
  collection?: string;
  /** 项目类型；缺时为每一种类型。 */
  projectTypes?: string[];
  /** 收藏中的技能它连接，安装在它。 */
  links?: string[];
  /** 为 `GET /skills/market/asset?path=`。 */
  cover?: string;
  /** GIF 或视频，当它的卡片被徘徊时播放。 */
  motion?: string;
  scripts: boolean;
  /** 其文件的字节。 */
  size: number;
  version: string;
}

export interface MarketSkillCollection {
  id: string;
  title: string;
  description: string;
  cover?: string;
  skills: string[];
}

export interface SkillMarketListing {
  /** `off` 没有市场； `unavailable` 当其索引不能读，而且之前没有读过。 */
  status: "ok" | "off" | "unavailable";
  /** 最后的读数失败了，所以这是从它之前。 */
  stale?: true;
  /** 以请语。 */
  categories: { id: string; name: string }[];
  collections: MarketSkillCollection[];
  skills: MarketSkill[];
}

/** 一个已经安装的市场 Skill 市场有一个更新的版本。 */
export interface SkillUpdate {
  name: string;
  scope: SkillScope;
  /** 项目的ID，为项目自己的。 */
  project?: string;
  version: string;
  latest: string;
  /** 其文件自安装以来已发生变化；更新取代这些变化。 */
  modified: boolean;
}
