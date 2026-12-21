import type { ProjectAssets } from "../../shared/project/project-assets.js";
import type { ToolJob } from "../../shared/contracts/contracts.js";

type Change = { assets: ProjectAssets["assets"] } | { job: ToolJob };
type Listener = (workspace: string, change: Change) => void;
const listeners = new Set<Listener>();

export function watchStorage(listener: Listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// 仅在相应的原子文件写入成功后发布。
export function storageSaved(workspace: string, change: Change) {
  for (const listener of listeners) listener(workspace, change);
}
