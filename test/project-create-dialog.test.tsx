// @vitest-environment happy-dom
import path from "node:path";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ConversationCapabilities,
  ProjectState,
} from "../src/shared/contracts/contracts.js";

const created: ProjectState = {
  id: "maze",
  name: "Untitled project",
  type: "godot-game",
  updatedAt: "2026-10-29T00:00:00Z",
  workspacePath: "/tmp/maze",
  preview: { status: "waiting" },
};
let capabilities: ConversationCapabilities = { plugins: [], skills: [] };
const createProject = vi.fn(async () => created);
const createConversation = vi.fn(async () => ({ id: "first" }));
const getHomeComposerCapabilities = vi.fn(async () => capabilities);
const getProjectFolderType = vi.fn(async (): Promise<{ type?: string }> => ({}));
const listProjectTypes = vi.fn(async () => [
  { id: "general", title: "General" },
  { id: "ohmygame/godot:godot-game", title: "Godot game", plugin: { id: "ohmygame/godot", version: "1.0.0" } },
  { id: "acme/tiles:map", title: "Tile Map", description: "A Tiled map game", plugin: { id: "acme/tiles", version: "2.1.0" } },
]);
const tilesAsking = [{ id: "acme/tiles:map", title: "Tile Map", plugin: { id: "acme/tiles", version: "2.1.0" }, asks: ["processes:tiled"] }];
const setProjectPlugin = vi.fn(async () => {});
const getProjectLocation = vi.fn(async (): Promise<{ location?: string; storage?: string }> => ({ storage: "/data/projects" }));
vi.doMock(path.resolve("src/renderer/api/api.ts"), async (original) => ({
  ...(await original<typeof import("../src/renderer/api/api.js")>()),
  getHomeComposerCapabilities,
  listProjectTypes,
  getProjectFolderType,
  waitForRuntime: async () => undefined,
  setProjectPlugin,
  createProject,
  createConversation,
  getProjectLocation,
}));
const { ProjectCreateDialog } =
  await import("../src/renderer/features/project/project-create-dialog.js");

const godot = { name: "godot", displayName: "Godot", marketplaceId: "ohmygame" };
const godotPlugin = {
  id: "ohmygame/godot",
  ...godot,
  description: "",
  marketplaceDisplayName: "OhMyGame",
  projectTypes: ["general", "godot-game"] as const,
  appliesTo: ["general", "ohmygame/godot:godot-game"],
};
const godotMessage = {
  prompt: "@Godot Make a maze",
  mentions: [godot],
  attachments: [],
  mode: "normal" as const,
};
let root: ReturnType<typeof createRoot>, container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  capabilities = { plugins: [], skills: [] };
  createProject.mockClear();
  createConversation.mockClear();
  setProjectPlugin.mockClear();
  getHomeComposerCapabilities.mockClear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const typeSelect = () =>
  document.querySelector<HTMLButtonElement>(
    '[role="dialog"] [aria-label="Type"]',
  )!;
async function typeOptions(): Promise<string[]> {
  await act(async () => typeSelect().click());
  // 每个选项的名称，不需要该类型名称的行。
  const options = [...document.querySelectorAll('[role="option"] .ui-option-text > span')].map(
    (option) => option.textContent ?? "",
  );
  await act(async () => typeSelect().click());
  return options;
}
function button(text: string): HTMLButtonElement {
  return [
    ...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
  ].find((element) => element.textContent === text)!;
}

