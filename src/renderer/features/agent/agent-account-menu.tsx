import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import type { AccountRuntimeId, AgentAccountProfileStatus } from "@/shared/agent/agent-runtimes.js";
import type { AgentUsageLimit } from "@/shared/contracts/contracts.js";
import { currentUsage, Meter, usageLevel, usageResetLabel, usageWindowLabel } from "./agent-usage.js";
import { Check, ChevronDown, RefreshCw, Settings, UserRound } from "@/renderer/icons.js";
import { t } from "@/renderer/i18n.js";
import { settingsHash } from "@/renderer/app/routes.js";
import { IconButton, Popover } from "@/renderer/ui/index.js";

/** 打开菜单时，多少时间会重新计数每个窗口重排之前剩下的时间。 */
const CLOCK_MS = 30_000;
const CARD_WIDTH = 240;

/** 菜单是狭义的，因此系统账户的名称比设置中的名称要短。 */
function profileName(profile: AgentAccountProfileStatus): string {
  return profile.id === "system" ? t("codingAgents.profileSystemShort") : profile.name;
}

/** 最短的窗口，如5小时的窗口：从轮次到轮次的共享。 */
function shortest(limits: readonly AgentUsageLimit[]): AgentUsageLimit | undefined {
  return limits.reduce<AgentUsageLimit | undefined>((first, limit) => (!first || (limit.windowMinutes ?? Infinity) < (first.windowMinutes ?? Infinity) ? limit : first), undefined);
}

/** 一个小戒指，用窗口的股份填充。 */
function UsageRing({ limit }: { limit: AgentUsageLimit }) {
  const percent = Math.round(limit.usedPercent);
  const length = 2 * Math.PI * 6.5;
  return <svg className={`agent-account-ring${usageLevel(percent)}`} width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
    <circle cx="8" cy="8" r="6.5" />
    {percent > 0 ? <circle cx="8" cy="8" r="6.5" strokeDasharray={`${(length * percent) / 100} ${length}`} transform="rotate(-90 8 8)" /> : null}
  </svg>;
}

/** 每个窗口都使用它的份额，一个栏，以及多久它才重新发行。 */
function UsageWindows({ limits, now }: { limits: readonly AgentUsageLimit[]; now: number }) {
  return <div className="agent-account-windows">
    {limits.map((limit) => {
      const percent = Math.round(limit.usedPercent);
      const reset = usageResetLabel(limit, now);
      return <div className={`agent-account-window${usageLevel(percent)}`} key={limit.id}>
        <span className="agent-account-window-head"><span>{usageWindowLabel(limit)}</span><span>{percent}%</span></span>
        <Meter limit={limit} />
        {reset ? <small>{reset}</small> : null}
      </div>;
    })}
  </div>;
}

/**
 * 聊天头的 Claude 代码和 Codex 的账户菜单：每个账户每个配额窗口都有环，并且其最短的窗口份额。爱或聚焦一个账户显示其窗口，当它们重置在菜单旁边时，人可以移动到一个有房间的账户。
 */
