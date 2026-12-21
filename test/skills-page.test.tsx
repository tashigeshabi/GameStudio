// @vitest-environment happy-dom
import path from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectState } from "../src/shared/contracts/contracts.js";
import type { StorePlugin } from "../src/shared/plugins/plugins.js";
import type { InspectSkillsResult, InstalledSkill, MarketSkill, SkillMarketListing, SkillsView, SkillUpdate } from "../src/shared/agent/skills.js";

let view: SkillsView = { global: [] };
let files: Record<string, string> = {};
let market: SkillMarketListing = { status: "unavailable", categories: [], collections: [], skills: [] };
let updates: SkillUpdate[] = [];
const api = {
  waitForRuntime: vi.fn(async () => {}),
  listSkills: vi.fn(async () => view),
  listProjects: vi.fn(async (): Promise<ProjectState[]> => [project("p1", "Star Miner"), project("p2", "Forest Keeper")]),
  listStorePlugins: vi.fn(async (): Promise<StorePlugin[]> => [plugin("acme/godot", "Godot", true), plugin("acme/off", "Off", false)]),
  listSkillFiles: vi.fn(async () => ({
    entries: Object.keys(files).map((file) => ({ path: file, kind: "file" as const, size: files[file]!.length })),
    truncated: false,
  })),
  readSkillFile: vi.fn(async (_skill: unknown, _project: unknown, file: string) => new Blob([files[file] ?? ""])),
  inspectSkills: vi.fn<(source: unknown, target: unknown) => Promise<InspectSkillsResult>>(),
  installSkills: vi.fn(async (_source: unknown, _target: unknown, _options: unknown) => ({ installed: [skill("hit-feel")], notes: [] })),
  moveSkill: vi.fn(async (moved: { name: string }) => skill(moved.name)),
  removeSkill: vi.fn(async () => {}),
  listMarketSkills: vi.fn(async () => market),
  listSkillUpdates: vi.fn(async () => updates),
  readMarketAsset: vi.fn(async () => new Blob(["png"])),
  installMarketSkill: vi.fn(async () => ({ installed: [skill("lead"), skill("helper")], notes: [] })),
  updateMarketSkill: vi.fn(async () => ({ installed: [skill("hit-feel")], notes: [] })),
};
vi.doMock(path.resolve("src/renderer/api/api.ts"), async () => ({
  ...(await vi.importActual(path.resolve("src/renderer/api/api.ts"))),
  ...api,
}));

const { SkillsPage } = await import("../src/renderer/pages/skills/skills.js");

function skill(name: string, extra: Partial<InstalledSkill> = {}): InstalledSkill {
  return { name, description: `${name} description`, scope: "global", size: 2048, scripts: false, readme: false, ...extra };
}

function project(id: string, name: string): ProjectState {
  return { id, name, type: "web-game", updatedAt: "2026-12-01T00:00:00.000Z" } as ProjectState;
}

function plugin(id: string, displayName: string, enabled: boolean): StorePlugin {
  return {
    id, version: "1.0.0", revision: "a", displayName, description: "", capabilities: [], grants: { enabled, allowed: [] },
    bundled: false, everyProject: false, settings: [], skills: [{ id: "flow", name: `${displayName.toLowerCase()}-flow`, description: `${displayName} flow` }],
    adds: { projectTypes: [], panels: [], commands: [], mcpServers: [], modelProviders: [], agents: [], tools: 0, skills: 1 },
  } as unknown as StorePlugin;
}

