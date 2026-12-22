// @vitest-environment happy-dom
import path from "node:path";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { ExampleSummary } from "../src/shared/types/examples.js";
import { EXAMPLE_DOWNLOAD_UNAVAILABLE } from "../src/shared/types/examples.js";

const examples: ExampleSummary[] = [
  ...["circuit", "tidal", "ember", "wetland"].map((id) => ({ id, type: "web-game" as const, name: id, description: "" })),
  { id: "last-bus", type: "web-game", name: "Last Bus", description: "" },
  ...["garden", "harbor", "orbit", "meadow"].map((id) => ({ id, type: "web-game" as const, name: id, description: "" })),
];

vi.doMock(path.resolve("src/renderer/features/desktop/runtime-connection.ts"), async (original) => ({
  ...(await original<typeof import("../src/renderer/features/desktop/runtime-connection.js")>()),
  useReadyRuntimeGeneration: () => 1,
}));
vi.doMock(path.resolve("src/renderer/api/api.ts"), async (original) => ({
  ...(await original<typeof import("../src/renderer/api/api.js")>()),
  listProjects: async () => projects,
  listProjectTypes: () => listTypes(),
  listPluginStarters: async () => ({ plugins: [], commands: [] }),
  readProjectTypeCover: async () => new Blob(["png"], { type: "image/png" }),
  readPluginIconImage: async () => { throw new Error("no icon"); },
  listExamples: async () => examples,
  getExampleCover: async () => undefined,
  playExample,
  waitForRuntime: async () => undefined,
  getHomeComposerCapabilities: () => getCapabilities(),
  getProjectLocation: async () => ({ location: "/tmp/projects" }),
  createProject,
  createConversation: async () => ({ id: "first" }),
  listExploreGames: () => listGames(),
  getExploreGameCover: async () => undefined,
}));
// 家庭社区部分读到谁签了单才按键它的缓存。
vi.doMock(path.resolve("src/renderer/features/auth/auth.tsx"), async (original) => ({
  ...(await original<typeof import("../src/renderer/features/auth/auth.js")>()),
  useAuth: () => ({ state: { status: "signed-out" }, requestAccessToken: async () => undefined }),
}));
const listGames = vi.fn(async (): Promise<import("../src/shared/contracts/contracts.js").CommunityGame[]> => { throw new Error("offline"); });
const created = { id: "maze", name: "Maze", type: "web-game", updatedAt: "2026-10-31T00:00:00Z", workspacePath: "/tmp/maze", preview: { status: "waiting" } };
let projects: typeof created[] = [];
let projectTypes: import("../src/renderer/api/api.js").AvailableProjectType[] = [];
const listTypes = vi.fn(async () => projectTypes);
const getCapabilities = vi.fn(async () => ({ plugins: [], skills: [] }));
const createProject = vi.fn(async (_input: unknown): Promise<typeof created> => created);
const playExample = vi.fn(async (_id: string) => ({ url: "about:blank#example" }));
vi.doMock(path.resolve("src/renderer/layouts/page-frame.tsx"), () => ({
  PageFrame: ({ children, inert }: { children: React.ReactNode; inert?: boolean }) => <div className="page-frame" inert={inert}>{children}</div>,
}));
// 站到提示框中：用对话框的类型将它的信息手发到对话框中。
vi.doMock(path.resolve("src/renderer/features/project/project-prompt-creator.tsx"), () => ({
  ProjectPromptCreator: ({ below,onSubmit, typePending, type, placeholder }: { below?:()=>React.ReactNode;onSubmit: (message: unknown) => void; typePending?: boolean; type?: string; placeholder: string }) => (<>
    <p className="prompt-stand-in" data-type={type}>{placeholder}</p>
    <button type="button" disabled={typePending} onClick={() => onSubmit({ prompt: "Make a maze", mentions: [], attachments: [], mode: "normal", type })}>Send prompt</button>{below?.()}
  </>),
}));