describe("new project dialog", () => {
  it("defaults to native JavaScript with a fixed WeChat target even with plugin types", async () => {
    await act(async () => root.render(<ProjectCreateDialog onClose={() => {}} onCreated={() => {}} />));
    expect(document.querySelector('[aria-label="Game engine"]')?.textContent).toBe("Native JavaScript");
    const platform=document.querySelector<HTMLButtonElement>('[aria-label="Target platform"]');
    expect(platform?.textContent).toBe("WeChat Mini Game");
    expect(platform?.disabled).toBe(true);
  });

  it("in legacy mode offers every project type, Asset Canvas included, and asks only for name, type and folder", async () => {
    await act(async () =>
      root.render(
        <ProjectCreateDialog configuredTypes={false} onClose={() => {}} onCreated={() => {}} />,
      ),
    );
    expect(typeSelect().textContent).toBe("Web Game");
    expect(await typeOptions()).toEqual([
      "Web Game",
      "General Game",
      "Asset Canvas",
      "Godot game",
      "Tile Map",
    ]);
    const dialog = document.querySelector('[role="dialog"]')!.textContent;
    // 实例从 Explore 中播放和重混。
    expect(dialog).not.toContain("Start from");
    expect(dialog).not.toContain("Canvas format");
    expect(dialog).not.toContain("First message");
    expect(button("Create")).toBeDefined();
  });

  it("starts the project with the prompt as its first message, in a type its plugin supports", async () => {
    capabilities = { plugins: [{ ...godotPlugin, projectTypes: [...godotPlugin.projectTypes] }], skills: [] };
    const onCreated = vi.fn();
    await act(async () =>
      root.render(
        <ProjectCreateDialog configuredTypes={false}
          firstMessage={{
            prompt: "@Godot Make a maze",
            mentions: [godot],
            attachments: [],
            mode: "planning",
          }}
          onClose={() => {}}
          onCreated={onCreated}
        />,
      ),
    );
    expect(
      document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea')!
        .value,
    ).toBe("@Godot Make a maze");
    // 此名称来自第一个消息，除非输入一个。
    expect(
      document.querySelector<HTMLInputElement>('[role="dialog"] input')!
        .placeholder,
    ).toBe("Named from the first message");
    expect(typeSelect().textContent).toBe("Godot game");
    // 只有它工作的类型；插件的类型是通用项目，所以它在那里也工作。
    expect(await typeOptions()).toEqual(["General Game", "Godot game", "Tile Map"]);

    await act(async () => button("Create and start").click());
    expect(createProject).toHaveBeenCalledWith({ projectType: "ohmygame/godot:godot-game" });
    expect(createConversation).toHaveBeenCalledWith("maze");
    expect(onCreated).toHaveBeenCalledWith(created, {
      conversationId: "first",
      prompt: "@Godot Make a maze",
      mentions: [godot],
      mode: "planning",
      attachments: [],
    });
  });

  it("creates the type chosen on Home, a plugin's included, and turns on the plugins mentioned that are off", async () => {
    const onCreated = vi.fn();
    const plugin = (name: string, more: object) => ({ id: `acme/${name}`, name, displayName: name, marketplaceId: "acme", marketplaceDisplayName: "Acme", description: "", off: true as const, ...more });
    const tools = plugin("tools", { asks: ["network:tools.example.com"] });
    const notes = plugin("notes", {});
    // 一个通用项目也以插件的类型工作，这是一个通用项目。
    const general = plugin("general", { appliesTo: ["general"] });
    capabilities = { plugins: [tools, notes, general], skills: [] };
    const mentions = [tools, notes, general].map(({ name, displayName, marketplaceId }) => ({ name, displayName, marketplaceId }));
    await act(async () => root.render(
      <ProjectCreateDialog configuredTypes={false} firstMessage={{ prompt: "@tools @notes @general Make a map", mentions, attachments: [], mode: "normal", type: "acme/tiles:map", turnOn: [tools] }}
        onClose={() => {}} onCreated={onCreated} />,
    ));
    expect(typeSelect().textContent).toBe("Tile Map");
    await act(async () => button("Create and start").click());
    expect(createProject).toHaveBeenCalledWith({ projectType: "acme/tiles:map" });
    // 打开一个插件允许它要求的；该类型自己的插件已经打开了。
    expect(setProjectPlugin.mock.calls).toEqual([["maze", "acme/tools", true], ["maze", "acme/notes", true], ["maze", "acme/general", true]]);
    expect(onCreated).toHaveBeenCalled();
  });

  it("turns on what the prompt and type are when creating", async () => {
    // 历史的提示提到Home在General上时的Web游戏插件。
    const web = { id: "acme/web", name: "web", displayName: "Web Tools", marketplaceId: "acme", marketplaceDisplayName: "Acme", description: "", appliesTo: ["web-game"], off: true as const, asks: ["network:web.example.com"] };
    capabilities = { plugins: [web], skills: [] };
    const mention = { name: "web", displayName: "Web Tools", marketplaceId: "acme" };
    await act(async () => root.render(
      <ProjectCreateDialog configuredTypes={false} direct firstMessage={{ prompt: "@Web Tools Make a maze", mentions: [mention], attachments: [], mode: "normal", type: "general" }}
        onClose={() => {}} onCreated={() => {}} />,
    ));
    // 该类型遵循插件而不是Home，因此对话框在创建前会显示它。
    expect(typeSelect().textContent).toBe("Web Game");
    expect(createProject).not.toHaveBeenCalled();
    await act(async () => button("Create and start").click());
    expect(setProjectPlugin).toHaveBeenCalledWith("maze", "acme/web", true);

    // 从提示中取出提示后，插件会关闭。
    await act(async () => root.unmount());
    root = createRoot(container);
    setProjectPlugin.mockClear();
    await act(async () => root.render(
      <ProjectCreateDialog configuredTypes={false} firstMessage={{ prompt: "@Web Tools Make a maze", mentions: [mention], attachments: [], mode: "normal", type: "web-game", turnOn: [web] }}
        onClose={() => {}} onCreated={() => {}} />,
    ));
    const textarea = document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, "Make a maze");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Create and start").click());
    expect(createProject).toHaveBeenCalled();
    expect(setProjectPlugin).not.toHaveBeenCalled();
  });

  it("creates a plugin's type that the only plugins mentioned work in", async () => {
    const helper = { id: "acme/maps", name: "maps", displayName: "Maps", marketplaceId: "acme", marketplaceDisplayName: "Acme", description: "", appliesTo: ["acme/tiles:map"] };
    capabilities = { plugins: [helper], skills: [] };
    await act(async () => root.render(
      <ProjectCreateDialog configuredTypes={false} firstMessage={{ prompt: "@Maps Make a map", mentions: [{ name: "maps", displayName: "Maps", marketplaceId: "acme" }], attachments: [], mode: "normal", type: "acme/tiles:map" }}
        onClose={() => {}} onCreated={() => {}} />,
    ));
    expect(typeSelect().textContent).toBe("Tile Map");
    await act(async () => button("Create and start").click());
    expect(createProject).toHaveBeenCalledWith({ projectType: "acme/tiles:map" });
  });

  it("creates a plugin's type once its types have loaded", async () => {
    let types!: (value: Awaited<ReturnType<typeof listProjectTypes>>) => void;
    listProjectTypes.mockImplementationOnce(() => new Promise((resolve) => { types = resolve; }));
    await act(async () => root.render(
      <ProjectCreateDialog configuredTypes={false} firstMessage={{ prompt: "Make a map", mentions: [], attachments: [], mode: "normal", type: "acme/tiles:map" }}
        onClose={() => {}} onCreated={() => {}} />,
    ));
    // 主机的插件类型尚未在菜单中，所以创建会让另一个类型。
    expect(button("Create and start").disabled).toBe(true);
    await act(async () => types(tilesAsking));
    expect(typeSelect().textContent).toBe("Tile Map");
    await act(async () => button("Create and start").click());
    expect(createProject).toHaveBeenCalledWith({ projectType: "acme/tiles:map" });
  });

  it("creates at once when asked to, and shows itself only when the type can't be made", async () => {
    const onCreated = vi.fn();
    const message = { prompt: "Make a map", mentions: [], attachments: [], mode: "normal" as const, type: "acme/tiles:map" };
    await act(async () => root.render(<ProjectCreateDialog configuredTypes={false} direct firstMessage={message} onClose={() => {}} onCreated={onCreated} />));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(createProject).toHaveBeenCalledWith({ projectType: "acme/tiles:map" });
    expect(onCreated).toHaveBeenCalled();

    // 类型插件要求访问的不等待：创建类型打开。
    await act(async () => root.unmount());
    root = createRoot(container);
    createProject.mockClear();
    listProjectTypes.mockResolvedValueOnce(tilesAsking);
    await act(async () => root.render(<ProjectCreateDialog configuredTypes={false} direct firstMessage={message} onClose={() => {}} onCreated={() => {}} />));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(createProject).toHaveBeenCalledWith({ projectType: "acme/tiles:map" });
    createProject.mockClear();

    // 已消失的类型不会在不询问的情况下被换成另一个类型。
    await act(async () => root.unmount());
    root = createRoot(container);
    listProjectTypes.mockResolvedValueOnce([]);
    await act(async () => root.render(<ProjectCreateDialog configuredTypes={false} direct firstMessage={message} onClose={() => {}} onCreated={() => {}} />));
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Choose another type");
    expect(button("Create and start").disabled).toBe(true);
    expect(createProject).not.toHaveBeenCalled();

    // 离开时，它被创造，不会把人拉回它。
    await act(async () => root.unmount());
    root = createRoot(container);
    const left = vi.fn();
    let made!: (project: ProjectState) => void;
    createProject.mockImplementationOnce(() => new Promise((resolve) => { made = resolve; }));
    await act(async () => root.render(<ProjectCreateDialog configuredTypes={false} direct firstMessage={{ ...message, type: "web-game" }} onClose={() => {}} onCreated={left} />));
    await act(async () => root.unmount());
    root = createRoot(container);
    await act(async () => made(created));
    expect(left).not.toHaveBeenCalled();
    createProject.mockClear();

    // 类型无法加载时，它也不会在未加载时等待，即使一个引用的插件类型被删除。
    await act(async () => root.unmount());
    root = createRoot(container);
    capabilities = { plugins: [{ ...godotPlugin, projectTypes: [...godotPlugin.projectTypes] }], skills: [] };
    listProjectTypes.mockRejectedValueOnce(new Error("offline"));
    await act(async () => root.render(<ProjectCreateDialog configuredTypes={false} direct firstMessage={{ ...message, prompt: "@Godot Make a map", mentions: [godot] }} onClose={() => {}} onCreated={() => {}} />));
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Retry");
    expect(createProject).not.toHaveBeenCalled();
  });

  it("offers a retry when types fail to load before creating a plugin's type", async () => {
    listProjectTypes.mockRejectedValueOnce(new Error("offline"));
    await act(async () => root.render(
      <ProjectCreateDialog configuredTypes={false} firstMessage={{ prompt: "Make a map", mentions: [], attachments: [], mode: "normal", type: "acme/tiles:map" }}
        onClose={() => {}} onCreated={() => {}} />,
    ));
    // 创造会成为另一种类型而不是家庭。
    expect(button("Create and start").disabled).toBe(true);
    await act(async () => button("Retry").click());
    expect(typeSelect().textContent).toBe("Tile Map");
    await act(async () => button("Create and start").click());
    expect(createProject).toHaveBeenCalledWith({ projectType: "acme/tiles:map" });
  });

  it("creates an app type chosen here even when plugins' types failed to load", async () => {
    listProjectTypes.mockRejectedValueOnce(new Error("offline"));
    await act(async () => root.render(
      <ProjectCreateDialog configuredTypes={false} firstMessage={{ prompt: "Make a map", mentions: [], attachments: [], mode: "normal", type: "acme/tiles:map" }}
        onClose={() => {}} onCreated={() => {}} />,
    ));
    expect(button("Create and start").disabled).toBe(true);
    await act(async () => typeSelect().click());
    const web = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((option) => option.textContent?.startsWith("Web Game"))!;
    await act(async () => web.click());
    expect(button("Create and start").disabled).toBe(false);
    // 插件的类型在选择一个应用类型时，保留一个重试。
    expect(button("Retry")).toBeDefined();
    await act(async () => button("Create and start").click());
    expect(createProject).toHaveBeenCalledWith({ type: "web-game" });
  });

  it("uses the plugin's type for a legacy Godot choice and lets creation turn on the owner", async () => {
    capabilities = { plugins: [{ ...godotPlugin, projectTypes: [...godotPlugin.projectTypes], off: true }], skills: [] };
    await act(async () => root.render(
      <ProjectCreateDialog configuredTypes={false} firstMessage={{ prompt: "@Godot Make a maze", mentions: [godot], attachments: [], mode: "normal", type: "godot-game" }}
        onClose={() => {}} onCreated={() => {}} />,
    ));
    await act(async () => button("Create and start").click());
    expect(createProject).toHaveBeenCalledWith({ projectType: "ohmygame/godot:godot-game" });
    expect(setProjectPlugin).not.toHaveBeenCalled();
  });

  it("waits for the plugins before creating, so the type follows the starting plugin", async () => {
    let answer!: (value: ConversationCapabilities) => void;
    getHomeComposerCapabilities.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    await act(async () =>
      root.render(<ProjectCreateDialog configuredTypes={false} firstMessage={godotMessage} onClose={() => {}} onCreated={() => {}} />),
    );
    expect(button("Create and start").disabled).toBe(true);
    await act(async () => button("Create and start").click());
    expect(createProject).not.toHaveBeenCalled();
    await act(async () => answer({ plugins: [{ ...godotPlugin, projectTypes: [...godotPlugin.projectTypes] }], skills: [] }));
    expect(button("Create and start").disabled).toBe(false);
    // 第二次点击时，第一次仍然在创建中，却无所作为。
    await act(async () => {
      button("Create and start").click();
      button("Create and start").click();
    });
    expect(createProject).toHaveBeenCalledTimes(1);
    expect(createProject).toHaveBeenCalledWith({ projectType: "ohmygame/godot:godot-game" });
  });

  it("offers a retry when the plugins fail to load", async () => {
    getHomeComposerCapabilities.mockRejectedValueOnce(new Error("offline"));
    await act(async () =>
      root.render(<ProjectCreateDialog configuredTypes={false} firstMessage={godotMessage} onClose={() => {}} onCreated={() => {}} />),
    );
    expect(document.querySelector('[role="dialog"] [role="alert"]')?.textContent).toContain("Couldn't load plugins");
    expect(button("Create and start").disabled).toBe(true);
    capabilities = { plugins: [{ ...godotPlugin, projectTypes: [...godotPlugin.projectTypes] }], skills: [] };
    await act(async () => button("Retry").click());
    expect(document.querySelector('[role="dialog"] [role="alert"]')).toBeNull();
    expect(typeSelect().textContent).toBe("Godot game");
    expect(button("Create and start").disabled).toBe(false);
  });

  it("shows where the project's folder goes as text: the default location by name, or the folder set or chosen", async () => {
    const location = () => document.querySelector('[role="dialog"] output');
    const hint = () => document.querySelector('[role="dialog"] .new-project-location')?.closest(".ui-field")?.textContent;
    const render = () => act(async () => root.render(<ProjectCreateDialog configuredTypes={false} key={crypto.randomUUID()} onClose={() => {}} onCreated={() => {}} />));
    await render();
    expect(location()?.textContent).toBe("Default location");
    expect(location()?.getAttribute("title")).toBe("/data/projects");
    expect(hint()).not.toContain("A new folder named after the project is made here.");
    expect(document.querySelector('[role="dialog"] input[readonly]')).toBeNull();
    getProjectLocation.mockResolvedValueOnce({ location: "/Users/me/Games", storage: "/data/projects" });
    await render();
    expect(location()?.textContent).toBe("/Users/me/Games");
    expect(hint()).toContain("A new folder named after the project is made here.");
  });

  it("waits for the imported folder's type before creating it", async () => {
    let identified!: (value: { type: string }) => void;
    getProjectFolderType.mockReturnValueOnce(new Promise((resolve) => { identified = resolve; }));
    const folder = "/Users/me/Games/godot";
    await act(async () => root.render(<ProjectCreateDialog configuredTypes={false} initialWorkspacePath={folder} onClose={() => {}} onCreated={() => {}} />));
    expect(button("Create").disabled).toBe(true);
    await act(async () => button("Create").click());
    expect(createProject).not.toHaveBeenCalled();
    await act(async () => identified({ type: "godot-game" }));
    expect(typeSelect().textContent).toBe("Godot game");
    await act(async () => button("Create").click());
    expect(createProject).toHaveBeenCalledWith({ projectType: "ohmygame/godot:godot-game", workspacePath: folder });
  });

  it("can retry a failed folder inspection without creating it as the default type", async () => {
    getProjectFolderType.mockRejectedValueOnce(new Error("folder unreadable")).mockResolvedValueOnce({ type: "godot-game" });
    await act(async () => root.render(<ProjectCreateDialog configuredTypes={false} direct initialWorkspacePath="/games/godot" onClose={() => {}} onCreated={() => {}} />));
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("folder unreadable");
    expect(button("Create").disabled).toBe(true);
    await act(async () => button("Retry").click());
    expect(typeSelect().textContent).toBe("Godot game");
    expect(button("Create").disabled).toBe(false);
    expect(createProject).not.toHaveBeenCalled();
  });

  it("keeps the person's type choice when a folder lookup finishes later", async () => {
    let identified!: (value: { type: string }) => void;
    getProjectFolderType.mockReturnValueOnce(new Promise((resolve) => { identified = resolve; }));
    await act(async () => root.render(<ProjectCreateDialog configuredTypes={false} initialWorkspacePath="/games/mixed" onClose={() => {}} onCreated={() => {}} />));
    await act(async () => typeSelect().click());
    const general = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((option) => option.textContent?.startsWith("General Game"))!;
    await act(async () => general.click());
    await act(async () => identified({ type: "godot-game" }));
    expect(typeSelect().textContent).toBe("General Game");
  });

  it("opens a blank project without a conversation", async () => {
    const onCreated = vi.fn();
    await act(async () =>
      root.render(
        <ProjectCreateDialog configuredTypes={false}
          initialType="asset-canvas"
          initialWorkspacePath="/Users/me/Games/story"
          onClose={() => {}}
          onCreated={onCreated}
        />,
      ),
    );
    expect(document.querySelector('[role="dialog"] output')?.textContent).toBe("/Users/me/Games/story");
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("The project uses this folder as it is.");
    await act(async () => button("Create").click());
    expect(createProject).toHaveBeenCalledWith({
      type: "asset-canvas",
      workspacePath: "/Users/me/Games/story",
    });
    expect(createConversation).not.toHaveBeenCalled();
    expect(onCreated).toHaveBeenCalledWith(created);
  });
});
