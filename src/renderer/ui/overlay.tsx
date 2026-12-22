import {
  cloneElement,
  createContext,
  Fragment,
  isValidElement,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { Check, Search, X } from "@/renderer/icons.js";
import { t } from "@/renderer/i18n.js";
import { Button, IconButton } from "./button.js";
import { Kbd } from "./display.js";
import "./overlay.css";

type Placement =
  | "bottom-start"
  | "bottom-end"
  | "top-start"
  | "top"
  | "bottom"
  | "left"
  | "right"
  | "right-start";

/** 固定位置坐标，用于锚旁的浮动元素，当它离开窗口时会翻转。 */
/** 固定位置坐标，使 `floating` 与 `anchor` 相邻的窗口内。 */
export function useAnchoredPosition(
  open: boolean,
  anchor: RefObject<Element | null>,
  floating: RefObject<HTMLElement | null>,
  placement: Placement,
  offset = 6,
  fitSide = false,
) {
  // 置放，面板透明而非隐藏，因此菜单可以在位置着陆前将第一个项目聚焦（在油漆前就这样做）。
  const [style, setStyle] = useState<React.CSSProperties>({ opacity: 0 });
  const update = useCallback(() => {
    const a = anchor.current?.getBoundingClientRect();
    const f = floating.current;
    if (!a || !f) return;
    // 在触发器两侧都放不下时，给较宽裕的一侧留出滚动空间。
    if (fitSide) {
      const available = Math.max(a.top, innerHeight - a.bottom) - offset - 8;
      f.style.setProperty("--available-height", Math.max(0, Math.floor(available)) + "px");
    }
    const { width, height } = fitSide ? {width:f.offsetWidth,height:f.offsetHeight} : f.getBoundingClientRect();
    let top = placement.startsWith("top")
      ? a.top - height - offset
      : placement === "right" || placement === "left"
        ? a.top + a.height / 2 - height / 2
        : placement === "right-start"
          ? a.top
          : a.bottom + offset;
    let left = placement.endsWith("end")
      ? a.right - width
      : placement === "top" || placement === "bottom"
        ? a.left + a.width / 2 - width / 2
        : placement.startsWith("right")
          ? a.right + offset
          : a.left;
    if (placement === "left") left = a.left - width - offset;
    if (
      placement.startsWith("bottom") &&
      top + height > innerHeight - 8 &&
      a.top - height - offset >= 8
    )
      top = a.top - height - offset;
    if (placement.startsWith("top") && top < 8) top = a.bottom + offset;
    left = Math.min(Math.max(8, left), innerWidth - width - 8);
    top = Math.min(Math.max(8, top), innerHeight - height - 8);
    // 它从它的触发器中生长出来：从触发器的中间，就像面板到达的接近一样。
    const originX = Math.min(Math.max(0, a.left + a.width / 2 - left), width);
    const originY = Math.min(Math.max(0, a.top + a.height / 2 - top), height);
    setStyle({ top, left, transformOrigin: `${Math.round(originX)}px ${Math.round(originY)}px` });
  }, [anchor, floating, placement, offset, fitSide]);
  useLayoutEffect(() => {
    if (!open) {
      setStyle({ opacity: 0 });
      return;
    }
    update();
    addEventListener("resize", update);
    addEventListener("scroll", update, true);
    // 内容改变大小的面板，作为列表切换视图，再次被放置。
    const resized = new ResizeObserver(update);
    if (floating.current) resized.observe(floating.current);
    return () => {
      removeEventListener("resize", update);
      removeEventListener("scroll", update, true);
      resized.disconnect();
    };
  }, [open, update]);
  return style;
}

/** 关闭 `refs` 以外的一个媒体或"逃逸"； `refs[0]` 是主播，从内部得到焦点返回。 */
function useDismiss(
  open: boolean,
  onClose: () => void,
  refs: RefObject<HTMLElement | null>[],
) {
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (refs.some((ref) => ref.current?.contains(event.target as Node)))
        return;
      onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        const focused = refs.some((ref) => ref.current?.contains(document.activeElement));
        onClose();
        if (focused) refs[0]?.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open, onClose, refs]);
}