const { useLeaveGuard } = await import("../src/renderer/app/app-navigation.js");
const { ApiError } = await import("../src/renderer/api/api.js");
const { Home } = await import("../src/renderer/pages/home/home.js");
const { resetCommunityCache } = await import("../src/renderer/pages/community/community-cache.js");
vi.mock("../src/renderer/api/engines/unreal.js", () => ({
  detectUnreal: async () => ({ engines: [{ version: "5.8", templates: ["third-person", "blank"] }], blender: true }),
}));
const { NewGameHost, openNewGame } = await import("../src/renderer/features/project/new-game.js");
const { ExampleShelf } = await import("../src/renderer/features/project/examples.js");
let root: ReturnType<typeof createRoot> | undefined;
let container: HTMLDivElement | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  vi.unstubAllGlobals();
  projects = [];
  projectTypes = [];
  listTypes.mockReset();
  playExample.mockClear();
  localStorage.clear();
  resetCommunityCache();
});

/** 带App的新游戏对话框回家，因为App挂载它们。 */
function Guard({ save }: { save: () => Promise<void> }) {
  useLeaveGuard(save, (error) => { throw error; });
  return null;
}

async function renderHome(props: { save?: () => Promise<void>; onCreate?: () => void; onOpen?: (id: string) => void; onOpenGame?: (id: string) => void; onNavigate?: (page: string) => void } = {}) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(<>
    {props.save && <Guard save={props.save} />}
    <Home onNavigate={props.onNavigate ?? (() => {})} onOpen={props.onOpen ?? (() => {})} onOpenGame={props.onOpenGame ?? (() => {})} />
    <NewGameHost onCreate={props.onCreate ?? (() => {})} onOpen={props.onOpen ?? (() => {})} />
  </>));
}

it("offers WeChat and Unreal games even with a legacy choice and installed plugin types", async () => {
  localStorage.setItem("ohmygame.home.projectType","web-game");
  projectTypes = [{ id: "acme/plain:game", title: "Plain", plugin: { id: "acme/plain", version: "1.0.0" } }];
  await renderHome();
  expect(container!.querySelector(".home-explore")).not.toBeNull();
  expect(container!.querySelector(".home-new")?.textContent).toContain("WeChat Mini Game");
  expect(container!.querySelector(".home-new")?.textContent).toContain("Native JavaScript");
  await act(async () => openNewGame({type:"web-game"}));
  expect(document.querySelector(".new-game-dialog")?.textContent).toContain("WeChat Mini Game");
  expect(document.querySelector(".new-game-types")).toBeNull();
});

it("ends with Community's most played games, the week's first, and the way to Community", async () => {
  const game = (id: string, views: number, daysAgo: number) => ({
    id, title: id, description: "", deploymentId: `${id}-1`, publishedAt: new Date(Date.now() - daysAgo * 86400000).toISOString(),
    author: { id: "a", displayName: "Ann" }, stats: { viewCount: views, likeCount: 0 },
  }) as unknown as import("../src/shared/contracts/contracts.js").CommunityGame;
  listGames.mockResolvedValueOnce([game("old-hit", 900, 40), game("this-week", 30, 2), game("quiet", 1, 60)]);
  const onNavigate = vi.fn();
  const onOpenGame = vi.fn();
  await renderHome({ onNavigate, onOpenGame });
  await vi.waitFor(() => expect(container!.querySelector("#home-community-heading")?.textContent).toBe("Popular in Community"));
  const titles = [...container!.querySelectorAll(".home-community .community-card-open")].map((title) => title.textContent);
  expect(titles).toEqual(["this-week", "old-hit", "quiet"]);
  // 社区之路与社区游戏，而不是模板坐在一起。
  expect(container!.querySelector(".home-explore .home-section-head")?.textContent).not.toContain("Go to Community");
  await act(async () => [...container!.querySelectorAll<HTMLButtonElement>(".home-community .home-section-head button")].find((button) => button.textContent === "Go to Community")!.click());
  expect(onNavigate).toHaveBeenCalledWith("community");
  // 游戏通过Home打开，所以Back返回这里。
  await act(async () => container!.querySelector<HTMLElement>(".home-community .community-card-open")!.click());
  expect(onOpenGame).toHaveBeenCalledWith("this-week");

  // 一分钟内回到家：名单只读了节目，就不再问了。
  const reads = listGames.mock.calls.length;
  await act(async () => root!.unmount());
  container!.remove();
  await renderHome();
  await vi.waitFor(() => expect(container!.querySelector("#home-community-heading")).not.toBeNull());
  expect(listGames.mock.calls.length).toBe(reads);
});

