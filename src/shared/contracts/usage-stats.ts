/**
 * 谈话中使用的智能体：用 OhMyGame 的智能体记录在每次响应中，而每一次请求或轮次记录的智能体和编码智能体，以及时间转折。
 */
export interface UsageTotals {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** 转：一个消息和智能体的作品。 */
  turns: number;
  /** 轮次的时间，留下了长的等待，如等待批准。 */
  durationMs: number;
}

/** 一日用一项目中一模型。 */
export interface UsageRow extends UsageTotals {
  /** 当地历日 `YYYY-MM-DD`。 */
  date: string;
  projectId: string;
  provider: string;
  model: string;
}

export interface UsageStats {
  rows: UsageRow[];
  /** 各行所提及项目的名称。 */
  projects: Array<{ id: string; name: string }>;
  /** 提供商名称现在设置；一个删除的提供商保留其 ID。 */
  providers?: Array<{ id: string; name: string }>;
}

export type UsageRange = "7d" | "30d" | "all";

export interface UsageGroup extends UsageTotals {
  key: string;
  label: string;
  provider?: string;
  /** 取消一个被删除的自定义提供者：它的 ID 对人们毫无意义。 */
  providerName?: string;
}

export interface UsageSummary {
  totals: UsageTotals;
  models: UsageGroup[];
  projects: UsageGroup[];
  /** 以有记号或转折的距离为单位的天数。 */
  activeDays: number;
  /** 连续的几天，直到今天，或者昨天，今天还没有。 */
  currentStreak: number;
  longestStreak: number;
}

export function emptyTotals(): UsageTotals {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    turns: 0,
    durationMs: 0,
  };
}

export function addTotals(
  target: UsageTotals,
  value: UsageTotals,
): UsageTotals {
  target.input += value.input;
  target.output += value.output;
  target.cacheRead += value.cacheRead;
  target.cacheWrite += value.cacheWrite;
  target.turns += value.turns;
  target.durationMs += value.durationMs;
  return target;
}

export function totalTokens(value: UsageTotals): number {
  return value.input + value.output + value.cacheRead + value.cacheWrite;
}

/** 提示符从提供者的缓存中读取，在所有提示符中作为共享。 */
export function cacheHitPercent(value: UsageTotals): number | undefined {
  const prompt = value.input + value.cacheRead + value.cacheWrite;
  return prompt > 0 ? Math.round((value.cacheRead / prompt) * 100) : undefined;
}

