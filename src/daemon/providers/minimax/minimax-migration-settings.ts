// 仅读设置飞行前共享，由启动的迁移和检查。
import type { Snapshot } from "./minimax-settings-snapshot.js";
import { MinimaxSettingsStore } from "./minimax-settings.js";
import { proposeMediaSettings } from "@/daemon/modules/media/media-settings-proposal.js";
import { inspectMediaMigration } from "@/daemon/modules/media/media-migration-inspection.js";

// 可选的β适配器当前合同。激活时重新检查完整性固定包；释放锁住此文件旁边。
export const MINIMAX_MIGRATION_REGIONS = [
  {
    source: "minimax-video-cn",
    target: "plugin.ohmygame.minimax.cn",
    field: "cnApiKey",
  },
  {
    source: "minimax-video-global",
    target: "plugin.ohmygame.minimax.global",
    field: "globalApiKey",
  },
] as const;
const MODELS = ["MiniMax-H3", "MiniMax-H3-Max"];

/** 仅读取设置；绝不加载项目或调用供应商。 */
export function inspectMinimaxMigration(dataDirectory: string) {
  return inspectMediaMigration(dataDirectory, "ohmygame/minimax", new MinimaxSettingsStore(dataDirectory),
    MINIMAX_MIGRATION_REGIONS.map((region) => ({ ...region, videoModels: MODELS })));
}

/** 保留现有的 MiniMax proposal/report 合同。 */
export function proposeMinimaxSettings(original: Snapshot, inspected: Awaited<ReturnType<typeof inspectMinimaxMigration>>) {
  const { changes, counts } = proposeMediaSettings(original, inspected, "minimax.json", "ohmygame/minimax",
    MINIMAX_MIGRATION_REGIONS.map((region) => ({ ...region, sourceField: region.field })));
  const { defaultImageModel: _image, ...videoCounts } = counts;
  return { changes, counts: videoCounts };
}
