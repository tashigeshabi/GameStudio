import { createSettingsTransaction } from "@/daemon/modules/media/media-settings-transaction.js";
import { FILES } from "./doubao-settings-snapshot.js";

// 所有三家本地商店都是不可改变的，包括本剖面中没有的遗留文件。compat：自β.5.8起，在保留移民义务后从β.7和2026-12-18中删除。
export const SETTINGS_TRANSACTION_FILE = ".doubao-settings-transaction.json";
export const SETTINGS_TRANSACTION_BACKUP = ".doubao-settings-committed-v1.json";
export const {
  prepareSettingsTransaction,
  resumeSettingsTransaction,
  rollbackSettingsTransaction,
  recoverInterruptedSettings: recoverInterruptedDoubaoSettings,
  commitSettingsTransaction,
  hasCommittedSettingsTransaction,
  forgetSettingsTransaction,
} = createSettingsTransaction({
  files: FILES,
  sources: [
    "doubao-voice.json",
    "volcengine-tts.json",
    "volcengine-seed-audio.json",
  ],
  journal: SETTINGS_TRANSACTION_FILE,
  backup: SETTINGS_TRANSACTION_BACKUP,
  label: "Doubao",
});
