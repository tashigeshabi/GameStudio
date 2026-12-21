import { LOCKSTEP_ADAPTER_ID, MULTIPLAYER_MAX_CLIENTS, OWNER_ADAPTER_ID, type MultiplayerManifestConfig } from "@ohmygame/game-sdk/protocol";
import { HOST_ADAPTER_ID } from "@ohmygame/game-sdk/host";
import { checkTickMs, createRoomAdapter, tickMsOf, type GameAdapter } from "@ohmygame/game-sdk/rules";
export { createRoomAdapter, finishMatch, nextTurn, TURN_SECONDS, type GameAdapter } from "@ohmygame/game-sdk/rules";

/** "准确的2"或"2至8"，用于玩家计数错误。 */
export function describePlayerRange({ min, max }: GameAdapter["players"]): string {
  return min === max ? `exactly ${min}` : `${min} to ${max}`;
}

/**
 * 规则注册的部署 adapterId。
 * 只有服务运营商注册适配器；客户端从不上传可执行规则。 adapterId "host"不需要：玩家的浏览器运行游戏规则，服务只保留房间。
 * "锁步"也没有，其规则是每个玩家的浏览器运行：部署的 tickMs 时的服务编号框架。
 * "所有者"也没有，其中每个页面运行自己的玩家，服务传递声明。
 */
export function resolveGameAdapter(
  config: MultiplayerManifestConfig,
  adapters: Record<string, GameAdapter> = {},
): GameAdapter {
  const id = config.adapterId;
  if (id === HOST_ADAPTER_ID && !Object.hasOwn(adapters, id))
    return { ...createRoomAdapter(config.mode, { min: 1, max: MULTIPLAYER_MAX_CLIENTS }), hosted: true };
  if ((id === LOCKSTEP_ADAPTER_ID || id === OWNER_ADAPTER_ID) && !Object.hasOwn(adapters, id)) {
    if (config.mode !== "realtime" || config.tickMs === undefined)
      throw new Error(`A ${id} deployment is realtime and names its tickMs.`);
    checkTickMs(config.tickMs);
    const room = createRoomAdapter("realtime", { min: 1, max: MULTIPLAYER_MAX_CLIENTS });
    return id === LOCKSTEP_ADAPTER_ID ? { ...room, lockstep: true, tickMs: config.tickMs } : { ...room, owner: true, tickMs: config.tickMs };
  }
  if (!Object.hasOwn(adapters, id)) throw new Error(`No server rules adapter registered for ${id}.`);
  const adapter = adapters[id]!;
  if (adapter.mode !== config.mode)
    throw new Error(`The rules adapter does not match the game mode: the ${id} rules are ${adapter.mode}, so set mode to ${adapter.mode}.`);
  if (adapter.mode === "realtime" && !adapter.step)
    throw new Error("Realtime adapters must supply a simulation step.");
  if (adapter.mode === "realtime") checkTickMs(tickMsOf(adapter));
  // 规则不能填补的房间会让玩家加入永远无法开始的比赛。
  if (config.maxClients < adapter.players.min || config.maxClients > adapter.players.max)
    throw new Error(`The ${id} rules need ${describePlayerRange(adapter.players)} players.`);
  return adapter;
}