export function AgentAccountMenu({ runtime, profiles, value, disabled, onChange, onRefresh }: {
  runtime: AccountRuntimeId;
  profiles: readonly AgentAccountProfileStatus[];
  value: string;
  disabled: boolean;
  onChange: (profileId: string) => void;
  /** 再次检查每个账户；新列表通过 `profiles` 到达。 */
  onRefresh: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(Date.now);
  const [refreshing, setRefreshing] = useState(false);
  const [peek, setPeek] = useState<{ id: string; style: CSSProperties }>();
  const trigger = useRef<HTMLButtonElement>(null);
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) { setPeek(undefined); return; }
    setNow(Date.now());
    const clock = window.setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => window.clearInterval(clock);
  }, [open]);

  // 一张有多个窗口的卡一旦知道高度后，就会向上移动，留在屏幕上。
  useLayoutEffect(() => {
    const height = card.current?.offsetHeight;
    const top = Number(peek?.style.top);
    if (!peek || !height || top + height <= window.innerHeight - 8) return;
    setPeek({ ...peek, style: { ...peek.style, top: Math.max(8, window.innerHeight - 8 - height) } });
  }, [peek]);

  const selected = profiles.find((profile) => profile.id === value) ?? profiles[0];
  if (!selected) return null;
  const agent = runtime === "codex-cli" ? "Codex" : "Claude Code";
  const label = t("codingAgents.chatProfile", { name: agent });
  const limitsOf = (profile: AgentAccountProfileStatus) => (profile.limits ?? []).map((limit) => currentUsage(limit, now));
  const first = shortest(limitsOf(selected));
  const firstPercent = first ? Math.round(first.usedPercent) : undefined;
  const peeked = peek && profiles.find((profile) => profile.id === peek.id);

  /** 菜单外，与行平齐：在合适时在右侧，否则在左侧。 */
  function showPeek(profile: AgentAccountProfileStatus, row: HTMLElement) {
    if (!profile.limits?.length) { setPeek(undefined); return; }
    const menu = row.closest(".agent-account-menu")!.getBoundingClientRect();
    const at = row.getBoundingClientRect();
    const left = menu.right + 6 + CARD_WIDTH <= window.innerWidth - 8 ? menu.right + 6 : Math.max(8, menu.left - 6 - CARD_WIDTH);
    setPeek({ id: profile.id, style: { top: Math.max(8, at.top - 8), left, width: CARD_WIDTH } });
  }

  return <>
    <button ref={trigger} type="button" className="agent-account-trigger" disabled={disabled} aria-haspopup="dialog" aria-expanded={open}
      aria-label={`${label}: ${profileName(selected)}`} title={selected.auth.account ?? profileName(selected)} onClick={() => setOpen(!open)}>
      <UserRound size="sm" aria-hidden="true" />
      <span className="agent-account-trigger-name">{profileName(selected)}</span>
      {firstPercent !== undefined ? <span className={`agent-account-trigger-usage${usageLevel(firstPercent)}`}>{firstPercent}%</span> : null}
      <ChevronDown size="xs" aria-hidden="true" />
    </button>
    <Popover open={open} onClose={() => setOpen(false)} anchor={trigger} placement="bottom-end" className="agent-account-menu" label={label}>
      <div className="agent-account-heading">
        <span>{t("codingAgents.accountList")}</span>
        <IconButton size="sm" label={t("codingAgents.accountManage")} onClick={() => { setOpen(false); window.location.hash = settingsHash("agents", runtime); }}>
          <Settings size="sm" />
        </IconButton>
        <IconButton size="sm" label={t("codingAgents.profileRecheck")} disabled={refreshing} onClick={() => {
          setRefreshing(true);
          void onRefresh().finally(() => setRefreshing(false));
        }}><RefreshCw size="sm" className={refreshing ? "spin" : undefined} /></IconButton>
      </div>
      <div className="agent-account-list" role="radiogroup" aria-label={label} onPointerLeave={() => setPeek(undefined)}>
        {profiles.map((profile) => {
          const limits = limitsOf(profile);
          const window_ = shortest(limits);
          const percent = window_ ? Math.round(window_.usedPercent) : undefined;
          const active = profile.id === selected.id;
          return <button type="button" role="radio" aria-checked={active} key={profile.id} className="agent-account-row" disabled={disabled}
            onPointerEnter={(event) => showPeek(profile, event.currentTarget)} onFocus={(event) => showPeek(profile, event.currentTarget)}
            onBlur={() => setPeek(undefined)}
            onClick={() => { setOpen(false); if (!active) onChange(profile.id); }}>
            <span className="agent-account-row-text">
              <span>{profileName(profile)}</span>
              <small>{profile.auth.account ?? (profile.auth.status === "signed-out" ? t("codingAgents.signedOut") : "")}</small>
            </span>
            {percent !== undefined ? <span className={`agent-account-row-usage${usageLevel(percent)}`}>{percent}%</span> : null}
            {limits.length ? <span className="agent-account-rings">{limits.slice(0, 2).map((limit) => <UsageRing key={limit.id} limit={limit} />)}</span> : null}
            <span className="agent-account-check">{active ? <Check size="sm" /> : null}</span>
          </button>;
        })}
      </div>
    </Popover>
    {open && peeked ? createPortal(<div ref={card} className="agent-account-peek" style={peek.style} role="tooltip" data-native-preview-overlay>
      <strong>{peeked.auth.account ?? profileName(peeked)}</strong>
      <UsageWindows limits={limitsOf(peeked)} now={now} />
    </div>, document.body) : null}
  </>;
}
