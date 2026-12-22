import type { ProjectType } from "@/shared/contracts/contracts.js";

export function defaultProjectName(type: ProjectType): string {
  if (type === "asset-canvas") return "Untitled asset canvas";
  return "Untitled project";
}
