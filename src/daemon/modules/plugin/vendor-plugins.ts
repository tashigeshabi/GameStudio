import { DOUBAO_MIGRATION_PACKAGES } from "@/daemon/providers/doubao/doubao-migration-package.js";
import { ELEVENLABS_MIGRATION_PACKAGES } from "@/daemon/providers/elevenlabs/elevenlabs-migration-package.js";
import { MINIMAX_MIGRATION_PACKAGES } from "@/daemon/providers/minimax/minimax-migration-package.js";
import { MODEL3D_MIGRATION_PACKAGES } from "@/daemon/modules/model3d/model3d-migration-package.js";
import { SEEDANCE_MIGRATION_PACKAGES } from "@/daemon/providers/volcengine/seedance-migration-package.js";

const REVIEWED: ReadonlyArray<{ id: string; version: string }> = [
  ...DOUBAO_MIGRATION_PACKAGES, ...ELEVENLABS_MIGRATION_PACKAGES, ...MINIMAX_MIGRATION_PACKAGES, ...MODEL3D_MIGRATION_PACKAGES, ...SEEDANCE_MIGRATION_PACKAGES,
];

/** 供应商的插件版本，其启动设置迁移接受。 */
export function reviewedVendorPlugin(id: string, version: string): boolean {
  return REVIEWED.some((item) => item.id === id && item.version === version);
}

/** 插件一个插件提供者的 id ( `plugin.<publisher>.<name>.<provider>` ) 属于它。 */
export function providerPlugin(id: string): string | undefined {
  const match = /^plugin\.([^.]+)\.([^.]+)\./.exec(id);
  return match ? `${match[1]}/${match[2]}` : undefined;
}
