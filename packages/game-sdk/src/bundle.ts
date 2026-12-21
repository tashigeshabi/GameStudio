// 核心浏览器 SDK 游戏副本作为 client.js。它没有房间客户端：多人游戏也复制 multiplayer.js，该游戏从 ./client.js. 导入这些共享模块
export * from "./index.js";
export * from "./multiplayer-protocol.js";
/** @internal 与 multiplayer.js 共享，所以两个文件都使用一个副本；而不是 API 的一部分。 */
export { browserStorage, serviceRequest } from "./identity.js";
/** @internal 由规则运行时间在 multiplayer.js 中读取；不是 API 的一部分。 */
export { isRealtimeGameDefinition } from "./define-game.js";
