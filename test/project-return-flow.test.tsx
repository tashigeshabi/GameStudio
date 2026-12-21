// @vitest-environment happy-dom
import path from "node:path";
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectState } from "../src/shared/contracts/contracts.js";

const project: ProjectState = {
  id: "garden",
  name: "Garden",
  type: "general",
  workspacePath: "/tmp/garden",
  updatedAt: "2026-10-14T00:00:00Z",
  preview: { status: "stopped" },
};

vi.doMock(path.resolve("src/renderer/hooks/use-onboarding.ts"), () => ({
  useOnboarding: () => ({
    state: { status: "completed", step: "welcome" },
    replaying: false,
  }),
}));
vi.doMock(
  path.resolve("src/renderer/features/desktop/runtime-connection.ts"),
  async (original) => ({
    ...(await original<
      typeof import("../src/renderer/features/desktop/runtime-connection.js")
    >()),
    useReadyRuntimeGeneration: () => 1,
  }),
);
vi.doMock(path.resolve("src/renderer/api/api.ts"), async (original) => ({
  ...(await original<typeof import("../src/renderer/api/api.js")>()),
  listProjects: async () => [project],
  waitForRuntime: async () => undefined,
}));
vi.doMock(path.resolve("src/renderer/hooks/use-project-activity.ts"), () => ({
  useProjectActivity: () => new Map(),
}));
vi.doMock(path.resolve("src/renderer/layouts/page-frame.tsx"), () => ({
  PageFrame: ({ children }: { children: React.ReactNode }) => (
    <main>{children}</main>
  ),
}));
vi.doMock(path.resolve("src/renderer/layouts/sidebar-page.tsx"), () => ({
  SidebarPageLayout: ({ children }: { children: React.ReactNode }) => (
    <main>{children}</main>
  ),
  SidebarPageHeader: ({ actions, lead }: { actions: React.ReactNode; lead?: React.ReactNode }) => (
    <header>{lead}{actions}</header>
  ),
}));
vi.doMock(path.resolve("src/renderer/features/project/project-card.tsx"), () => ({
  ProjectCard: ({ onOpen }: { onOpen: () => void }) => (
    <button onClick={onOpen}>Open Garden</button>
  ),
  ProjectRow: () => null,
  useProjectActions: () => ({ actionsFor: () => ({}), dialogs: null }),
}));
vi.doMock(path.resolve("src/renderer/pages/home/home.tsx"), () => ({
  Home: ({
    onOpen,
  }: ComponentProps<typeof import("../src/renderer/pages/home/home.js").Home>) => (
    <button onClick={() => onOpen(project.id)}>
      Open recent project
    </button>
  ),
}));
// App在每一页上挂载的新游戏对话框创建了项目。
vi.doMock(path.resolve("src/renderer/features/project/new-game.tsx"), () => ({
  NewGameHost: ({
    onCreate,
  }: ComponentProps<typeof import("../src/renderer/features/project/new-game.js").NewGameHost>) => (
    <button
      onClick={() =>
        onCreate(project, "first", "Make a garden", [], [], "normal")
      }
    >
      Create project
    </button>
  ),
  openNewGame: () => undefined,
}));
let shellProps: ComponentProps<
  typeof import("../src/renderer/pages/workspace/project-shell.js").ProjectShell
>;
vi.doMock(path.resolve("src/renderer/pages/workspace/project-shell.tsx"), () => ({
  ProjectShell: (props: typeof shellProps) => {
    shellProps = props;
    const { onHome, homeLabel, onOpenConversation, onViewChange } = props;
    return (
      <>
        <button onClick={onHome}>{homeLabel}</button>
        <button onClick={() => onOpenConversation("second")}>
          Another conversation
        </button>
        <button onClick={() => onViewChange?.("design")}>Design</button>
      </>
    );
  },
}));

const { App } = await import("../src/renderer/app/app.js");
// 应用懒惰的加载路线；预装未被移动的页面，从而解决内在行为（）。
await import("../src/renderer/pages/projects/projects.js");
let root: ReturnType<typeof createRoot>;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.history.replaceState(null, "", "#/");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function click(text: string) {
  const button = [...container.querySelectorAll("button")].find(
    (element) => element.textContent === text,
  );
  expect(button, text).toBeDefined();
  await act(async () => button!.click());
}

/** ASecto 选项；列表在页面外的弹出器中打开。 */
function option(text: string): HTMLButtonElement {
  const found = [
    ...document.querySelectorAll<HTMLButtonElement>('[role="option"]'),
  ].find((element) => element.textContent === text);
  expect(found, text).toBeDefined();
  return found!;
}

describe("project return flow", () => {
  it.each(["Open recent project", "Create project"])(
    "returns to Home after %s and project navigation",
    async (entry) => {
      await act(async () => root.render(<App />));
      await click(entry);
      await click("Another conversation");
      await click("Design");
      expect(window.location.hash).toBe(
        "#/projects/garden/conversations/second/design",
      );
      await click("Back to Home");
      expect(window.location.hash).toBe("#/");
    },
  );

  it("restores the actual list controls after editing filters, entering a project, and refreshing", async () => {
    window.history.replaceState(null, "", "#/projects?type=general");
    await act(async () => root.render(<App />));
    const input = container.querySelector<HTMLInputElement>(
      ".projects-search input",
    )!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(input, "Garden");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('[aria-label="Sort projects"]')!
        .click(),
    );
    await act(async () => option("Name").click());
    const entry = window.location.hash;
    expect(entry).toBe("#/projects?q=Garden&sort=name");
    await click("Open Garden");
    await click("Another conversation");
    await click("Design");
    await act(async () => root.unmount());
    root = createRoot(container);
    await act(async () => root.render(<App />));
    await click("Back to Projects");
    expect(window.location.hash).toBe(entry);
    expect(
      container.querySelector<HTMLInputElement>(".projects-search input")!
        .value,
    ).toBe("Garden");
    expect(container.querySelector('[aria-label="Project type"]')).toBeNull();
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('[aria-label="Sort projects"]')!
        .click(),
    );
    expect(
      document.querySelector('[role="option"][aria-selected="true"]')!
        .textContent,
    ).toBe("Name");
  });
});
