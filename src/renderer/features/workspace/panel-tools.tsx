import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { DropdownMenu, type MenuEntry } from "@/renderer/ui/index.js";

// 一个面板的工具栏共享其区域标签条。
// 当条条太窄，无法做到时，条条将面板的工具折叠成菜单之一，优先级最低（见 panel-layout.tsx 中的 DockTabStrip）。
// 面板标记了可能与 < PanelTool > 折叠的东西，而它自己的QQ菜单变成了 < PanelToolsMenu >，列出折叠的东西；没有一个，条形显示的是它自己的QQ。

interface Tool {
  priority: number;
  /** 注册顺序：具有同等优先权，后期工具先折叠。 */
  seq: number;
  menu: () => readonly MenuEntry[];
}

/** 一个面板工具栏的工具，以及其中有多少被折叠。 */
export class ToolScope {
  private readonly tools = new Map<string, Tool>();
  private readonly listeners = new Set<() => void>();
  /** 折叠工具的菜单条目会改变，而不在条中移动。 */
  private readonly menuListeners = new Set<() => void>();
  private seq = 0;
  /** 每个折叠需要工具栏宽度才能再次显示其工具，最新的工具栏宽度。 */
  private needs: number[] = [];
  /** 列出折叠工具的菜单；没有，条条显示自己的工具。 */
  menus = 0;
  version = 0;
  menuVersion = 0;

  get folded(): number {
    return this.needs.length;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  subscribeMenus = (listener: () => void): (() => void) => {
    this.menuListeners.add(listener);
    return () => this.menuListeners.delete(listener);
  };

  notify(): void {
    this.version += 1;
    for (const listener of this.listeners) listener();
  }

  /** 一个折叠的工具的条目被更改；一个列出它们的菜单显示了新的条目。 */
  menuChanged(): void {
    this.menuVersion += 1;
    for (const listener of this.menuListeners) listener();
  }

  register(id: string, tool: Omit<Tool, "seq">): void {
    const known = this.tools.get(id);
    this.tools.set(id, { ...tool, seq: known?.seq ?? this.seq++ });
    if (!known || known.priority !== tool.priority) this.notify();
  }

  unregister(id: string): void {
    if (!this.tools.delete(id)) return;
    // 工具比折叠更少会留下展出，没有东西可以显示。
    if (this.needs.length > this.tools.size)
      this.needs = this.needs.slice(0, this.tools.size);
    this.notify();
  }

  /** 工具按折叠顺序排列。 */
  private ranked(): string[] {
    return [...this.tools]
      .sort(([, a], [, b]) => a.priority - b.priority || b.seq - a.seq)
      .map(([id]) => id);
  }

  isFolded(id: string): boolean {
    return this.ranked().slice(0, this.folded).includes(id);
  }

  canFold(): boolean {
    return this.folded < this.tools.size;
  }

  /** 将下一个工具叠叠；工具栏宽度 `need` 后再返回。 */
  fold(need: number): void {
    if (!this.canFold()) return;
    this.needs = [...this.needs, need];
    this.notify();
  }

  /** 工具再次显示前的最后一个折叠需要的宽度。 */
  nextNeed(): number {
    return this.needs.at(-1) ?? 0;
  }

  unfold(): void {
    if (!this.needs.length) return;
    this.needs = this.needs.slice(0, -1);
    this.notify();
  }

  /** 折叠的工具的条目，按工具栏顺序，每个工具分开。 */
  menu(): MenuEntry[] {
    const folded = new Set(this.ranked().slice(0, this.folded));
    const groups = [...this.tools]
      .filter(([id]) => folded.has(id))
      .sort(([, a], [, b]) => a.seq - b.seq)
      .map(([, tool]) => tool.menu());
    return groups
      .filter((group) => group.length)
      .flatMap((group, index) =>
        index ? ["separator" as const, ...group] : [...group],
      );
  }
}

const scopes = new WeakMap<Element, ToolScope>();

/** `element` 工具栏的范围。 */
export function toolScopeOf(element: Element): ToolScope {
  let scope = scopes.get(element);
  if (!scope) {
    scope = new ToolScope();
    scopes.set(element, scope);
  }
  return scope;
}

/**
 * 面板工具栏在区域之间移动时保持节点：从布局外的视图保留其工具栏节点，布局自己的面板门户进入其区域槽。
 */
export const TOOLBAR_SCOPE = ".dock-view-toolbar, .dock-toolbar";

const ScopeContext = createContext<ToolScope | null>(null);

/** 使 `children` 中的工具折叠到持有 `from` 的工具栏中。 */
export function PanelTools({
  from,
  children,
}: {
  from: Element | null;
  children: ReactNode;
}) {
  const element = from?.closest(TOOLBAR_SCOPE);
  const scope = element ? toolScopeOf(element) : null;
  return (
    <ScopeContext.Provider value={scope}>{children}</ScopeContext.Provider>
  );
}

/**
 * 当工具栏耗尽时折叠到菜单中的工具。更高 `priority` 停留的时间更长。 `menu` 将变成它所变成的东西：块块控件作为无线电项目，按钮作为单个项目。
 */
export function PanelTool({
  id,
  priority = 0,
  menu,
  children,
}: {
  id: string;
  priority?: number;
  menu: readonly MenuEntry[];
  children?: ReactNode;
}) {
  const scope = useContext(ScopeContext);
  const latest = useRef(menu);
  useLayoutEffect(() => {
    if (!scope) return;
    scope.register(id, { priority, menu: () => latest.current });
  }, [scope, id, priority]);
  useLayoutEffect(() => {
    if (!scope) return;
    return () => scope.unregister(id);
  }, [scope, id]);
  const folded = useSyncExternalStore(
    scope?.subscribe ?? noSubscription,
    () => scope?.isFolded(id) ?? false,
    () => false,
  );
  useLayoutEffect(() => {
    latest.current = menu;
    // 条条的检查读取工具的大小，而不是他们的条目，所以没有被告知。
    if (folded) scope?.menuChanged();
  }, [menu, folded, scope]);
  return folded ? null : <>{children}</>;
}

/**
 * 面板自己的QQ菜单：在折叠到其中的工具之后的 `items`。虽然面板有一个，但条块不会添加自己的QQ。
 */
export function PanelToolsMenu({
  items,
  ...props
}: Parameters<typeof DropdownMenu>[0]) {
  const scope = useContext(ScopeContext);
  useLayoutEffect(() => {
    if (!scope) return;
    scope.menus += 1;
    scope.notify();
    return () => {
      scope.menus -= 1;
      scope.notify();
    };
  }, [scope]);
  // 读取一个工具折叠或展开时重绘，一个条目变化时的菜单版本。
  useSyncExternalStore(
    scope?.subscribe ?? noSubscription,
    () => scope?.version ?? 0,
    () => 0,
  );
  useSyncExternalStore(
    scope?.subscribeMenus ?? noSubscription,
    () => scope?.menuVersion ?? 0,
    () => 0,
  );
  const folded = scope?.menu() ?? [];
  return (
    <DropdownMenu
      {...props}
      items={folded.length ? [...folded, "separator", ...items] : items}
    />
  );
}

const noSubscription = () => () => {};
