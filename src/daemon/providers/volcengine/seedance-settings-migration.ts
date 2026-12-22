import { migrateMediaSettings } from "@/daemon/modules/media/media-settings-migration.js";
import { seedanceMigrationPackageIssue } from "./seedance-migration-package.js";
import {
  inspectSeedanceMigration,
  proposeSeedanceSettings,
} from "./seedance-migration-settings.js";
import { snapshot } from "./seedance-settings-snapshot.js";
import {
  commitSettingsTransaction,
  hasCommittedSettingsTransaction,
  prepareSettingsTransaction,
  recoverInterruptedSeedanceSettings,
  resumeSettingsTransaction,
} from "./seedance-settings-transaction.js";

/**
 * compat：自β.5.8起，从β.7和2026-12-18中去除。
 * 遗产种子设置成为独家启动边界的可选插件设置。
 * 保留遗留任务执行的来源；永远不要重写或重新提交任务。
 * 呼叫者拥有该配置文件，没有构建任何设置消费者。
 */
export function migrateSeedanceSettings(directory: string, safeMode = false) {
  return migrateMediaSettings(directory, safeMode, {
    sourceFiles: ["seedance.json"],
    hasConfiguration: report => report.regions.some(region => ["copy", "same", "target-only"].includes(region.key)),
    label: "Seedance",
    snapshot,
    inspect: inspectSeedanceMigration,
    propose: proposeSeedanceSettings,
    packageIssue: seedanceMigrationPackageIssue,
    transaction: {
      recover: recoverInterruptedSeedanceSettings,
      committed: hasCommittedSettingsTransaction,
      prepare: prepareSettingsTransaction,
      resume: resumeSettingsTransaction,
      commit: commitSettingsTransaction,
    },
  });
}
