// @vitest-environment happy-dom
import path from "node:path";
import { act } from "react";
import i18next from "i18next";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ProjectState } from "../src/shared/contracts/contracts.js";

const project = (id: string, name: string, updatedAt: string) => ({ id, name, type: "web-game", updatedAt }) as ProjectState;
vi.doMock(path.resolve("src/renderer/api/api.ts"), () => ({
  listProjects: async () => [project("old", "Old Garden", "2026-10-01T00:00:00Z"), project("new", "New Rocket", "2026-10-20T00:00:00Z")],
}));
const { CommandMenuHost, openCommandMenu, useCommands } = await import("../src/renderer/app/command-menu.js");
const { useLeaveGuard } = await import("../src/renderer/app/app-navigation.js");
const { sendApplicationMenuLabels } = await import("../src/renderer/layouts/desktop-window-frame.js");

let root: ReturnType<typeof createRoot>, container: HTMLDivElement;
const navigate = vi.fn((hash: string) => { window.location.hash = hash; });
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ohMyGameDesktop", { platform: "darwin" });
  window.location.hash = "#/projects";
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  navigate.mockClear();
  vi.unstubAllGlobals();
});

const press = (key: string, init: KeyboardEventInit = { metaKey: true }) => act(async () => {
  window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...init }));
});
const options = () => [...document.querySelectorAll('[role="option"]')].map((option) => option.querySelector(".ui-command-label")?.textContent);
const option = (label: string) => [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((item) => item.textContent?.includes(label))!;

/** 增加命令的一页，一经给出，警卫就离开。 */
function Page({ guard }: { guard?: () => Promise<void> }) {
  useCommands(() => [{ id: "show-code", group: "Panels", label: "Show Code", run: () => navigate("#code") }]);
  useLeaveGuard(() => guard?.(), (error) => { throw error; });
  return null;
}

it("lists the page's commands, the app's pages and projects, newest first, and toggles on ⌘K", async () => {
  await act(async () => root.render(<><Page /><CommandMenuHost navigate={navigate} /></>));
  await press("k");
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  const labels = options();
  expect(labels[0]).toBe("Show Code");
  expect(labels).toEqual(expect.arrayContaining(["Home", "Projects", "New project", "General", "Switch between dark and light"]));
  expect(labels.indexOf("New Rocket")).toBeLessThan(labels.indexOf("Old Garden"));
  await act(async () => option("Old Garden").click());
  expect(navigate).toHaveBeenCalledWith("#/projects/old");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await press("k");
  await press("k");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  // macOS 上，Ctrl+K编辑文本；处理过的编辑器键，或中调，是它自己的。
  await press("k", { ctrlKey: true });
  await press("k", { metaKey: true, isComposing: true });
  await act(async () => {
    const event = new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true, cancelable: true });
    event.preventDefault();
    window.dispatchEvent(event);
  });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("uses Ctrl elsewhere", async () => {
  vi.stubGlobal("ohMyGameDesktop", { platform: "win32" });
  await act(async () => root.render(<CommandMenuHost navigate={navigate} />));
  await press("k");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await press("k", { ctrlKey: true });
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
});

it("waits for an open dialog to close before it opens or a shortcut leaves", async () => {
  const pending: (() => void)[] = [];
  const render = (dialog: boolean) => act(async () => root.render(<>
    <Page guard={() => new Promise<void>((resolve) => pending.push(resolve))} />
    {dialog ? <div role="dialog" aria-modal="true" /> : null}
    <CommandMenuHost navigate={navigate} />
  </>));
  await render(true);
  await press("k");
  await act(async () => openCommandMenu());
  await press("n");
  await press(",");
  expect(document.querySelector(".ui-command")).toBeNull();
  expect(pending).toHaveLength(0);
  await render(false);
  // 用 showModal () 打开的本地对话框也算数。
  const native = document.createElement("dialog");
  document.body.append(native);
  native.showModal();
  // 快乐度不匹配：模式，浏览器在 showModal ()之后会这样做。
  const matches = native.matches.bind(native);
  vi.spyOn(native, "matches").mockImplementation((selector) => selector === ":modal" || matches(selector));
  await press("k");
  expect(document.querySelector(".ui-command")).toBeNull();
  native.remove();
  await press("k");
  expect(document.querySelector(".ui-command")).not.toBeNull();
});

it("keeps Escape from a popover beneath that captures it too", async () => {
  const dialogEscape = vi.fn((event: KeyboardEvent) => event.key === "Escape");
  window.addEventListener("keydown", dialogEscape, true);
  await act(async () => root.render(<CommandMenuHost navigate={navigate} />));
  await press("k");
  const input = document.querySelector<HTMLInputElement>('[role="combobox"]')!;
  await act(async () => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  window.removeEventListener("keydown", dialogEscape, true);
  expect(dialogEscape.mock.results.some((result) => result.value)).toBe(false);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("drops a page's commands from the open menu when the page goes", async () => {
  const render = (page: boolean) => act(async () => root.render(<>{page ? <Page /> : null}<CommandMenuHost navigate={navigate} /></>));
  await render(true);
  await press("k");
  expect(options()).toContain("Show Code");
  await render(false);
  expect(options()).not.toContain("Show Code");
});

it("guards navigation from the menu and ⌘, and opens New project in place", async () => {
  const pending: (() => void)[] = [];
  const newGame = vi.fn();
  window.addEventListener("ohmygame:new-game", newGame);
  await act(async () => root.render(<><Page guard={() => new Promise<void>((resolve) => pending.push(resolve))} /><CommandMenuHost navigate={navigate} /></>));
  await press(",");
  await press("n");
  await act(async () => openCommandMenu());
  await act(async () => option("Plugins").click());
  // 任何内容都不要离开，直到页面允许，因为一个开放的项目首先可以节省其设计。
  expect(navigate).not.toHaveBeenCalled();
  expect(pending).toHaveLength(2);
  expect(newGame).toHaveBeenCalledTimes(1);
  await act(async () => { for (const go of pending) go(); });
  // QQN 打开页面上的新游戏对话框，而不是去任何地方。
  expect(navigate.mock.calls.map(([hash]) => hash)).toEqual(["#/settings/general", "#/plugins"]);
  expect(newGame).toHaveBeenCalledTimes(1);
  window.removeEventListener("ohmygame:new-game", newGame);
  // 页面本身的命令不会离开，所以会马上运行。
  await act(async () => openCommandMenu());
  await act(async () => option("Show Code").click());
  expect(navigate).toHaveBeenLastCalledWith("#code");
});

it("sends the application menu's labels in the app's language", async () => {
  const setLabels = vi.fn(async () => undefined);
  vi.stubGlobal("ohMyGameDesktop", { platform: "darwin", windowMenu: { setLabels } });
  await i18next.changeLanguage("zh-CN");
  try {
    sendApplicationMenuLabels();
    expect(setLabels).toHaveBeenCalledWith(expect.objectContaining({ file: "文件", undo: "撤销", quitMac: "退出 GameStudio" }));
  } finally {
    await i18next.changeLanguage("en");
  }
});

it("has no application menu to label in the browser", () => {
  vi.stubGlobal("ohMyGameDesktop", undefined);
  expect(() => sendApplicationMenuLabels()).not.toThrow();
});

it("leaves Settings alone on ⌘, when it is already open", async () => {
  window.location.hash = "#/settings/appearance";
  await act(async () => root.render(<CommandMenuHost navigate={navigate} />));
  await press(",");
  expect(navigate).not.toHaveBeenCalled();
});