it("leaves the Community section out while its list can't load", async () => {
  await renderHome();
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  expect(container!.querySelector(".home-community")).toBeNull();
});

async function renderShelf({onOpen = () => {}}: {onOpen?:(id:string)=>void} = {}) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(<ExampleShelf examples={examples} covers={{}} onOpenProject={onOpen} />));
}

it("keeps Last Bus visible when the fifth example starts a partial row", async () => {
  const all = examples.splice(5);
  try {
    await renderShelf();
    const titles = [...container!.querySelectorAll(".home-explore-card strong")].map((title) => title.textContent);
    expect(titles).toEqual(examples.map((example) => example.name));
  } finally {
    examples.push(...all);
  }
});

it("waits for a Play click, shows download failure and retries in place", async () => {
  let fail!: (error: Error) => void;
  playExample.mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject; }));
  await renderShelf();
  expect(playExample).not.toHaveBeenCalled();

  const play = container!.querySelector<HTMLButtonElement>('.home-explore-card button[aria-label="Play Last Bus"]')!;
  await act(async () => play.click());
  const player = () => container!.querySelector<HTMLElement>(".example-player")!;
  expect(playExample).toHaveBeenCalledWith("last-bus");
  expect(player().querySelector('[role="status"]')?.textContent).toContain("Loading Last Bus");

  await act(async () => fail(new ApiError("details", 502, EXAMPLE_DOWNLOAD_UNAVAILABLE)));
  expect(player().querySelector('[role="alert"]')?.textContent).toBe("Could not download this example.");
  const retry = [...player().querySelectorAll("button")].find((button) => button.textContent === "Retry")!;
  await act(async () => retry.click());
  expect(playExample).toHaveBeenCalledTimes(2);
  expect(player().querySelector("iframe")?.getAttribute("src")).toBe("about:blank#example");
  await act(async () => player().querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click());
  expect(document.activeElement).toBe(play);
});

it("shows a pending Remix on its card and enables the action again after completion", async () => {
  let finish!: (project: typeof created) => void;
  createProject.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  const onOpen = vi.fn();
  await renderShelf({ onOpen });
  const card = container!.querySelector<HTMLElement>(".home-explore-card")!;
  const remix = card.querySelector<HTMLButtonElement>(".home-explore-remix")!;
  await act(async () => remix.click());
  expect(remix.disabled).toBe(true);
  expect(remix.textContent).toBe("Preparing Remix…");
  expect(onOpen).not.toHaveBeenCalled();
  await act(async () => finish(created));
  expect(onOpen).toHaveBeenCalledWith(created.id);
  expect(remix.disabled).toBe(false);
});

it("saves once and creates one playable WeChat project", async () => {
  projectTypes = [{ id: "acme/plain:game", title: "Plain", plugin: { id: "acme/plain", version: "1.0.0" } }];
  let saved!: () => void;
  const pending = new Promise<void>((resolve) => { saved = resolve; });
  const save = vi.fn(() => pending);
  const onOpen = vi.fn();
  createProject.mockClear();
  await renderHome({ save, onOpen });
  await act(async()=>openNewGame());
  const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent === text)!;
  const blank = button("Create playable project");
  await act(async () => { blank.click(); blank.click(); });
  expect(save).toHaveBeenCalledTimes(1);
  expect(createProject).not.toHaveBeenCalled();
  await act(async () => saved());
  expect(createProject).toHaveBeenCalledTimes(1);
  expect(createProject).toHaveBeenCalledWith({ type:"general", wechatGame:true });
  expect(onOpen).toHaveBeenCalledTimes(1);
});

