/**
 * 游戏可以分支的稳定原因。消息是给人，可能会改变；代码只获得新成员。
 */
export type OhMyGameErrorCode =
  /** 游戏没有为这个功能部署，或者其外观无效。 */
  | "not_configured"
  /** 传递给 SDK 的选项超出其允许的范围。 */
  | "invalid_option"
  /** 部署需要 OhMyGame 账户，没有玩家签名。 */
  | "sign_in_required"
  /** 电话需要一个连接的房间。 */
  | "not_connected"
  /** 连接已经打开或打开了此客户端。 */
  | "busy"
  /** 电话不适用于这一部署的房间政策。 */
  | "unsupported"
  /** 服务没有及时答复。 */
  | "timeout"
  /** 服务已达房间限制；稍后再试。 */
  | "room_limit"
  /** 服务拒绝了一项请求，例如一份过期的邀请。 */
  | "request_failed"
  /** 无法到达服务，如玩家离线时。 */
  | "offline"
  /** 玩家保留了服务允许的多少，如他们的保存数量或保存的大小。 */
  | "quota_exceeded"
  /** 玩家发出太多的请求，如分数；一分钟后重试。 */
  | "rate_limited"
  /** 数据自读后有所变化，或者在另一顺序中排行榜。 */
  | "conflict"
  /**
   * 游戏和多人服务共享没有协议版本：消息说要更新的是哪一边。
   */
  | "protocol_unsupported"
  /** 服务以 SDK 不明白的东西回答。 */
  | "invalid_response"
  /** 房间关闭或服务结束连接。 */
  | "connection_closed"
  /** 换了这个电话，不然客户就被处理掉。 */
  | "cancelled";

export class OhMyGameError extends Error {
  override readonly name = "OhMyGameError";
  constructor(
    readonly code: OhMyGameErrorCode,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
  }
}

export function isOhMyGameError(value: unknown, code?: OhMyGameErrorCode): value is OhMyGameError {
  return value instanceof OhMyGameError && (code === undefined || value.code === code);
}
