import type { ReactNode } from "react";
import { t } from "@/renderer/i18n.js";
import type { CommunityGame } from "@/shared/contracts/contracts.js";
import { FilterChips, SearchInput, Select } from "@/renderer/ui/index.js";

export interface CommunityFilters {
  search: string;
  sort: "latest" | "views" | "likes";
  period: "all" | "week" | "month";
}

export const DEFAULT_COMMUNITY_FILTERS: CommunityFilters = {
  search: "",
  sort: "latest",
  period: "all",
};

export function filterCommunityGames<T extends CommunityGame>(
  games: T[],
  filters: CommunityFilters,
  now = Date.now(),
): T[] {
  const query = filters.search.trim().toLocaleLowerCase();
  const since =
    filters.period === "all"
      ? -Infinity
      : now - (filters.period === "week" ? 7 : 30) * 86400000;
  return games
    .filter(
      (game) =>
        `${game.title} ${game.description} ${game.author.displayName}`
          .toLocaleLowerCase()
          .includes(query) &&
        Date.parse(game.firstListedAt ?? game.publishedAt) >= since,
    )
    .sort((a, b) => {
      const metric =
        filters.sort === "views"
          ? (b.stats?.viewCount ?? -1) - (a.stats?.viewCount ?? -1)
          : filters.sort === "likes"
            ? (b.stats?.likeCount ?? -1) - (a.stats?.likeCount ?? -1)
            : 0;
      return (
        metric ||
        (b.firstListedAt ?? b.publishedAt).localeCompare(
          a.firstListedAt ?? a.publishedAt,
        ) ||
        b.id.localeCompare(a.id)
      );
    });
}

/**
 * 排序芯片、 重置和周期菜单。搜索框坐落在页面标题行中； `search` 则在本行末尾添加一个。
 */
export function CommunityToolbar({
  value,
  onChange,
  count,
  children,
}: {
  value: CommunityFilters;
  onChange: (filters: CommunityFilters) => void;
  /** 过滤器离开多少游戏，宣布用于筛选读者。 */
  count?: number;
  /** 页面的搜索与动作，在过滤器之后。 */
  children?: ReactNode;
}) {
  return (
    <div className="community-filters">
      <FilterChips<CommunityFilters["sort"]>
        label={t("community.sortBy")}
        value={[value.sort]}
        onChange={(sorts) =>
          onChange({
            ...value,
            sort: sorts.find((sort) => sort !== value.sort) ?? value.sort,
          })
        }
        options={[
          { value: "latest", label: t("community.latestListed") },
          { value: "views", label: t("community.mostViewed") },
          { value: "likes", label: t("community.mostLiked") },
        ]}
      />
      {count !== undefined ? (
        // 读出时，过滤器会改变；网格本身显示有多少个。
        <span className="visually-hidden" role="status">
          {t("community.gameCount", { count })}
        </span>
      ) : null}
      {/* 时间，搜索和行动保持同步，因此它们作为一个整体移动到下一行。 */}
      <div className="community-filters-end">
        <Select<CommunityFilters["period"]>
          label={t("community.firstListed")}
          value={value.period}
          onChange={(period) => onChange({ ...value, period })}
          options={[
            { value: "all", label: t("community.anyTime") },
            { value: "week", label: t("community.pastWeek") },
            { value: "month", label: t("community.pastMonth") },
          ]}
        />
        {children}
      </div>
    </div>
  );
}

export function CommunitySearch({
  value,
  onChange,
  placeholder = t("community.searchPlaceholder"),
}: {
  value: CommunityFilters;
  onChange: (filters: CommunityFilters) => void;
  placeholder?: string;
}) {
  return (
    <SearchInput
      value={value.search}
      onChange={(search) => onChange({ ...value, search })}
      label={t("community.search")}
      placeholder={placeholder}
    />
  );
}
