import { mkdir, writeFile } from "node:fs/promises";
import { builtInGameResources } from "../packages/games/build.mjs";
import { browserSdkResources } from "../packages/game-sdk/build.mjs";

// 构建时的套装；安装的应用不需要一个 esbuild 二进制来设置游戏。
const directory = new URL("../dist/multiplayer-sdk/", import.meta.url);
await mkdir(directory, { recursive: true });
const [sdk, games] = await Promise.all([browserSdkResources(), builtInGameResources()]);
await writeFile(new URL("resources.json", directory), JSON.stringify({ sdk, games }));
console.log("Prepared the browser multiplayer SDK.");