/** 当地时区时间的 `YYYY-MM-DD`。 */
export function localDate(time: Date | number): string {
  const date = new Date(time);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** `date` 之后的日历日 `days` (在否定时之前)。 */
export function shiftDate(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  return localDate(new Date(year!, month! - 1, day! + days));
}

/** 第一天范围覆盖，或所有范围覆盖 undefined。 */
export function rangeStart(
  range: UsageRange,
  today: string,
): string | undefined {
  if (range === "7d") return shiftDate(today, -6);
  if (range === "30d") return shiftDate(today, -29);
  return undefined;
}

/** 每天的托盘，跨项目和模型。 */
export function dailyTokens(stats: UsageStats): Map<string, number> {
  const days = new Map<string, number>();
  for (const row of stats.rows)
    days.set(row.date, (days.get(row.date) ?? 0) + totalTokens(row));
  return days;
}

export function summarizeUsage(
  stats: UsageStats,
  range: UsageRange,
  today: string,
): UsageSummary {
  const start = rangeStart(range, today);
  const totals = emptyTotals();
  const models = new Map<string, UsageGroup>();
  const projects = new Map<string, UsageGroup>();
  const names = new Map(
    stats.projects.map((project) => [project.id, project.name]),
  );
  const providerNames = new Map(
    (stats.providers ?? []).map((provider) => [provider.id, provider.name]),
  );
  const activeInRange = new Set<string>();
  for (const row of stats.rows) {
    if ((start && row.date < start) || row.date > today) continue;
    addTotals(totals, row);
    activeInRange.add(row.date);
    const modelKey = `${row.provider}/${row.model}`;
    addTotals(
      models.get(modelKey) ??
        set(models, modelKey, {
          key: modelKey,
          label: row.model,
          provider: row.provider,
          ...providerName(row.provider, providerNames),
          ...emptyTotals(),
        }),
      row,
    );
    addTotals(
      projects.get(row.projectId) ??
        set(projects, row.projectId, {
          key: row.projectId,
          label: names.get(row.projectId) ?? row.projectId,
          ...emptyTotals(),
        }),
      row,
    );
  }
  const byTokens = (a: UsageGroup, b: UsageGroup) =>
    totalTokens(b) - totalTokens(a);
  return {
    totals,
    models: [...models.values()]
      .filter((group) => totalTokens(group) > 0)
      .sort(byTokens),
    projects: [...projects.values()]
      .filter((group) => totalTokens(group) > 0)
      .sort(byTokens),
    activeDays: activeInRange.size,
    ...streaks(new Set(stats.rows.map((row) => row.date)), today),
  };
}

function streaks(
  active: Set<string>,
  today: string,
): { currentStreak: number; longestStreak: number } {
  let longestStreak = 0;
  for (const date of active) {
    if (active.has(shiftDate(date, -1))) continue;
    let length = 1;
    while (active.has(shiftDate(date, length))) length += 1;
    longestStreak = Math.max(longestStreak, length);
  }
  let day = active.has(today) ? today : shiftDate(today, -1);
  let currentStreak = 0;
  while (active.has(day)) {
    currentStreak += 1;
    day = shiftDate(day, -1);
  }
  return { currentStreak, longestStreak };
}

export interface HeatmapCell {
  date: string;
  tokens: number;
  /** 零，无用，然后1-4 依其等级在繁忙的日子。 */
  level: 0 | 1 | 2 | 3 | 4;
  /** 今天之后：画得空虚，所以最后一周保持它的形状。 */
  future: boolean;
}

/**
 * 每周时间最晚，从星期天到星期六，最后一周今天都举行。平级在显示的其他繁忙日中排行前一天；最繁忙的总是4个。
 */
export function usageHeatmap(
  days: ReadonlyMap<string, number>,
  today: string,
  weeks = 53,
): HeatmapCell[][] {
  const [year, month, day] = today.split("-").map(Number);
  const weekday = new Date(year!, month! - 1, day!).getDay();
  const first = shiftDate(today, -(weeks - 1) * 7 - weekday);
  const busy: number[] = [];
  for (let index = 0; index < weeks * 7; index++) {
    const date = shiftDate(first, index);
    const tokens = date <= today ? (days.get(date) ?? 0) : 0;
    if (tokens > 0) busy.push(tokens);
  }
  busy.sort((a, b) => a - b);
  // 一天的排名在繁忙的日子中，所以一个巨大的一天不会平息其余的日子。
  const level = (tokens: number): HeatmapCell["level"] => {
    if (tokens <= 0) return 0;
    if (busy.length < 2) return 4;
    let rank = busy.length - 1;
    while (rank > 0 && busy[rank]! > tokens) rank -= 1;
    return Math.min(
      4,
      1 + Math.floor((rank / (busy.length - 1)) * 4),
    ) as HeatmapCell["level"];
  };
  return Array.from({ length: weeks }, (_, week) =>
    Array.from({ length: 7 }, (_, weekdayIndex) => {
      const date = shiftDate(first, week * 7 + weekdayIndex);
      const future = date > today;
      const tokens = future ? 0 : (days.get(date) ?? 0);
      return { date, tokens, level: level(tokens), future };
    }),
  );
}

/** 编码智能体记录他们的运行时间为提供者；它们的名字是产品名称。 */
const RUNTIME_NAMES: Readonly<Record<string, string>> = {
  "claude-code-cli": "Claude Code",
  "codex-cli": "Codex",
  "opencode-cli": "OpenCode",
};

function providerName(
  id: string,
  names: ReadonlyMap<string, string>,
): { providerName?: string } {
  const name = names.get(id) ?? RUNTIME_NAMES[id];
  if (name) return { providerName: name };
  // 定制提供者的 ID 生成；一旦消失，就没有名字可以显示。
  return id.startsWith("custom-") ? {} : { providerName: id };
}

function set<K, V>(map: Map<K, V>, key: K, value: V): V {
  map.set(key, value);
  return value;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}
