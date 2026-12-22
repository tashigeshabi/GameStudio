import { useState } from "react";
import type { ProjectAssetFilters, BrowsableAsset } from "./asset-browser.js";
import { ASSET_SORTS, type AssetPeriod, type AssetSort } from "./asset-sort.js";
import { t } from "@/renderer/i18n.js";
import { Select } from "@/renderer/ui/index.js";

/** 列表的顺序是此设备上的最后排序。 */
export function useAssetSort(storageKey: string): readonly [AssetSort, (sort: AssetSort) => void] {
  const [sort, setSort] = useState<AssetSort>(() => {
    try {
      const stored = localStorage.getItem(storageKey) as AssetSort | null;
      return stored && ASSET_SORTS.includes(stored) ? stored : "newest";
    } catch { return "newest"; }
  });
  const choose = (next: AssetSort) => {
    setSort(next);
    try { localStorage.setItem(storageKey, next); } catch { /* 排序仍然有效，没有存储。 */ }
  };
  return [sort, choose] as const;
}

export function AssetSortSelect({ value, onChange }: { value: AssetSort; onChange: (sort: AssetSort) => void }) {
  return <span className="library-filter-sort"><Select size="sm" label={t("libraryFilters.sort")} value={value} onChange={onChange} options={ASSET_SORTS.map((sort) => ({ value: sort, label: t(`libraryFilters.sortBy.${sort}`) }))} /></span>;
}

export function AssetPeriodSelect({ label, value = "all", onChange }: { label: string; value?: AssetPeriod; onChange: (period: AssetPeriod) => void }) {
  return <Select size="sm" label={label} value={value} onChange={onChange} options={[
    { value: "all", label: t("libraryFilters.anyTime") },
    { value: "today", label: t("libraryFilters.today") },
    { value: "week", label: t("libraryFilters.pastWeek") },
    { value: "month", label: t("libraryFilters.pastMonth") },
  ]} />;
}

/**
 * 项目的素材面板源、 使用和时间过滤器，放在类型标签的旁边。只有当素材有差异，或者一个被设定时，才会显示源和使用，所以过滤器从来不是禁用。
 */
export function ProjectAssetFilterRow({ assets, filters, onChange }: {
  assets: readonly BrowsableAsset[];
  filters: ProjectAssetFilters;
  onChange: (filters: ProjectAssetFilters) => void;
}) {
  const sources = new Set(assets.map((asset) => asset.origin ?? "workspace")).size > 1 || (filters.origin ?? "all") !== "all";
  const uses = new Set(assets.map((asset) => asset.purpose ?? "asset")).size > 1 || (filters.purpose ?? "all") !== "all";
  return <>
    {sources ? <Select size="sm" label={t("libraryFilters.source")} value={filters.origin ?? "all"} onChange={(origin) => onChange({ ...filters, origin })} options={[
      { value: "all", label: t("libraryFilters.allSources") },
      { value: "generated", label: t("libraryFilters.generated") },
      { value: "uploaded", label: t("libraryFilters.uploaded") },
      { value: "workspace", label: t("libraryFilters.projectFiles") },
      ...(assets.some((asset) => asset.origin === "builtin") ? [{ value: "builtin" as const, label: t("libraryFilters.builtIn") }] : []),
    ]} /> : null}
    {uses ? <Select size="sm" label={t("libraryFilters.use")} value={filters.purpose ?? "all"} onChange={(purpose) => onChange({ ...filters, purpose })} options={[
      { value: "all", label: t("libraryFilters.allUses") },
      { value: "asset", label: t("libraryFilters.assets") },
      { value: "reference", label: t("libraryFilters.references") },
    ]} /> : null}
    <AssetPeriodSelect label={t("libraryFilters.modified")} value={filters.period} onChange={(period) => onChange({ ...filters, period })} />
  </>;
}