describe("SkillsPage", () => {
  let host: HTMLDivElement;
  let root: Root;
  const onOpenSkill = vi.fn();
  const onOpenPlugin = vi.fn();
  const onTryPlugin = vi.fn(async () => undefined);

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    URL.createObjectURL = vi.fn(() => "blob:skill");
    URL.revokeObjectURL = vi.fn();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    view = {
      global: [skill("hit-feel", { source: { type: "github", repository: "acme/skills", commit: "c".repeat(40) } }), skill("difficulty-curve")],
      projects: [{ project: "p1", skills: [skill("pixel-16", { scope: "project" })] }],
    };
    files = {};
    market = { status: "unavailable", categories: [], collections: [], skills: [] };
    updates = [];
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  const render = (route?: Parameters<typeof SkillsPage>[0]["skill"]) => act(async () => {
    root.render(<SkillsPage skill={route} onOpenSkill={onOpenSkill} onOpenPlugin={onOpenPlugin} onTryPlugin={onTryPlugin} />);
  });
  const marketSkill = (name: string, extra: Partial<MarketSkill> = {}): MarketSkill => ({ name, description: `${name} description`, categories: ["assets"], scripts: false, size: 2048, version: "a".repeat(16), ...extra });
  const groups = () => [...host.querySelectorAll(".installed-plugin-group")].filter((group) => group.querySelector("h2")).map((group) => [
    group.querySelector("h2")!.textContent,
    ...[...group.querySelectorAll(".installed-plugin-name")].map((title) => title.textContent),
  ]);
  const rows = () => [...host.querySelectorAll(".installed-plugin-inventory .installed-plugin-row")];
  const row = (name: string) => rows().find((each) => each.querySelector(".installed-plugin-name")?.textContent === name)!;
  const facts = () => Object.fromEntries([...host.querySelectorAll(".plugin-side .plugin-props dt")].map((term) => [term.textContent, term.nextElementSibling!.textContent]));
  const button = (label: string, within: ParentNode = document) => [...within.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent === label);
  const type = (input: HTMLInputElement, value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

  it("lists Skills for every project and each project's own, with plugins' Skills folded away", async () => {
    await render();
    expect(groups()).toEqual([
      ["All projects", "Hit Feel", "Difficulty Curve"],
      ["Star Miner", "Pixel 16"],
    ]);
    // 第一个是开放在列表旁边，它说它来自哪里。
    expect(row("Hit Feel").querySelector("[aria-current]")).not.toBeNull();
    expect(host.querySelector(".installed-plugin-editor h1")?.textContent).toBe("Hit Feel");
    expect(facts()).toMatchObject({ Source: "GitHub · acme/skills" });
    const toggle = host.querySelector<HTMLButtonElement>(".skills-from-plugins-toggle")!;
    expect(toggle.textContent).toBe("From plugins1");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(row("Godot")).toBeUndefined();

    // 搜索打开它，看什么匹配。
    await type(host.querySelector<HTMLInputElement>('input[type="search"]')!, "pixel");
    expect(groups()).toEqual([["Star Miner", "Pixel 16"]]);
    expect(host.querySelector(".skills-from-plugins-toggle")).toBeNull();
    await type(host.querySelector<HTMLInputElement>('input[type="search"]')!, "godot");
    expect(groups()).toEqual([]);
    expect(row("Godot")?.textContent).toBe("GodotGodot Flow");
    expect(host.querySelector(".ui-empty")).toBeNull();
    // 手托其上，胜于寻觅。
    await act(async () => host.querySelector<HTMLButtonElement>(".skills-from-plugins-toggle")!.click());
    expect(row("Godot")).toBeUndefined();

    await type(host.querySelector<HTMLInputElement>('input[type="search"]')!, "");
    expect(row("Godot")).toBeUndefined();
    await act(async () => host.querySelector<HTMLButtonElement>(".skills-from-plugins-toggle")!.click());
    expect(host.querySelector(".skills-from-plugins-toggle")!.getAttribute("aria-expanded")).toBe("true");
    await act(async () => row("Godot").querySelector("button")!.click());
    expect(onOpenPlugin).toHaveBeenCalledWith("acme/godot");
    await act(async () => row("Pixel 16").querySelector("button")!.click());
    expect(onOpenSkill).toHaveBeenCalledWith({ scope: "project", name: "pixel-16", project: "p1" });
  });

  it("lists a collection's Skills as one row under its logo, folded until clicked, its main Skill first", async () => {
    view = { global: [skill("helper", { collection: "kit" }), skill("hit-feel"), skill("kit", { collection: "kit" }), skill("solo", { collection: "other" })] };
    market = { status: "ok", categories: [], collections: [{ id: "kit", title: "Kit", description: "", cover: "assets/kit.png", skills: ["kit", "helper"] }], skills: [] };
    await act(async () => root.render(<SkillsPage tab="installed" onOpenSkill={onOpenSkill} onOpenPlugin={onOpenPlugin} onTryPlugin={onTryPlugin} />));
    // 单从收藏的就是技能，跟其他的一样。
    expect(groups()).toEqual([["All projects", "Hit Feel", "Solo"]]);
    const toggle = host.querySelector<HTMLButtonElement>(".skills-collection-toggle")!;
    expect(toggle.getAttribute("aria-label")).toBe("Kit, 2 Skills");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await vi.waitFor(() => expect(toggle.querySelector(".skill-icon img")).not.toBeNull());
    // 其主技能为显示的，因此折叠的收藏有标记，技能有其标志。
    expect(host.querySelector(".installed-plugin-editor h1")?.textContent).toBe("Kit");
    expect(toggle.dataset.within).toBe("true");
    await vi.waitFor(() => expect(host.querySelector(".plugin-head .skill-icon img")).not.toBeNull());
    // 搜索打开它找到的东西；清除后，它又折叠了。
    const search = host.querySelector<HTMLInputElement>('input[type="search"]')!;
    await type(search, "description");
    expect(groups()).toEqual([["All projects", "Kit", "Helper", "Hit Feel", "Solo"]]);
    await type(search, "");
    expect(groups()).toEqual([["All projects", "Hit Feel", "Solo"]]);
    await act(async () => host.querySelector<HTMLButtonElement>(".skills-collection-toggle")!.click());
    const opened = host.querySelector<HTMLButtonElement>(".skills-collection-toggle")!;
    expect(opened.getAttribute("aria-expanded")).toBe("true");
    expect(opened.dataset.within).toBeUndefined();
    expect(groups()).toEqual([["All projects", "Kit", "Helper", "Hit Feel", "Solo"]]);
    expect(row("Kit").textContent).toBe("KitMain");
  });

  it("moves a project's Skill to every project from its menu", async () => {
    await render({ scope: "project", name: "pixel-16", project: "p1" });
    await act(async () => host.querySelector<HTMLButtonElement>('.plugin-head button[aria-label="More for Pixel 16"]')!.click());
    const items = [...document.querySelectorAll<HTMLButtonElement>(".ui-popover-menu [role^='menuitem']")];
    expect(items.map((item) => item.textContent)).toEqual(["Use in all projects", "Remove"]);
    await act(async () => items[0]!.click());
    expect(api.moveSkill).toHaveBeenCalledWith(expect.objectContaining({ name: "pixel-16", scope: "project" }), "p1");
  });

  it("shows a Skill's README with its own pictures, never the web's", async () => {
    view.projects = [{ project: "p1", skills: [skill("pixel-16", { scope: "project", readme: true, cover: "cover.png", scripts: true })] }];
    files = {
      // 不管写什么，都能找到。
      "readme.md": "# Pixel\n\n![palette](preview/palette.png)\n![tracker](https://example.com/t.png)\n",
      "SKILL.md": "---\nname: pixel-16\n---\nDraw.",
      "cover.png": "png",
      "preview/palette.png": "png",
      "preview/walk.mp4": "mp4",
    };
    await render({ scope: "project", name: "pixel-16", project: "p1" });
    await act(async () => {});

    expect(host.querySelector(".plugin-head h1")?.textContent).toBe("Pixel 16");
    expect([...host.querySelectorAll(".skill-gallery-thumb")].map((thumb) => thumb.getAttribute("title"))).toEqual(["cover.png", "preview/palette.png", "preview/walk.mp4"]);
    expect(host.querySelector(".skill-markdown h1")?.textContent).toBe("Pixel");
    expect(host.querySelector(".skill-markdown img")?.getAttribute("src")).toBe("blob:skill");
    expect(host.querySelector(".skill-markdown .skill-media-missing")?.textContent).toBe("tracker");
    expect(api.readSkillFile).not.toHaveBeenCalledWith(expect.anything(), "p1", expect.stringContaining("example.com"), expect.anything());
    expect(facts()).toMatchObject({ "Used in": "Star Miner", "Call it with": "$pixel-16", Size: "2 KB", Scripts: "The agent may run them" });

    await act(async () => button("Files5", host)!.click());
    await act(async () => button("SKILL.md", host)!.click());
    expect(host.querySelector(".skill-files-view")?.textContent).toContain("Draw.");
    expect(host.querySelector(".skill-files-view")?.textContent).not.toContain("name: pixel-16");
  });

  it("reads a source first, then installs only the Skills chosen, replacing one already there", async () => {
    api.inspectSkills.mockResolvedValueOnce({ skills: [skill("hit-feel"), skill("juice")], taken: ["hit-feel"], notes: [] });
    await render();
    await act(async () => button("Add", host)!.click());
    await act(async () => button("From GitHub")!.click());
    const dialog = () => document.querySelector('[role="dialog"]')!;
    await type(dialog().querySelector<HTMLInputElement>('input[type="url"]')!, "https://github.com/acme/skills");
    await act(async () => button("Continue", dialog())!.click());
    expect(api.inspectSkills).toHaveBeenCalledWith({ type: "github", url: "https://github.com/acme/skills" }, { scope: "global" });
    expect(dialog().textContent).toContain("2 Skills found");
    expect(dialog().textContent).toContain("Replaces the installed one");

    const juice = [...dialog().querySelectorAll("label")].find((label) => label.textContent?.includes("Juice"))!;
    await act(async () => juice.click());
    await act(async () => button("Replace and install", dialog())!.click());
    expect(api.installSkills).toHaveBeenCalledWith({ type: "github", url: "https://github.com/acme/skills" }, { scope: "global" }, { names: ["hit-feel"], replace: true });
    expect(onOpenSkill).toHaveBeenCalledWith({ scope: "global", name: "hit-feel" });
  });

  it("makes a Skill with AI in a project the person picks", async () => {
    await render();
    await act(async () => button("Add", host)!.click());
    await act(async () => button("Make with AI")!.click());
    const picker = host.querySelector('.skills-toolbar [role="dialog"]')!;
    expect(picker.getAttribute("aria-label")).toBe("Make with AI");
    expect(picker.textContent).toContain("The agent makes it in this project.");
    const forest = [...picker.querySelectorAll<HTMLButtonElement>(".project-switcher-item")].find((item) => item.textContent?.includes("Forest Keeper"))!;
    await act(async () => forest.click());
    expect(onTryPlugin).toHaveBeenCalledWith({ skillRequest: "conversation" }, "", "p2");
  });

  it("opens on Discover once the market has Skills: one card for each collection and each other Skill, by category, each opening in a dialog that installs it where it's chosen", async () => {
    market = {
      status: "ok",
      categories: [{ id: "assets", name: "Assets" }, { id: "testing", name: "Testing" }, { id: "story", name: "Story" }],
      collections: [{ id: "kit", title: "Kit", description: "Two Skills.", cover: "assets/kit.png", skills: ["helper", "kit"] }],
      skills: [
        marketSkill("palette-pick", { cover: "assets/palette.png" }),
        marketSkill("hit-feel", { categories: ["testing"] }),
        marketSkill("helper", { collection: "kit", categories: ["assets"] }),
        marketSkill("kit", { collection: "kit", links: ["helper"], categories: ["testing"] }),
      ],
    };
    await render();
    const cards = () => [...host.querySelectorAll(".skills-card-title")].map((title) => title.textContent);
    const card = (name: string) => [...host.querySelectorAll(".skills-card")].find((each) => each.querySelector(".skills-card-title")?.textContent === name)!;
    expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("Discover");
    // 收藏是其技能的一张卡片；Hit Feel 已经安装了。
    expect(cards()).toEqual(["Kit", "Palette Pick", "Hit Feel"]);
    expect(card("Kit").querySelector(".skills-card-meta")?.textContent).toBe("2 Skills");
    expect(card("Palette Pick").querySelector(".skills-card-meta")?.textContent).toBe("Assets");
    expect(card("Hit Feel").querySelector(".skills-card-meta")?.textContent).toBe("Testing · Installed");
    // 封面显示有的有的，和技能标记没有的。
    expect(card("Kit").querySelector(".skills-cover-icon")).toBeNull();
    expect(card("Hit Feel").querySelector(".skills-cover-icon")).not.toBeNull();
    // 仅提供技能类；藏品展示，而其中一种技能则属于该类。
    expect([...host.querySelectorAll(".skills-chip")].map((chip) => chip.textContent)).toEqual(["All", "Assets", "Testing"]);
    await act(async () => button("Testing", host)!.click());
    expect(cards()).toEqual(["Kit", "Hit Feel"]);
    await act(async () => button("All", host)!.click());

    // 一张卡片在卡片上打开，一直保持原样。
    await act(async () => card("Kit").querySelector<HTMLButtonElement>(".skills-card-open")!.click());
    const open = () => document.querySelector<HTMLElement>(".discover-dialog");
    const title = () => open()?.querySelector(".skills-open-title h1")?.textContent;
    const control = (label: string) => open()!.querySelector<HTMLButtonElement>(`.discover-dialog-controls [aria-label="${label}"]`)!;
    expect(host.querySelector(".skills-page")?.classList.contains("is-split")).toBe(false);
    expect(cards()).toEqual(["Kit", "Palette Pick", "Hit Feel"]);
    expect(open()?.getAttribute("aria-label")).toBe("Kit");
    expect(title()).toBe("Kit");
    expect(open()!.querySelector(".skills-open-title p")?.textContent).toBe("2 Skills");
    // 以收藏命名的技能是先来的；安装它会带其他的。
    expect([...open()!.querySelectorAll(".skills-open-row strong")].map((name) => name.textContent)).toEqual(["KitMain", "Helper"]);

    // ++++ 踩卡，按键也一样；第一个没有前置的。
    expect(control("Previous").disabled).toBe(true);
    const press = (key: string) => act(async () => {
      open()!.querySelector(".discover-dialog-body")!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    });
    await press("ArrowRight");
    expect(title()).toBe("Palette Pick");
    await act(async () => control("Next").click());
    expect(title()).toBe("Hit Feel");
    expect(control("Next").disabled).toBe(true);
    await press("ArrowLeft");
    await press("ArrowLeft");
    expect(title()).toBe("Kit");

    // 里面的技巧在原地打开，还有回来的路。
    const inList = (name: string) => [...open()!.querySelectorAll<HTMLButtonElement>(".skills-open-row")].find((each) => each.querySelector("strong")?.textContent?.startsWith(name))!;
    await act(async () => inList("Helper").click());
    expect(title()).toBe("Helper");
    await act(async () => open()!.querySelector<HTMLButtonElement>(".skills-open-back")!.click());
    await act(async () => inList("Kit").click());
    expect(title()).toBe("Kit");
    expect(open()!.querySelector('.skills-open-section[aria-label="Installs with"]')?.textContent).toBe("Installs withHelperhelper description");
    expect(open()!.querySelector(".skills-open-props")?.textContent).toBe("Call it with$kitSize2 KB");
    await act(async () => open()!.querySelector<HTMLButtonElement>(".skills-open-back")!.click());

    await act(async () => button("Install collection", open()!)!.click());
    const targets = [...document.querySelectorAll<HTMLButtonElement>(".ui-popover-menu [role^='menuitem']")];
    expect(targets.map((item) => item.textContent)).toEqual(["All projects", "Star Miner", "Forest Keeper"]);
    const { ApiError } = await vi.importActual<typeof import("../src/renderer/api/api.js")>(path.resolve("src/renderer/api/api.ts"));
    api.installMarketSkill.mockRejectedValueOnce(new ApiError("Kit is in Star Miner already.", 409, "skill-taken"));
    await act(async () => targets[1]!.click());
    expect(api.installMarketSkill).toHaveBeenCalledWith("kit", { scope: "project", project: "p1" }, false);
    const ask = [...document.querySelectorAll('[role="dialog"]')].find((each) => each !== open())!;
    expect(ask.textContent).toContain("Replace Kit?");
    await act(async () => button("Replace and install", ask)!.click());
    expect(api.installMarketSkill).toHaveBeenLastCalledWith("kit", { scope: "project", project: "p1" }, true);
    expect(api.installMarketSkill).toHaveBeenCalledTimes(2);
    expect(onOpenSkill).toHaveBeenCalledWith({ scope: "project", name: "kit", project: "p1" });
    expect(open()).toBeNull();
  });

  it("updates a market Skill from Installed, asking first when its files were changed", async () => {
    view.global = [skill("hit-feel", { source: { type: "market", version: "a".repeat(16) } }), skill("difficulty-curve")];
    updates = [{ name: "hit-feel", scope: "global", version: "a".repeat(16), latest: "b".repeat(16), modified: true }];
    await render();
    // 正在等待更新的标签标记。
    expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("InstalledUpdates available");
    expect(facts()).toMatchObject({ Source: "Skills market" });
    expect(rows().map((each) => Boolean(button("Update", each)))).toEqual([true, false, false]);
    // 开放的Skill的页面也提供它。
    expect(button("Update", host.querySelector(".plugin-head")!)).toBeDefined();
    await act(async () => button("Update", rows()[0]!)!.click());
    expect(api.updateMarketSkill).not.toHaveBeenCalled();
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Updating replaces those changes.");
    await act(async () => button("Update", document.querySelector('[role="dialog"]')!)!.click());
    expect(api.updateMarketSkill).toHaveBeenCalledWith("hit-feel", { scope: "global" }, true);
  });

  it("asks before updating a Skill whose files were changed since the page looked", async () => {
    const { ApiError } = await vi.importActual<typeof import("../src/renderer/api/api.js")>(path.resolve("src/renderer/api/api.ts"));
    view.global = [skill("hit-feel", { source: { type: "market", version: "a".repeat(16) } })];
    updates = [{ name: "hit-feel", scope: "global", version: "a".repeat(16), latest: "b".repeat(16), modified: false }];
    api.updateMarketSkill.mockRejectedValueOnce(new ApiError("Changed.", 409, "skill-changed"));
    await render();
    await act(async () => button("Update", rows()[0]!)!.click());
    expect(api.updateMarketSkill).toHaveBeenCalledWith("hit-feel", { scope: "global" }, false);
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Updating replaces those changes.");
  });
});
