import type { ProjectType } from "../contracts/contracts.js";

export function defaultProjectName(type: ProjectType): string {
  if (type === "asset-canvas") return "Untitled asset canvas";
  return "Untitled project";
}
