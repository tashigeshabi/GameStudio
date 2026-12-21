// @vitest-environment happy-dom
import { act, type Ref } from "react";
import { createRoot } from "react-dom/client";
import type { Edge, Node, ReactFlowProps } from "@xyflow/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EditorCanvas } from "../src/renderer/features/canvas/editor-canvas.js";

const flow = vi.hoisted(() => ({
  props: undefined as ReactFlowProps<Node, Edge> | undefined,
  initialized: false,
  /** 画布删除了它的选择，以它的ID。 */
  deleted: [] as string[],
  fitView: vi.fn<() => Promise<boolean>>(),
  getViewport: vi.fn(() => ({ x: 80, y: 40, zoom: 0.4 })),
  zoom: 1,
  /** 每个节点的测量大小，因为 React Flow保持了它。 */
  sizes: new Map<string, { width?: number; height?: number }>(),
}));

vi.mock("@xyflow/react", async () => {
  const { createContext, useContext } = await import("react");
  // 每张画布的钩子都用来代替画布。
  const CanvasId = createContext("");
  return {
  ReactFlow: (props: ReactFlowProps<Node, Edge> & { ref?: Ref<HTMLDivElement> }) => {
    flow.props = props;
    return (
      <div data-testid="canvas" className="react-flow" ref={props.ref} style={props.style}>
        <CanvasId.Provider value={props.id ?? ""}>{props.children}</CanvasId.Provider>
      </div>
    );
  },
  Background: () => null,
  BackgroundVariant: { Dots: "dots" },
  MarkerType: { ArrowClosed: "arrowclosed" },
  Panel: () => null,
  ViewportPortal: () => null,
  useNodesInitialized: () => flow.initialized,
  useStore: (selector: (state: object) => unknown) =>
    // React 流在第一个渲染后学习到它的元素，如这里。
    selector({
      width: 1000, height: 700, transform: [0, 0, flow.zoom], domNode: document.querySelector('[data-testid="canvas"]'),
      nodeLookup: new Map([...flow.sizes].map(([id, measured]) => [id, { id, measured }])),
    }),
  useViewport: () => ({ x: 0, y: 0, zoom: 1 }),
  useReactFlow: () => {
    const id = useContext(CanvasId);
    return {
      fitView: flow.fitView,
      getViewport: flow.getViewport,
      deleteElements: async () => { flow.deleted.push(id); return { deletedNodes: [], deletedEdges: [] }; },
    };
  },
  useStoreApi: () => ({
    getState: () => ({ nodes: [{ id: "selected", selected: true }], edges: [] }),
    setState: () => {},
  }),
  };
});

let root: ReturnType<typeof createRoot>;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  flow.initialized = false;
  flow.fitView.mockReset();
  flow.getViewport.mockReset().mockReturnValue({ x: 80, y: 40, zoom: 0.4 });
  flow.sizes = new Map([["document", { width: 200, height: 100 }]]);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
const nodes = [{ id: "document", position: { x: 0, y: 0 }, data: {} }];
const canvas = () =>
  container.querySelector<HTMLElement>('[data-testid="canvas"]')!;
async function render(
  fitViewOnLoad = false,
  items: Node[] = nodes,
  onInitialFit = vi.fn(),
) {
  await act(async () =>
    root.render(
      <EditorCanvas
        nodes={items}
        addControl={null}
        onOpenMenu={vi.fn()}
        defaultViewport={{ x: 80, y: 40, zoom: 0.4 }}
        fitViewOnLoad={fitViewOnLoad}
        onInitialFit={onInitialFit}
        style={{ background: "red" }}
      />,
    ),
  );
}
async function initialize() {
  await act(async () => flow.props!.onInit!({} as never));
}

it("does not expose the initial 100% view before the saved viewport is initialized, including on remount", async () => {
  for (let index = 0; index < 2; index++) {
    await render();
    expect(canvas().style.opacity).toBe("0");
    expect(canvas().style.pointerEvents).toBe("none");
    expect(canvas().style.background).toBe("red");
    await initialize();
    expect(canvas().style.opacity).toBe("");
    expect(canvas().style.pointerEvents).toBe("");
    await act(async () => root.render(null));
  }
});

