import { MULTIPLAYER_MAX_CLIENTS, type MultiplayerGameState, type RealtimeInput } from "@ohmygame/game-sdk/protocol";
import { createRoomAdapter, type GameAdapter } from "@ohmygame/server/adapters";
import { GOLDEN_ANGLE } from "./arena.js";
import { moveToward, validateDirection } from "./direction.js";

/** 地图单位一个漫游玩家每秒交叉；百单位世界需要大约8秒。 */
export const ROAM_UNITS_PER_SECOND = 12;
const ROAM_SPAWN_RADIUS = 6;

/** 无入球的自由移动：回合永远无法完成，因此玩家只要停留就可进行探索。 */
export function stepRoam(
  state: MultiplayerGameState,
  inputs: ReadonlyMap<string, { input: RealtimeInput; at: number }>,
  _now: number,
  dt: number,
): MultiplayerGameState {
  const next = structuredClone(state);
  for (const player of next.players) {
    const entry = inputs.get(player.playerId);
    if (player.connected && entry) moveToward(player, entry.input, ROAM_UNITS_PER_SECOND, dt);
  }
  return next;
}

/** 中心附近出现了一名新来者，与之前到达的人稍有不同。 */
export function spawnRoamPlayer(state: MultiplayerGameState, playerId: string): MultiplayerGameState {
  const next = structuredClone(state);
  const index = next.players.findIndex((player) => player.playerId === playerId);
  const player = next.players[index];
  if (player) {
    player.x = 50 + ROAM_SPAWN_RADIUS * Math.cos(index * GOLDEN_ANGLE);
    player.y = 50 + ROAM_SPAWN_RADIUS * Math.sin(index * GOLDEN_ANGLE);
  }
  return next;
}

/** 共享地图可以游走；一个探险家就足够玩了。 */
export function createRoamAdapter(): GameAdapter {
  return {
    ...createRoomAdapter("realtime", { min: 1, max: MULTIPLAYER_MAX_CLIENTS }),
    step: stepRoam,
    validateInput: validateDirection,
    onPlayerJoin: (state, playerId) => spawnRoamPlayer(state, playerId),
  };
}