it("configures a third-person Unreal project without a WeChat flag", async () => {
  const onCreate = vi.fn();
  await renderHome({ onCreate });
  await act(async()=>container!.querySelector<HTMLButtonElement>('[aria-label="Game engine"]')!.click());
  await act(async()=>[...document.querySelectorAll<HTMLButtonElement>(".agent-options button")].find(b=>b.querySelector(".option-label")?.textContent==="Unreal Engine")!.click());
  expect(container!.querySelector(".agent-environment")?.textContent).toContain("Windows PC");
  await act(async()=>[...document.querySelectorAll<HTMLButtonElement>(".agent-options button")].find(b=>b.getAttribute("aria-pressed")==="true"&&b.querySelector(".option-label")?.textContent!=="Unreal Engine")!.click());
  const button=(text:string)=>[...document.querySelectorAll<HTMLButtonElement>("button")].find(b=>b.textContent===text)!;
  await act(async()=>button("Send prompt").click());
  expect(document.body.textContent).toContain("UE 5.8");
  await act(async () => button("Create and start").click());
  expect(createProject).toHaveBeenCalledWith({ type: "general", unreal: { version: "5.8", template: "third-person", projectName: "MyGame" } });
  expect(onCreate).toHaveBeenCalledOnce();
});

it("starts a native WeChat project with the user's prompt", async () => {
  const onCreate = vi.fn();
  await renderHome({ onCreate });
  const send = [...document.querySelectorAll("button")].find(b=>b.textContent === "Send prompt")!;
  await act(async () => send.click());
  expect(createProject).toHaveBeenLastCalledWith({type:"general",wechatGame:true});
  expect(onCreate.mock.calls[0]?.[2]).toContain("Make a maze");
  expect(onCreate.mock.calls[0]?.[2]).toContain("wechat-game/");
});

it("copies a template directly without launching the preview",async()=>{
  const onOpen=vi.fn();
  await renderHome({onOpen});
  createProject.mockClear();
  const card=container!.querySelector<HTMLButtonElement>('.home-explore-card .home-whats-new-item')!;
  await act(async()=>{card.click();card.click()});
  expect(createProject).toHaveBeenCalledTimes(1);
  expect(createProject).toHaveBeenCalledWith({exampleId:"circuit",name:"circuit",type:"web-game"});
  expect(playExample).not.toHaveBeenCalled();
  expect(onOpen).toHaveBeenCalledWith("maze");
});
async function showRecent(){
 await act(async()=>container!.querySelectorAll<HTMLButtonElement>(".home-shelf-switch button")[1]!.click());
}

it("shows Continue to returning people as one row of cards under New project", async () => {
  projects = ["Storm Ruins", "Ghost Courier", "Cloud Run", "Kitchen Brawl", "Cat Cafe"].map((name, index) => ({ ...created, id: `p${index}`, name }));
  const onOpen = vi.fn();
  await renderHome({ onOpen });
  await showRecent();
  const section = () => container!.querySelector<HTMLElement>(".home-continue");
  expect(container!.querySelector(".home-first")).toBeNull();
  expect(container!.querySelector("#home-new-heading")?.textContent).toContain("Build With");
  // 一行牌，数量与架合（此处四张），最先。
  expect([...section()!.querySelectorAll(".home-continue-body .project-card-name")].map((name) => name.textContent)).toEqual(["Storm Ruins", "Ghost Courier", "Cloud Run", "Kitchen Brawl"]);
  // 与Projects一样，所有一种类型的牌都无类型标记。
  expect(section()!.querySelector(".project-card-type")).toBeNull();
  await act(async () => section()!.querySelector<HTMLButtonElement>(".project-card-open")!.click());
  expect(onOpen).toHaveBeenCalledWith("p0");
  // 最近的列表取代模板网格。
  expect([...container!.querySelectorAll(".home-section")].map((item) => item.classList[1])).toEqual(["home-new", "home-continue"]);
  expect(section()!.querySelector(".home-section-head [aria-expanded]")).toBeNull();
});

it("marks each card's type in Continue when the projects are of several types", async () => {
  projects = [{ ...created, id: "p0", name: "Storm Ruins" }, { ...created, id: "p1", name: "Sprites", type: "asset-canvas" }];
  await renderHome();
  await showRecent();
  expect(container!.querySelectorAll(".home-continue .project-card-type")).toHaveLength(2);
});

