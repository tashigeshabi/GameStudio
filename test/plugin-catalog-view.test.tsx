// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MarketPlugin, PluginMarketListing, PluginMarketSettings, StorePlugin } from "../src/shared/plugins/plugins.js";
import { PluginsSettings } from "../src/renderer/pages/plugins/plugins.js";
import type { PluginsTab } from "../src/renderer/app/routes.js";

function storePlugin(name: string, displayName: string, overrides: Partial<StorePlugin> = {}): StorePlugin {
  return {
    id: `ohmygame/${name}`,
    version: "1.0.0",
    revision: "a".repeat(64),
    displayName,
    description: "Fixture tool",
    capabilities: [],
    grants: { enabled: true, allowed: [] },
    bundled: true,
    everyProject: true,
    examples: [],
    settings: [],
    skills: [],
    adds: { projectTypes: [], panels: [], commands: [], mcpServers: [], modelProviders: [], agents: [], tools: 0, skills: 0 },
    ...overrides,
  };
}

function personal(name: string, displayName: string, overrides: Partial<StorePlugin> = {}): StorePlugin {
  return storePlugin(name, displayName, { id: `personal/${name}`, bundled: false, ...overrides });
}

let container: HTMLDivElement, root: ReturnType<typeof createRoot>;
let store: StorePlugin[];
let market: PluginMarketListing;
let marketSettings: PluginMarketSettings;
/** 安装路由添加的插件作为测试设置要求。 */
let freshSettings: StorePlugin["settings"];
beforeEach(() => {
  freshSettings = [];
  marketSettings = { index: "https://plugins.example.com/index.json", defaultIndex: "https://plugins.example.com/index.json", extra: [], download: "auto", proxy: "" };
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  market = { status: "off", plugins: [], blocked: [] };
  const off = { everyProject: false };
  store = [
    storePlugin("new-tool", "New tool", {
      appliesTo: ["web-game"],
      skills: [{ id: "skills/plan/SKILL.md", name: "plan-game", description: "Plan a game" }],
      adds: { projectTypes: [], panels: [], commands: [], mcpServers: ["Tool"], modelProviders: [], agents: [], tools: 0, skills: 1 },
    }),
    personal("zebra", "Zebra", { skills: [{ id: "skills/stripes/SKILL.md", name: "stripes", description: "Stripes" }] }),
    personal("alpha", "Alpha", { grants: { enabled: false, allowed: [] }, skills: [{ id: "skills/publish/SKILL.md", name: "publish-wechat", description: "Publish" }] }),
    storePlugin("game-studio", "Game Studio", { categories: ["workflow"], skills: [{ id: "skills/design/SKILL.md", name: "design-game", description: "Design a game" }] }),
    storePlugin("web-game-studio", "Web Game Studio", { categories: ["workflow"] }),
    storePlugin("threejs-world", "Three.js World", { categories: ["workflow"] }),
    storePlugin("cocos-creator", "Cocos Creator", { ...off, categories: ["engine"] }),
    storePlugin("unity", "Unity", { ...off, categories: ["engine"] }),
    storePlugin("wechat-minigame", "WeChat Mini Games", { ...off, categories: ["publishing"] }),
    storePlugin("douyin-minigame", "Douyin Mini Games", { ...off, categories: ["publishing"] }),
    storePlugin("blender", "Blender", { categories: ["art"], keywords: ["sculpt"] }),
    storePlugin("img2threejs", "Image to Three.js", { bundled: false, preinstalled: true, categories: ["art"] }),
    storePlugin("aseprite", "Aseprite", { ...off, categories: ["art"] }),
    storePlugin("tiled", "Tiled", { ...off, categories: ["art"] }),
    storePlugin("unreal-engine", "Unreal Engine", { ...off, grants: { enabled: false, allowed: [] }, categories: ["engine"], adds: { projectTypes: [], panels: [], commands: [], mcpServers: ["Unreal"], modelProviders: [], agents: ["Unreal agent"], tools: 0, skills: 0 } }),
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init: RequestInit = {}) => {
      const route = new URL(String(url), "http://localhost").pathname.replace(
        /^\/api/,
        "",
      );
      if (route === "/health") return Response.json({ status: "ok" });
      if (route === "/plugins/setup-sessions") return Response.json([]);
      if (route === "/plugin-store/plugins") return Response.json(store);
      if (route === "/plugin-market") return Response.json(market);
      if (route === "/settings/plugin-market") {
        if (init.method === "PUT") marketSettings = { ...marketSettings, ...JSON.parse(String(init.body)) };
        return Response.json(marketSettings);
      }
      if (route === "/plugin-market/avatars/42" || route === "/plugin-market/images") return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), { headers: { "Content-Type": "image/png" } });
      if (init.method === "PUT" && route.startsWith("/plugin-store/") && route.endsWith("/every-project")) {
        const id = route.slice("/plugin-store/".length, -"/every-project".length);
        store.find((plugin) => plugin.id === id)!.everyProject = JSON.parse(String(init.body)).on;
        return new Response(null, { status: 204 });
      }
      if (init.method === "POST" && route === "/plugin-sources/inspect")
        return Response.json({ source: { type: "github", url: "https://github.com/acme/fresh", commit: "a".repeat(40) }, digest: "b".repeat(64), id: "acme/fresh", version: "1.0.0", displayName: "Fresh", description: "Fresh", appWide: true, asks: [], adds: { projectTypes: [], panels: [], commands: [], mcpServers: [], modelProviders: [], agents: [], tools: 0, skills: 1 }, settings: false, installedVersions: [] });
      if (init.method === "POST" && route === "/plugin-sources/install") {
        store.push(storePlugin("fresh", "Fresh", { id: "acme/fresh", bundled: false, origin: { type: "github", repository: "acme/fresh", commit: "a".repeat(40) }, skills: [{ id: "skills/fresh/SKILL.md", name: "fresh-skill", description: "Fresh" }], settings: freshSettings }));
        return Response.json({ id: "acme/fresh", version: "1.0.0" }, { status: 201 });
      }
      throw new Error(`Unexpected request: ${route}`);
    }),
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

