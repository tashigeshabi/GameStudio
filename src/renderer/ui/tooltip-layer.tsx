import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";

/** 指针在提示显示前取决于控制的时间有多长。 */
const SHOW_DELAY_MS = 450;
/** 提示隐藏后，下一次在这段时间内显示一次，就像沿着工具栏运行一样。 */
const WARM_MS = 600;
const GAP = 6;
const EDGE = 8;
/**
 * 所主张的 `title` 等待其提示显示时。 `title` 本身是空的，而不是被删除，它使浏览器自己的工具提示远离，并让一个同时删除标题的页面被看到这样做。
 */
const HELD_TITLE = "data-ui-title";
/** 标记一个 `aria-label` 从标题借给控制仅指名称。 */
const LENT_LABEL = "data-ui-title-label";
const SOURCES = `[title], [${HELD_TITLE}], [data-tooltip]`;

/**
 * 将每个控件的 `title` (和 `data-tooltip` )显示为应用自己的提示，以代替浏览器的：与 `Tooltip` 相同的外观，更快，在键盘焦点上也显示。
 * 登顶一次。
 * `title` 只被搁置，而它的尖端显示，然后放回，所以它仍然为辅助技术命名控制；一个仅以其标题命名的控制同时保留这个名称作为它的 `aria-label`。
 * 一个帧的 `title` 命名了帧，并显示没有提示。
 */
