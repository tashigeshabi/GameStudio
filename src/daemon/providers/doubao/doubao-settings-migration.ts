import { migrateMediaSettings } from "@/daemon/modules/media/media-settings-migration.js";
import { doubaoMigrationPackageIssue } from "./doubao-migration-package.js";
import {
  inspectDoubaoMigration,
  proposeDoubaoSettings,
} from "./doubao-migration-settings.js";
import { snapshot } from "./doubao-settings-snapshot.js";
import {
  commitSettingsTransaction,
  hasCommittedSettingsTransaction,
  prepareSettingsTransaction,
  recoverInterruptedDoubaoSettings,
  resumeSettingsTransaction,
} from "./doubao-settings-transaction.js";

/**
 * compat：自β.5.8起，在保留 profile/task 债务后从β.7和2026-12-18中移除，解决。
 * 呼叫者在设置消费者存在之前就拥有该配置文件。
 * 通过第一个发布时允许其启动的辅助窗口保留升级路径。
 * 原生键字节和历史付费任务保留了原作的所有权。
 */
export function migrateDoubaoSettings(directory: string, safeMode = false) {
  return migrateMediaSettings(directory, safeMode, {
    sourceFiles: [
      "doubao-voice.json",
      "volcengine-tts.json",
      "volcengine-seed-audio.json",
    ],
    hasConfiguration: (report) =>
      ["copy", "same", "target-only"].includes(report.key),
    label: "Doubao",
    snapshot,
    inspect: inspectDoubaoMigration,
    propose: proposeDoubaoSettings,
    packageIssue: doubaoMigrationPackageIssue,
    transaction: {
      recover: recoverInterruptedDoubaoSettings,
      committed: hasCommittedSettingsTransaction,
      prepare: prepareSettingsTransaction,
      resume: resumeSettingsTransaction,
      commit: commitSettingsTransaction,
    },
  });
}
