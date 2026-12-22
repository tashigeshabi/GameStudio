import path from "node:path";
import { lstat, realpath } from "node:fs/promises";
import type { Native3DProviderId } from "@/shared/media/model3d-presets.js";
import { checkModel3DMigrationPackage } from "./model3d-migration-package.js";
import {
  model3DSettingsTransaction,
  model3DTransactionFiles,
  proposeModel3DTransaction,
  type CommittedModel3DMigration,
} from "./model3d-settings-transaction.js";
import { snapshot } from "@/daemon/modules/media/media-settings-snapshot.js";

type Result =
  | { status: "unchanged" | "deferred"; reasons: string[] }
  | {
      status: "migrated" | "committed";
      reasons: [];
      migration: CommittedModel3DMigration;
    };

/**
 * 启动已安装的3D供应商。呼叫者拥有该配置，已收回所有其它供应商交易，且没有构建现场设置。没有向供应商请求。compat：自 beta.5.8 起，从 beta.7 和 2026- 12-18 中移除本地退休后。
 */
export async function migrateModel3DSettings(
  directory: string,
  provider: Native3DProviderId,
  safeMode = false,
): Promise<Result> {
  directory = await realpath(directory);
  const transaction = model3DSettingsTransaction(provider);
  await transaction.recoverInterruptedSettings(directory);
  const committed = await transaction.committedMigration(directory);
  // 后期未安装，键重置或安全模式重启无法恢复本地所有。
  if (committed)
    return { status: "committed", reasons: [], migration: committed };
  const deferred = (...reasons: string[]): Result => ({
    status: "deferred",
    reasons,
  });
  if (safeMode) return deferred("plugin-safe-mode");
  const checked = await checkModel3DMigrationPackage(directory, provider);
  if (checked.issue === "plugin-not-installed") {
    const native = await lstat(path.join(directory, `${provider}.json`)).catch((cause: NodeJS.ErrnoException) => {
      if (cause.code !== "ENOENT") throw cause;
    });
    if (!native) return { status: "unchanged", reasons: [] };
  }
  if (!checked.manifest) return deferred(checked.issue);
  const media = checked.manifest.contributes?.providers?.find(
    (entry) => entry.id === provider,
  )?.media?.["3d"];
  if (!media?.editableModels) return deferred("plugin-models-unavailable");
  const files = model3DTransactionFiles(provider);
  const before = await snapshot(directory, files).catch(() => undefined);
  if (!before) return deferred("settings-files-unreadable");
  const plan = await proposeModel3DTransaction(before, provider, media);
  if (plan.report.blockers.length) return deferred(...plan.report.blockers);
  if (!["copy", "same", "target-only"].includes(plan.report.key))
    return { status: "unchanged", reasons: [] };
  await transaction.prepareSettingsTransaction(directory, before, plan.changes);
  try {
    await transaction.resumeSettingsTransaction(directory);
    // 从应用字节重新加载拥有存储的存储，在封存设置，参考身份和原始恢复参数之前需要先有一窍门计划。
    const after = await proposeModel3DTransaction(
      await snapshot(directory, files),
      provider,
      media,
    );
    if (
      after.report.blockers.length ||
      after.changes.size ||
      (await checkModel3DMigrationPackage(directory, provider)).issue
    )
      throw new Error("3D migration validation failed");
    await transaction.commitSettingsTransaction(directory);
  } catch {
    await transaction.recoverInterruptedSettings(directory);
    throw new Error("3D settings migration failed; original settings restored");
  }
  const migration = await transaction.committedMigration(directory);
  if (!migration) throw new Error("Committed 3D settings migration is missing");
  return { status: "migrated", reasons: [], migration };
}
