import type { AgentUsageLimit } from "@/shared/contracts/contracts.js";
import { t } from "@/renderer/i18n.js";

/** 属于账户主要配额的巴克特斯；其他如模特自己的，则被命名。 */
const MAIN_BUCKETS = new Set(["codex", "claude"]);

/** "5小时"，"周礼"：配额窗口的封面，从其长度来看。 */
export function usageWindowLabel(limit: AgentUsageLimit): string {
  const minutes = limit.windowMinutes;
  const window =
    minutes === undefined || minutes <= 0
      ? t("agentUsage.window")
      : minutes === 7 * 24 * 60
        ? t("agentUsage.weekly")
        : minutes === 24 * 60
          ? t("agentUsage.daily")
          : minutes % (24 * 60) === 0
            ? t("agentUsage.days", { count: minutes / (24 * 60) })
            : minutes % 60 === 0
              ? t("agentUsage.hours", { count: minutes / 60 })
              : t("agentUsage.minutes", { count: minutes });
  const bucket = limit.id.split("/")[0] ?? "";
  return bucket && !MAIN_BUCKETS.has(bucket) ? `${bucket} · ${window}` : window;
}

/** 一个重新设定的时间已经过去窗口被清空；其上份报告已经过时。 */
function wasReset(limit: AgentUsageLimit, now: number): boolean {
  return limit.resetsAt !== undefined && limit.resetsAt * 1000 <= now;
}

/** 目前的极限：一个重新设置的窗口计为空。 */
export function currentUsage(limit: AgentUsageLimit, now: number): AgentUsageLimit {
  return wasReset(limit, now) ? { ...limit, usedPercent: 0 } : limit;
}

/** "Resets in 2h 27m"：要多久才能有窗空，到分钟。 */
export function usageResetLabel(limit: AgentUsageLimit, now: number): string | undefined {
  if (limit.resetsAt === undefined) return undefined;
  if (wasReset(limit, now)) return t("agentUsage.wasReset");
  const minutes = Math.max(1, Math.ceil((limit.resetsAt * 1000 - now) / 60_000));
  const days = Math.floor(minutes / (24 * 60));
  const hours = Math.floor((minutes % (24 * 60)) / 60);
  const rest = minutes % 60;
  const time = days ? `${days}d ${hours}h` : hours ? `${hours}h ${rest}m` : `${rest}m`;
  return t("agentUsage.resetsIn", { time });
}

/** 接近极限的"是警告" 和"是危险"，对于一个测量的阶级。 */
export function usageLevel(percent: number): string {
  return percent >= 95 ? " is-danger" : percent >= 80 ? " is-warning" : "";
}

export function Meter({ limit }: { limit: AgentUsageLimit }) {
  const percent = Math.round(limit.usedPercent);
  return (
    <span
      className={`cloud-quota-meter agent-usage-meter${usageLevel(percent)}`}
      role="meter"
      aria-label={usageWindowLabel(limit)}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      aria-valuetext={t("agentUsage.used", { percent })}
    >
      <span style={{ width: `${percent}%` }} />
    </span>
  );
}

/** 智能体列表中一行中的配额窗口：一个短标签，一个栏和使用的共享。 */
export function AgentUsageInline({
  limits,
  now = Date.now(),
  compact = false,
}: {
  limits: readonly AgentUsageLimit[];
  now?: number;
  /** 保留窄菜单数字；整个窗口解释悬浮时使用的共享。 */
  compact?: boolean;
}) {
  return (
    <span className="agent-usage-inline">
      {limits.map((reported) => {
        const limit = currentUsage(reported, now);
        const window = usageWindowLabel(limit);
        const percent = Math.round(limit.usedPercent);
        const used = t("agentUsage.used", { percent });
        return (
          <span key={limit.id} title={compact ? [window, used, usageResetLabel(limit, now)].filter(Boolean).join(" · ") : undefined}>
            <small>{window}</small>
            <Meter limit={limit} />
            <small>{compact ? `${percent}%` : used}</small>
          </span>
        );
      })}
    </span>
  );
}

/** 智能体细节页面上的配额窗口，以及每次重播时的窗口。 */
export function AgentUsageDetails({
  limits,
  now = Date.now(),
}: {
  limits: readonly AgentUsageLimit[];
  now?: number;
}) {
  return (
    <div className="cloud-quota-details">
      {limits.map((reported) => {
        const limit = currentUsage(reported, now);
        return (
          <div className="cloud-quota-row" key={limit.id}>
            <div className="cloud-quota-row-heading">
              <span>{usageWindowLabel(limit)}</span>
              <span>
                {t("agentUsage.used", {
                  percent: Math.round(limit.usedPercent),
                })}
              </span>
            </div>
            <Meter limit={limit} />
            {limit.resetsAt !== undefined ? (
              <p className="cloud-quota-note">
                {wasReset(limit, now)
                  ? t("agentUsage.wasReset")
                  : t("agentUsage.resets", {
                      time: new Date(limit.resetsAt * 1000).toLocaleString(
                        undefined,
                        {
                          month: "short",
                          day: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                        },
                      ),
                    })}
              </p>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
