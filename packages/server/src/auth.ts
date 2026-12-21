import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { normalizeDisplayName } from "@ohmygame/game-sdk/protocol";
import type { KeyObject } from "node:crypto";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { gameTokenAudience } from "@ohmygame/game-sdk/account-protocol";
import type { MultiplayerManifestConfig } from "@ohmygame/game-sdk/protocol";

export interface MultiplayerIdentity {
  userId: string;
  kind: "account" | "guest";
  /** 账户的显示名称，从其游戏代号。 */
  name?: string;
}
/** 客符何许时有效。 */
export const GUEST_TOKEN_MS = 24 * 60 * 60 * 1000;
/** 客人的标志到期后多久，仍可续作同一位客人。 */
export const GUEST_RENEWAL_MS = 30 * 24 * 60 * 60 * 1000;
export interface MultiplayerAuthOptions {
  guestSecret: string;
  /**
   * 那个..。 OhMyGame 用于签名游戏符号的账户服务，例如 https://api.ohmygame.ai. 没有它，服务只接收客人。 docs/game-sign-in.md.
   */
  accountIssuer?: string;
  /** 签名测试键；默认为发行 / v1/game-auth/jwks.json. */
  accountKeys?: JWTVerifyGetKey;
  /**
   * 本地开发：本服务自身测试账户服务的关键，其标志在测试玩家中签注到每个本地游戏。See local-accounts.ts。
   */
  localAccountKey?: KeyObject;
}

/** 本地测试账号代号的观众：任何本地服务上的游戏。 */
export const LOCAL_ACCOUNT_AUDIENCE = "ohmygame:game:local";

export class MultiplayerAuth {
  private readonly issuer?: string;
  private readonly keys?: JWTVerifyGetKey;

  constructor(private readonly options: MultiplayerAuthOptions) {
    if (Buffer.byteLength(options.guestSecret) < 32)
      throw new Error(
        "MULTIPLAYER_GUEST_SECRET must contain at least 32 bytes.",
      );
    if (options.accountIssuer) {
      this.issuer = options.accountIssuer.replace(/\/+$/, "");
      if (new URL(this.issuer).protocol !== "https:" && !options.accountKeys)
        throw new Error("The account issuer must use HTTPS.");
      this.keys = options.accountKeys ?? createRemoteJWKSet(new URL(`${this.issuer}/v1/game-auth/jwks.json`));
    }
  }
  /**
   * 新的嘉宾，或之前的同名嘉宾是本服务中一个在 GUEST_RENEWAL_MS 前未过期的嘉宾代号，所以返来嘉宾保留他们的储蓄和分数。
   */
  issueGuest(previous?: string): { token: string; expiresAt: number } {
    const now = Date.now();
    const expiresAt = now + GUEST_TOKEN_MS;
    const known = previous ? this.readGuest(previous) : undefined;
    const id = known && known.expiresAt + GUEST_RENEWAL_MS > now ? known.id : randomUUID();
    const payload = Buffer.from(
      JSON.stringify({ id, expiresAt }),
    ).toString("base64url");
    return {
      token: `guest.${payload}.${this.sign(payload).toString("base64url")}`,
      expiresAt,
    };
  }
  /** 玩家为这个部署的代号：客人，或本游戏的账户签名。 */
  async authenticate(
    token: string | undefined,
    config: Pick<MultiplayerManifestConfig, "authPolicy" | "gameId">,
  ): Promise<MultiplayerIdentity> {
    const policy = config.authPolicy;
    if (!token || token.length > 10_000)
      throw new Error("A valid player token is required.");
    if (token.startsWith("guest.")) {
      if (policy === "account-required")
        throw new Error("Account sign-in is required.");
      const claims = this.readGuest(token);
      if (!claims || claims.expiresAt <= Date.now())
        throw new Error("The guest token is invalid or expired.");
      return { kind: "guest", userId: `guest:${claims.id}` };
    }
    if (policy === "anonymous")
      throw new Error("This game only accepts guests.");
    const local = this.options.localAccountKey && await this.localAccount(token);
    if (local) return local;
    if (!this.issuer || !this.keys)
      throw new Error("OhMyGame accounts are not configured on the multiplayer service.");
    // 游戏代号由账户服务署为一款游戏签名；部署的 gameId 就是该游戏。
    try {
      const { payload } = await jwtVerify(token, this.keys, {
        issuer: this.issuer,
        audience: gameTokenAudience(config.gameId),
        algorithms: ["ES256"],
        requiredClaims: ["sub", "exp"],
      });
      if (typeof payload.sub !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(payload.sub)) throw new Error();
      return {
        kind: "account",
        userId: `account:${payload.sub}`,
        ...(typeof payload.name === "string" ? { name: normalizeDisplayName(payload.name) } : {}),
      };
    } catch {
      throw new Error("The account token is invalid, expired or for another game.");
    }
  }
  /**
   * 嘉宾的玩家 ID 有一个符号名称，而该嘉宾仍然可以续约：他们的数据会停留那么长时间，所以玩家在一段时间后会签入，保留下来。
   */
  renewableGuest(token: string): string | undefined {
    const claims = this.readGuest(token);
    return claims && claims.expiresAt + GUEST_RENEWAL_MS > Date.now() ? `guest:${claims.id}` : undefined;
  }
  /** 测试玩家来自此服务的本地账户服务，当符是一。 */
  private async localAccount(token: string): Promise<MultiplayerIdentity | undefined> {
    try {
      const { payload } = await jwtVerify(token, this.options.localAccountKey!, {
        audience: LOCAL_ACCOUNT_AUDIENCE,
        algorithms: ["ES256"],
        requiredClaims: ["sub", "exp"],
      });
      if (typeof payload.sub !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(payload.sub)) return undefined;
      return {
        kind: "account",
        userId: `account:${payload.sub}`,
        ...(typeof payload.name === "string" ? { name: normalizeDisplayName(payload.name) } : {}),
      };
    } catch {
      return undefined;
    }
  }
  /** 客服签了字后，是否过期，即为客服的债权。 */
  private readGuest(token: string): { id: string; expiresAt: number } | undefined {
    if (token.length > 10_000 || !token.startsWith("guest.")) return undefined;
    const [, payload, signature, extra] = token.split(".");
    try {
      if (!payload || !signature || extra !== undefined) return undefined;
      const actual = Buffer.from(signature, "base64url");
      const expected = this.sign(payload);
      if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return undefined;
      const claims = JSON.parse(Buffer.from(payload, "base64url").toString()) as { id?: unknown; expiresAt?: unknown };
      return typeof claims.id === "string" && typeof claims.expiresAt === "number"
        ? { id: claims.id, expiresAt: claims.expiresAt }
        : undefined;
    } catch {
      return undefined;
    }
  }
  private sign(value: string): Buffer {
    return createHmac("sha256", this.options.guestSecret)
      .update(value)
      .digest();
  }
}
