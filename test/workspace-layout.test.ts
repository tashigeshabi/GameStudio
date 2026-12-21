// @vitest-environment happy-dom
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closePanel, createPanelNodes, movePanel, PanelLayout, PanelMount, park, PanelToolbar, releasePanelNodes, showPanel, visiblePanels, type Layout, type PanelDef } from "../src/renderer/layouts/panel-layout.js";
import { PanelTool, PanelToolsMenu } from "../src/renderer/features/workspace/panel-tools.js";
import { fitLayout, gamePanelAddable, keepLayout, openingLayout, panelsOf, presetLayout, presetsFor, saveLayout, saveNewGameLayout, typeOnRequest, type WorkspacePanel } from "../src/renderer/layouts/workspace-layout.js";

const tabs = (layout: Layout) => Object.fromEntries(Object.entries(layout).map(([area, value]) => [area, value.panels.map((id) => id === value.active ? `*${id}` : id).join(",")]));
const GAME: WorkspacePanel[] = ["chat", "game", "design", "canvas", "code", "assets"];
const GENERAL: WorkspacePanel[] = ["chat", "design", "canvas", "code", "assets"];

beforeEach(() => localStorage.clear());

describe("workspace layouts", () => {
  it("offers each project type its panels in one default layout", () => {
    expect(panelsOf({ type: "web-game", webPreviewEnabled: true })).toEqual(GAME);
    expect(tabs(presetLayout("default", GAME))).toMatchObject({ left: "*chat", center: "*game,design,canvas,code,assets", right: "" });
    // 游戏的"设计，代码和素材"在+菜单中等待；代码预设会带入其代码。
    const game = new Set(typeOnRequest({ type: "web-game" }));
    expect(tabs(presetLayout("default", GAME, undefined, game)).center).toBe("*game,canvas");
    expect(tabs(presetLayout("code", GAME, undefined, game)).center).toBe("*code,game,canvas");
    expect(typeOnRequest({ type: "asset-canvas" })).toEqual([]);
    // 没有预览，就没有游戏，项目在其画布上打开。
    const general = panelsOf({ type: "general" });
    expect(general).toEqual(GENERAL);
    expect(tabs(presetLayout("default", general, undefined, game)).center).toBe("*canvas");
    expect(panelsOf({ type: "godot-game" })).toEqual(general);
    // 一个通用项目可以将游戏添加回，然后在游戏中说明如何打开预览。
    expect(gamePanelAddable({ type: "general" })).toBe(true);
    expect(panelsOf({ type: "general" }, true)).toEqual(GAME);
    for (const project of [{ type: "general", webPreviewEnabled: true }, { type: "general", pluginType: { preview: "native" } }, { type: "godot-game" }, { type: "asset-canvas" }] as never[]) {
      expect(gamePanelAddable(project)).toBe(false);
    }
    expect(panelsOf({ type: "general", pluginType: { preview: "native" } } as never, true)).toEqual(GENERAL);
    expect(panelsOf({ type: "godot-game", pluginType: { preview: "web-build" } } as never)).toEqual(GAME);
    expect(presetsFor(GAME)).toEqual(["default", "art", "code"]);
    expect(tabs(presetLayout("code", GAME)).center).toBe("*code,game,design,canvas,assets");
    expect(presetsFor(["chat", "canvas"])).toEqual(["default"]);
    // 素材画布打开，其文件载于守则，媒体和来源载于素材。
    const canvas = panelsOf({ type: "asset-canvas" });
    expect(canvas).toEqual(["chat", "canvas", "code", "assets"]);
    expect(tabs(presetLayout("default", canvas)).center).toBe("*canvas,code,assets");
    // 艺术将画布引向前，而不是设计文件。
    expect(tabs(presetLayout("art", GAME)).center).toBe("*canvas,game,design,code,assets");
  });

  it("opens with the chat where the old setting put it until a layout is kept", () => {
    expect(tabs(openingLayout("a", GAME).layout)).toMatchObject({ left: "*chat", right: "" });
    localStorage.setItem("ohmygame:chat-layout", "right");
    const right = openingLayout("a", GAME).layout;
    expect(tabs(right)).toMatchObject({ left: "", right: "*chat", center: "*game,design,canvas,code,assets" });
    expect(right.right.size).toBe(right.left.size);
    saveLayout("a", { layout: presetLayout("default", GAME), known: GAME });
    expect(tabs(fitLayout(openingLayout("b", GENERAL), GENERAL, presetLayout("default", GENERAL))).left).toBe("*chat");
  });

  it("keeps each project's layout, and starts others from the latest with their own front tabs", () => {
    const fallback = presetLayout("default", GAME);
    const designFirst = showPanel(movePanel(fallback, "code", "right"), "design", "center");
    saveLayout("a", { layout: designFirst, known: GAME });
    // 一个保留不动的项目打开了最新的安排，它自己默认在前面。
    const fresh = openingLayout("b", GAME);
    expect(tabs(fitLayout(fresh, GAME, fallback))).toMatchObject({ center: "*game,design,canvas,assets", right: "*code" });
    // 更改它不会改变第一个项目，它像左翼一样重新开放。
    saveLayout("b", keepLayout(fresh, movePanel(fitLayout(fresh, GAME, fallback), "chat", "right"), GAME));
    expect(tabs(openingLayout("a", GAME).layout)).toMatchObject({ left: "*chat", center: "game,*design,canvas,assets", right: "*code" });
    // 下一个新项目从最新的开始：右侧的聊天。
    expect(tabs(fitLayout(openingLayout("c", GAME), GAME, fallback))).toMatchObject({ left: "", right: "*code,chat" });
  });

  it("starts new games with their own compact layout and adds eligible plugin panels as they load", () => {
    const existing = presetLayout("default", GAME);
    saveLayout("existing", keepLayout(undefined, existing, GAME));

    saveNewGameLayout({ id: "new", type: "web-game" });
    const plugin = "plugin:acme/tools:preview" as const;
    const onRequest = new Set(["plugin:acme/tools:logs"] as const);
    const offered = [...GAME, plugin, ...onRequest];
    const fallback = presetLayout("default", offered, undefined, onRequest);
    const saved = openingLayout("new", offered, undefined, onRequest);
    const fitted = fitLayout(saved, offered, fallback, onRequest);
    expect(tabs(fitted)).toMatchObject({ left: "*chat", center: `*game,canvas,${plugin}` });
    expect(openingLayout("existing", GAME).layout).toEqual(existing);
    const inherited = openingLayout("existing-unsaved", GAME);
    expect(fitLayout(inherited, GAME, existing)).toEqual(existing);

    saveLayout("new", keepLayout(saved, showPanel(fitted, "design", "center"), offered));
    const reopened = fitLayout(openingLayout("new", offered), offered, fallback, onRequest);
    expect(tabs(reopened).center).toBe(`game,canvas,${plugin},*design`);

    saveNewGameLayout({ id: "native", type: "godot-game", pluginType: { id: "ohmygame/godot:godot-game", plugin: "ohmygame/godot", preview: "native" } });
    expect(tabs(openingLayout("native", GENERAL).layout).center).toBe("*canvas");

    saveNewGameLayout({ id: "general", type: "general", webPreviewEnabled: true });
    expect(tabs(openingLayout("general", GAME).layout).center).toBe("game,*canvas");
  });

  it("fits a saved layout to the project's panels", () => {
    const fallback = presetLayout("default", GAME);
    const saved = { layout: closePanel(movePanel(fallback, "code", "right"), "assets"), known: GAME };
    // 封闭的面板保持关闭；一个没有给出的项目的面板被忽略，其区域显示默认的标签。
    expect(tabs(fitLayout(saved, GAME, fallback))).toMatchObject({ center: "*game,design,canvas", right: "*code" });
    expect(tabs(fitLayout(saved, GENERAL, presetLayout("default", GENERAL))).center).toBe("*design,canvas");
    // 游戏的面板，从前从未见过，打开默认位置；它与其他类型共享的面板，则停留在原位置。
    const withoutGame = { layout: closePanel(movePanel(presetLayout("default", GENERAL), "code", "right"), "assets"), known: GENERAL };
    expect(tabs(fitLayout(withoutGame, GAME, fallback))).toMatchObject({ left: "*chat", center: "*design,canvas,game", right: "*code" });
  });

  it("opens a plugin's panels in the areas it names, and keeps them closed once closed", () => {
    const preview = "plugin:acme/maker:preview" as const;
    const log = "plugin:acme/maker:log" as const;
    const homes = { [preview]: "right", [log]: "bottom" } as const;
    const offered = [...GAME, preview, log];
    const fallback = presetLayout("default", offered, homes);
    expect(tabs(fallback)).toMatchObject({ left: "*chat", center: "*game,design,canvas,code,assets", right: `*${preview}`, bottom: `*${log}` });
    // 插件在获得其所属面板之前保存的布局。
    const before = { layout: presetLayout("default", GAME), known: GAME };
    expect(tabs(fitLayout(before, offered, fallback))).toMatchObject({ right: `*${preview}`, bottom: `*${log}` });
    // 关闭，面板保持关闭；插件关闭，它就走。
    const closed = keepLayout(before, closePanel(fitLayout(before, offered, fallback), log), offered);
    expect(tabs(fitLayout(closed, offered, fallback)).bottom).toBe("");
    expect(tabs(fitLayout(closed, GAME, presetLayout("default", GAME))).right).toBe("");
  });

  it("leaves a plugin's on-request panel out until it is opened, then keeps it where it was put", () => {
    const tests = "plugin:acme/tests:tests" as const;
    const homes = { [tests]: "right" } as const;
    const onRequest = new Set([tests]);
    const offered = [...GAME, tests];
    const fallback = presetLayout("default", offered, homes, onRequest);
    expect(tabs(fallback).right).toBe("");
    expect(tabs(openingLayout("a", offered, homes, onRequest).layout).right).toBe("");
    // 插件不接收前保存的布局。
    const before = { layout: presetLayout("default", GAME), known: GAME };
    const fitted = fitLayout(before, offered, fallback, onRequest);
    expect(tabs(fitted).right).toBe("");
    // 从命令或面板菜单打开后，它仍然打开。
    const opened = keepLayout(before, showPanel(fitted, tests, "right"), offered);
    expect(tabs(fitLayout(opened, offered, fallback, onRequest)).right).toBe(`*${tests}`);
  });

  it("keeps a disabled plugin's open panel in its saved area when the layout changes", () => {
    const preview = "plugin:acme/maker:preview" as const;
    const log = "plugin:acme/maker:log" as const;
    const offered = [...GAME, preview, log];
    const fallback = presetLayout("default", offered);
    const arranged = closePanel(movePanel(fallback, preview, "bottom"), log);
    saveLayout("a", { layout: arranged, known: offered });

    const saved = openingLayout("a", GAME);
    const disabled = fitLayout(saved, GAME, presetLayout("default", GAME));
    expect(disabled.bottom.panels).toEqual([]);
    const changed = movePanel(disabled, "chat", "right");
    saveLayout("a", keepLayout(saved, changed, GAME));

    const restored = fitLayout(openingLayout("a", offered), offered, fallback);
    expect(tabs(restored)).toMatchObject({ bottom: `*${preview}`, right: "*chat", center: "*game,design,canvas,code,assets" });
  });

  it("opens new panels on the default's front tab", () => {
    // 故事有故事地图时， OhMyGame 已经没有了，但一个没有预览的 Godot 项目在Canvas上打开了。
    const older = ["chat", "story"] as never as WorkspacePanel[];
    const story = { layout: presetLayout("default", older), known: older };
    const general = panelsOf({ type: "godot-game" });
    const onRequest = new Set(typeOnRequest({ type: "godot-game" }));
    expect(tabs(fitLayout(story, general, presetLayout("default", general, undefined, onRequest), onRequest)).center).toBe("*canvas");
  });

  it("moves, closes and shows panels", () => {
    const layout = presetLayout("default", GAME);
    const moved = movePanel(layout, "chat", "right");
    expect(tabs(moved)).toMatchObject({ left: "", right: "*chat" });
    expect(tabs(closePanel(layout, "game")).center).toBe("*design,canvas,code,assets");
    expect(tabs(showPanel(closePanel(layout, "game"), "game", "center")).center).toBe("design,canvas,code,assets,*game");
    expect(visiblePanels(moved, new Set(["chat", "game", "code"])).sort()).toEqual(["chat", "game"]);
  });
});

