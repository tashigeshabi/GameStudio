import { migrateDoubaoSettings } from "@/daemon/providers/doubao/doubao-settings-migration.js";
import { recoverInterruptedDoubaoSettings } from "@/daemon/providers/doubao/doubao-settings-transaction.js";
import { migrateElevenLabsSettings } from "@/daemon/providers/elevenlabs/elevenlabs-settings-migration.js";
import { recoverInterruptedElevenLabsSettings } from "@/daemon/providers/elevenlabs/elevenlabs-settings-transaction.js";
import { migrateModel3DSettings } from "@/daemon/modules/model3d/model3d-settings-migration.js";
import { model3DSettingsTransaction } from "@/daemon/modules/model3d/model3d-settings-transaction.js";
import { migrateMinimaxSettings } from "@/daemon/providers/minimax/minimax-settings-migration.js";
import { recoverInterruptedMinimaxSettings } from "@/daemon/providers/minimax/minimax-settings-transaction.js";
import { migrateSeedanceSettings } from "@/daemon/providers/volcengine/seedance-settings-migration.js";
import { recoverInterruptedSeedanceSettings } from "@/daemon/providers/volcengine/seedance-settings-transaction.js";

/** 在新迁移触及到共享配置之前，恢复所有先前的尝试。 */
export async function migrateMediaSettingsAtStartup(
  directory: string,
  safeMode = false,
) {
  await recoverInterruptedMinimaxSettings(directory);
  await recoverInterruptedSeedanceSettings(directory);
  await recoverInterruptedElevenLabsSettings(directory);
  await recoverInterruptedDoubaoSettings(directory);
  // 这些交易与 image/video. Recover共享配置和偏好，即使在安全模式下，或在3D包被批准激活之前。
  for (const provider of ["meshy", "tripo", "hyper3d"] as const)
    await model3DSettingsTransaction(provider).recoverInterruptedSettings(directory);
  const minimax = await migrateMinimaxSettings(directory, safeMode);
  const seedance = await migrateSeedanceSettings(directory, safeMode);
  const elevenlabs = await migrateElevenLabsSettings(directory, safeMode);
  const doubao = await migrateDoubaoSettings(directory, safeMode);
  const meshy = await migrateModel3DSettings(directory, "meshy", safeMode);
  const tripo = await migrateModel3DSettings(directory, "tripo", safeMode);
  const hyper3d = await migrateModel3DSettings(directory, "hyper3d", safeMode);
  return { minimax, seedance, elevenlabs, doubao, meshy, tripo, hyper3d };
}
