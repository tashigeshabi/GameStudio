export const SEEDREAM_REFERENCE_LIMITS = {
  "doubao-seedream-5-0-pro-260628": 10,
  "doubao-seedream-5-0-flash-260915": 10,
  "doubao-seedream-5-0-260128": 14,
} as const;

/** 当一个提供者列出一个已知模型而不受其限制时，参考数被使用。 */
export function knownImageReferenceLimit(modelId: string): number | undefined {
  const id = modelId.split("/").at(-1) ?? modelId;
  if (id.startsWith("gpt-image-")) return 16;
  if (/^gemini-3(?:\.\d+)?-[\w.-]*-image(?:-|$)/.test(id)) return 14;
  if (/^gemini-2\.5-flash-image(?:-|$)/.test(id)) return 3;
  return Object.hasOwn(SEEDREAM_REFERENCE_LIMITS, id) ? SEEDREAM_REFERENCE_LIMITS[id as keyof typeof SEEDREAM_REFERENCE_LIMITS] : undefined;
}
