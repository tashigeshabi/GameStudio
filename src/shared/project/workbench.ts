import type { UnrealProject } from "@/shared/contracts/unreal.js";
import type { Adapter } from "@/shared/workflow/graph.js";
export interface TargetStatus {
  enabled: boolean;
  engine?: string;
  needsBuild?: boolean;
}
export function workbench(ue?: UnrealProject, target?: TargetStatus) {
  const wechat = !!target?.enabled;
  const creator = wechat && target?.engine === "cocos";
  const scene = ue?.template === "third-person";
  return {
    unreal: !!ue,
    scene,
    wechat,
    creator,
    native: wechat && !creator,
    tools: [
      ...(scene ? ["blender"] : []),
      ...(ue ? ["unreal"] : []),
      ...(wechat ? ["wechat"] : []),
    ],
    boards: [
      ...(ue ? ["ue-scene"] : []),
      ...(wechat && !creator ? ["wechat-plan"] : []),
    ],
  };
}
export type Workbench = ReturnType<typeof workbench>;
export function availableAdapters(profile: Workbench, catalog: Adapter[]) {
  return catalog
    .filter((a) => a.id === "canvas" || profile.tools.includes(a.id))
    .map((a) => {
      if (a.id !== "unreal" || profile.scene) return a;
      return {
        ...a,
        nodes: a.nodes.filter((n) =>
          ["unreal.detect", "unreal.open"].includes(n.type),
        ),
      };
    });
}
