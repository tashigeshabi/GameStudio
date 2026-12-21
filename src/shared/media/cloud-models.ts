/** ohmygame-cloud/packages/contracts/src/cloud-models.ts. 的消费者副本 */
export type CloudCapability = "language" | "image" | "video" | "3d";
export type QuotaUnit = "requests" | "tokens" | "images" | "models" | "credits";
export type CloudAvailability = "ready" | "sign_in_required" | "unavailable" | "personal_exhausted";

export interface CloudProvider {
  /** 连接 ID 不同于用户的自钥提供者。 */
  id: string;
  upstreamProvider: string;
  name: string;
  capabilities: CloudCapability[];
}

export interface CloudModel {
  provider: string;
  id: string;
  name: string;
  capability: CloudCapability;
  maxReferenceImages?: number;
  polycount?: { min: number; max: number; default: number; presets: number[] };
  supportsTexture?: boolean;
  supportsPbr?: boolean;
  /** Generation/version 和这个目录模型的详细级别。 */
  generationLabel?: string;
  estimatedCredits?: number;
}

export interface CloudCatalog { providers: CloudProvider[]; models: CloudModel[] }
export interface QuotaBalance {
  limit: number | null;
  used: number;
  reserved: number;
  remaining: number | null;
  resetsAt: string;
}
export interface CloudQuota {
  key: string;
  provider: string;
  capability: CloudCapability;
  unit: QuotaUnit;
  availability: CloudAvailability;
  message?: string;
  personal: QuotaBalance;
}
export interface CloudQuotaSnapshot { userId: string; quotas: CloudQuota[]; fetchedAt: string }
export interface CloudConnectionState { availability: CloudAvailability; userId?: string; quota?: CloudQuota; message?: string }
export type CloudJobStatus = "queued" | "running" | "succeeded" | "failed" | "submission_unknown";
export interface CloudGenerationJob {
  id: string;
  provider: string;
  modelId: string;
  status: CloudJobStatus;
  pollAfterMs: number;
  message?: string;
}
export interface Cloud3DRequest {
  provider: string;
  modelId: string;
  images: Array<{ mediaType: "image/png" | "image/jpeg"; data: string }>;
  targetPolycount?: number;
  texture?: boolean;
  pbr?: boolean;
}

export const HYPER3D_CONNECTION_ID = "cloud-hyper3d";
export const HYPER3D_DEFAULT_TIER = "Gen-2.5-Medium";

/** 记录了罗丹的等级，使用Raw网格，没有付费加价。 */
export const HYPER3D_MODELS: CloudModel[] = [HYPER3D_DEFAULT_TIER, "Gen-2.5-Low", "Gen-2.5-High", "Gen-2.5-Extreme-Low", "Gen-2.5-Extreme-High", "Gen-2", "Sketch", "Regular", "Detail", "Smooth"].map((tier) => {
  const generationLabel = tier.startsWith("Gen-") ? tier.replace("Gen-", "Gen ").replaceAll("-", " ") : `Gen 1/1.5 ${tier}`;
  const max = !tier.startsWith("Gen-") ? 200_000 : ["Gen-2.5-High", "Gen-2.5-Extreme-High"].includes(tier) ? 2_000_000 : 1_000_000;
  return { provider: HYPER3D_CONNECTION_ID, id: tier, name: `Rodin ${generationLabel}`, capability: "3d", generationLabel,
    estimatedCredits: tier === "Gen-2.5-Extreme-High" ? 1 : 0.5, maxReferenceImages: 5,
    polycount: { min: 500, max, default: 4_000, presets: [1_000, 4_000, 10_000, 20_000, 100_000] }, supportsTexture: true, supportsPbr: true };
});
export const BUILTIN_CLOUD_CATALOG: CloudCatalog = {
  providers: [{ id: HYPER3D_CONNECTION_ID, upstreamProvider: "hyper3d", name: "Hyper3D", capabilities: ["3d"] }],
  models: HYPER3D_MODELS,
};

/** 保存的画布的兼容性和来自原始单模型目录的请求。 */
export function cloudModelId(provider: string, id: string): string {
  return provider === HYPER3D_CONNECTION_ID && id === "rodin" ? HYPER3D_DEFAULT_TIER : id;
}

/** 基罗丁定价不添加加成，使用非极限的Gen 2.5纹理模式。 */
export function hyper3DCredits(tier: string): number | undefined {
  return HYPER3D_MODELS.find((model) => model.id === tier)?.estimatedCredits;
}
