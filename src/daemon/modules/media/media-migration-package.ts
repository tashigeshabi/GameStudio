import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  PLUGIN_HOST_API_VERSION,
  pluginApiIssue,
  type PluginManifestV2,
} from "@/shared/plugins/plugin-manifest.js";
import {
  indexPluginPackage,
  PLUGIN_INDEX_SCHEMA_VERSION,
} from "@/daemon/modules/plugin/plugin-index.js";
import { isOfficialRepository } from "@/shared/plugins/plugins.js";
import { capabilityGrants, missingGrants } from "@/daemon/modules/project/project-plugins.js";

/** 只有经过应用审查的常数才能定义迁移目标。 */
export interface ReviewedMediaPackage {
  id: string;
  package: string;
  version: string;
  digest: string;
}

/** 只读：从不构建 PluginServices，其启动可能升级商店。 */
export async function checkMediaMigrationPackage(
  directory: string,
  pluginId: string,
  pins: readonly ReviewedMediaPackage[],
): Promise<{ manifest: PluginManifestV2; issue?: never } | { issue: string; manifest?: never }> {
  try {
    const index = await readRecord(directory, "plugin-store/index.json");
    if (!index) return { issue: "plugin-not-installed" };
    if (
      index.schema !== PLUGIN_INDEX_SCHEMA_VERSION ||
      index.api !== PLUGIN_HOST_API_VERSION ||
      !Array.isArray(index.entries)
    )
      return { issue: "plugin-index-needs-refresh" };
    if (index.entries.some((entry) => !record(entry)))
      return { issue: "plugin-index-unreadable" };
    const entries = index.entries.filter((entry) => entry.id === pluginId);
    if (!entries.length) return { issue: "plugin-not-installed" };
    // 在运行不同版本时，不要迁移到旧的固定套件。
    if (entries.length !== 1) return { issue: "plugin-release-not-reviewed" };
    const cached = entries[0];
    const pin = pins.find((release) => release.version === cached.version);
    if (!pin) return { issue: "plugin-release-not-reviewed" };
    const root = path.join(
      directory,
      "plugin-store/packages",
      pin.id,
      pin.version,
    );
    await regularPath(directory, path.relative(directory, root), true);
    if (
      typeof cached.root !== "string" ||
      !path.isAbsolute(cached.root) ||
      (await realpath(cached.root)) !== (await realpath(root))
    )
      return { issue: "plugin-not-managed" };
    const origins = await readRecord(directory, "plugin-store/origins.json");
    const origin = origins?.[`${pin.id}@${pin.version}`];
    // npm 的封装包，或者市场从 OhMyGame 的寄存器中释放。
    const reviewed = record(origin) && (origin.type === "npm"
      ? origin.package === pin.package && origin.version === pin.version && ["npmjs", "npmmirror"].includes(String(origin.registry))
      : origin.type === "github" && typeof origin.release === "string" && typeof origin.repository === "string" && isOfficialRepository(origin.repository));
    if (!reviewed) return { issue: "plugin-source-not-reviewed" };
    const checked = await indexPluginPackage(root);
    if (
      !checked.ok ||
      checked.entry.digest !== pin.digest ||
      checked.entry.id !== pin.id ||
      checked.entry.version !== pin.version ||
      !checked.entry.manifest.beta ||
      pluginApiIssue(checked.entry.manifest)
    )
      return { issue: "plugin-package-mismatch" };
    // 应用将使用缓存 schemas/metadata. 验证这些，不仅仅是一个缓存摘要，编辑索引可以保存在不同的元数据旁边。
    const expected = JSON.parse(
      JSON.stringify({ ...checked.entry, root: cached.root }),
    );
    if (!isDeepStrictEqual(cached, expected)) return { issue: "plugin-index-mismatch" };
    const grants = await readRecord(directory, "plugin-store/grants.json");
    // 第二版和第三版保持插件的相同方式；第三版只丢掉 `projects`。
    if (!grants || (grants.schema !== 2 && grants.schema !== 3) || !record(grants.plugins))
      return { issue: "plugin-grants-needs-refresh" };
    const grant = grants.plugins[pin.id];
    if (!record(grant) || grant.enabled !== true || grant.everyProject !== true)
      return { issue: "plugin-not-enabled" };
    if (
      !Array.isArray(grant.allowed) ||
      grant.allowed.some((item) => typeof item !== "string") ||
      missingGrants(capabilityGrants(checked.entry.manifest), grant.allowed)
        .length
    )
      return { issue: "plugin-permissions-missing" };
    return { manifest: checked.entry.manifest };
  } catch {
    // 解析器和 OS 错误可以包含任意存储的数据。只有固定代码会离开此飞行前，所有文件在拒绝时保持不变。
    return { issue: "plugin-files-unreadable" };
  }
}

export async function mediaMigrationPackageIssue(
  directory: string,
  pluginId: string,
  pins: readonly ReviewedMediaPackage[],
): Promise<string | undefined> {
  return (await checkMediaMigrationPackage(directory, pluginId, pins)).issue;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function regularPath(
  directory: string,
  relative: string,
  folder = false,
): Promise<string> {
  const parts = path.normalize(relative).split(path.sep);
  let current = directory;
  for (const [index, part] of parts.entries()) {
    current = path.join(current, part);
    const info = await lstat(current);
    if (
      info.isSymbolicLink() ||
      (index < parts.length - 1 || folder
        ? !info.isDirectory()
        : !info.isFile() || info.nlink !== 1)
    )
      throw new Error("Invalid migration source path");
  }
  return current;
}

async function readRecord(
  directory: string,
  relative: string,
): Promise<Record<string, unknown> | undefined> {
  try {
    const value: unknown = JSON.parse(
      await readFile(await regularPath(directory, relative), "utf8"),
    );
    if (!record(value)) throw new Error("Invalid migration source record");
    return value;
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw cause;
  }
}
