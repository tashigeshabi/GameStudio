import { proposeMediaSettings } from "@/daemon/modules/media/media-settings-proposal.js";
import type { Snapshot } from "./seedance-settings-snapshot.js";
import { inspectMediaMigration } from "@/daemon/modules/media/media-migration-inspection.js";
import { SeedanceSettingsStore } from "./seedance-settings.js";

// 审查了0.1.0适配器合同，保留这些 IDs 明确：未来的内置模型在不审查包的情况下，不得成为迁移资格。
export const SEEDANCE_MIGRATION_REGIONS = [
  {
    source: "volcengine-ark",
    target: "plugin.ohmygame.seedance.ark",
    field: "arkApiKey",
    sourceField: "volcengineApiKey",
    imageModels: [
      "doubao-seedream-5-0-pro-260628",
      "doubao-seedream-5-0-flash-260915",
      "doubao-seedream-5-0-260128",
    ],
    videoModels: ["doubao-seedance-2-5-260628", "doubao-seedance-2-0-260128"],
  },
  {
    source: "byteplus-modelark",
    target: "plugin.ohmygame.seedance.byteplus",
    field: "byteplusApiKey",
    sourceField: "byteplusApiKey",
    imageModels: [],
    videoModels: [
      "dreamina-seedance-2-5-260628",
      "dreamina-seedance-2-0-260128",
    ],
  },
] as const;

/** 方舟键拥有两种介质类型。检查从来不安装或启用插件。 */
export function inspectSeedanceMigration(dataDirectory: string) {
  return inspectMediaMigration(
    dataDirectory,
    "ohmygame/seedance",
    new SeedanceSettingsStore(dataDirectory),
    SEEDANCE_MIGRATION_REGIONS,
  );
}

/** 遗留文件仍未被触及，包括它共享的方舟证书。 */
export function proposeSeedanceSettings(original: Snapshot, inspected: Awaited<ReturnType<typeof inspectSeedanceMigration>>) {
  return proposeMediaSettings(original, inspected, "seedance.json", "ohmygame/seedance", SEEDANCE_MIGRATION_REGIONS);
}
