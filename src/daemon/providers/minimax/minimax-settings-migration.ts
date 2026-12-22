import { migrateMediaSettings } from "@/daemon/modules/media/media-settings-migration.js";
import { minimaxMigrationPackageIssue } from "./minimax-migration-package.js";
import {
  inspectMinimaxMigration,
  proposeMinimaxSettings,
} from "./minimax-migration-settings.js";
import { snapshot } from "./minimax-settings-snapshot.js";
import {
  commitSettingsTransaction,
  hasCommittedSettingsTransaction,
  prepareSettingsTransaction,
  recoverInterruptedMinimaxSettings,
  resumeSettingsTransaction,
} from "./minimax-settings-transaction.js";

/**
 * compat：自β.5.8起，从β.7和2026-12-18中删除。legacy MiniMax 设置成为独家启动边界的可选插件设置。保留遗留任务执行源；永远不要重写或重新提交工作。调用者拥有配置文件，没有构建任何设置消费者。
 */
export function migrateMinimaxSettings(directory: string, safeMode = false) {
  return migrateMediaSettings(directory, safeMode, {
    sourceFiles: ["minimax.json"],
    hasConfiguration: report => report.regions.some(region => ["copy", "same", "target-only"].includes(region.key)), label: "MiniMax", snapshot,
    inspect: inspectMinimaxMigration, propose: proposeMinimaxSettings,
    packageIssue: minimaxMigrationPackageIssue,
    transaction: {
      recover: recoverInterruptedMinimaxSettings, committed: hasCommittedSettingsTransaction,
      prepare: prepareSettingsTransaction, resume: resumeSettingsTransaction, commit: commitSettingsTransaction,
    },
  });
}