describe("the panel layout", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const game = createPanelNodes();
  const panels: PanelDef[] = [
    { id: "chat", title: "Chat", icon: null, content: "Talk", home: "left" },
    { id: "game", title: "Game", icon: null, content: createElement(PanelMount, { nodes: game }), home: "center" },
    { id: "code", title: "Code", icon: null, content: "Files", home: "right", badge: 2 },
  ];
  const layout: Layout = {
    left: { panels: ["chat"], active: "chat", size: 280 },
    center: { panels: ["game"], active: "game", size: 0 },
    right: { panels: ["code"], active: "code", size: 280 },
    bottom: { panels: [], size: 200 },
  };
  const render = (value: Layout) => act(async () =>
    root.render(createElement(PanelLayout, { layout: value, panels, onChange: () => {}, empty: null })));

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    releasePanelNodes(game);
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("keeps a closed panel's view in the document and moves it without reloading", async () => {
    const frame = document.createElement("iframe");
    game.body.append(frame);
    const moveBefore = vi.fn(function (this: Element, node: Node) { this.append(node); });
    Object.defineProperty(Element.prototype, "moveBefore", { configurable: true, value: moveBefore });
    try {
      await render(layout);
      expect(container.querySelector(".dock-area-center .dock-mount")?.contains(frame)).toBe(true);
      await render(closePanel(layout, "game"));
      // 关闭，视图在文档中无法到达，所以游戏持续运行。
      expect(frame.isConnected).toBe(true);
      const parking = frame.closest<HTMLElement>(".dock-parking")!;
      expect(parking.getAttribute("aria-hidden")).toBe("true");
      expect(parking.inert).toBe(true);
      await render(movePanel(layout, "game", "right"));
      expect(container.querySelector(".dock-area-right .dock-mount")?.contains(frame)).toBe(true);
      expect(moveBefore).toHaveBeenCalledWith(game.body, null);
    } finally {
      delete (Element.prototype as { moveBefore?: unknown }).moveBefore;
    }
  });

  it("stacks the areas when the window is too narrow for the sides", async () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(600);
    await render(layout);
    const dock = container.querySelector<HTMLElement>(".dock")!;
    expect(dock.classList.contains("is-stacked")).toBe(true);
    expect(dock.style.gridTemplateAreas).toBe('"left" "center" "right"');
    expect(container.querySelector(".dock-resizer")).toBeNull();
  });

  it("folds a narrow toolbar's tools into a menu, lowest priority first, and brings them back as it widens", async () => {
    // 工具栏宽度为 `width`；其中显示的每个工具需要40个。
    let width = 1000;
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("dock-toolbar") ? width : 1000;
    });
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("dock-toolbar") ? Math.max(width, 40 * this.querySelectorAll(".tool").length) : this.clientWidth;
    });
    const resized = new Set<() => void>();
    vi.stubGlobal("ResizeObserver", class {
      constructor(private callback: () => void) {}
      observe() { resized.add(this.callback); }
      disconnect() { resized.delete(this.callback); }
    });
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { callback(0); return 1; });
    const resize = (next: number) => act(async () => { width = next; for (const callback of resized) callback(); });
    const zoom = vi.fn(), grid = vi.fn();
    let changeZoom: (value: number) => void;
    function ZoomTool() {
      const [value, setValue] = useState(1);
      changeZoom = setValue;
      return createElement(PanelTool, { id: "zoom", priority: 1, menu: [{ label: "Zoom", onSelect: () => zoom(value) }] },
        createElement("button", { className: "tool", onClick: () => zoom(value) }, "Zoom"));
    }
    const tools = createElement(PanelToolbar, null,
      createElement(ZoomTool),
      createElement(PanelTool, { id: "grid", menu: [{ label: "Grid", checked: true, onSelect: grid }] }, createElement("button", { className: "tool", onClick: grid }, "Grid")));
    const withTools = panels.map((panel) => panel.id === "code" ? { ...panel, content: tools } : panel);
    const shown = () => [...container.querySelectorAll(".dock-area-right .tool")].map((tool) => tool.textContent);
    const more = () => container.querySelector<HTMLButtonElement>(".dock-area-right .dock-tools-more");
    const menu = async () => {
      await act(async () => more()!.click());
      const items = [...document.querySelectorAll('[role="menu"] button')].map((item) => `${item.textContent}${item.getAttribute("aria-checked") === "true" ? "*" : ""}`);
      await act(async () => more()!.click());
      return items;
    };
    await act(async () => root.render(createElement(PanelLayout, { layout, panels: withTools, onChange: () => {}, empty: null })));
    expect(shown()).toEqual(["Zoom", "Grid"]);
    expect(more()).toBeNull();

    // 70年80个工具：格格，低优先级，折叠到条的QQ。
    await resize(70);
    expect(shown()).toEqual(["Zoom"]);
    expect(more()?.getAttribute("aria-label")).toBe("More tools");
    expect(await menu()).toEqual(["Grid*"]);
    await resize(30);
    expect(shown()).toEqual([]);
    expect(await menu()).toEqual(["Zoom", "Grid*"]);
    await act(async () => more()!.click());
    await act(async () => changeZoom(2));
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="menu"] button')][0]!.click());
    expect(zoom).toHaveBeenCalledWith(2);

    // 一旦工具箱有它缺少的房间，每个都回来：40时放大，80时放大。
    await resize(60);
    expect(shown()).toEqual(["Zoom"]);
    await resize(79);
    expect(shown()).toEqual(["Zoom"]);
    await resize(80);
    expect(shown()).toEqual(["Zoom", "Grid"]);
    expect(more()).toBeNull();
  });

  it("keeps the strip's observers while a folded tool's menu changes, and shows the new entries", async () => {
    let width = 1000;
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("dock-toolbar") ? width : 1000;
    });
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("dock-toolbar") ? Math.max(width, 40 * this.querySelectorAll(".tool").length) : this.clientWidth;
    });
    const resized = new Set<() => void>();
    const observers = { made: 0 };
    vi.stubGlobal("ResizeObserver", class {
      constructor(private callback: () => void) { observers.made += 1; }
      observe() { resized.add(this.callback); }
      disconnect() { resized.delete(this.callback); }
    });
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { callback(0); return 1; });
    const grid = vi.fn();
    let setChecked: (value: boolean) => void;
    function GridTool() {
      const [checked, setValue] = useState(false);
      setChecked = setValue;
      return createElement(PanelTool, { id: "grid", menu: [{ label: "Grid", checked, onSelect: grid }] },
        createElement("button", { className: "tool", onClick: grid }, "Grid"));
    }
    const tools = createElement(PanelToolbar, null, createElement(GridTool));
    const withTools = panels.map((panel) => panel.id === "code" ? { ...panel, content: tools } : panel);
    const more = () => container.querySelector<HTMLButtonElement>(".dock-area-right .dock-tools-more");
    const entries = async () => {
      await act(async () => more()!.click());
      const items = [...document.querySelectorAll('[role="menu"] button')].map((item) => `${item.textContent}${item.getAttribute("aria-checked") === "true" ? "*" : ""}`);
      await act(async () => more()!.click());
      return items;
    };
    await act(async () => root.render(createElement(PanelLayout, { layout, panels: withTools, onChange: () => {}, empty: null })));
    // 20年的40个工具：格子叠叠，条表则让它再次合身。
    await act(async () => { width = 20; for (const callback of resized) callback(); });
    expect(container.querySelectorAll(".dock-area-right .tool")).toHaveLength(0);
    expect(await entries()).toEqual(["Grid"]);
    const settled = observers.made;

    // 新条目在条形带中没有任何移动，所以其观察者中没有任何人再次出现。
    await act(async () => setChecked(true));
    expect(observers.made).toBe(settled);
    expect(await entries()).toEqual(["Grid*"]);

    // 工具栏的宽度仍然带回来。
    await act(async () => { width = 1000; for (const callback of resized) callback(); });
    expect(container.querySelectorAll(".dock-area-right .tool")).toHaveLength(1);
    expect(more()).toBeNull();
  });

  it("takes a released view out of the document, and the parking lot once it holds nothing", async () => {
    const nodes = createPanelNodes();
    const frame = document.createElement("iframe");
    nodes.body.append(frame);
    park(nodes.body);
    const parking = document.querySelector(".dock-parking")!;
    expect(parking.contains(frame)).toBe(true);

    // 在那里等待的风景保留了这些东西。
    const other = createPanelNodes();
    park(other.body);
    releasePanelNodes(nodes);
    expect(nodes.body.isConnected).toBe(false);
    expect(nodes.toolbar.isConnected).toBe(false);
    expect(parking.isConnected).toBe(true);
    expect(parking.contains(other.body)).toBe(true);

    // 最后一个出来的人拿走了它。
    releasePanelNodes(other);
    expect(parking.isConnected).toBe(false);
    expect(document.querySelector(".dock-parking")).toBeNull();
  });

  it("folds tools into the panel's own ··· when it has one", async () => {
    let width = 1000;
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("dock-toolbar") ? width : 1000;
    });
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("dock-toolbar") ? Math.max(width, 40 * this.querySelectorAll(".tool").length) : this.clientWidth;
    });
    const resized = new Set<() => void>();
    vi.stubGlobal("ResizeObserver", class {
      constructor(private callback: () => void) {}
      observe() { resized.add(this.callback); }
      disconnect() { resized.delete(this.callback); }
    });
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { callback(0); return 1; });
    const tools = createElement(PanelToolbar, null,
      createElement(PanelTool, { id: "grid", menu: [{ label: "Grid", onSelect: () => {} }] }, createElement("button", { className: "tool" }, "Grid")),
      createElement(PanelToolsMenu, { items: [{ label: "Export", onSelect: () => {} }], trigger: (props) => createElement("button", { ...props, className: "own-more" }, "···") }));
    await act(async () => root.render(createElement(PanelLayout, { layout, panels: panels.map((panel) => panel.id === "code" ? { ...panel, content: tools } : panel), onChange: () => {}, empty: null })));
    await act(async () => { width = 20; for (const callback of resized) callback(); });
    expect(container.querySelector(".dock-area-right .tool")).toBeNull();
    expect(container.querySelector(".dock-area-right .dock-tools-more")).toBeNull();
    await act(async () => container.querySelector<HTMLButtonElement>(".own-more")!.click());
    expect([...document.querySelectorAll('[role="menu"] button')].map((item) => item.textContent)).toEqual(["Grid", "Export"]);
  });

  it("gives a maximized side area the whole layout", async () => {
    await render(layout);
    const dock = container.querySelector<HTMLElement>(".dock")!;
    await act(async () => container.querySelector<HTMLButtonElement>(".dock-area-left .dock-maximize")!.click());
    expect(dock.style.gridTemplateAreas).toBe('"left"');
    expect(dock.style.gridTemplateColumns).toBe("minmax(0, 1fr)");
    expect(container.querySelector(".dock-resizer")).toBeNull();
    await act(async () => container.querySelector<HTMLButtonElement>(".dock-area-left .dock-maximize")!.click());
    expect(dock.style.gridTemplateAreas).not.toBe('"left"');
  });

  it("handles its tabs as a browser does: arrows, middle click, double click and Close others", async () => {
    let current: Layout = { ...layout, center: { panels: ["game", "code"], active: "game", size: 0 }, right: { panels: [], size: 280 } };
    const show = () => act(async () => root.render(createElement(PanelLayout, {
      layout: current, panels, onChange: (next: Layout) => { current = next; void show(); }, empty: null })));
    await show();
    const center = () => container.querySelector(".dock-area-center")!;
    const tab = (title: string) => [...center().querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((button) => button.getAttribute("aria-label")!.startsWith(title))!;
    // 仅打开的标签在 Tab 顺序中；箭头沿着标签移动并打开。
    expect([tab("Game").tabIndex, tab("Code").tabIndex]).toEqual([0, -1]);
    tab("Game").focus();
    await act(async () => tab("Game").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })));
    expect(current.center.active).toBe("code");
    expect(document.activeElement).toBe(tab("Code"));
    await act(async () => tab("Code").dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true })));
    expect(current.center.active).toBe("game");
    // 双击可以将布局填充标签区域，另一击可以将其余部分带回。
    await act(async () => tab("Game").dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    expect(container.querySelector(".dock-area-left")!.classList.contains("is-hidden")).toBe(true);
    await act(async () => tab("Game").dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    expect(container.querySelector(".dock-area-left")!.classList.contains("is-hidden")).toBe(false);
    // 它的菜单关闭了该地区其他标签。
    await act(async () => tab("Code").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })));
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((entry) => entry.textContent === "Close others")!;
    await act(async () => item.click());
    expect(current.center.panels).toEqual(["code"]);
    // 中键键关闭标签。
    await act(async () => tab("Code").closest(".dock-tab")!.dispatchEvent(new MouseEvent("auxclick", { button: 1, bubbles: true })));
    expect(current.center.panels).toEqual([]);
  });

  it("lists a crowded strip's tabs under ▾, which opens one", async () => {
    // 中心计费板需要900个，其中600个；其他的合适。
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("dock-tab-list") ? 600 : 1000;
    });
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("dock-tab-list") && this.closest(".dock-area-center") ? 900 : this.clientWidth;
    });
    let current: Layout = { ...layout, center: { panels: ["game", "code"], active: "game", size: 0 }, right: { panels: [], size: 280 } };
    const show = () => act(async () => root.render(createElement(PanelLayout, {
      layout: current, panels, onChange: (next: Layout) => { current = next; void show(); }, empty: null })));
    await show();
    const strip = (area: string) => container.querySelector(`.dock-area-${area} .dock-tabs`)!;
    expect(strip("center").classList.contains("is-crowded")).toBe(true);
    expect(strip("center").classList.contains("is-scrolled-end")).toBe(true);
    expect(strip("left").classList.contains("is-crowded")).toBe(false);
    await act(async () => strip("center").querySelector<HTMLButtonElement>(".dock-all")!.click());
    const items = [...document.querySelectorAll<HTMLElement>('[role="menu"] [role^="menuitem"]')];
    expect(items.map((item) => `${item.textContent}${item.getAttribute("aria-checked") === "true" ? "*" : ""}`)).toEqual(["Game*", "Code"]);
    await act(async () => items[1]!.click());
    expect(current.center.active).toBe("code");
    // 打开标签就离开原样的条子。
    expect(strip("center").classList.contains("is-crowded")).toBe(true);
  });

  it("offers the closed built-in panels from the new game's + menu", async () => {
    saveNewGameLayout({ id: "new", type: "web-game" });
    const current = openingLayout("new", GAME).layout;
    const definitions = GAME.map((id): PanelDef => ({
      id, title: id[0]!.toUpperCase() + id.slice(1), icon: null, content: null, home: id === "chat" ? "left" : "center",
    }));
    const onChange = vi.fn();
    await act(async () => root.render(createElement(PanelLayout, { layout: current, panels: definitions, onChange, empty: null })));
    const center = container.querySelector(".dock-area-center")!;
    expect([...center.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent)).toEqual(["Game", "Canvas"]);
    await act(async () => center.querySelector<HTMLButtonElement>(".dock-add")!.click());
    const items = [...document.querySelectorAll<HTMLElement>('[role="menu"] [role^="menuitem"]')];
    expect(items.map((item) => item.textContent)).toEqual(["Design", "Code", "Assets"]);
    await act(async () => items[1]!.click());
    expect(tabs(onChange.mock.calls[0]![0]).center).toBe("game,canvas,*code");
  });

  it("names every tab, with what it counts", async () => {
    await render(layout);
    expect([...container.querySelectorAll('[role="tab"]')].map((tab) => tab.getAttribute("aria-label"))).toEqual(["Chat", "Game", "Code (2)"]);
    expect(container.querySelector(".dock")!.classList.contains("is-stacked")).toBe(false);
  });
});
