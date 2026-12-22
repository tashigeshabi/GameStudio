import { useNearViewport } from "@/renderer/features/asset/asset-gallery.js";
import { useListPage } from "@/renderer/hooks/use-list-page.js";
import { language, t } from "@/renderer/i18n.js";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { CommunityGame } from "@/shared/contracts/contracts.js";
import type { CommunityGameStats } from "@/shared/contracts/publish-v1.js";
import { ApiError, getExploreGameCover, setCommunityLike } from "@/renderer/api/api.js";
import { useAuth } from "@/renderer/features/auth/auth.js";
import { Eye, Gamepad2, Heart, Spinner } from "@/renderer/icons.js";
import { communityProfileHash } from "@/renderer/app/routes.js";
import { Button, Skeleton } from "@/renderer/ui/index.js";
import { UserAvatar } from "@/renderer/features/auth/user-avatar.js";
import "./community.css";

export function GameGrid<T extends CommunityGame>({
  games,
  onOpen,
  accessToken,
  onStatsChange,
  keepPageAs,
  owned,
}: {
  games: T[];
  onOpen: (game: T) => void;
  accessToken?: string;
  onStatsChange?: (gameId: string, stats: CommunityGameStats) => void;
  /** 保留显示的牌数，用于恢复其卷轴的页面。 */
  keepPageAs?: string;
  /** 创作者自己的游戏：每张卡片都会日期游戏并持有这些动作。 */
  owned?: (game: T) => ReactNode;
}) {
  const page = useListPage(games.length, keepPageAs);
  return (
    <><div className="community-grid">
      {games.slice(0, page.limit).map((game) => (
        <GameTile
          key={game.id}
          game={game}
          onOpen={() => onOpen(game)}
          accessToken={accessToken}
          onStatsChange={onStatsChange}
          actions={owned?.(game)}
        />
      ))}
    </div>{page.next}</>
  );
}

/** 牌的形状在第一批列表加载时，因此网格到达时不会跳动。 */
export function GameGridSkeleton({ label, count = 8 }: { label: string; count?: number }) {
  return (
    <div className="community-grid" aria-busy="true" aria-label={label}>
      {Array.from({ length: count }, (_, index) => (
        <div className="community-card community-card-skeleton" key={index}>
          <Skeleton height="auto" radius={10} />
          <Skeleton width="62%" height={14} />
          <Skeleton width="38%" />
        </div>
      ))}
    </div>
  );
}

/**
 * 封面卡：封面为卡，文字坐其下。
 * 标题按钮覆盖整张卡片，打开游戏的页面，游戏开始地；创建者和类似者可以点击它上方。
 * 创作者自己的卡片写游戏出版时，并持有其动作，而不是他们的名字。
 */
export function GameTile({
  game,
  onOpen,
  accessToken,
  onStatsChange,
  actions,
}: {
  game: CommunityGame;
  onOpen: () => void;
  accessToken?: string;
  onStatsChange?: (gameId: string, stats: CommunityGameStats) => void;
  actions?: ReactNode;
}) {
  const [tile, visible] = useNearViewport<HTMLElement>();
  const coverUrl = useGameCover(game, accessToken, visible);
  return (
    <article ref={tile} className="community-card">
      {coverUrl ? (
        <img
          className="community-card-cover"
          src={coverUrl}
          alt=""
          loading="lazy"
        />
      ) : (
        <span className="community-card-cover is-empty" aria-hidden="true">
          <Gamepad2 size={28} />
        </span>
      )}
      <h2 className="community-card-title">
        <button
          className="community-card-open"
          type="button"
          title={game.description || game.title}
          onClick={onOpen}
        >
          {game.title}
        </button>
      </h2>
      <div className="community-card-meta">
        {actions ? <span className="community-card-date">{publishedDay(game.publishedAt)}</span> : <CreatorLink author={game.author} />}
        <GameStats
          game={game}
          onChange={
            onStatsChange ? (stats) => onStatsChange(game.id, stats) : undefined
          }
        />
        {actions}
      </div>
    </article>
  );
}

export function CreatorLink({
  author,
  size = "sm",
}: {
  author: CommunityGame["author"];
  size?: "sm" | "md";
}) {
  return (
    <a
      className={`community-creator community-creator-${size}`}
      href={communityProfileHash(author.id)}
      aria-label={t("community.viewProfile", { name: author.displayName })}
    >
      <UserAvatar
        className="community-avatar"
        name={author.displayName}
        avatarUrl={author.avatarUrl}
      />
      <span>{author.displayName}</span>
    </a>
  );
}

/**
 * 视图和喜欢。牌作为小数显示；游戏页面显示类似值作为Share旁边的按钮。
 */
