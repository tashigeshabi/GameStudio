import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { ChevronDown, Maximize, MessageCircle } from "@/renderer/icons.js";
import { park, place } from "@/renderer/layouts/panel-layout.js";
import { IconButton } from "@/renderer/ui/index.js";
import { t } from "@/renderer/i18n.js";
import "./floating-chat.css";

/** 翻转浮动栏显示最多高于其作曲家；聊天面板有其余部分。 */
const SHOWN = 3;

type Offset = { x: number; y: number };

// 浮点命令栏，在聊天面板关闭时，位于中间区域。旋转从上面堆放，所以转动的进展会把线程推向上方，而不是隐蔽。它拖着顶端，折叠到一个药丸上，这样它不会覆盖画布，打开聊天面板。
export function FloatingChat({ turnCount, thread, running, attention, onExpand, input }: {
  /** 对话的转动到现在为止；只有酒吧之后的节目才开放。 */
  turnCount: number;
  /** `since` 的转动，如聊天板显示。 */
  thread: (since: number) => ReactNode;
  running: boolean;
  /** 某事等待着一个答案，比如批准；酒吧为此展开。 */
  attention: boolean;
  onExpand: () => void;
  /**
   * 作曲家和等待答案的牌，在别处制作成这个节点；栏杆握着，折叠也一样，所以没有打字或挑字的牌丢失。
   */
  input: HTMLElement;
}) {
  const root = useRef<HTMLDivElement>(null);
  const holder = useRef<HTMLDivElement>(null);
  const threadRef = useRef<HTMLDivElement>(null);
  const [opened, setOpened] = useState(turnCount);
  const [folded, setFolded] = useState(false);
  const [offset, setOffset] = useState<Offset>({ x: 0, y: 0 });
  const latestOffset = useRef(offset);
  latestOffset.current = offset;
  const drag = useRef<{ x: number; y: number; from: Offset }>(undefined);
  // 回到更早的轮次后酒吧的线就在那里开始。
  if (turnCount < opened) setOpened(turnCount);
  const since = Math.max(Math.min(opened, turnCount), turnCount - SHOWN);
  const shown = !folded && turnCount > since;

  useLayoutEffect(() => {
    if (holder.current) place(holder.current, input);
    return () => park(input);
  }, [input]);

  useEffect(() => { if (attention) setFolded(false); }, [attention]);

  // 最新轮次时会一直看在眼里。
  useEffect(() => {
    const element = threadRef.current;
    if (!element) return;
    const follow = () => element.scrollTo({ top: element.scrollHeight });
    follow();
    const observer = new MutationObserver(follow);
    observer.observe(element, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, [shown]);

  // 将酒吧保留在它漂浮的区域，无论它被拖到哪里。
  function clamp(wanted: Offset): Offset {
    const box = root.current?.getBoundingClientRect();
    const area = root.current?.parentElement?.getBoundingClientRect();
    if (!box || !area) return wanted;
    const current = latestOffset.current;
    // 酒吧的休息场所，没有抵消，就决定了它能走多远。
    const restLeft = box.left - current.x;
    const restTop = box.top - current.y;
    return {
      x: Math.min(Math.max(wanted.x, area.left + 8 - restLeft), area.right - 8 - box.width - restLeft),
      y: Math.min(Math.max(wanted.y, area.top + 8 - restTop), area.bottom - 8 - box.height - restTop),
    };
  }

  // 底部休息时，它会告诉这个区域它需要多少房间，所以一个板底工具栏会移动到上面。拖走，它不需要，随着轮次的到来，它会生长在区域内部。
  const resting = offset.x === 0 && offset.y === 0;
  useEffect(() => {
    const element = root.current;
    const area = element?.parentElement;
    if (!element || !area) return;
    const clear = () => area.style.removeProperty("--floating-chat-clearance");
    const measure = () => {
      if (resting) area.style.setProperty("--floating-chat-clearance", `${Math.round(element.getBoundingClientRect().height)}px`);
      else {
        const next = clamp(latestOffset.current);
        if (next.x !== latestOffset.current.x || next.y !== latestOffset.current.y) setOffset(next);
      }
    };
    if (!resting) clear();
    measure();
    if (typeof ResizeObserver === "undefined") return clear;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    observer.observe(area);
    return () => { observer.disconnect(); clear(); };
  }, [resting, folded]);

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest("button")) return;
    drag.current = { x: event.clientX, y: event.clientY, from: offset };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: ReactPointerEvent) => {
    const start = drag.current;
    if (!start) return;
    setOffset(clamp({ x: start.from.x + event.clientX - start.x, y: start.from.y + event.clientY - start.y }));
  };
  const onPointerUp = () => { drag.current = undefined; };
  const fold = () => { setFolded(true); setOffset({ x: 0, y: 0 }); };

  return (
    <div ref={root} className={`floating-chat${folded ? " is-folded" : ""}${shown ? " has-thread" : ""}`}
      style={folded ? undefined : { translate: `${offset.x}px ${offset.y}px` }} role="region" aria-label={t("floatingChat.label")}>
      {folded ? (
        <button type="button" className="floating-chat-pill" onClick={() => setFolded(false)}>
          <MessageCircle size="sm" />
          <span>{running ? t("floatingChat.working") : t("floatingChat.ask")}</span>
          {running ? <span className="floating-chat-dot" aria-hidden="true" /> : null}
        </button>
      ) : (
        <div className="floating-chat-grip" title={t("floatingChat.grip")}
          onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
          onDoubleClick={() => setOffset({ x: 0, y: 0 })}>
          <span className="floating-chat-handle" aria-hidden="true" />
          <IconButton size="sm" label={t("floatingChat.expand")} onClick={onExpand}><Maximize size="sm" /></IconButton>
          {/* 折叠，其回下中为丸。 */}
          <IconButton size="sm" label={t("floatingChat.fold")} onClick={fold}><ChevronDown size="sm" /></IconButton>
        </div>
      )}
      {shown ? <div ref={threadRef} className="floating-chat-thread timeline">{thread(since)}</div> : null}
      {/* 被封，作曲家留此，不见踪影，故保持其状态。 */}
      <div ref={holder} className="floating-chat-input" hidden={folded} />
    </div>
  );
}
