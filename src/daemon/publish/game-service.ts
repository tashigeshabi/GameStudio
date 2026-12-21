/** OhMyGame 的制作云 API，其出版的游戏使用 OhMyGame 的制作游戏服务。 */
export const PRODUCTION_CLOUD_API_URL = "https://cloud.ohmygame.ai";
/** OhMyGame 的制作游戏服务：房间，云保存和发布游戏的领板。 */
export const PRODUCTION_GAME_SERVICE_URL = "https://games.ohmygame.ai";

/**
 * 游戏服务发布游戏使用。
 * OHMYGAME_GAME_SERVICE_URL (或更古老的 MULTIPLAYER_PUBLISH_SERVER_URL )设置它；否则发布到 OhMyGame 生产云的桌面会使用制作游戏服务，其他任何云，如本地或测试的云，都得不到任何，而不是生产"。
 */
export function gameServiceUrlFor(environment: NodeJS.ProcessEnv, cloudApiUrl: string | undefined): string | undefined {
  const configured = (environment.OHMYGAME_GAME_SERVICE_URL ?? environment.MULTIPLAYER_PUBLISH_SERVER_URL)?.trim();
  if (configured) return configured;
  return cloudApiUrl?.trim().replace(/\/+$/, "") === PRODUCTION_CLOUD_API_URL ? PRODUCTION_GAME_SERVICE_URL : undefined;
}
