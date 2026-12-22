import { createSettingsTransaction } from "@/daemon/modules/media/media-settings-transaction.js";
import { FILES } from "./minimax-settings-snapshot.js";

// 保存现有的版本-1接收路径和字节，以重新启动恢复。
export const SETTINGS_TRANSACTION_FILE = ".minimax-settings-transaction.json";
export const SETTINGS_TRANSACTION_BACKUP = ".minimax-settings-committed-v1.json";
export const {
  prepareSettingsTransaction, resumeSettingsTransaction, rollbackSettingsTransaction,
  recoverInterruptedSettings: recoverInterruptedMinimaxSettings,
  commitSettingsTransaction, hasCommittedSettingsTransaction, forgetSettingsTransaction,
} = createSettingsTransaction({
  files: FILES, sources: ["minimax.json"], journal: SETTINGS_TRANSACTION_FILE,
  backup: SETTINGS_TRANSACTION_BACKUP, label: "MiniMax",
});