// ---------- 弹出器 ----------

/** 浮面板锚定在 `anchor` 上，呼叫者拥有 `open`。 */
export function Popover({
  open,
  onClose,
  anchor,
  placement = "bottom-start",
  fitSide = false,
  matchWidth = false,
  className = "",
  children,
  label,
}: {
  open: boolean;
  onClose: () => void;
  anchor: RefObject<HTMLElement | null>;
  placement?: Placement;
  fitSide?: boolean;
  matchWidth?: boolean;
  className?: string;
  label?: string;
  children: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const style = useAnchoredPosition(open, anchor, panel, placement, 6, fitSide);
  const refs = useRef([anchor, panel]).current;
  useDismiss(open, onClose, refs);
  if (!open) return null;
  return createPortal(
    <div
      ref={panel}
      className={`ui-popover ${className}`}
      role="dialog"
      aria-label={label}
      style={{
        ...style,
        ...(matchWidth && anchor.current
          ? { minWidth: anchor.current.offsetWidth }
          : {}),
      }}
    >
      {children}
    </div>,
    document.body,
  );
}

// ---------- 工具提示 ---------- 工具提示

/** 立即显示 `content` 的悬浮或焦点。孩子必须接受一个校对和事件道具。 */
export function Tooltip({
  content,
  placement = "top",
  children,
}: {
  content: ReactNode;
  placement?: Placement;
  children: ReactElement<Record<string, unknown>>;
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLElement | null>(null);
  const tip = useRef<HTMLDivElement>(null);
  const id = useId();
  const style = useAnchoredPosition(open, anchor, tip, placement);
  const show = () => setOpen(true);
  const hide = () => setOpen(false);
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("keydown", dismiss);
    return () => document.removeEventListener("keydown", dismiss);
  }, [open]);
  if (!isValidElement(children)) return children;
  return (
    <>
      {cloneElement(children, {
        ref: (node: HTMLElement | null) => {
          anchor.current = node;
        },
        onPointerEnter: show,
        onPointerLeave: hide,
        onFocus: show,
        onBlur: hide,
        // 点击一个会隐藏提示的事物；在一个只解释的标记上，如帮助图标，它会显示它。
        onClick: (event: React.MouseEvent) => {
          const onClick = children.props.onClick as ((event: React.MouseEvent) => void) | undefined;
          if (!onClick && !children.props.href) return show();
          hide();
          onClick?.(event);
        },
        "aria-describedby": open ? id : undefined,
      })}
      {open
        ? createPortal(
            <div
              ref={tip}
              id={id}
              role="tooltip"
              className="ui-tooltip"
              style={style}
            >
              {content}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

// ---------- 菜单 ----------

export interface MenuItem {
  label: ReactNode;
  /** 标签下第二行。 */
  description?: ReactNode;
  icon?: ReactNode;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  /** 使它成为复选框项目；打开时的检查显示。 */
  checked?: boolean;
  /** 和 `checked` 一样，一个选择几个，就像一个分割控制。 */
  radio?: boolean;
  onSelect?: () => void;
}
export type MenuEntry = MenuItem | "separator" | { heading: string };

function MenuList({
  items,
  onClose,
}: {
  items: readonly MenuEntry[];
  onClose: () => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  // 标签在图标列上排行，只有在某个项目有图标时才行。
  const hasIcons = items.some((item) => typeof item === "object" && "label" in item && item.icon);
  useEffect(() => {
    list.current
      ?.querySelector<HTMLButtonElement>("button:not(:disabled)")
      ?.focus();
  }, []);
  const move = (event: React.KeyboardEvent) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const buttons = [
      ...(list.current?.querySelectorAll<HTMLButtonElement>(
        "button:not(:disabled)",
      ) ?? []),
    ];
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    buttons[
      (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) %
        buttons.length
    ]?.focus();
  };
  return (
    <div ref={list} className="ui-menu" role="menu" onKeyDown={move}>
      {items.map((item, index) =>
        item === "separator" ? (
          <div key={index} className="ui-menu-separator" role="separator" />
        ) : "heading" in item ? (
          <div key={index} className="ui-menu-heading">
            {item.heading}
          </div>
        ) : (
          <button
            key={index}
            type="button"
            role={item.checked === undefined ? "menuitem" : item.radio ? "menuitemradio" : "menuitemcheckbox"}
            aria-checked={item.checked}
            disabled={item.disabled}
            className={`ui-menu-item${item.danger ? " is-danger" : ""}${item.description ? " has-description" : ""}`}
            onClick={() => {
              item.onSelect?.();
              onClose();
            }}
          >
            {hasIcons ? (
              <span className="ui-menu-icon" aria-hidden="true">
                {item.icon}
              </span>
            ) : null}
            <span className="ui-menu-label">
              {item.label}
              {item.description ? (
                <small className="ui-menu-description">
                  {item.description}
                </small>
              ) : null}
            </span>
            {item.shortcut ? (
              <kbd className="ui-menu-shortcut">{item.shortcut}</kbd>
            ) : null}
            {item.checked ? (
              <Check size="sm" className="ui-menu-check" aria-hidden="true" />
            ) : null}
          </button>
        ),
      )}
    </div>
  );
}

/** `trigger` 打开的下拉菜单，它接收了toggle道具。 */
export function DropdownMenu({
  trigger,
  items,
  placement = "bottom-start",
}: {
  trigger: (props: {
    ref: RefObject<HTMLButtonElement | null>;
    onClick: () => void;
    "aria-expanded": boolean;
    "aria-haspopup": "menu";
  }) => ReactNode;
  items: readonly MenuEntry[];
  placement?: Placement;
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      {trigger({
        ref: anchor,
        onClick: () => setOpen((value) => !value),
        "aria-expanded": open,
        "aria-haspopup": "menu",
      })}
      <Popover
        open={open}
        onClose={close}
        anchor={anchor}
        placement={placement}
        className="ui-popover-menu"
      >
        <MenuList
          items={items}
          onClose={() => {
            close();
            anchor.current?.focus();
          }}
        />
      </Popover>
    </>
  );
}

/**
 * 右键点击调用者自身元素的菜单：将 `onContextMenu` 扩展到它上，并制作出 `menu` 旁边。
 */
export function useContextMenu(items: readonly MenuEntry[], { disabled = false, contained = false, menuClassName = "" }: {
  /** 右键点击无所作为，浏览器自己的菜单则不开放。 */
  disabled?: boolean;
  /** 保留附件区域菜单中的右键单击。 */
  contained?: boolean;
  /** 添加到菜单的弹出式，所以一个在高额上方打开的菜单可以堆叠在它上面。 */
  menuClassName?: string;
} = {}): { onContextMenu: (event: React.MouseEvent) => void; menu: ReactNode } {
  const [point, setPoint] = useState<{ x: number; y: number }>();
  const close = useCallback(() => setPoint(undefined), []);
  return {
    onContextMenu: (event) => {
      event.preventDefault();
      if (contained && !disabled) event.stopPropagation();
      if (!disabled) setPoint({ x: event.clientX, y: event.clientY });
    },
    menu: <MenuAtPoint point={point} items={items} onClose={close} className={menuClassName} />,
  };
}

/** `items` 作为 `point` 的菜单，用于跟踪右键单击的区域。 */
export function MenuAtPoint({ point, items, onClose, className = "" }: {
  point?: { x: number; y: number };
  items: readonly MenuEntry[];
  onClose: () => void;
  className?: string;
}) {
  const anchor = useRef<HTMLSpanElement>(null);
  return <>
    {point
      ? createPortal(
          <span
            ref={anchor}
            className="ui-context-anchor"
            style={{ left: point.x, top: point.y }}
          />,
          document.body,
        )
      : null}
    <Popover
      open={!!point}
      onClose={onClose}
      anchor={anchor}
      placement="bottom-start"
      className={`ui-popover-menu ${className}`}
    >
      <MenuList items={items} onClose={onClose} />
    </Popover>
  </>;
}

/** 在 `children` 内右键的指针处打开 `items`。 */
export function ContextMenu({
  items,
  disabled = false,
  inline = false,
  menuClassName = "",
  children,
}: {
  items: readonly MenuEntry[];
  /** 右键单击无所作为；包装器会留下，所以其子孙不会被重挂。 */
  disabled?: boolean;
  /** 将孩子包在一个间隔内，用于运行文本中的目标，如链接。 */
  inline?: boolean;
  /** 添加到菜单的弹出式，所以一个在高额上方打开的菜单可以堆叠在它上面。 */
  menuClassName?: string;
  children: ReactNode;
}) {
  // 一个内线目标坐落在一个可能有自己的菜单的更大的区域内。
  const { onContextMenu, menu } = useContextMenu(items, { disabled, contained: inline, menuClassName });
  const Wrapper = inline ? "span" : "div";
  return (
    <Wrapper className="ui-context-area" onContextMenu={onContextMenu}>
      {children}
      {menu}
    </Wrapper>
  );
}

// ---------- 对讲机和工作表 ----------

// 打开模式的面板。只有持有焦点的面板回答 Escape and Tab( 最内层，当对方持有时)，所以一个菜单在一个对话框上单独打开；在全部焦点之外打开最后一个答案。
const openModals: RefObject<HTMLDivElement | null>[] = [];

function modalFor(target: EventTarget | null): RefObject<HTMLDivElement | null> | undefined {
  const holding = openModals.filter((modal) => target instanceof Node && modal.current?.contains(target));
  return holding.find((modal) => holding.every((other) => other === modal || !modal.current?.contains(other.current))) ?? openModals.at(-1);
}

/** 重点、Esc和Tab处理模式面板，包括嵌套模式。 */
export function useModal(open: boolean, onClose: () => void) {
  const panel = useRef<HTMLDivElement>(null);
  // 读取最新的 onClose 不重运行效果，它会将焦点移回第一个字段，切换到内置处理器的每个渲染处。
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return;
    openModals.push(panel);
    const previous = document.activeElement as HTMLElement | null;
    // 内容将自己的领域放在挂载上，保留它。
    if (!panel.current?.contains(document.activeElement)) {
      const target = panel.current?.querySelector<HTMLElement>("[data-modal-initial-focus]")
        ?? panel.current?.querySelector<HTMLElement>("[autofocus], input, textarea, select, button:not(.ui-dialog-close)");
      (target ?? panel.current)?.focus();
    }
    const onKey = (event: KeyboardEvent) => {
      if (modalFor(event.target) !== panel) return;
      if (event.key === "Escape" && !event.isComposing) {
        // 处理这里，所以一个页面的自己的逃逸听众不关闭它了。
        event.stopPropagation();
        close.current();
      }
      if (event.key !== "Tab" || !panel.current) return;
      const focusable = [
        ...panel.current.querySelectorAll<HTMLElement>(
          "button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])",
        ),
      ].filter((el) => !el.hasAttribute("disabled") && el.getAttribute("tabindex") !== "-1" && !el.closest("[hidden]"));
      const first = focusable[0],
        last = focusable.at(-1);
      // 从面板本身，或者在菜单关闭后，将焦点无处可去后，Tab移动到面板中；没有重点，集中关注它。
      const active = document.activeElement;
      if (!first || active === panel.current || active === document.body) {
        event.preventDefault();
        if (!first) panel.current.focus();
        else (event.shiftKey ? last! : first).focus();
        return;
      }
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      }
      if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      openModals.splice(openModals.indexOf(panel), 1);
      previous?.focus();
    };
  }, [open]);
  return panel;
}

/** 以中心模式。关闭 Esc 、 关闭按钮，或者点击背景。 */
export function Dialog({
  open,
  onClose,
  title,
  description,
  footer,
  size = "md",
  media,
  className,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  footer?: ReactNode;
  size?: "sm" | "md" | "lg";
  /** 艺术横跨顶部，在标题之上，如新游戏类型图片。 */
  media?: ReactNode;
  className?: string;
  children?: ReactNode;
}) {
  const panel = useModal(open, onClose);
  const id = useId();
  if (!open) return null;
  return createPortal(
    <div
      className="ui-backdrop"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={panel}
        className={`ui-dialog ui-dialog-${size}${className ? ` ${className}` : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
      >
        {media ? <div className="ui-dialog-media" aria-hidden="true">{media}</div> : null}
        <div className="ui-dialog-head">
          <div>
            <h2 id={id} className="ui-dialog-title">
              {title}
            </h2>
            {description ? (
              <p className="ui-dialog-description">{description}</p>
            ) : null}
          </div>
          <IconButton
            size="sm"
            label={t("common.close")}
            className="ui-dialog-close"
            onClick={onClose}
          >
            <X size="md" />
          </IconButton>
        </div>
        {children ? <div className="ui-dialog-body">{children}</div> : null}
        {footer ? <div className="ui-dialog-footer">{footer}</div> : null}
      </div>
    </div>,
    document.body,
  );
}

export interface ConfirmRequest {
  title: ReactNode;
  description?: ReactNode;
  confirmLabel: string;
  /** 删或以别失业。 */
  danger?: boolean;
}

/**
 * 在应用自己的对话框中询问动作前，以代替 `window.confirm`： `if (!(await confirm({ ... }))) return;`。一次将返回的对话框渲染。
 */
export function useConfirm(): [confirm: (request: ConfirmRequest) => Promise<boolean>, dialog: ReactNode] {
  const [pending, setPending] = useState<{ request: ConfirmRequest; resolve: (confirmed: boolean) => void }>();
  const confirm = useCallback((request: ConfirmRequest) => new Promise<boolean>((resolve) => {
    setPending((current) => {
      current?.resolve(false);
      return { request, resolve };
    });
  }), []);
  // 当主人走了，对话仍然打开。
  const latest = useRef(pending);
  latest.current = pending;
  useEffect(() => () => latest.current?.resolve(false), []);
  const settle = (confirmed: boolean) => {
    pending?.resolve(confirmed);
    setPending(undefined);
  };
  const dialog = (
    <Dialog
      open={!!pending}
      size="sm"
      onClose={() => settle(false)}
      title={pending?.request.title}
      description={pending?.request.description}
      footer={
        <>
          {/* 输入不应该失去工作，所以一个危险确认开始于取消。 */}
          <Button autoFocus={!!pending?.request.danger} onClick={() => settle(false)}>{t("common.cancel")}</Button>
          <Button variant={pending?.request.danger ? "danger" : "primary"} autoFocus={!pending?.request.danger} onClick={() => settle(true)}>
            {pending?.request.confirmLabel}
          </Button>
        </>
      }
    />
  );
  return [confirm, dialog];
}

export interface Command {
  id: string;
  label: string;
  /** 它所列出的标题；命令保持其内部秩序。 */
  group: string;
  icon?: ReactNode;
  shortcut?: string;
  /** 更多的词它匹配，例如一个英文名字。 */
  keywords?: string;
  run: () => void;
}

/**
 * 命令菜单：键入过滤器，箭头移动，输入运行。命令列表在他们的组标题下，按给出的顺序排列。
 */
export function CommandMenu({
  open,
  onClose,
  commands,
  placeholder,
}: {
  open: boolean;
  onClose: () => void;
  commands: readonly Command[];
  placeholder?: string;
}) {
  const panel = useModal(open, onClose);
  const id = useId();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const matching = needle
      ? commands.filter((command) => `${command.label} ${command.group} ${command.keywords ?? ""}`.toLowerCase().includes(needle))
      : commands;
    // 按组的顺序分组，所以列表从上到下读。
    const groups = [...new Set(matching.map((command) => command.group))];
    return groups.flatMap((group) => matching.filter((command) => command.group === group));
  }, [commands, query]);
  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActive(0);
  }, [open]);
  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView?.({ block: "nearest" });
  }, [active]);
  if (!open) return null;
  const run = (command?: Command) => {
    if (!command) return;
    onClose();
    command.run();
  };
  const option = (index: number) => `${id}-option-${index}`;
  return createPortal(
    <div
      className="ui-backdrop ui-command-backdrop"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div ref={panel} className="ui-command" role="dialog" aria-modal="true" aria-label={t("commandMenu.label")}>
        <div className="ui-command-input">
          <Search size="md" aria-hidden="true" />
          <input
            value={query}
            placeholder={placeholder ?? t("commandMenu.placeholder")}
            aria-label={t("commandMenu.label")}
            role="combobox"
            aria-expanded="true"
            aria-controls={`${id}-list`}
            aria-activedescendant={filtered[active] ? option(active) : undefined}
            aria-autocomplete="list"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setActive((index) => Math.min(filtered.length - 1, index + 1));
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setActive((index) => Math.max(0, index - 1));
              } else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                run(filtered[active]);
              } else if (event.key === "Escape" && !event.nativeEvent.isComposing) {
                // 在逃逸到下面的对话框之前关闭菜单，该对话框将在文档或窗口上监听。
                event.preventDefault();
                event.stopPropagation();
                onClose();
              }
            }}
          />
          <Kbd>Esc</Kbd>
        </div>
        <div ref={list} id={`${id}-list`} className="ui-command-list" role="listbox" aria-label={t("commandMenu.label")}>
          {filtered.length ? filtered.map((command, index) => (
            <Fragment key={command.id}>
              {command.group !== filtered[index - 1]?.group ? <div className="ui-command-heading" role="presentation">{command.group}</div> : null}
              <div
                id={option(index)}
                data-index={index}
                role="option"
                aria-selected={index === active}
                className={`ui-command-item${index === active ? " is-active" : ""}`}
                onPointerMove={() => setActive(index)}
                onClick={() => run(command)}
              >
                <span className="ui-command-icon" aria-hidden="true">{command.icon}</span>
                <span className="ui-command-label">{command.label}</span>
                {command.shortcut ? <kbd>{command.shortcut}</kbd> : null}
              </div>
            </Fragment>
          )) : <p className="ui-command-empty">{t("commandMenu.empty", { query: query.trim() })}</p>}
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** 一个从右侧滑进来的面板来获取需要空间的细节。 */
export function Sheet({
  open,
  onClose,
  title,
  footer,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const panel = useModal(open, onClose);
  const id = useId();
  if (!open) return null;
  return createPortal(
    <div
      className="ui-backdrop ui-backdrop-sheet"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={panel}
        className="ui-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
      >
        <div className="ui-dialog-head">
          <h2 id={id} className="ui-dialog-title">
            {title}
          </h2>
          <IconButton
            size="sm"
            label={t("common.close")}
            className="ui-dialog-close"
            onClick={onClose}
          >
            <X size="md" />
          </IconButton>
        </div>
        <div className="ui-sheet-body">{children}</div>
        {footer ? <div className="ui-dialog-footer">{footer}</div> : null}
      </div>
    </div>,
    document.body,
  );
}

// ---------- 托斯特 ---------- 车次

interface ToastItem {
  id: number;
  title: ReactNode;
  description?: ReactNode;
  tone?: "default" | "success" | "danger";
  action?: { label: string; onClick: () => void };
}
const ToastContext = createContext<(toast: Omit<ToastItem, "id">) => void>(
  () => {},
);

/** 持有托盘堆栈； `useToast()` 返回显示一个函数。 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const next = useRef(0);
  const show = useCallback((toast: Omit<ToastItem, "id">) => {
    const id = (next.current += 1);
    setToasts((list) => [...list.slice(-2), { ...toast, id }]);
    window.setTimeout(
      () => setToasts((list) => list.filter((item) => item.id !== id)),
      4000,
    );
  }, []);
  return (
    <ToastContext.Provider value={show}>
      {children}
      {createPortal(
        <ol className="ui-toasts" aria-live="polite">
          {toasts.map((toast) => (
            <li
              key={toast.id}
              className={`ui-toast ui-toast-${toast.tone ?? "default"}`}
              role="status"
            >
              <div className="ui-toast-text">
                <strong>{toast.title}</strong>
                {toast.description ? <span>{toast.description}</span> : null}
              </div>
              {toast.action ? (
                <button
                  type="button"
                  className="ui-toast-action"
                  onClick={toast.action.onClick}
                >
                  {toast.action.label}
                </button>
              ) : null}
            </li>
          ))}
        </ol>,
        document.body,
      )}
    </ToastContext.Provider>
  );
}

export function useToast() {
  return useContext(ToastContext);
}
