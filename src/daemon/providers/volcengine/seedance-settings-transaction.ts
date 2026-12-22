import { createSettingsTransaction } from "@/daemon/modules/media/media-settings-transaction.js";
import { FILES } from "./seedance-settings-snapshot.js";

// 单独收件保留了共享方舟的所有权和独立的 BytePlus 设置。
export const SETTINGS_TRANSACTION_FILE = ".seedance-settings-transaction.json";
export const SETTINGS_TRANSACTION_BACKUP =
  ".seedance-settings-committed-v1.json";
export const {
  prepareSettingsTransaction,
  resumeSettingsTransaction,
  rollbackSettingsTransaction,
  recoverInterruptedSettings: recoverInterruptedSeedanceSettings,
  commitSettingsTransaction,
  hasCommittedSettingsTransaction,
  forgetSettingsTransaction,
} = createSettingsTransaction({
  files: FILES,
  sources: ["seedance.json"],
  journal: SETTINGS_TRANSACTION_FILE,
  backup: SETTINGS_TRANSACTION_BACKUP,
  label: "Seedance",
});