it("tells node chrome the zoom, so labels, frames and handles keep their screen size", async () => {
  flow.zoom = 0.5;
  await render();
  await render();
  expect(canvas().style.getPropertyValue("--canvas-zoom")).toBe("0.5");
  expect(canvas().hasAttribute("data-zoomed-out")).toBe(false);
  // 放大得很远，标签会互相覆盖所以画布上标注了它的 CSS。
  flow.zoom = 0.2;
  await render();
  expect(canvas().hasAttribute("data-zoomed-out")).toBe(true);
  flow.zoom = 1.5;
  await render();
  expect(canvas().style.getPropertyValue("--canvas-zoom")).toBe("1.5");
  expect(canvas().hasAttribute("data-zoomed-out")).toBe(false);
  // 揭示画布的风格，而不降低缩放。
  await initialize();
  expect(canvas().style.opacity).toBe("");
  expect(canvas().style.getPropertyValue("--canvas-zoom")).toBe("1.5");
  flow.zoom = 1;
});

it("waits for node measurements and the fitted viewport before revealing a remix", async () => {
  let finishFit!: (fitted: boolean) => void;
  flow.fitView.mockImplementation(
    () =>
      new Promise((resolve) => {
        finishFit = resolve;
      }),
  );
  const onInitialFit = vi.fn();
  await render(true, nodes, onInitialFit);
  await initialize();
  expect(canvas().style.opacity).toBe("0");
  expect(flow.fitView).not.toHaveBeenCalled();
  flow.initialized = true;
  await render(true, nodes, onInitialFit);
  expect(flow.fitView).toHaveBeenCalledOnce();
  expect(canvas().style.opacity).toBe("0");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await act(async () => finishFit(true));
    expect(canvas().style.opacity).toBe("");
    // 一旦节点大小保持了一会儿，视图就被保留下来。
    expect(onInitialFit).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(600); });
    expect(onInitialFit).toHaveBeenCalledWith({ x: 80, y: 40, zoom: 0.4 });
  } finally {
    vi.useRealTimers();
  }
});

it("fits a first view again while nodes are still sizing, as images load", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    flow.fitView.mockResolvedValue(true);
    flow.initialized = true;
    const onInitialFit = vi.fn();
    await render(true, nodes, onInitialFit);
    await initialize();
    expect(flow.fitView).toHaveBeenCalledOnce();
    await act(async () => { vi.advanceTimersByTime(300); });
    // 图像到达后它的节点就会增加：景色随它而来。
    flow.fitView.mockImplementation(async () => {
      flow.getViewport.mockReturnValue({ x: 20, y: 10, zoom: 0.8 });
      return true;
    });
    flow.sizes.set("document", { width: 640, height: 480 });
    await render(true, nodes, onInitialFit);
    expect(flow.fitView).toHaveBeenCalledTimes(2);
    await act(async () => { vi.advanceTimersByTime(300); });
    expect(onInitialFit).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(300); });
    expect(onInitialFit).toHaveBeenCalledOnce();
    expect(onInitialFit).toHaveBeenCalledWith({ x: 20, y: 10, zoom: 0.8 });
  } finally {
    vi.useRealTimers();
  }
});

it("still fits a board first shown long after it mounted, as in a background tab", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    flow.fitView.mockResolvedValue(true);
    const onInitialFit = vi.fn();
    await render(true, nodes, onInitialFit);
    await initialize();
    await act(async () => { vi.advanceTimersByTime(6000); });
    expect(flow.fitView).not.toHaveBeenCalled();
    flow.initialized = true;
    await render(true, nodes, onInitialFit);
    expect(flow.fitView).toHaveBeenCalledOnce();
    expect(canvas().style.opacity).toBe("");
    await act(async () => { vi.advanceTimersByTime(600); });
    expect(onInitialFit).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it("keeps the view the person moved to instead of fitting over it", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    flow.fitView.mockResolvedValue(true);
    flow.initialized = true;
    const onInitialFit = vi.fn();
    await render(true, nodes, onInitialFit);
    await initialize();
    expect(flow.fitView).toHaveBeenCalledOnce();
    // 它们在晚期图像装货前就已经铺了。
    flow.getViewport.mockReturnValue({ x: -300, y: 120, zoom: 0.4 });
    flow.sizes.set("document", { width: 640, height: 480 });
    await render(true, nodes, onInitialFit);
    expect(flow.fitView).toHaveBeenCalledOnce();
    expect(onInitialFit).toHaveBeenCalledWith({ x: -300, y: 120, zoom: 0.4 });
  } finally {
    vi.useRealTimers();
  }
});

