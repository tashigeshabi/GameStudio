// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  MODELS_CHANGED_EVENT: "ohmygame:models-changed",
  readPluginAgentIcon: vi.fn(async () => new Blob(["agent"])),
  readPluginProviderIcon: vi.fn(async () => new Blob(["provider"])),
}));
vi.mock("../src/renderer/api/api.js", () => api);

const { isPluginMarkId, usePluginIcon } = await import("../src/renderer/features/plugin/plugin-mark-icon.js");
const { useTileAudio } = await import("../src/renderer/features/asset/library-tile-audio.js");
const { ToolScope } = await import("../src/renderer/features/workspace/panel-tools.js");
const { EditorCanvas, ownsCanvasKeys } = await import("../src/renderer/features/canvas/editor-canvas.js");
const { PromptBox } = await import("../src/renderer/features/chat/prompt-box.js");
const { RendererCrashRecovery } = await import("../src/desktop/windows/renderer-crash.js");

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  window.dispatchEvent(new Event(api.MODELS_CHANGED_EVENT));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** 对象 URLs 作为计数字符串，被取消。 */
function objectUrls() {
  const revoked: string[] = [];
  let next = 0;
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:mark/${++next}`);
  vi.spyOn(URL, "revokeObjectURL").mockImplementation((url: string) => { revoked.push(url); });
  return revoked;
}

it("reads a plugin's mark once as an object URL, and frees it once nobody shows it", async () => {
  const revoked = objectUrls();
  function Mark({ id }: { id?: string }) {
    const url = usePluginIcon(id);
    return <img data-mark={url ?? ""} />;
  }
  const shown = () => [...container.querySelectorAll("img")].map((img) => img.dataset.mark);

  // 一个供应商共享一个 URL 的两马克，读一次。
  await act(async () => root.render(<><Mark id="plugin.acme.tools.fast" /><Mark id="plugin.acme.tools.fast" /></>));
  expect(api.readPluginProviderIcon).toHaveBeenCalledTimes(1);
  expect(shown()).toEqual(["blob:mark/1", "blob:mark/1"]);
  expect(isPluginMarkId("agent.x.y.z")).toBe(true);
  expect(isPluginMarkId("openai")).toBe(false);

  // 模型的改变可以澄清读到的内容；标记仍然显示旧的 URL 保留。
  window.dispatchEvent(new Event(api.MODELS_CHANGED_EVENT));
  await act(async () => root.render(<Mark id="plugin.acme.tools.fast" />));
  expect(shown()).toEqual(["blob:mark/1"]);
  expect(revoked).toEqual([]);

  // 离开，他们最后释放它。
  await act(async () => root.render(null));
  expect(revoked).toEqual(["blob:mark/1"]);

  // 复读，在新 URL 下。
  await act(async () => root.render(<Mark id="plugin.acme.tools.fast" />));
  expect(api.readPluginProviderIcon).toHaveBeenCalledTimes(2);
  expect(shown()).toEqual(["blob:mark/2"]);
  expect(revoked).toEqual(["blob:mark/1"]);
});

it("frees a mark whose read landed after the cache was cleared and nobody came to show it", async () => {
  const revoked = objectUrls();
  function Mark({ id }: { id?: string }) {
    const url = usePluginIcon(id);
    return <span data-mark={url ?? ""} />;
  }
  let land!: (blob: Blob) => void;
  api.readPluginProviderIcon.mockImplementationOnce(() => new Promise<Blob>((resolve) => { land = resolve; }));
  await act(async () => root.render(<Mark id="plugin.acme.tools.late" />));
  window.dispatchEvent(new Event(api.MODELS_CHANGED_EVENT));
  await act(async () => root.render(null));
  await act(async () => land(new Blob(["late"])));
  expect(revoked).toEqual(["blob:mark/1"]);
});

it("tells a folded tool's menus of a new entry without telling the strip", () => {
  const scope = new ToolScope();
  const strip = vi.fn(), menus = vi.fn();
  scope.subscribe(strip);
  scope.subscribeMenus(menus);
  scope.register("grid", { priority: 0, menu: () => [{ label: "Grid", onSelect: () => {} }] });
  scope.fold(120);
  expect(strip).toHaveBeenCalledTimes(2);
  expect(scope.isFolded("grid")).toBe(true);

  scope.menuChanged();
  expect(menus).toHaveBeenCalledTimes(1);
  expect(strip).toHaveBeenCalledTimes(2);
  expect(scope.version).toBe(2);
  expect(scope.menuVersion).toBe(1);

  scope.unfold();
  expect(strip).toHaveBeenCalledTimes(3);
  expect(menus).toHaveBeenCalledTimes(1);
});

it("releases a tile's audio with its listeners and decoder when it stops", async () => {
  const revoked = objectUrls();
  const made: FakeAudio[] = [];
  class FakeAudio extends EventTarget {
    src = "set";
    paused = false;
    load = vi.fn();
    pause = vi.fn();
    play = vi.fn(async () => {});
    removeAttribute(name: string) { if (name === "src") this.src = ""; }
    constructor() { super(); made.push(this); }
  }
  vi.stubGlobal("Audio", FakeAudio);
  let audio!: ReturnType<typeof useTileAudio>;
  function Tiles() {
    audio = useTileAudio();
    return <button onClick={() => audio.toggle("a", async () => ({ url: "blob:sound", revoke: true }))}>a</button>;
  }
  await act(async () => root.render(<Tiles />));
  await act(async () => container.querySelector("button")!.click());
  await act(async () => {});
  const element = made[0]!;
  expect(audio.playing).toEqual({ id: "a", state: "loading" });

  await act(async () => audio.stop());
  expect(element.load).toHaveBeenCalledTimes(1);
  expect(element.src).toBe("");
  expect(revoked).toEqual(["blob:sound"]);
  expect(audio.playing).toBeUndefined();
  // 上面什么都没有了回到钩子里。
  await act(async () => element.dispatchEvent(new Event("pause")));
  expect(audio.playing).toBeUndefined();
});

it("frees unmounted cached marks on models-changed, and isolates concurrent reloads of the same key", async () => {
  const revoked = objectUrls();
  function Mark({ id }: { id?: string }) {
    const url = usePluginIcon(id);
    return <img data-mark={url ?? ""} />;
  }

  // 挂载然后卸载：条目保留0个持有人缓存，直到模型改变为止。
  await act(async () => root.render(<Mark id="plugin.acme.tools.cached" />));
  await act(async () => root.render(null));
  expect(revoked).toEqual([]);
  window.dispatchEvent(new Event(api.MODELS_CHANGED_EVENT));
  expect(revoked).toEqual(["blob:mark/1"]);

  // A上架，驱逐缓存，在A上架时，将 SAME 键的B上架。
  await act(async () => root.render(<Mark id="plugin.acme.tools.same" />));
  window.dispatchEvent(new Event(api.MODELS_CHANGED_EVENT));
  await act(async () => root.render(<>
    <Mark key="old" id="plugin.acme.tools.same" />
    <Mark key="new" id="plugin.acme.tools.same" />
  </>));
  // 卸载仅卸载旧标记可以释放被拆迁的 URL (blob： mark/2），保留新标记（blob： mark/3）。
  await act(async () => root.render(<Mark key="new" id="plugin.acme.tools.same" />));
  expect(revoked).toEqual(["blob:mark/1", "blob:mark/2"]);
  expect(container.querySelector("img")?.dataset.mark).toBe("blob:mark/3");
});

it("forgets a canvas from lastCanvas when EditorCanvas unmounts", async () => {
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 600));

  function Pair({ showFirst }: { showFirst: boolean }) {
    return <>
      {showFirst ? (
        <div className="canvas-surface" data-host="first">
          <EditorCanvas id="first" nodes={[]} edges={[]} addControl={null} onOpenMenu={() => {}} />
        </div>
      ) : null}
      <div className="canvas-surface" data-host="second">
        <EditorCanvas id="second" nodes={[]} edges={[]} addControl={null} onOpenMenu={() => {}} />
      </div>
    </>;
  }

  await act(async () => root.render(<Pair showFirst={true} />));
  const firstFlow = container.querySelector('[data-host="first"] .react-flow')!;
  const secondHost = container.querySelector('[data-host="second"]')!;
  // 聚焦第一画布使其拥有键，因此第二画布没有。
  firstFlow.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  expect(ownsCanvasKeys(secondHost)).toBe(false);

  // 卸载第一个画布，然后将其脱落的节点重新挂载到 document.body。如果 lastCanvas 仍然持有 firstFlow， inSight ( lastCanvas ) 将会再次转动 true 并偷走 secondHost 的键。
  await act(async () => root.render(<Pair showFirst={false} />));
  document.body.append(firstFlow);
  try {
    expect(ownsCanvasKeys(secondHost)).toBe(true);
  } finally {
    firstFlow.remove();
  }
});

it("removes every read-only capture listener PromptEditor adds to its root element", async () => {
  const guarded = new Set(["beforeinput", "paste", "cut", "drop"]);
  const active = new Map<string, Set<EventListenerOrEventListenerObject>>();
  const realAdd = HTMLElement.prototype.addEventListener;
  const realRemove = HTMLElement.prototype.removeEventListener;
  vi.spyOn(HTMLElement.prototype, "addEventListener").mockImplementation(function (this: HTMLElement, type, listener, options) {
    if (guarded.has(type) && listener && (options === true || (typeof options === "object" && options?.capture))) {
      let set = active.get(type);
      if (!set) { set = new Set(); active.set(type, set); }
      set.add(listener);
    }
    return realAdd.call(this, type, listener, options);
  });
  vi.spyOn(HTMLElement.prototype, "removeEventListener").mockImplementation(function (this: HTMLElement, type, listener, options) {
    if (guarded.has(type) && listener && (options === true || (typeof options === "object" && options?.capture))) {
      active.get(type)?.delete(listener);
    }
    return realRemove.call(this, type, listener, options);
  });

  await act(async () => root.render(
    <PromptBox value="hi" onChange={() => {}} onSubmit={() => {}} placeholder="" variant="project" actions={null} readOnly={true} />,
  ));
  for (const type of guarded) expect(active.get(type)?.size).toBe(1);

  await act(async () => root.render(null));
  for (const type of guarded) expect(active.get(type)?.size ?? 0).toBe(0);
});

it("rate-limits automatic main-window renderer reloads and ignores clean exits", () => {
  let now = 1_000;
  const recovery = new RendererCrashRecovery(2, 60_000, () => now);
  expect(recovery.record("clean-exit")).toBe("ignore");
  expect(recovery.record("oom")).toBe("reload");
  now += 10_000;
  expect(recovery.record("crashed")).toBe("reload");
  now += 10_000;
  expect(recovery.record("oom")).toBe("prompt");

  // 一旦窗口移动过之前的崩溃，重新加载恢复。
  now += 61_000;
  expect(recovery.record("oom")).toBe("reload");

  // 明确重置立即清除柜台。
  recovery.reset();
  expect(recovery.record("crashed")).toBe("reload");
  expect(recovery.record("crashed")).toBe("reload");
  expect(recovery.record("crashed")).toBe("prompt");
});
