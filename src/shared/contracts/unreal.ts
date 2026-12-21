export const blueprintTemplates = ["third-person", "blank"] as const;
export type BlueprintTemplate = typeof blueprintTemplates[number];
export interface UnrealOptions {
  version: string;
  template: BlueprintTemplate;
  projectName?: string;
}
export interface UnrealProject extends UnrealOptions {
  projectName: string;
  projectFile: string;
}
export interface UnrealEnvironment {
  engines: { version: string; templates: BlueprintTemplate[] }[];
  blender: boolean;
}
