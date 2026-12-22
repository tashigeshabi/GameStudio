import { migrateMediaSettings } from "@/daemon/modules/media/media-settings-migration.js";
import { elevenlabsMigrationPackageIssue } from "./elevenlabs-migration-package.js";
import {
  inspectElevenLabsMigration,
  proposeElevenLabsSettings,
} from "./elevenlabs-migration-settings.js";
import { snapshot } from "./elevenlabs-settings-snapshot.js";
import {
  commitSettingsTransaction,
  hasCommittedSettingsTransaction,
  prepareSettingsTransaction,
  recoverInterruptedElevenLabsSettings,
  resumeSettingsTransaction,
} from "./elevenlabs-settings-transaction.js";

/**
 * compat：自β.5.8起，在保留 profile/task 债务后从β.7和2026-12-18中移除，解决。
 * 呼叫者在设置消费者存在之前就拥有该配置文件。
 * 保持升级路径通过启动时激活它的第一个发布版本的支持窗口。
 * 原生键字节和历史付费任务保留了原作的所有权。
 */
export function migrateElevenLabsSettings(directory: string, safeMode = false) {
  return migrateMediaSettings(directory, safeMode, {
    sourceFiles: ["elevenlabs.json"],
    hasConfiguration: report => report.regions.some(region => ["copy", "same", "target-only"].includes(region.key)),
    label: "ElevenLabs",
    snapshot,
    inspect: inspectElevenLabsMigration,
    propose: proposeElevenLabsSettings,
    packageIssue: elevenlabsMigrationPackageIssue,
    transaction: {
      recover: recoverInterruptedElevenLabsSettings,
      committed: hasCommittedSettingsTransaction,
      prepare: prepareSettingsTransaction,
      resume: resumeSettingsTransaction,
      commit: commitSettingsTransaction,
    },
  });
}