export function TooltipLayer() {
  const [tip, setTip] = useState<{ text: string; anchor: Element }>();
  useEffect(() => {
    let current: Element | undefined;
    // 点击控件时，它的提示会隐藏它直到指针离开它。
    let quiet: Element | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let warmUntil = 0;
    let shown = false;
    let watch: ReturnType<typeof setInterval> | undefined;
    // 该页面更改了控件的标题，或者打开了它控制的东西。
    const changes = new MutationObserver(() => {
      if (!current) return;
      if (current.getAttribute("aria-expanded") === "true" || current.getAttribute("title") === null) return hide();
      hold(current);
      if (shown) setTip({ text: textOf(current), anchor: current });
    });

    function hold(element: Element) {
      const title = element.getAttribute("title");
      if (!title) return;
      element.setAttribute(HELD_TITLE, title);
      element.setAttribute("title", "");
      // 仅控制名称时，名称保留该名称。
      const named = element.hasAttribute("aria-label") || element.hasAttribute("aria-labelledby") || element.textContent?.trim();
      if (element.hasAttribute(LENT_LABEL) || !named) {
        element.setAttribute("aria-label", title);
        element.setAttribute(LENT_LABEL, "");
      }
    }
    function release(element: Element) {
      const title = element.getAttribute(HELD_TITLE);
      if (title === null) return;
      element.removeAttribute(HELD_TITLE);
      if (element.hasAttribute(LENT_LABEL)) {
        element.removeAttribute(LENT_LABEL);
        element.removeAttribute("aria-label");
      }
      // 仅放回标题中空的；被删除的页中有一个会被删除。
      if (element.getAttribute("title") === "") element.setAttribute("title", title);
    }
    function textOf(element: Element): string {
      return (element.getAttribute("title") || element.getAttribute(HELD_TITLE) || element.getAttribute("data-tooltip") || "").trim();
    }
    function sourceOf(node: EventTarget | null): Element | undefined {
      // 帧的标题名称；不是提示。
      if (!(node instanceof Element) || node instanceof HTMLIFrameElement) return undefined;
      // 打开菜单，上面会写出按钮提示的内容。
      const element = node.closest(SOURCES);
      return element && element.getAttribute("aria-expanded") !== "true" ? element : undefined;
    }
    function hide() {
      clearTimeout(timer);
      clearInterval(watch);
      changes.disconnect();
      if (current) release(current);
      if (shown) warmUntil = Date.now() + WARM_MS;
      current = undefined;
      shown = false;
      setTip(undefined);
    }
    function start(element: Element, delay: number) {
      if (element === current) return;
      hide();
      if (element === quiet || !textOf(element)) return;
      current = element;
      hold(element);
      changes.observe(element, { attributes: true, attributeFilter: ["title", "aria-expanded"] });
      timer = setTimeout(() => {
        if (current !== element) return;
        if (!element.isConnected) return hide();
        shown = true;
        setTip({ text: textOf(element), anchor: element });
        // 失控或不再瞄准或集中的控制，会随即得到它的尖端。
        watch = setInterval(() => {
          if (!element.isConnected || !(element.matches(":hover") || element === document.activeElement)) hide();
        }, 250);
      }, Date.now() < warmUntil ? 0 : delay);
    }

    const over = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      const element = sourceOf(event.target);
      if (element) start(element, SHOW_DELAY_MS);
      else if (current) hide();
    };
    const out = (event: PointerEvent) => {
      const next = event.relatedTarget instanceof Node ? event.relatedTarget : null;
      if (quiet && !(next && quiet.contains(next))) quiet = undefined;
      if (current && !(next && current.contains(next))) hide();
    };
    const focus = (event: FocusEvent) => {
      const element = sourceOf(event.target);
      if (!element || element !== event.target) return;
      let keyboard = false;
      try { keyboard = element.matches(":focus-visible"); } catch { keyboard = false; }
      if (keyboard) start(element, 0);
    };
    const blur = (event: FocusEvent) => {
      if (current && event.target === current && !current.matches(":hover")) hide();
    };
    const press = () => {
      if (!current) return;
      quiet = current;
      hide();
    };
    const key = (event: KeyboardEvent) => { if (event.key === "Escape" && current) hide(); };
    const away = () => { if (current) hide(); };

    document.addEventListener("pointerover", over, true);
    document.addEventListener("pointerout", out, true);
    document.addEventListener("focusin", focus, true);
    document.addEventListener("focusout", blur, true);
    document.addEventListener("pointerdown", press, true);
    document.addEventListener("keydown", key, true);
    document.addEventListener("wheel", away, { capture: true, passive: true });
    window.addEventListener("blur", away);
    return () => {
      hide();
      document.removeEventListener("pointerover", over, true);
      document.removeEventListener("pointerout", out, true);
      document.removeEventListener("focusin", focus, true);
      document.removeEventListener("focusout", blur, true);
      document.removeEventListener("pointerdown", press, true);
      document.removeEventListener("keydown", key, true);
      document.removeEventListener("wheel", away, true);
      window.removeEventListener("blur", away);
    };
  }, []);
  return tip ? createPortal(<Tip text={tip.text} anchor={tip.anchor} />, document.body) : null;
}

/** 控制之下，中心或上方，当下面没有空位时。 */
function Tip({ text, anchor }: { text: string; anchor: Element }) {
  const panel = useRef<HTMLDivElement>(null);
  const [style, setStyle] = useState<CSSProperties>({ opacity: 0 });
  useLayoutEffect(() => {
    const place = () => {
      const a = anchor.getBoundingClientRect();
      const element = panel.current;
      if (!element) return;
      const { width, height } = element.getBoundingClientRect();
      let top = a.bottom + GAP;
      if (top + height > innerHeight - EDGE && a.top - GAP - height > EDGE) top = a.top - GAP - height;
      const left = Math.min(Math.max(EDGE, a.left + a.width / 2 - width / 2), innerWidth - width - EDGE);
      setStyle({ top: Math.max(EDGE, top), left });
    };
    place();
    addEventListener("resize", place);
    addEventListener("scroll", place, true);
    return () => {
      removeEventListener("resize", place);
      removeEventListener("scroll", place, true);
    };
  }, [anchor, text]);
  return (
    <div ref={panel} role="tooltip" className="ui-tooltip ui-tooltip-text" style={style}>
      {text}
    </div>
  );
}