export function GameStats({
  game,
  onChange,
  variant = "card",
}: {
  game: CommunityGame;
  onChange?: (stats: CommunityGameStats) => void;
  variant?: "card" | "page";
}) {
  const auth = useAuth();
  const userId =
    auth.state.status === "signed-in" ? auth.state.user.id : undefined;
  const currentIdentity = useRef({ gameId: game.id, userId });
  if (
    currentIdentity.current.gameId !== game.id ||
    currentIdentity.current.userId !== userId
  ) {
    currentIdentity.current = { gameId: game.id, userId };
  }
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const stats = game.stats;
  const currentStats = useRef(stats);
  currentStats.current = stats;
  const statsIdentity = useRef({ stats, userId });
  if (statsIdentity.current.stats !== stats)
    statsIdentity.current = { stats, userId };
  const liked = Boolean(
    statsIdentity.current.userId === userId && stats?.liked,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    setError(undefined);
  }, [game.id, userId]);

  const likeDisabled = busy || !stats || auth.state.status === "loading";
  async function like() {
    if (likeDisabled || !onChange) return;
    if (!userId) return auth.openSignIn();
    setBusy(true);
    setError(undefined);
    const identity = currentIdentity.current;
    const isCurrent = () =>
      mounted.current && currentIdentity.current === identity;
    try {
      const token = await auth.requestAccessToken();
      if (!token || !isCurrent()) return;
      const next = await setCommunityLike(game.id, token, !liked);
      // 当类似回应省略时，保留游戏的评论计数。
      if (isCurrent())
        onChange({
          ...currentStats.current,
          ...next,
          viewCount: Math.max(
            next.viewCount,
            currentStats.current?.viewCount ?? 0,
          ),
        });
    } catch (cause) {
      if (isCurrent())
        setError(
          cause instanceof ApiError && cause.status === 429
            ? t("community.likeRateLimited")
            : cause instanceof ApiError && cause.status === 503
              ? t("community.likeUnavailable")
              : cause instanceof Error
                ? cause.message
                : String(cause),
        );
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  const viewCount = stats?.viewCount;
  const viewLabel =
    viewCount !== undefined
      ? t("community.views", { count: viewCount })
      : t("community.viewCountUnavailable");
  const likes = stats ? compactCount(stats.likeCount) : "—";
  const likeLabel = stats
    ? t("community.likes", { count: stats.likeCount })
    : t("community.likesUnavailable");
  const likeIcon = busy ? (
    <Spinner size="sm" />
  ) : (
    <Heart size="sm" />
  );
  const likeProps = {
    onClick: () => void like(),
    disabled: likeDisabled,
    "aria-pressed": liked,
    "aria-label": t(liked ? "community.unlikeGame" : "community.likeGame", {
      title: game.title,
    }),
    title: likeLabel,
  };
  const canLike = onChange && game.listingStatus !== "unlisted";
  return (
    <div className={`community-stats community-stats-${variant}`}>
      <span
        className="community-count"
        aria-label={viewLabel}
        title={viewLabel}
      >
        <Eye size="sm" />
        {/* 眼睛说数字算什么，像卡片上一样；标签上写着词。 */}
        {viewCount !== undefined ? compactCount(viewCount) : "—"}
      </span>
      {canLike && variant === "page" ? (
        <Button
          variant="ghost"
          className={liked ? "is-liked" : undefined}
          icon={likeIcon}
          {...likeProps}
        >
          {likes}
        </Button>
      ) : canLike ? (
        <button
          type="button"
          className={`community-count community-like${liked ? " is-liked" : ""}`}
          {...likeProps}
        >
          {likeIcon}
          {likes}
        </button>
      ) : (
        <span
          className="community-count"
          aria-label={likeLabel}
          title={likeLabel}
        >
          <Heart size="sm" />
          {likes}
        </span>
      )}
      {error ? (
        <span className="community-stats-error" role="alert">
          {error}
        </span>
      ) : null}
    </div>
  );
}

/**
 * `near` 门只读守护进程；主机封面是浏览器懒散地加载并保持缓存的平面图像，因此再次显示的列表立即有它的封面。
 */
export function useGameCover(
  game: CommunityGame | undefined,
  accessToken?: string,
  near = true,
): string | undefined {
  const [url, setUrl] = useState<string>();
  // 主机封面直播在游戏域的边缘缓存上，就像游戏本身一样；只有本地调试发布时的回路封面仍然通过守护进程。
  const direct =
    game?.coverUrl && isHttpsUrl(game.coverUrl) ? game.coverUrl : undefined;
  useEffect(() => {
    let active = true;
    let objectUrl: string | undefined;
    setUrl(undefined);
    if (!game?.coverUrl || direct || !near) return;
    void getExploreGameCover(game.id, game.deploymentId, accessToken)
      .then((cover) => {
        if (!active || !cover) return;
        objectUrl = URL.createObjectURL(cover);
        setUrl(objectUrl);
      })
      .catch(() => undefined);
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [game?.coverUrl, game?.deploymentId, game?.id, accessToken, direct, near]);
  return direct ?? url;
}

function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

/** 游戏出版的当天，如其页面和创作者自己的卡片所显示的那样。 */
export function publishedDay(value: string): string {
  return new Intl.DateTimeFormat(language, { dateStyle: "medium" }).format(new Date(value));
}

export function compactCount(count: number): string {
  return new Intl.NumberFormat(language, {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(count);
}
