import { readFile } from "node:fs/promises";
import { cloudGameOwnerCheck, createMultiplayerServer, publishedGameCheck } from "@ohmygame/server";
import { PostgresGameDataStore } from "@ohmygame/server/postgres";
import { createBuiltInAdapters } from "./index.js";

// OhMyGame 的主机服务，使用内置规则播放。发布者会自行注册游戏的部署；操作员可能会在文件中列出部署。
const deploymentsFile = process.env.MULTIPLAYER_DEPLOYMENTS_FILE;
const deployments = deploymentsFile ? JSON.parse(await readFile(deploymentsFile, "utf8")) : [];
if (!Array.isArray(deployments))
  throw new Error("The deployment registry must be an array.");
// 云保存和领导板，用于发布到 OhMyGame 的游戏，当一个数据库配置时。
const databaseUrl = process.env.GAME_DATA_DATABASE_URL;
const cloudApiUrl = process.env.OHMYGAME_CLOUD_API_URL;
if (databaseUrl && !cloudApiUrl)
  throw new Error("Set OHMYGAME_CLOUD_API_URL so cloud saves serve only games published to OhMyGame.");
let gameData;
if (databaseUrl) {
  const store = new PostgresGameDataStore({ connection: databaseUrl });
  await store.migrate();
  gameData = {
    store,
    allowGame: publishedGameCheck(cloudApiUrl!),
    adminToken: process.env.GAME_DATA_ADMIN_TOKEN || undefined,
  };
}
// 出版商在发布时间登记游戏的部署，一旦 OhMyGame 可以说出谁拥有游戏。
const publicUrl = process.env.GAME_SERVICE_PUBLIC_URL?.trim();
const registration = publicUrl && cloudApiUrl ? { publicUrl, verifyOwner: cloudGameOwnerCheck(cloudApiUrl) } : undefined;
const service = createMultiplayerServer({
  deployments,
  adapters: createBuiltInAdapters(),
  auth: {
    guestSecret: process.env.MULTIPLAYER_GUEST_SECRET ?? "",
    // OhMyGame 账户服务，其游戏符签下玩家入场；没有该账号的客人才有。
    accountIssuer: process.env.OHMYGAME_ACCOUNT_ISSUER || undefined,
  },
  databasePath: process.env.MULTIPLAYER_DATABASE_PATH ?? "multiplayer.sqlite",
  host: process.env.MULTIPLAYER_HOST,
  port: Number(process.env.PORT ?? process.env.MULTIPLAYER_PORT ?? 43130),
  maxRooms: Number(process.env.MULTIPLAYER_MAX_ROOMS ?? 100),
  publicAddress: process.env.MULTIPLAYER_PUBLIC_ADDRESS,
  // 平台内侵背后，每个地址限制从中读取客户端。
  clientAddress: {
    clientIpHeader: process.env.MULTIPLAYER_CLIENT_IP_HEADER?.trim() || undefined,
    trustProxyHops: process.env.MULTIPLAYER_TRUST_PROXY_HOPS ? Number(process.env.MULTIPLAYER_TRUST_PROXY_HOPS) : undefined,
  },
  ...(gameData ? { gameData } : {}),
  ...(registration ? { registration } : {}),
});
let stopping = false;
const shutdown = async () => {
  if (stopping) return;
  stopping = true;
  await service.stop();
};
process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());
try {
  await service.start();
  console.log(
    `Multiplayer service listening on ${service.host}:${service.port}`,
  );
} catch (cause) {
  await service.stop();
  throw cause;
}
