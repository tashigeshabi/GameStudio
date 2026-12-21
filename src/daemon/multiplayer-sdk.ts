import { readFile } from "node:fs/promises";

/** 文件设置写给游戏的 src/ohmygame： SDK，以及 adapterId 对内置规则的帮助。 */
export interface MultiplayerSdkResources {
  sdk: Record<string, string>;
  games: Record<string, Record<string, string>>;
}

/** 源头开发以需求为基础；包装的应用软件携带这些资源。 */
let pending: Promise<MultiplayerSdkResources> | undefined;
export function multiplayerSdkResources(): Promise<MultiplayerSdkResources> {
  pending ??= import.meta.url.endsWith(".ts")
    ? Promise.all([
        import(new URL("../../packages/game-sdk/build.mjs", import.meta.url).href).then(
          ({ browserSdkResources }) => browserSdkResources(),
        ),
        import(new URL("../../packages/games/build.mjs", import.meta.url).href).then(
          ({ builtInGameResources }) => builtInGameResources(),
        ),
      ]).then(([sdk, games]) => ({ sdk, games }))
    : readFile(
        new URL("../multiplayer-sdk/resources.json", import.meta.url),
        "utf8",
      ).then((text) => JSON.parse(text));
  pending.catch(() => {
    pending = undefined;
  });
  return pending;
}
