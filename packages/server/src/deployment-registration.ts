import { createHash } from "node:crypto";
import { isRecord, type MultiplayerManifestConfig } from "@ohmygame/game-sdk/protocol";

/**
 * 出版商在发布时会用服务来注册游戏的多人部署，而不是由操作员编辑部署文件。部署只是房间设置，从不代码：规则是在玩家浏览器中构建或运行的。
 */
export interface DeploymentRegistrationOptions {
  /** 这个服务是公共的 HTTPS 来源，它部署的名称是他们的 serverUrl。 */
  publicUrl: string;
  /** 是否为代号的持有人拥有 gameId。见 cloudGameOwnerCheck。 */
  verifyOwner(gameId: string, token: string): Promise<boolean>;
  /** 最多一个游戏可以注册。默认为50。 */
  maxPerGame?: number;
}

/** 出版商选择的设置；服务则填写其余的设置。 */
export interface DeploymentRequest {
  mode: MultiplayerManifestConfig["mode"];
  adapterId: string;
  maxClients: number;
  roomPolicy: MultiplayerManifestConfig["roomPolicy"];
  reconnectSeconds: number;
  /** 锁定步骤部署只：规则的勾选，其中的服务编号框。 */
  tickMs?: number;
}

export function isDeploymentRequest(value: unknown): value is DeploymentRequest {
  if (!isRecord(value)) return false;
  const allowed = new Set(["mode", "adapterId", "maxClients", "roomPolicy", "reconnectSeconds", "tickMs"]);
  return Object.keys(value).every((key) => allowed.has(key)) &&
    typeof value.mode === "string" && typeof value.adapterId === "string" &&
    typeof value.maxClients === "number" && typeof value.roomPolicy === "string" && typeof value.reconnectSeconds === "number" &&
    (value.tickMs === undefined || typeof value.tickMs === "number");
}

/**
 * 用于这些设置的部署。它的 ID 来自于设置，因此注册相同的设置再次找到同样的部署，而一个变化会让新的部署产生，因为部署一旦注册就永远不会改变。
 */
export function deploymentFor(gameId: string, request: DeploymentRequest, publicUrl: string): MultiplayerManifestConfig {
  const settings = {
    mode: request.mode,
    adapterId: request.adapterId,
    maxClients: request.maxClients,
    // "公"行为为邀请-或-公；新部署使用一个名称。
    roomPolicy: request.roomPolicy === "public" ? "invite-or-public" : request.roomPolicy,
    reconnectSeconds: request.reconnectSeconds,
    // 出版的游戏让玩家报名，让客人玩。
    authPolicy: "guest-or-account" as const,
    // 只有锁步部署有1个，所以其他部署保持他们的 IDs。
    ...(request.tickMs === undefined ? {} : { tickMs: request.tickMs }),
  };
  const deploymentId = `d-${createHash("sha256").update(JSON.stringify(settings)).digest("hex").slice(0, 20)}`;
  return {
    enabled: true,
    gameId,
    deploymentId,
    protocolVersion: 1,
    serverUrl: publicUrl,
    ...settings,
  };
}

/**
 * 每 OhMyGame 's云 API 的拥有者： GET { cloudApiUrl }/ v1/games/ {id}，发行商的代号只为游戏的拥有者回答200个。
 */
export function cloudGameOwnerCheck(cloudApiUrl: string, request: typeof fetch = fetch) {
  return async (gameId: string, token: string): Promise<boolean> => {
    const response = await request(new URL(`/v1/games/${encodeURIComponent(gameId)}`, cloudApiUrl), {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(5000),
    });
    if (response.status === 200) return true;
    if ([401, 403, 404].includes(response.status)) return false;
    throw new Error(`The cloud API answered ${response.status}.`);
  };
}