it("reveals empty boards and boards with only hidden nodes without waiting for a fit", async () => {
  for (const items of [[], nodes.map((node) => ({ ...node, hidden: true }))]) {
    await render(true, items);
    await initialize();
    expect(canvas().style.opacity).toBe("");
    expect(flow.fitView).not.toHaveBeenCalled();
    await act(async () => root.render(null));
  }
});

it("deletes only in the canvas used last while it is in sight, when canvases share the page", async () => {
  flow.deleted = [];
  const page = (assetsHidden: boolean) => (
    <>
      <div className="canvas-panel-fixture">
        <EditorCanvas id="story" nodes={nodes} addControl={null} onOpenMenu={vi.fn()} deleteKeyCode={["Delete"]} />
      </div>
      <div hidden={assetsHidden}>
        <div className="canvas-surface" tabIndex={0}>
          <EditorCanvas id="assets" nodes={nodes} addControl={null} onOpenMenu={vi.fn()} deleteKeyCode={["Delete"]} />
        </div>
      </div>
      <button type="button">Elsewhere</button>
    </>
  );
  await act(async () => root.render(page(false)));
  // React Flow 自己的删除键关闭；编辑器决定哪个画布删除。
  expect(flow.props!.deleteKeyCode).toBeNull();
  const canvasOf = (id: string) => [...container.querySelectorAll<HTMLElement>('[data-testid="canvas"]')][id === "story" ? 0 : 1]!;
  const key = (target: Element) => act(async () => { target.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true })); });
  // 画布是自己做的，这是外面的。
  const elsewhere = () => [...container.querySelectorAll("button")].find((button) => button.textContent === "Elsewhere")!;
  const press = async (target: Element) => {
    await act(async () => { target.dispatchEvent(new Event("pointerdown", { bubbles: true })); });
    await key(target);
  };
  await press(canvasOf("assets"));
  expect(flow.deleted).toEqual(["assets"]);
  // 每张画布外的点击会把钥匙留在原处。
  await press(elsewhere());
  expect(flow.deleted).toEqual(["assets", "assets"]);
  // 画布被最后隐藏起来被看见的就带走了。
  await act(async () => root.render(page(true)));
  await press(elsewhere());
  expect(flow.deleted).toEqual(["assets", "assets", "story"]);
  // 集中到一个布布周围的元素上，从键盘上，把钥匙交给它。
  await act(async () => root.render(page(false)));
  flow.deleted = [];
  await press(canvasOf("story"));
  await act(async () => container.querySelector<HTMLElement>(".canvas-surface")!.focus());
  await key(canvasOf("story"));
  expect(flow.deleted).toEqual(["story", "assets"]);
  // 任何其它元素，如其面板，都不是画布。
  await press(container.querySelector(".canvas-panel-fixture")!);
  expect(flow.deleted).toEqual(["story", "assets", "assets"]);
  // 字段中的打字会删除任何内容。
  const field = document.createElement("input");
  container.append(field);
  await press(field);
  expect(flow.deleted).toEqual(["story", "assets", "assets"]);
  // 画布上的一种模式保存着键，即使其焦点是其纯文本。
  const modal = document.createElement("div");
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.textContent = "Prompt editor";
  document.body.append(modal);
  await key(document.body);
  modal.remove();
  expect(flow.deleted).toEqual(["story", "assets", "assets"]);
  // 一只左手开在一块板子上看不到它。
  const parked = document.createElement("div");
  parked.className = "dock-parking";
  parked.append(modal);
  document.body.append(parked);
  await key(document.body);
  parked.remove();
  expect(flow.deleted).toHaveLength(4);
});

it("says how to start on an empty canvas, and nothing once it has a node to show", async () => {
  const hint = { title: "The canvas is empty", description: "Double-click to add something." };
  const show = (items: Node[]) => act(async () => root.render(
    <EditorCanvas nodes={items} addControl={null} onOpenMenu={vi.fn()} emptyHint={hint} />,
  ));
  await show([]);
  expect(container.querySelector(".canvas-flow-empty")?.textContent).toBe("The canvas is emptyDouble-click to add something.");
  // 隐藏节点不计数；显示的节点会取代提示。
  await show([{ ...nodes[0]!, hidden: true }]);
  expect(container.querySelector(".canvas-flow-empty")).not.toBeNull();
  await show(nodes);
  expect(container.querySelector(".canvas-flow-empty")).toBeNull();
});