it.each([
  [1, false],
  [2, true],
  [3, true],
])("gives each of %i projects a card in Continue's row", async (count, allProjects) => {
  projects = ["Storm Ruins", "Ghost Courier", "Cloud Run"].slice(0, count).map((name, index) => ({ ...created, id: `p${index}`, name }));
  const onOpen = vi.fn();
  await renderHome({ onOpen });
  await showRecent();
  const section = container!.querySelector<HTMLElement>(".home-continue")!;
  expect(section.querySelectorAll(".home-continue-body .project-card-name")).toHaveLength(count);
  expect(section.querySelectorAll(".project-card-type")).toHaveLength(0);
  // 所有项目一旦出现就都显示不止一个。
  expect([...section.querySelectorAll("button")].some((item) => item.textContent === "All projects")).toBe(allProjects);
  await act(async () => section.querySelector<HTMLButtonElement>(".project-card-open")!.click());
  expect(onOpen).toHaveBeenCalledWith("p0");
});

it("blocks local creation while remote is selected and restores the directory on return", async () => {
  await renderHome({});
  const switchTo = async (label:string) => {
    await act(async()=>container!.querySelector<HTMLButtonElement>(".agent-environment button")!.click());
    const row = [...document.querySelectorAll<HTMLButtonElement>(".agent-options button")].find(b=>b.querySelector(".option-label")?.textContent===label);
    await act(async()=>row!.click());
  };
  await switchTo("Remote");
  expect(container!.querySelector<HTMLButtonElement>(".home-whats-new-item")?.disabled).toBe(true);
  expect([...container!.querySelectorAll("button")].find(b=>b.textContent==="Send prompt")!.disabled).toBe(true);
  expect(container!.querySelector('[aria-label="Working directory"]')).toBeNull();
  await switchTo("Local");
  expect([...container!.querySelectorAll("button")].find(b=>b.textContent==="Send prompt")!.disabled).toBe(false);
  await act(async()=>container!.querySelector<HTMLButtonElement>('[aria-label="Working directory"]')!.click());
  const input = document.querySelector<HTMLInputElement>(".project-search input")!;
  expect(input.placeholder).toBe("Search projects");
  expect(document.querySelector(".agent-options-directory")?.textContent).toContain("Open a folder");
  expect(document.querySelector(".agent-secondary")).toBeNull();
});

it("filters the full project list and opens the matching project", async () => {
  projects = Array.from({length:8}, (_, i) => ({...created, name:"Demo "+i, id:"p"+i}));
  const onOpen = vi.fn();
  await renderHome({onOpen});
  await act(async()=>container!.querySelector<HTMLButtonElement>('[aria-label="Working directory"]')!.click());
  const input = document.querySelector<HTMLInputElement>(".project-search input")!;
  await act(async()=>{
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(input,"demo 7");
    input.dispatchEvent(new Event("input",{bubbles:true}));
  });
  expect(document.querySelectorAll(".project-result")).toHaveLength(1);
  await act(async()=>document.querySelector<HTMLButtonElement>(".project-result")!.click());
  expect(onOpen).toHaveBeenCalledWith("p7");
  expect(document.querySelector(".agent-options-directory")).toBeNull();
});

it("flips the project picker above a bottom-right anchor", async () => {
  await renderHome();
  const trigger=container!.querySelector<HTMLButtonElement>('[aria-label="Working directory"]')!;
  trigger.getBoundingClientRect=()=>new DOMRect(innerWidth-80,innerHeight-44,80,36);
  await act(async()=>trigger.click());
  const panel=document.querySelector<HTMLElement>(".agent-options-directory")!;
  Object.defineProperties(panel,{offsetHeight:{value:200},offsetWidth:{value:300}});
  await act(async()=>{window.dispatchEvent(new Event("resize"))});
  expect(parseFloat(panel.style.top)+200).toBeLessThan(innerHeight-44);
  expect(parseFloat(panel.style.left)+300).toBeLessThanOrEqual(innerWidth-8);
  expect(panel.style.getPropertyValue("--available-height")).toBe((innerHeight-58)+"px");
});