/** 页面作为应用路径：打开插件或标签会改变它给出的内容。 */
function Routed({ pluginId, tab, section }: { pluginId?: string; tab?: PluginsTab; section?: "create-art" }) {
  const [route, setRoute] = useState<{ pluginId?: string; tab?: PluginsTab }>({ pluginId, tab });
  return <PluginsSettings {...(route.pluginId ? { pluginId: route.pluginId } : {})} {...(route.tab ? { tab: route.tab } : {})} {...(section ? { section } : {})}
    onPluginChange={(id, next) => setRoute({ ...(id ? { pluginId: id } : {}), ...(next ? { tab: next } : {}) })}
    onTabChange={(next) => setRoute({ tab: next })} onTryPlugin={async () => {}} />;
}

/** 标签上的页面，除非说已安装；发现是页面本身的第一。 */
async function renderCatalog(pluginId?: string, tab: "installed" | "discover" = "installed") {
  await act(async () =>
    root.render(
      <PluginsSettings
        {...(pluginId ? { pluginId } : {})}
        tab={tab}
        onPluginChange={() => {}}
        onTryPlugin={async () => {}}
      />,
    ),
  );
}
function cards(parent: ParentNode = container) {
  return [...parent.querySelectorAll(".plugin-card-name, .installed-plugin-inventory:not([hidden]) .installed-plugin-name")].filter((item) => !item.closest(".installed-plugin-workspace[style*='display: none']")).map(
    (item) => item.textContent,
  );
}
async function click(label: string) {
  const button = [...document.querySelectorAll("button")].find(
    (button) =>
      button.textContent === label ||
      button.getAttribute("aria-label") === label ||
      (button.matches(".plugins-rail-item") && button.querySelector(".plugins-rail-label")?.textContent === label) ||
      (button.getAttribute("role") === "tab" && button.textContent?.startsWith(label)),
  )!;
  expect(button, label).toBeTruthy();
  await act(async () => button.click());
}
async function search(value: string, label = "Search plugins") {
  const input = container.querySelector<HTMLInputElement>(
    `[aria-label="${label}"]`,
  )!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("plugin catalog browsing", () => {
  it("lists every installed plugin once, including those a project turns on, and the person's own in Mine too", async () => {
    await renderCatalog();
    // 在发现者团体中，每个团体都有名字；人物制作的作品也出现在Mine中。
    const own = ["Alpha", "Zebra"];
    expect([...cards()].sort()).toEqual(store.map((plugin) => plugin.displayName).sort());
    expect([...container.querySelectorAll(".installed-plugin-group h2")].map((item) => item.textContent)).toEqual([
      "Engines & platforms", "Creation", "Testing & publishing", "Workflow & integrations", "Other",
    ].filter((title) => container.querySelector(`section[aria-label="${title}"]`)));
    // 发动机的智能体和服务是其中的一部分。
    const engines = container.querySelector('.installed-plugin-inventory:not([hidden]) section[aria-label="Engines & platforms"]')!;
    expect([...engines.querySelectorAll(".installed-plugin-name")].map((name) => name.textContent)).toEqual(["Cocos Creator", "Unity", "Unreal Engine"]);
    const unreal = [...container.querySelectorAll(".installed-plugin-row")].find((item) => item.textContent?.includes("Unreal Engine"))!;
    expect(unreal.textContent).toContain("Disabled");
    expect(unreal.querySelector('[role="switch"]')).toBeNull();
    await click("Mine");
    expect(cards()).toEqual(own);
    await renderCatalog("ohmygame/unity");
    expect(container.querySelector('[aria-label="Turn Unity on in every project"]')?.getAttribute("aria-checked")).toBe("false");
  });

  it("keeps rows in place when switched for every project", async () => {
    await renderCatalog();
    const before = cards();
    await renderCatalog(store.find((plugin) => plugin.displayName === "Blender")!.id);
    const blender = () => container.querySelector('[aria-label="Turn Blender on in every project"]');
    await click("Turn Blender on in every project");
    expect(cards()).toEqual(before);
    expect(blender()?.getAttribute("aria-checked")).toBe("false");
    await click("Turn Blender on in every project");
    expect(cards()).toEqual(before);
    expect(blender()?.getAttribute("aria-checked")).toBe("true");
  });

  it("offers Create with AI in Mine when the person has made nothing", async () => {
    store = store.filter((plugin) => !plugin.id.startsWith("personal/"));
    await renderCatalog();
    await click("Mine");
    expect(container.querySelector(".installed-plugins")?.hasAttribute("hidden")).toBe(true);
    expect(container.textContent).toContain("You haven't made a plugin yet");
    expect([...container.querySelectorAll("button")].map((button) => button.textContent)).toContain("Create with AI");
  });

  it("searches installed plugins by description, name, keywords, agents, and skills", async () => {
    await renderCatalog();
    await search("Mini Games");
    expect(cards()).toEqual(["Douyin Mini Games", "WeChat Mini Games"]);
    await search("a");
    expect(cards()).toContain("Blender");
    // 关键词和插件添加的名称也被搜索。
    await search("sculpt");
    expect(cards()).toEqual(["Blender"]);
    await search("unreal agent");
    expect(cards()).toEqual(["Unreal Engine"]);
    // 每个标签搜索自己的列表。
    await search("publish-wechat");
    expect(cards()).toEqual(["Alpha"]);
    await click("Mine");
    expect(cards()).toEqual(["Alpha"]);
    await click("Installed");
    await search("missing tool");
    expect(cards()).toEqual([]);
    expect(container.textContent).toContain("No matching plugins");
    await click("Clear");
    expect(
      container.querySelector<HTMLInputElement>('[aria-label="Search plugins"]')
        ?.value,
    ).toBe("");
    expect(cards()).toContain("Game Studio");
  });

  it("adds plugins from a menu that closes on Escape", async () => {
    await renderCatalog();
    const add = [...container.querySelectorAll<HTMLButtonElement>(".plugins-toolbar button")].find((button) => button.textContent === "Add")!;
    await act(async () => add.click());
    expect(add.getAttribute("aria-expanded")).toBe("true");
    const items = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ];
    expect(items.map((item) => item.textContent)).toEqual(["Create with AI", "From GitHub or this computer", "Add MCP service"]);
    // 市场是分帐，所以菜单不再提供。
    expect(items.map((item) => item.textContent)).not.toContain("Browse plugins");
    expect(document.activeElement).toBe(items[0]);
    await act(async () =>
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      ),
    );
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(add.getAttribute("aria-expanded")).toBe("false");

    await act(async () => add.click());
    await act(async () =>
      [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
        .find((item) => item.textContent === "From GitHub or this computer")!
        .click(),
    );
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(document.querySelector(".ui-dialog-title")?.textContent).toBe(
      "Add a plugin",
    );
  });

  describe("with the plugin market", () => {
    const listed = (name: string, fields: Partial<MarketPlugin> = {}): MarketPlugin => ({
      id: `acme/${name}`, version: "1.0.0", displayName: `Market ${name}`, description: "From GitHub",
      asks: [], adds: { skills: 2 }, featured: false, sourceVerified: false, repository: `https://github.com/acme/${name}`, ...fields,
    });
    const fromMarket = (name: string, version = "1.0.0"): StorePlugin => personal(name, `Installed ${name}`, {
      id: `acme/${name}`, version, origin: { type: "github", repository: `acme/${name}`, commit: "c".repeat(40), release: `v${version}` },
    });
    const section = (title: string) => container.querySelector(`section[aria-label="${title}"]`)!;

    const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');

    it("opens on Discover, marking only what's installed, and opens a plugin on its own page", async () => {
      store.push(fromMarket("owned"));
      market = { status: "ready", blocked: [], plugins: [
        listed("picked", { featured: true }), listed("popular", { sourceVerified: true, stars: 1200, repository: "https://github.com/acme/popular" }), listed("owned"),
        listed("official", { id: "ohmygame/official", repository: "https://github.com/WhiteTowerAI/ohmygame-plugins", avatar: "42" }),
        listed("avatar", { sourceVerified: true, avatar: "42", icon: "./icon.png" }),
      ] };
      const opened: Array<string | undefined> = [];
      await act(async () => root.render(<PluginsSettings onPluginChange={(id) => opened.push(id)} onTryPlugin={async () => {}} />));
      expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("Discover");
      // 特色等待市场采摘：指数标记一个既不显示一节，也不移动上。
      expect(container.querySelector('section[aria-label="Featured"]')).toBeNull();
      expect([...container.querySelectorAll(".plugins-rail-item")].map((item) => item.textContent)).not.toContain("Featured");
      // 区域不取的插件在其它区域，名称。
      expect(cards(section("Other"))).toEqual(["Market avatar", "Market official", "Market owned", "Market picked", "Market popular"]);
      await click("Other");
      expect(container.querySelector('.plugins-rail-item[aria-current="true"] .plugins-rail-label')?.textContent).toBe("Other");
      expect(cards(section("Other"))).toEqual(["Market avatar", "Market official", "Market owned", "Market picked", "Market popular"]);
      const card = (name: string) => [...section("Other").querySelectorAll(".plugin-card")].find((item) => item.textContent?.includes(name))!;
      // 一张卡是一键：从它的页面中添加。
      expect(card("Market popular").querySelectorAll("button")).toHaveLength(1);
      expect(card("Market owned").querySelector(".ui-badge")?.textContent).toBe("Installed");
      // 一个社区插件说它是谁的； OhMyGame 的说无所謂。
      expect(card("Market popular").querySelector(".plugin-card-fact")?.textContent).toBe("Community · @acme");
      expect(card("Market official").querySelector(".plugin-card-fact")).toBeNull();
      // 安装是卡片的一个标记：官方，Beta和经核实的来源都在插件的页面上。
      expect(card("Market official").querySelector('[aria-label="Official"]')).toBeNull();
      expect(card("Market popular").querySelector('[aria-label="Source verified"]')).toBeNull();
      // 没有图标，卡片会显示插件的第一个字母，每次使用相同的颜色。
      const letter = card("Market popular").querySelector<HTMLElement>(".plugin-monogram")!;
      expect(letter.textContent).toBe("M");
      expect(letter.style.getPropertyValue("--monogram-hue")).toMatch(/^var\(--hue-[a-z]+\)$/);
      // 有了它自己的图标，从包文件镜中读取；出版商的化身只在其页面上。
      await vi.waitFor(() => expect(card("Market avatar").querySelector(".plugin-tile img")).toBeTruthy());
      expect(card("Market official").querySelector(".plugin-tile img")).toBeNull();
      expect(card("Market official").querySelector(".plugin-monogram")?.textContent).toBe("M");
      // 一张卡打开插件的页面，安装与否。
      await act(async () => card("Market popular").querySelector<HTMLButtonElement>(".plugin-card-link")!.click());
      await act(async () => card("Market owned").querySelector<HTMLButtonElement>(".plugin-card-link")!.click());
      expect(opened).toEqual(["acme/popular", "acme/owned"]);
      expect(dialog()).toBeNull();
      await search("popular");
      expect(cards()).toEqual(["Market popular"]);
    });

    it("gives a plugin that isn't installed the installed one's page, with its marks, and comes back to the list", async () => {
      market = { status: "ready", blocked: [], plugins: [
        listed("popular", { sourceVerified: true, stars: 1200, avatar: "42" }),
        listed("official", { id: "ohmygame/official", beta: true, repository: "https://github.com/WhiteTowerAI/ohmygame-plugins" }),
      ] };
      await act(async () => root.render(<Routed tab="discover" />));
      await act(async () => [...container.querySelectorAll<HTMLButtonElement>(".plugin-card-link")].find((item) => item.textContent?.includes("Market official"))!.click());
      expect(document.querySelector(".plugin-head h1")?.textContent).toContain("Market official");
      expect(document.querySelector('.plugin-head [aria-label="Official"]')).toBeTruthy();
      expect(document.querySelector(".plugin-head")?.textContent).toContain("Beta");
      // 它打开了牌，它留下。
      expect(container.querySelector(".plugins-grid")).not.toBeNull();
      await click("Close");
      expect(cards()).toEqual(["Market official", "Market popular"]);
      await act(async () => [...container.querySelectorAll<HTMLButtonElement>(".plugin-card-link")].find((item) => item.textContent?.includes("Market popular"))!.click());
      await vi.waitFor(() => expect(document.querySelector(".plugin-side .plugin-publisher img")).toBeTruthy());
      expect(document.querySelector(".plugin-side")?.textContent).toContain("Source verified");
    });

    it("opens a plugin in a dialog over the cards, steps to the next with the arrows, and closes on Esc", async () => {
      market = { status: "ready", blocked: [], plugins: [listed("other", { categories: ["audio"] }), listed("voices", { categories: ["audio"] })] };
      await act(async () => root.render(<Routed tab="discover" />));
      await act(async () => [...container.querySelectorAll<HTMLButtonElement>(".plugin-card-link")].find((item) => item.textContent?.includes("Market voices"))!.click());
      const open = () => document.querySelector<HTMLElement>(".discover-dialog");
      expect(open()?.getAttribute("aria-label")).toBe("Market voices");
      expect(open()?.querySelector(".plugin-head h1")?.textContent).toBe("Market voices");
      expect(cards()).toEqual(["Market other", "Market voices"]);
      // 最后一张牌后面什么都没有；QQ步到前面的一张。
      expect(open()!.querySelector<HTMLButtonElement>('[aria-label="Next"]')!.disabled).toBe(true);
      const press = (key: string) => act(async () => open()!.querySelector(".discover-dialog-body")!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));
      await press("ArrowLeft");
      expect(open()?.querySelector(".plugin-head h1")?.textContent).toBe("Market other");
      await act(async () => open()!.querySelector<HTMLButtonElement>('[aria-label="Next"]')!.click());
      expect(open()?.querySelector(".plugin-head h1")?.textContent).toBe("Market voices");
      await press("Escape");
      expect(open()).toBeNull();
      expect(cards()).toEqual(["Market other", "Market voices"]);
    });

    it("opens the section a link names and keeps it, while a new search looks through all of Discover", async () => {
      market = { status: "ready", blocked: [], plugins: [listed("pixels", { categories: ["art"] }), listed("voices", { categories: ["audio"] })] };
      const current = () => container.querySelector('.plugins-rail-item[aria-current="true"] .plugins-rail-label')?.textContent;
      await act(async () => root.render(<Routed tab="discover" section="create-art" />));
      expect(current()).toBe("Art");
      expect(cards()).toEqual(["Market pixels"]);
      // 横跨标签，并附带打开的插件。
      await click("Installed");
      await click("Discover");
      expect(cards()).toEqual(["Market pixels"]);
      await act(async () => container.querySelector<HTMLButtonElement>(".plugin-card-link")!.click());
      expect(document.querySelector(".discover-dialog .plugin-head h1")?.textContent).toContain("Market pixels");
      expect(current()).toBe("Art");
      await click("Close");
      expect(current()).toBe("Art");
      await click("All");
      expect(cards()).toEqual(["Market pixels", "Market voices"]);
      // 全部关闭组；选择它再次打开它。
      expect(container.querySelector('.plugins-rail [role="group"]')).toBeNull();
      await click("Creation");
      await click("Audio");
      expect(cards()).toEqual(["Market voices"]);
      await search("pixels");
      expect(current()).toBe("All");
      expect(cards()).toEqual(["Market pixels"]);
    });

    it("opens a plugin got from Discover on Settings when it needs a key", async () => {
      freshSettings = [{ name: "apiKey", type: "secret", title: "API key" }];
      market = { status: "ready", blocked: [], plugins: [listed("fresh", { categories: ["audio"] })] };
      await act(async () => root.render(<Routed tab="discover" />));
      await act(async () => container.querySelector<HTMLButtonElement>(".plugin-card-link")!.click());
      await click("Get");
      await vi.waitFor(() => expect(document.querySelector(".ui-dialog-title")?.textContent).toBe("Add Fresh?"));
      await act(async () => document.querySelector<HTMLFormElement>("#plugin-add-form")!.requestSubmit());
      await vi.waitFor(() => expect(document.querySelector(".plugin-head h1")?.textContent).toContain("Fresh"));
      // 仍然在牌面上，现在安装的插件的页面。
      expect(document.querySelector('.discover-dialog [role="tab"][aria-selected="true"]')?.textContent).toBe("Settings");
    });

    it("finds a plugin by its keywords and what it adds, and searches for a keyword from its page", async () => {
      market = { status: "ready", blocked: [], plugins: [
        listed("agents", { categories: ["agent"], adds: { agents: 1 }, names: ["Gemini CLI"] }),
        listed("flow", { categories: ["provider"], adds: { providers: 1 }, providerKinds: ["language"], keywords: ["aggregator", "LLM"] }),
        listed("router", { categories: ["provider"], adds: { providers: 1 }, providerKinds: ["language"], keywords: ["aggregator"] }),
        listed("pixels", { categories: ["art"] }),
      ] };
      await act(async () => root.render(<Routed tab="discover" />));
      await search("gemini");
      expect(cards()).toEqual(["Market agents"]);
      await search("aggregator");
      expect(cards()).toEqual(["Market flow", "Market router"]);
      await search("");
      await act(async () => [...section("Creation").querySelectorAll<HTMLButtonElement>(".plugin-card-link")][0]!.click());
      expect(document.querySelector(".plugin-keywords")).toBeNull();
      await click("Close");
      await act(async () => [...container.querySelectorAll<HTMLButtonElement>(".plugin-card-link")].find((item) => item.textContent?.includes("Market flow"))!.click());
      expect([...document.querySelectorAll(".plugin-keyword")].map((item) => item.textContent)).toEqual(["aggregator", "LLM"]);
      // 页面搜索中的关键词。
      await act(async () => document.querySelector<HTMLButtonElement>(".plugin-keyword")!.click());
      expect(document.querySelector(".plugin-head")).toBeNull();
      expect(container.querySelector<HTMLInputElement>('[aria-label="Search plugins"]')?.value).toBe("aggregator");
      expect(cards()).toEqual(["Market flow", "Market router"]);
    });

    it("sorts plugins by what they are, then by what they make, which a search finds by name in either language", async () => {
      const provider = { adds: { providers: 1 } };
      market = { status: "ready", blocked: [], plugins: [
        listed("chat", { ...provider, categories: ["provider"], providerKinds: ["language"] }),
        listed("studio", { ...provider, categories: ["gateway", "provider"], providerKinds: ["language", "image", "video"] }),
        listed("canvas", { ...provider, categories: ["provider"], providerKinds: ["image", "video"] }),
        listed("voices", { ...provider, categories: ["provider"], providerKinds: ["audio"], description: "Speech for characters" }),
        // 其自己的模型和一种使用它们的技能：一种模型服务和一种艺术工具。
        listed("sprites", { adds: { providers: 1, skills: 1 }, categories: ["art"], providerKinds: ["image"] }),
        listed("coder", { adds: { agents: 1, providers: 1 }, categories: ["agent", "provider"], providerKinds: ["language"] }),
        listed("pixels", { categories: ["art"] }),
        // 引擎的工具和技能是它的一部分，不管它说什么。
        listed("engine", { adds: { projectTypes: 1, tools: 3, skills: 1 }, categories: ["engine", "publishing"] }),
        listed("look", { adds: { themes: 1 }, categories: ["theme"] }),
        // 一个市场不说的那种模式服务是在其他的，而不是丢失的。
        listed("bare", { adds: { providers: 1 }, categories: ["provider"] }),
      ] };
      await renderCatalog(undefined, "discover");
      const card = (name: string) => [...container.querySelectorAll(".plugin-card")].find((item) => item.textContent?.includes(name))!;
      const listedIn = async (label: string, heading = label) => { await click(label); return cards(section(heading)); };
      const nav = container.querySelector(".plugins-rail")!;
      const rail = () => [...nav.querySelectorAll("button")].map((item) => item.getAttribute("data-nested") ? `- ${item.textContent}` : item.textContent);
      // 副列表有市场有东西的组；一个有多个部分的组向它们开放。
      expect(rail()).toEqual(["All10", "Engines & platforms1", "Agents1", "AI models6", "Creation2", "Other2"]);
      expect(await listedIn("Engines & platforms")).toEqual(["Market engine"]);
      expect(await listedIn("Agents")).toEqual(["Market coder"]);
      await click("AI models");
      expect(rail()).toEqual(["All10", "Engines & platforms1", "Agents1", "AI models6",
        "- Gateways1", "- Language3", "- Image3", "- Video2", "- Audio1", "Creation2", "Other2"]);
      // 一组列出每个插件一次，在第一节中，所以只有Gateways下方的网关。
      expect([...container.querySelectorAll(".plugins-section h2")].map((item) => item.textContent)).toEqual(["Gateways", "Language", "Image", "Audio"]);
      expect(cards(section("AI models · Language"))).toEqual(["Market chat", "Market coder"]);
      expect(cards(section("AI models · Image"))).toEqual(["Market canvas", "Market sprites"]);
      // 一种类型的自己的部分拥有制作自己的模型，然后是网关的服务。
      expect(await listedIn("Language", "AI models · Language")).toEqual(["Market chat", "Market coder", "Market studio"]);
      expect(await listedIn("Image", "AI models · Image")).toEqual(["Market canvas", "Market sprites", "Market studio"]);
      expect(await listedIn("Audio", "AI models · Audio")).toEqual(["Market voices"]);
      // 选另一组人就关了。
      await click("Agents");
      expect(rail()).toEqual(["All10", "Engines & platforms1", "Agents1", "AI models6", "Creation2", "Other2"]);
      // 带一节的组本身显示。
      expect(await listedIn("Creation")).toEqual(["Market pixels", "Market sprites"]);
      expect(await listedIn("Other", "Other · Appearance")).toEqual(["Market look"]);
      expect(cards(section("Other · Uncategorized"))).toEqual(["Market bare"]);
      await click("All");
      expect([...container.querySelectorAll(".plugins-section")].map((item) => item.getAttribute("aria-label"))).toEqual(["Engines & platforms", "Agents", "AI models", "Creation", "Other"]);
      // 一个网关说，它能做什么；一个服务，使一种服务也不需要。
      expect(card("Market studio").querySelector(".plugin-card-fact")?.textContent).toBe("Community · @acme · Gateway · Language · Image · Video");
      expect(card("Market canvas").querySelector(".plugin-card-fact")?.textContent).toBe("Community · @acme · Image · Video");
      expect(card("Market voices").querySelector(".plugin-card-fact")?.textContent).toBe("Community · @acme");
      // 搜索会使其空出的组灰化。即使没有插件说出这个词，区域的名称也会找到其中的所在。
      await search("配音");
      expect(cards()).toEqual(["Market voices"]);
      expect([...nav.querySelectorAll(".plugins-rail-item:disabled .plugins-rail-label")].map((item) => item.textContent)).toContain("Creation");
      await search("vid");
      expect(cards()).toEqual(["Market canvas", "Market studio"]);
    });

    it("reviews a listed plugin from Get on its page, which a link opens too", async () => {
      market = { status: "ready", blocked: [], plugins: [listed("picked", { longDescription: "Picks things.", categories: ["art"], appliesTo: ["web-game"], asks: ["native"], adds: { skills: 2, panels: 1 },
        publishedAt: "2026-11-01T00:00:00.000Z", createdAt: "2026-06-01T00:00:00.000Z", size: 1_572_864 })] };
      await renderCatalog("acme/picked", "discover");
      await vi.waitFor(() => expect(document.querySelector(".plugin-head h1")?.textContent).toBe("Market picked"));
      const side = document.querySelector('[aria-label="Information"]')!;
      expect(side.querySelector(".plugin-publisher")?.textContent).toBe("@acme");
      expect(side.textContent).toContain("Art");
      expect(side.textContent).toContain("Web Game");
      expect(side.textContent).toContain("First published");
      // 其版本，大小和更新时也存在，因为一个安装的页面有它们。
      expect(side.textContent).toContain("Versionv1.0.0");
      expect(side.textContent).toContain("Size1.5 MB");
      expect(side.textContent).toContain("Updated");
      expect(document.querySelector(".plugin-stats")).toBeNull();
      expect(document.body.textContent).toContain("Picks things.");
      expect(document.body.textContent).toContain("Run its own code on this computer");
      expect(document.querySelector(".plugin-store-adds")?.textContent).toContain("Panel1");
      await click("Get");
      // 插件上加一个对话框。
      const dialogs = [...document.querySelectorAll('[role="dialog"]')];
      expect(dialogs).toHaveLength(2);
      expect(dialogs[1]!.querySelector(".ui-dialog-title")?.textContent).toMatch(/^Add /);
    });

    it("shows a few of each section in All, and all of one when it's picked", async () => {
      market = { status: "ready", blocked: [], plugins: Array.from({ length: 15 }, (_, index) => listed(`p${String(index).padStart(2, "0")}`, { categories: ["art"] })) };
      await act(async () => root.render(<Routed tab="discover" />));
      // 最多8，宽页上两行4；较窄的网格显示前6( plugins.css )。
      expect(cards(section("Creation"))).toHaveLength(8);
      expect(section("Creation").querySelector(".plugins-grid.is-preview")).not.toBeNull();
      await click("All 15");
      expect(cards(section("Creation"))).toHaveLength(15);
      expect(container.textContent).not.toContain("All 15");
      // 打开，插件又关闭，部分仍被选中，所以列表如原样回。
      await act(async () => [...container.querySelectorAll<HTMLButtonElement>(".plugin-card-link")].at(-1)!.click());
      await click("Close");
      expect(cards(section("Creation"))).toHaveLength(15);
      // 搜索显示它找到的所有东西。
      await search("market p1");
      expect(cards()).toHaveLength(5);
      expect(container.querySelector(".plugins-grid.is-preview")).toBeNull();
    });

    it("keeps the way into a section that fits All but not a narrow grid's six", async () => {
      market = { status: "ready", blocked: [], plugins: Array.from({ length: 7 }, (_, index) => listed(`p${index}`, { categories: ["art"] })) };
      await act(async () => root.render(<Routed tab="discover" />));
      expect(cards(section("Creation"))).toHaveLength(7);
      expect(container.textContent).toContain("All 7");
    });

    it("says so when the market can't be reached, or may be out of date, and still shows the page", async () => {
      market = { status: "unavailable", plugins: [], blocked: [] };
      await renderCatalog();
      await click("Discover");
      expect(container.textContent).toContain("Couldn't load the plugin list");
      await click("Installed");
      expect(cards()).toContain("Game Studio");
      market = { status: "stale", plugins: [listed("picked")], blocked: [] };
      await act(async () => root.unmount());
      root = createRoot(container);
      await renderCatalog();
      await click("Discover");
      expect(cards()).toContain("Market picked");
      expect(container.textContent).toContain("may be out of date");
    });

    it("offers a newer version only for a plugin added from the market", async () => {
      // GitHub 的 GitHub 分支更新；其它寄存器的发布不是列出的插件。
      const branch = { ...fromMarket("branch"), origin: { type: "github", repository: "acme/branch", commit: "c".repeat(40) } } satisfies StorePlugin;
      const elsewhere = { ...fromMarket("elsewhere"), origin: { type: "github", repository: "evil/elsewhere", commit: "c".repeat(40), release: "v1.0.0" } } satisfies StorePlugin;
      // npm 不再更新第三方插件。
      const npm = { ...fromMarket("npm"), origin: { type: "npm", package: "@acme/npm", version: "1.0.0", registry: "npmjs" } } satisfies StorePlugin;
      store.push(fromMarket("owned"), personal("local", "Installed local", { id: "acme/local" }), branch, elsewhere, npm);
      market = { status: "ready", blocked: [], plugins: ["owned", "local", "branch", "elsewhere", "npm"].map((name) => listed(name, { version: "1.2.0" })) };
      await renderCatalog();
      const update = (name: string) => container.querySelector(`.installed-plugin-list button[aria-label="Update ${name}"]`);
      expect(update("Installed owned")).not.toBeNull();
      for (const name of ["local", "branch", "elsewhere", "npm"]) expect(update(`Installed ${name}`), name).toBeNull();
      expect([...container.querySelectorAll('section[aria-label="Updates"] .installed-plugin-name')].map((name) => name.textContent)).toEqual(["Installed owned"]);
      const installedTab = [...container.querySelectorAll('[role="tab"]')].find((tab) => tab.textContent?.startsWith("Installed"))!;
      expect(installedTab.querySelector(".ui-tab-dot")?.textContent).toBe("Updates available");
      await renderCatalog("acme/npm");
      expect(container.textContent).toContain("Installed from npm, so it no longer gets updates");
      await renderCatalog("acme/owned");
      await click("Update to 1.2.0");
      expect(document.querySelector(".ui-dialog")).toBeTruthy();
    });

    it("warns about an installed version the maintainers blocked, without switching it off", async () => {
      store.push(fromMarket("owned"));
      market = { status: "ready", plugins: [], blocked: [{ repository: "acme/owned", version: "1.0.0", reason: "steals keys" }] };
      await renderCatalog();
      const card = [...container.querySelectorAll(".installed-plugin-row")].find((item) => item.textContent?.includes("Installed owned"))!;
      expect(card.textContent).toContain("Blocked");
      expect(store.at(-1)!.grants?.enabled).toBe(true);
      await renderCatalog("acme/owned");
      expect(container.textContent).toContain("GameStudio blocked version 1.0.0: steals keys");
    });

    it("sets where plugins download from in Plugin sources, asking for an address only for a proxy", async () => {
      market = { status: "ready", blocked: [], plugins: [listed("picked")] };
      await renderCatalog(undefined, "discover");
      await click("Add");
      await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((item) => item.textContent === "Plugin sources")!.click());
      const dialog = () => document.querySelector<HTMLElement>(".ui-dialog")!;
      const trigger = () => dialog().querySelector<HTMLButtonElement>('[aria-label="Download from"]')!;
      await vi.waitFor(() => expect(trigger().textContent).toContain("Automatic"));
      expect(dialog().textContent).toContain("checked against its signature");
      // 默认索引仍被折叠。
      expect(dialog().querySelector<HTMLDetailsElement>("details")!.open).toBe(false);
      expect(dialog().querySelector('input[placeholder="https://proxy.example.com/"]')).toBeNull();
      await act(async () => trigger().click());
      // 每一选择都说它做什么。
      expect([...document.querySelectorAll('[role="option"]')].map((item) => item.textContent)).toEqual([
        "AutomaticPicked by region, then the other if it fails", "GitHubStraight from GitHub", "OhMyGame mirrorFaster in mainland China", "Through a proxyThrough your GitHub proxy"]);
      await act(async () => [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((item) => item.textContent?.startsWith("Through a proxy"))!.click());
      const address = dialog().querySelector<HTMLInputElement>('input[placeholder="https://proxy.example.com/"]')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(address, " https://ghproxy.example.com/ ");
        address.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => address.form!.requestSubmit());
      await vi.waitFor(() => expect(marketSettings).toMatchObject({ download: "proxy", proxy: "https://ghproxy.example.com/", extra: [] }));
    });

    it("picks up what the market reads later while the page stays open", async () => {
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      try {
        await renderCatalog();
        await click("Discover");
        expect(cards()).not.toContain("Market picked");
        market = { status: "ready", blocked: [], plugins: [listed("picked")] };
        await act(async () => { vi.advanceTimersByTime(2 * 60_000); });
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
        expect(cards()).toContain("Market picked");
      } finally {
        vi.useRealTimers();
      }
    });

    it("works the same when the market's route fails", async () => {
      vi.stubGlobal("fetch", vi.fn(async (url: string) => {
        const route = new URL(String(url), "http://localhost").pathname.replace(/^\/api/, "");
        if (route === "/health") return Response.json({ status: "ok" });
        if (route === "/plugins/setup-sessions") return Response.json([]);
        if (route === "/plugin-store/plugins") return Response.json(store);
        return Response.json({ error: "no" }, { status: 500 });
      }));
      await renderCatalog();
      await click("Discover");
      expect(container.querySelector('[role="alert"]')).toBeNull();
      await click("Installed");
      expect(cards()).toContain("Game Studio");
    });
  });

  it("switches tabs with the arrow keys, keeps the tab in the route, and has no counts", async () => {
    const shown: string[] = [];
    await act(async () => root.render(<PluginsSettings tab="installed" onTabChange={(tab) => shown.push(tab)} onPluginChange={() => {}} onTryPlugin={async () => {}} />));
    const tabs = [
      ...container.querySelectorAll<HTMLButtonElement>('[role="tablist"][aria-label="Plugins"] [role="tab"]'),
    ];
    expect(tabs.map((tab) => tab.textContent)).toEqual(["Discover", "Installed", "Mine"]);
    expect(tabs[1].getAttribute("aria-selected")).toBe("true");
    expect(container.querySelector('[role="tablist"] .plugins-count')).toBeNull();
    tabs[1].focus();
    await act(async () =>
      tabs[1].dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }),
      ),
    );
    expect(document.activeElement).toBe(tabs[0]);
    expect(tabs[0].getAttribute("aria-selected")).toBe("true");
    expect(shown).toEqual(["discover"]);
  });

  it("finds a newly added plugin by its skill name", async () => {
    await renderCatalog();
    await search("fresh-skill");
    expect(cards()).toEqual([]);
    await click("Add");
    await act(async () =>
      [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
        .find((item) => item.textContent === "From GitHub or this computer")!
        .click(),
    );
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('.ui-dialog [role="tab"]')].find((item) => item.textContent === "GitHub")!.click());
    const url = document.querySelector<HTMLInputElement>('.ui-dialog input[type="url"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(url, "https://github.com/acme/fresh");
      url.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => url.form!.requestSubmit());
    await vi.waitFor(() => expect(document.querySelector(".ui-dialog-title")?.textContent).toBe("Add Fresh?"));
    await act(async () => document.querySelector<HTMLFormElement>("#plugin-add-form")!.requestSubmit());
    await vi.waitFor(() => expect(cards()).toEqual(["Fresh"]));
  });
});

describe("plugin types a plugin works with", () => {
  it("names a type the app had as its own by that name, once, and another plugin's by its own id", async () => {
    const { appliesToLabels } = await import("../src/renderer/pages/plugins/plugin-catalog.js");
    expect(appliesToLabels(["general", "ohmygame/godot:godot-game", "godot-game", "acme/engine:level", "beta/maps:level"])).toEqual(["General Game", "Godot", "level", "level"]);
  });
});
