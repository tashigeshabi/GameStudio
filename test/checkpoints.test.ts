import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  type Stats,
} from "node:fs";
import {
  chmod,
  copyFile,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rename,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FileChangedError,
  readCommit,
  readObject,
  writeFileBlob,
  writeObject,
} from "../src/daemon/modules/history/checkpoint-objects.js";
import {
  CheckpointChangedError,
  CheckpointConflictError,
  CheckpointIncompleteError,
  CheckpointStore,
  checkpointDirectory,
} from "../src/daemon/modules/history/checkpoints.js";
import { PluginChangeError, PluginWrites } from "../src/daemon/modules/plugin/plugin-writes.js";
import { ProjectWrites } from "../src/daemon/modules/project/project-writes.js";
import { readWorkspaceNotice } from "../src/daemon/modules/project/workspace-notice.js";
import type { ProjectState } from "../src/shared/contracts/contracts.js";

// 让一个测试步骤在商店触及文件系统之前，站到另一个写入器或一个失效的磁盘上。 `frozen` 让文件看起来和被冻结时一样，就像在保持粗糙时间的文件系统上一样。
const interception = vi.hoisted(() => ({
  before: undefined as
    | ((
        operation: "lstat" | "rm" | "rename" | "copyFile",
        target: string,
      ) => Promise<void>)
    | undefined,
  frozen: new Map<string, Stats>(),
  afterRead: undefined as ((target: string) => Promise<void>) | undefined,
}));
vi.mock("node:fs/promises", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs/promises")>();
  const intercepted = <T extends (...parameters: any[]) => Promise<unknown>>(
    operation: "lstat" | "rm" | "rename" | "copyFile",
    run: T,
    target = 0,
  ) =>
    (async (...parameters: Parameters<T>) => {
      await interception.before?.(operation, String(parameters[target]));
      return await run(...parameters);
    }) as T;
  const lstat = intercepted(
    "lstat",
    (async (target: string) =>
      interception.frozen.get(target) ??
      (await original.lstat(target))) as typeof original.lstat,
  );
  const mocked = {
    ...original,
    lstat,
    readFile: (async (...parameters: Parameters<typeof original.readFile>) => {
      const contents = await original.readFile(...parameters);
      await interception.afterRead?.(String(parameters[0]));
      return contents;
    }) as typeof original.readFile,
    rm: intercepted("rm", original.rm),
    rename: intercepted("rename", original.rename, 1),
    copyFile: intercepted("copyFile", original.copyFile),
  };
  return { ...mocked, default: mocked };
});

const caseInsensitive = (() => {
  const directory = mkdtempSync(
    path.join(tmpdir(), "ohmygame-checkpoints-case-"),
  );
  writeFileSync(path.join(directory, "Probe"), "");
  const found = existsSync(path.join(directory, "probe"));
  rmSync(directory, { recursive: true, force: true });
  return found;
})();
const hasGit = (() => {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const roots: string[] = [];
afterEach(async () => {
  interception.before = undefined;
  interception.afterRead = undefined;
  interception.frozen.clear();
  vi.useRealTimers();
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

/** 工作区按路径和内容来保存这些文件的项目。 */
async function project(files: Record<string, string>) {
  const storagePath = await mkdtemp(
    path.join(tmpdir(), "ohmygame-checkpoints-"),
  );
  roots.push(storagePath);
  const workspacePath = path.join(storagePath, "workspace");
  await mkdir(workspacePath);
  await write(workspacePath, files);
  return { workspacePath, storagePath };
}

it("writes identical checkpoint objects once when snapshots race", async () => {
  const game = await project({});
  const gitdir = checkpointDirectory(game);
  const content = Buffer.from("two");
  const oid = createHash("sha1").update("blob 3\0two").digest("hex");
  const target = path.join(gitdir, "objects", oid.slice(0, 2), oid.slice(2));
  let reached!: () => void;
  let release!: () => void;
  const firstRename = new Promise<void>((resolve) => (reached = resolve));
  const hold = new Promise<void>((resolve) => (release = resolve));
  let renames = 0;
  interception.before = async (operation, destination) => {
    if (operation !== "rename" || destination !== target) return;
    renames += 1;
    if (renames === 1) {
      reached();
      await hold;
    }
  };

  const first = writeObject(gitdir, "blob", content);
  await firstRename;
  const second = writeObject(gitdir, "blob", content);
  release();
  expect(await Promise.all([first, second])).toEqual([oid, oid]);
  expect(renames).toBe(1);
  expect(await readObject(gitdir, oid, "blob")).toEqual(content);
});

async function write(
  workspacePath: string,
  files: Record<string, string>,
): Promise<void> {
  for (const [file, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(workspacePath, file)), {
      recursive: true,
    });
    await writeFile(path.join(workspacePath, file), content);
  }
}

/** 每个文件都放在目录下，按路径和内容排列。 */
async function contents(
  directory: string,
  prefix = "",
): Promise<Record<string, string>> {
  const result: Array<[string, string]> = [];
  for (const entry of await readdir(path.join(directory, prefix), {
    withFileTypes: true,
  })) {
    const entryPath = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory())
      result.push(...Object.entries(await contents(directory, entryPath)));
    else
      result.push([
        entryPath,
        await readFile(path.join(directory, entryPath), "utf8"),
      ]);
  }
  // 从条目中创建，以便保存一个名为 `__proto__` 的文件。
  return Object.fromEntries(result);
}

/** `run` 继续时，取消这些文件和目录的每一项权限，使其无法读取。 */
async function locked<T>(targets: string[], run: () => Promise<T>): Promise<T> {
  const modes = await Promise.all(
    targets.map(async (target) => (await lstat(target)).mode & 0o777),
  );
  for (const target of targets) await chmod(target, 0o000);
  try {
    return await run();
  } finally {
    for (const [index, target] of targets.entries())
      await chmod(target, modes[index]!);
  }
}

/** 变化列表的路径。 */
function paths(changes: Array<{ path: string }>): string[] {
  return changes.map((change) => change.path);
}

/** 即时快照的路径显示它无法读取。 */
async function unreadable(
  game: { workspacePath: string; storagePath: string },
  commit: string,
): Promise<string[]> {
  return (await readCommit(checkpointDirectory(game), commit)).unreadable;
}

describe("workspace checkpoints", () => {
  it("summarizes net text changes without counting binary or oversized files", async () => {
    const game = await project({
      "game.ts": "keep\nold\n",
      "removed.txt": "gone\n",
      "large.txt": "x".repeat(300_000),
    });
    const store = new CheckpointStore();
    const before = await store.snapshot(game);
    await write(game.workspacePath, {
      "game.ts": "keep\nnew\nextra\n",
      "added.txt": "one\ntwo\n",
      "large.txt": "y".repeat(300_000),
      "binary.dat": "\u0000image",
    });
    await rm(path.join(game.workspacePath, "removed.txt"));
    const after = await store.snapshot(game);
    const summary = await store.summarize(game, before, after);
    expect(summary).toEqual({
      files: 5,
      items: [
        { path: "added.txt", kind: "added", lines: { added: 2, removed: 0 } },
        { path: "binary.dat", kind: "added" },
        { path: "game.ts", kind: "modified", lines: { added: 2, removed: 1 } },
        { path: "large.txt", kind: "modified" },
        {
          path: "removed.txt",
          kind: "removed",
          lines: { added: 0, removed: 1 },
        },
      ],
    });
    await write(game.workspacePath, { "game.ts": "later edits\n" });
    expect(await store.summarize(game, before, after)).toEqual(summary);
  });

  it("puts changed, added and removed files back and reports them", async () => {
    const files = {
      "index.html": "<main></main>",
      "src/game.ts": "export const speed = 1;\n",
      "src/levels/one.json": "{}",
      "assets/hero.png": "hero",
    };
    const game = await project(files);
    const store = new CheckpointStore();
    const before = await store.snapshot(game);

    await write(game.workspacePath, {
      "src/game.ts": "export const speed = 9;\n",
      "src/enemies/boss.ts": "export {};\n",
    });
    await rm(path.join(game.workspacePath, "src/levels"), { recursive: true });
    await rm(path.join(game.workspacePath, "assets/hero.png"));

    const restored = await store.restore(game, before);
    expect(await contents(game.workspacePath)).toEqual(files);
    expect(restored.changed).toEqual([
      "assets/hero.png",
      "src/enemies/boss.ts",
      "src/game.ts",
      "src/levels/one.json",
    ]);
    // 只持有添加文件的目录已随它消失。
    expect(
      (await readdir(path.join(game.workspacePath, "src"))).sort(),
    ).toEqual(["game.ts", "levels"]);
  });

  it("reuses the commit when nothing changed, also without its file cache", async () => {
    const game = await project({
      "index.html": "<main></main>",
      "src/game.ts": "export {};\n",
    });
    const store = new CheckpointStore();
    const first = await store.snapshot(game);
    expect(await store.snapshot(game)).toBe(first);
    await rm(path.join(checkpointDirectory(game), "ohmygame-stat-cache.json"));
    expect(await store.snapshot(game)).toBe(first);
    await writeFile(
      path.join(checkpointDirectory(game), "ohmygame-stat-cache.json"),
      "not json",
    );
    expect(await new CheckpointStore().snapshot(game)).toBe(first);

    await write(game.workspacePath, {
      "src/game.ts": "export const changed = true;\n",
    });
    expect(await store.snapshot(game)).not.toBe(first);
  });

  it("keeps its store outside the workspace and writes nothing into the workspace", async () => {
    const files = { "index.html": "<main></main>" };
    const game = await project(files);
    await new CheckpointStore().snapshot(game);
    expect(await contents(game.workspacePath)).toEqual(files);
    expect(checkpointDirectory(game)).toBe(
      path.join(game.storagePath, "checkpoints"),
    );
    expect((await readdir(game.storagePath)).sort()).toEqual([
      "checkpoints",
      "workspace",
    ]);
  });

  it("leaves dependencies, version control, build output and caches out and never touches them", async () => {
    const kept = {
      "node_modules/phaser/index.js": "module.exports = 1;\n",
      "packages/ui/node_modules/react/index.js": "module.exports = 2;\n",
      ".git/HEAD": "ref: refs/heads/main\n",
      "vendor/engine/.Git/config": "[core]\n",
      "dist/index.js": "built",
      "build/index.js": "built",
      "out/index.js": "built",
      ".ohmygame/local/thumbnails/scene.png": "thumbnail",
      ".ohmygame-install-pending": "",
      ".ohmygame/local/attachments/notes.txt": "attachment",
    };
    const game = await project({
      ...kept,
      "src/game.ts": "one",
      "src/dist/tiles.json": "one",
      ".ohmygame/assets.json": '{"one":true}',
    });
    const store = new CheckpointStore();
    const before = await store.snapshot(game);

    const edited = Object.fromEntries(
      Object.keys(kept).map((file) => [file, "changed after the snapshot"]),
    );
    await write(game.workspacePath, {
      ...edited,
      "node_modules/added/index.js": "new",
      "src/game.ts": "two",
      "src/dist/tiles.json": "two",
      ".ohmygame/assets.json": "{}",
    });

    const restored = await store.restore(game, before);
    expect(restored.changed).toEqual([
      ".ohmygame/assets.json",
      "src/dist/tiles.json",
      "src/game.ts",
    ]);
    expect(await contents(game.workspacePath)).toEqual({
      ...edited,
      "node_modules/added/index.js": "new",
      "src/game.ts": "one",
      "src/dist/tiles.json": "one",
      ".ohmygame/assets.json": '{"one":true}',
    });
  });

  it("leaves out what the workspace's .gitignore files ignore and never touches it", async () => {
    const game = await project({
      ".gitignore": "*.log\nvenv/\n",
      "assets/.gitignore": "generated/\n!keep.log\n",
      "assets/hero.png": "hero",
      "assets/keep.log": "kept",
      "assets/generated/one.png": "one",
      "venv/lib.py": "one",
      "debug.log": "one",
    });
    const store = new CheckpointStore();
    const before = await store.snapshot(game);
    for (const ignored of [
      "assets/generated/one.png",
      "venv/lib.py",
      "debug.log",
    ])
      expect(await store.read(game, before, ignored)).toBeUndefined();
    expect(
      Buffer.from(
        (await store.read(game, before, "assets/keep.log"))!,
      ).toString(),
    ).toBe("kept");

    const changed = {
      "assets/hero.png": "changed",
      "assets/keep.log": "changed",
      "assets/generated/one.png": "two",
      "venv/lib.py": "two",
      "debug.log": "two",
    };
    await write(game.workspacePath, changed);
    expect(
      paths(await store.diff(game, before, await store.snapshot(game))),
    ).toEqual(["assets/hero.png", "assets/keep.log"]);
    await store.restore(game, before);
    expect(await contents(game.workspacePath)).toEqual({
      ".gitignore": "*.log\nvenv/\n",
      "assets/.gitignore": "generated/\n!keep.log\n",
      ...changed,
      "assets/hero.png": "hero",
      "assets/keep.log": "kept",
    });
  });

  it.each(["", "levels/"])(
    "preserves existing files when %s.gitignore changes while a snapshot reads it",
    async (prefix) => {
      const game = await project({
        [`${prefix}.gitignore`]: "notes.txt\n",
        [`${prefix}notes.txt`]: "existing notes",
      });
      const store = new CheckpointStore();
      const ignoreFile = path.join(game.workspacePath, `${prefix}.gitignore`);
      interception.afterRead = async (file) => {
        if (file !== ignoreFile) return;
        interception.afterRead = undefined;
        await writeFile(ignoreFile, "");
      };

      const before = await store.snapshot(game);
      const after = await store.snapshot(game);
      await store.restore(game, before);
      expect(
        await readFile(
          path.join(game.workspacePath, `${prefix}notes.txt`),
          "utf8",
        ),
      ).toBe("existing notes");
      expect(paths(await store.diff(game, before, after))).not.toContain(
        `${prefix}notes.txt`,
      );
    },
  );

  it("records a symlinked .gitignore without following its rules", async () => {
    const game = await project({
      "rules.txt": "notes.txt\n",
      "notes.txt": "notes",
    });
    await symlink("rules.txt", path.join(game.workspacePath, ".gitignore"));
    const store = new CheckpointStore();
    const commit = await store.snapshot(game);
    expect(
      Buffer.from((await store.read(game, commit, ".gitignore"))!).toString(),
    ).toBe("rules.txt");
    expect(
      Buffer.from((await store.read(game, commit, "notes.txt"))!).toString(),
    ).toBe("notes");
  });

  it("keeps OhMyGame's own files and every .gitignore whatever a .gitignore says", async () => {
    const game = await project({
      ".gitignore": ".data/\ncanvas/\n.gitignore\n*.json\n",
      ".ohmygame/assets.json": "{}",
      "canvas/board.json": "{}",
      "levels/one.json": "{}",
      "levels/.gitignore": "*\n",
      "levels/two.txt": "two",
    });
    const store = new CheckpointStore();
    const commit = await store.snapshot(game);
    for (const kept of [
      ".gitignore",
      ".ohmygame/assets.json",
      "canvas/board.json",
      "levels/.gitignore",
    ])
      expect(await store.read(game, commit, kept)).toBeDefined();
    for (const ignored of ["levels/one.json", "levels/two.txt"])
      expect(await store.read(game, commit, ignored)).toBeUndefined();
  });

  it("neither shows nor takes back a file that the .gitignore of only one side ignores", async () => {
    const game = await project({
      ".gitignore": "*.log\n",
      "cache/data.bin": "one",
      "game.ts": "one",
    });
    const store = new CheckpointStore();
    const before = await store.snapshot(game);
    // 转动开始忽略一个文件，停止忽略另一个文件。
    await write(game.workspacePath, {
      ".gitignore": "cache/\n",
      "cache/data.bin": "two",
      "app.log": "new",
      "game.ts": "two",
    });
    const after = await store.snapshot(game);
    expect(paths(await store.diff(game, before, after))).toEqual([
      ".gitignore",
      "game.ts",
    ]);
    expect(await store.undo(game, { before, after })).toMatchObject({
      changed: [".gitignore", "game.ts"],
      conflicts: [],
    });
    expect(await contents(game.workspacePath)).toEqual({
      ".gitignore": "*.log\n",
      "cache/data.bin": "two",
      "app.log": "new",
      "game.ts": "one",
    });
  });

  it("names a file of the turn that a later .gitignore ignores as one an undo cannot put back", async () => {
    const game = await project({ "notes.txt": "one", "game.ts": "one" });
    const store = new CheckpointStore();
    const before = await store.snapshot(game);
    await write(game.workspacePath, { "notes.txt": "two", "game.ts": "two" });
    const after = await store.snapshot(game);
    await write(game.workspacePath, { ".gitignore": "notes.txt\n" });

    const error = await store
      .undo(game, { before, after })
      .catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(CheckpointConflictError);
    expect((error as CheckpointConflictError).blocked).toEqual(["notes.txt"]);
    expect(
      await store.undo(game, { before, after }, { conflicts: "keep" }),
    ).toMatchObject({ changed: ["game.ts"], conflicts: ["notes.txt"] });
    expect(await contents(game.workspacePath)).toEqual({
      ".gitignore": "notes.txt\n",
      "notes.txt": "two",
      "game.ts": "one",
    });
  });

  it("does not put back an ignored file from a snapshot taken before it was ignored", async () => {
    const game = await project({ "venv/lib.py": "one", "game.ts": "one" });
    const store = new CheckpointStore();
    const before = await store.snapshot(game);
    expect(await store.read(game, before, "venv/lib.py")).toBeDefined();
    await write(game.workspacePath, {
      ".gitignore": "venv/\n",
      "venv/lib.py": "two",
      "game.ts": "two",
    });
    expect(await store.restore(game, before)).toMatchObject({
      changed: [".gitignore", "game.ts"],
    });
    expect(await contents(game.workspacePath)).toEqual({
      "venv/lib.py": "two",
      "game.ts": "one",
    });
  });

  it("never removes ignored files that are where a file must come back", async () => {
    const game = await project({ ".gitignore": "*.log\n", export: "a file" });
    const store = new CheckpointStore();
    const before = await store.snapshot(game);
    await rm(path.join(game.workspacePath, "export"));
    await write(game.workspacePath, { "export/trace.log": "trace" });
    const error = await store
      .restore(game, before)
      .catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(CheckpointConflictError);
    expect((error as CheckpointConflictError).blocked).toEqual(["export"]);
    expect(await contents(game.workspacePath)).toEqual({
      ".gitignore": "*.log\n",
      "export/trace.log": "trace",
    });
  });

  it("restores a file where a folder was and a folder where a file was", async () => {
    const files = {
      levels: "all levels in one file",
      "enemies/boss.ts": "boss",
      "enemies/minion.ts": "minion",
    };
    const game = await project(files);
    const store = new CheckpointStore();
    const before = await store.snapshot(game);

    await rm(path.join(game.workspacePath, "levels"));
    await rm(path.join(game.workspacePath, "enemies"), { recursive: true });
    await write(game.workspacePath, {
      "levels/one.json": "{}",
      "levels/two.json": "{}",
      enemies: "all enemies in one file",
    });

    await store.restore(game, before);
    expect(await contents(game.workspacePath)).toEqual(files);
  });

  it.skipIf(process.platform === "win32")(
    "keeps executable files and symbolic links as they were",
    async () => {
      const game = await project({
        "tools/build.sh": "#!/bin/sh\n",
        "src/game.ts": "export {};\n",
      });
      await chmod(path.join(game.workspacePath, "tools/build.sh"), 0o755);
      await symlink("src/game.ts", path.join(game.workspacePath, "entry.ts"));
      const store = new CheckpointStore();
      const before = await store.snapshot(game);

      await chmod(path.join(game.workspacePath, "tools/build.sh"), 0o644);
      await rm(path.join(game.workspacePath, "entry.ts"));
      await writeFile(
        path.join(game.workspacePath, "entry.ts"),
        "no longer a link",
      );

      await store.restore(game, before);
      expect(
        (await lstat(path.join(game.workspacePath, "tools/build.sh"))).mode &
          0o111,
      ).not.toBe(0);
      expect(await readlink(path.join(game.workspacePath, "entry.ts"))).toBe(
        "src/game.ts",
      );
    },
  );

  it("can take a restore back", async () => {
    const game = await project({ "src/game.ts": "one" });
    const store = new CheckpointStore();
    const before = await store.snapshot(game);
    await write(game.workspacePath, {
      "src/game.ts": "two",
      "src/added.ts": "added",
    });

    const restored = await store.restore(game, before);
    expect(await contents(game.workspacePath)).toEqual({
      "src/game.ts": "one",
    });
    await store.restore(game, restored.previous);
    expect(await contents(game.workspacePath)).toEqual({
      "src/game.ts": "two",
      "src/added.ts": "added",
    });
  });

  it("changes nothing when asked for a snapshot it does not have", async () => {
    const files = { "src/game.ts": "one" };
    const game = await project(files);
    const store = new CheckpointStore();
    await store.snapshot(game);
    await write(game.workspacePath, { "src/game.ts": "two" });
    await expect(store.restore(game, "0".repeat(40))).rejects.toThrow();
    expect(await contents(game.workspacePath)).toEqual({
      "src/game.ts": "two",
    });
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "puts files back when a restore fails part way",
    async () => {
      const game = await project({ "a/one.ts": "one", "locked/two.ts": "two" });
      const store = new CheckpointStore();
      const before = await store.snapshot(game);
      const after = {
        "a/one.ts": "changed one",
        "locked/two.ts": "changed two",
      };
      await write(game.workspacePath, after);
      // 恢复可以重写 a/one.ts，但不能替换 locked/two.ts.
      await chmod(path.join(game.workspacePath, "locked"), 0o555);
      try {
        await expect(store.restore(game, before)).rejects.toThrow();
      } finally {
        await chmod(path.join(game.workspacePath, "locked"), 0o755);
      }
      expect(await contents(game.workspacePath)).toEqual(after);
    },
  );

  it("runs snapshots and restores of one project one at a time", async () => {
    const game = await project(
      Object.fromEntries(
        Array.from({ length: 40 }, (_, index) => [
          `src/file-${index}.ts`,
          `export const value = ${index};\n`,
        ]),
      ),
    );
    const store = new CheckpointStore();
    const commits = await Promise.all(
      Array.from({ length: 6 }, () => store.snapshot(game)),
    );
    expect(new Set(commits).size).toBe(1);

    await write(game.workspacePath, { "src/file-0.ts": "changed" });
    const [restored, snapshot] = await Promise.all([
      store.restore(game, commits[0]!),
      store.snapshot(game),
    ]);
    expect(restored.changed).toEqual(["src/file-0.ts"]);
    // 恢复后的快照队列显示恢复的工作区。
    expect(await store.restore(game, snapshot)).toMatchObject({ changed: [] });
  });

  it("tells when no operation of a project is under way or waiting any more", async () => {
    const game = await project(
      Object.fromEntries(
        Array.from({ length: 40 }, (_, index) => [
          `src/file-${index}.ts`,
          `export const value = ${index};\n`,
        ]),
      ),
    );
    const store = new CheckpointStore();
    await store.settled(game);
    const first = await store.snapshot(game);
    await write(game.workspacePath, { "src/file-0.ts": "changed" });

    const done: string[] = [];
    const operations = [
      store.snapshot(game).then(() => done.push("snapshot")),
      store.restore(game, first).then(() => done.push("restore")),
      store.restore(game, "0".repeat(40)).catch(() => done.push("refused")),
    ];
    const settled = store.settled(game);
    // 其他人也在等待数数时，有人要求的。
    operations.push(store.snapshot(game).then(() => done.push("late")));
    await settled;
    expect(done).toEqual(["snapshot", "restore", "refused", "late"]);

    // 项目现在可以删除：没有什么留下可以重新写出它的商店。
    await rm(game.storagePath, { recursive: true });
    await Promise.all(operations);
    expect(existsSync(game.storagePath)).toBe(false);
  });

  it("fails for a project whose workspace is gone, and does not make its store anew", async () => {
    const game = await project({ "src/game.ts": "one" });
    const store = new CheckpointStore();
    const commit = await store.snapshot(game);
    await rm(game.storagePath, { recursive: true });
    await expect(store.snapshot(game)).rejects.toThrow();
    await expect(store.restore(game, commit)).rejects.toThrow();
    await expect(
      store.undo(game, { before: commit, after: commit }),
    ).rejects.toThrow();
    expect(existsSync(game.storagePath)).toBe(false);
  });

  it("makes no store for a removed project whose workspace is a folder elsewhere, nor for a workspace that is a file", async () => {
    const elsewhere = await project({ "src/game.ts": "one" });
    const game = {
      workspacePath: elsewhere.workspacePath,
      storagePath: (await project({})).storagePath,
    };
    const store = new CheckpointStore();
    await store.snapshot(game);
    // 删除这样的项目会让用户自己的目录独自一人，所以结束较晚的轮次仍然会找到工作区。
    await rm(game.storagePath, { recursive: true });
    await expect(store.snapshot(game)).rejects.toThrow();
    expect(existsSync(game.storagePath)).toBe(false);

    const file = {
      workspacePath: path.join(elsewhere.workspacePath, "src/game.ts"),
      storagePath: elsewhere.storagePath,
    };
    await expect(store.snapshot(file)).rejects.toThrow("ENOTDIR");
    expect(existsSync(checkpointDirectory(file))).toBe(false);
  });

  it("trusts its file cache only for files that had time to settle", async () => {
    const game = await project({
      "index.html": "<main></main>",
      "src/game.ts": "one",
    });
    const cacheFile = path.join(
      checkpointDirectory(game),
      "ohmygame-stat-cache.json",
    );
    const cache = async () =>
      JSON.parse(await readFile(cacheFile, "utf8")) as Record<
        string,
        { oid: string }
      >;
    const store = new CheckpointStore();
    const text = async (commit: string, file: string) =>
      Buffer.from((await store.read(game, commit, file))!).toString("utf8");
    const written = Math.max(
      ...(await Promise.all(
        ["index.html", "src/game.ts"].map(
          async (file) =>
            (await lstat(path.join(game.workspacePath, file))).ctimeMs,
        ),
      )),
    );

    // 编写文件之后的第二秒，文件仍可能再次更改，而不会显示其大小或时间。
    vi.useFakeTimers({ toFake: ["Date"], now: written + 1_000 });
    const first = await store.snapshot(game);
    expect(Object.keys(await cache())).toEqual([]);

    vi.setSystemTime(written + 3_000);
    expect(await store.snapshot(game)).toBe(first);
    const cached = await cache();
    expect(Object.keys(cached).sort()).toEqual(["index.html", "src/game.ts"]);
    // 一旦发现全部对象，不会更改的缓存就不再被写入。
    expect(await store.snapshot(game)).toBe(first);
    const kept = await lstat(cacheFile);
    expect(await store.snapshot(game)).toBe(first);
    expect((await lstat(cacheFile)).ino).toBe(kept.ino);

    // 缓存文件不再读取：快照取缓存中所说的内容。
    await writeFile(
      cacheFile,
      JSON.stringify({
        ...cached,
        "index.html": {
          ...cached["index.html"],
          oid: cached["src/game.ts"]!.oid,
        },
      }),
    );
    const trusted = await store.snapshot(game);
    expect(await text(trusted, "index.html")).toBe("one");

    // 缓存文件，如果修改，也会被再次读取，当其大小保持不变时也是如此。
    await writeFile(cacheFile, JSON.stringify(cached));
    await write(game.workspacePath, { "src/game.ts": "two" });
    const second = await store.snapshot(game);
    expect(await store.diff(game, first, second)).toEqual([
      { path: "src/game.ts", kind: "modified" },
    ]);
    expect(await text(second, "src/game.ts")).toBe("two");
  });

  it("lists what changed between two snapshots and reads either side", async () => {
    const game = await project({
      "index.html": "<main></main>",
      "src/game.ts": "one",
      "src/levels/one.json": "{}",
      notes: "a file",
    });
    const store = new CheckpointStore();
    const before = await store.snapshot(game);
    expect(await store.diff(game, before, before)).toEqual([]);

    await write(game.workspacePath, {
      "src/game.ts": "two",
      "src/enemies/boss.ts": "boss",
    });
    await rm(path.join(game.workspacePath, "src/levels"), { recursive: true });
    await rm(path.join(game.workspacePath, "notes"));
    await write(game.workspacePath, { "notes/today.md": "a folder" });
    const after = await store.snapshot(game);

    expect(await store.diff(game, before, after)).toEqual([
      { path: "notes", kind: "removed" },
      { path: "notes/today.md", kind: "added" },
      { path: "src/enemies/boss.ts", kind: "added" },
      { path: "src/game.ts", kind: "modified" },
      { path: "src/levels/one.json", kind: "removed" },
    ]);
    expect(await store.diff(game, after, before)).toEqual([
      { path: "notes", kind: "added" },
      { path: "notes/today.md", kind: "removed" },
      { path: "src/enemies/boss.ts", kind: "removed" },
      { path: "src/game.ts", kind: "modified" },
      { path: "src/levels/one.json", kind: "added" },
    ]);

    const text = async (commit: string, file: string) => {
      const content = await store.read(game, commit, file);
      return content && Buffer.from(content).toString("utf8");
    };
    expect(await text(before, "src/game.ts")).toBe("one");
    expect(await text(after, "src/game.ts")).toBe("two");
    expect(await text(before, "src/enemies/boss.ts")).toBeUndefined();
    expect(await text(after, "src/levels/one.json")).toBeUndefined();
    // 目录不是文件，文件下面没有任何东西。
    expect(await text(after, "src")).toBeUndefined();
    expect(await text(before, "notes/today.md")).toBeUndefined();
    await expect(store.diff(game, before, "0".repeat(40))).rejects.toThrow();
  });

  it("undoes one turn and keeps what was changed elsewhere afterwards", async () => {
    const game = await project({
      "index.html": "<main></main>",
      "src/game.ts": "one",
      "src/old.ts": "old",
      "README.md": "readme",
    });
    const store = new CheckpointStore();
    const before = await store.snapshot(game);
    await write(game.workspacePath, {
      "src/game.ts": "two",
      "src/added.ts": "added",
    });
    await rm(path.join(game.workspacePath, "src/old.ts"));
    const after = await store.snapshot(game);
    // 后来在文件里工作，轮次时没有触及。
    await write(game.workspacePath, {
      "README.md": "edited later",
      "src/later.ts": "later",
    });

    const undone = await store.undo(game, { before, after });
    expect(undone.conflicts).toEqual([]);
    expect(undone.changed).toEqual([
      "src/added.ts",
      "src/game.ts",
      "src/old.ts",
    ]);
    expect(await contents(game.workspacePath)).toEqual({
      "index.html": "<main></main>",
      "src/game.ts": "one",
      "src/old.ts": "old",
      "README.md": "edited later",
      "src/later.ts": "later",
    });

    // 反转可以收回，和同一轮次的第二转，然后做同样的。
    await store.restore(game, undone.previous);
    expect(await contents(game.workspacePath)).toMatchObject({
      "src/game.ts": "two",
      "src/added.ts": "added",
      "README.md": "edited later",
    });
    expect((await store.undo(game, { before, after })).changed).toEqual([
      "src/added.ts",
      "src/game.ts",
      "src/old.ts",
    ]);
    expect(await store.undo(game, { before, after })).toMatchObject({
      changed: [],
      conflicts: [],
    });
  });

  it("undoes an earlier turn below a later one", async () => {
    const game = await project({ "a.ts": "a0", "b.ts": "b0" });
    const store = new CheckpointStore();
    const first = await store.snapshot(game);
    await write(game.workspacePath, { "a.ts": "a1" });
    const second = await store.snapshot(game);
    await write(game.workspacePath, { "b.ts": "b1" });
    await store.snapshot(game);

    expect(
      await store.undo(game, { before: first, after: second }),
    ).toMatchObject({ changed: ["a.ts"], conflicts: [] });
    expect(await contents(game.workspacePath)).toEqual({
      "a.ts": "a0",
      "b.ts": "b1",
    });
  });

  it("refuses an undo that would overwrite later changes, and touches nothing", async () => {
    const game = await project({
      "edited.ts": "one",
      "removed.ts": "one",
      "clean.ts": "one",
      "by-hand.ts": "one",
    });
    const store = new CheckpointStore();
    const before = await store.snapshot(game);
    await write(game.workspacePath, {
      "edited.ts": "two",
      "clean.ts": "two",
      "by-hand.ts": "two",
      "added.ts": "two",
      "added-then-removed.ts": "two",
    });
    await rm(path.join(game.workspacePath, "removed.ts"));
    const after = await store.snapshot(game);
    // 之后：再次编辑两个轮次的文件，一个被删除的文件是重新写成的，一个被手放回，一个被添加的。
    const later = {
      "edited.ts": "three",
      "added.ts": "three",
      "removed.ts": "three",
      "by-hand.ts": "one",
    };
    await write(game.workspacePath, later);
    await rm(path.join(game.workspacePath, "added-then-removed.ts"));
    const current = { ...later, "clean.ts": "two" };

    const refused = await store
      .undo(game, { before, after })
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(CheckpointConflictError);
    expect((refused as CheckpointConflictError).conflicts).toEqual([
      "added.ts",
      "edited.ts",
      "removed.ts",
    ]);
    expect(await contents(game.workspacePath)).toEqual(current);

    const kept = await store.undo(
      game,
      { before, after },
      { conflicts: "keep" },
    );
    expect(kept).toMatchObject({
      changed: ["clean.ts"],
      conflicts: ["added.ts", "edited.ts", "removed.ts"],
    });
    expect(await contents(game.workspacePath)).toEqual({
      ...later,
      "clean.ts": "one",
    });

    await store.restore(game, kept.previous);
    const overwritten = await store.undo(
      game,
      { before, after },
      { conflicts: { overwrite: ["added.ts", "edited.ts", "removed.ts"] } },
    );
    expect(overwritten.conflicts).toEqual([
      "added.ts",
      "edited.ts",
      "removed.ts",
    ]);
    expect(overwritten.changed).toEqual([
      "added.ts",
      "clean.ts",
      "edited.ts",
      "removed.ts",
    ]);
    expect(await contents(game.workspacePath)).toEqual({
      "edited.ts": "one",
      "removed.ts": "one",
      "clean.ts": "one",
      "by-hand.ts": "one",
    });
    // 之前的画面里还有被覆盖的文字。
    await store.restore(game, overwritten.previous);
    expect(await contents(game.workspacePath)).toEqual(current);
  });

  it("treats a later file in the way of an undo as a conflict", async () => {
    const files = {
      levels: "all levels in one file",
      "enemies/boss.ts": "boss",
    };
    const game = await project(files);
    const store = new CheckpointStore();
    const before = await store.snapshot(game);
    // 转动时将文件转换为目录并删除目录。
    await rm(path.join(game.workspacePath, "levels"));
    await rm(path.join(game.workspacePath, "enemies"), { recursive: true });
    await write(game.workspacePath, { "levels/one.json": "{}" });
    const after = await store.snapshot(game);

    const clean = await store.undo(game, { before, after });
    expect(clean.conflicts).toEqual([]);
    expect(await contents(game.workspacePath)).toEqual(files);
    await store.restore(game, clean.previous);

    // 之后，一个文件被添加到新目录中，一个文件会取出已删除目录的名称。
    const later = {
      "levels/two.json": "{}",
      enemies: "all enemies in one file",
    };
    await write(game.workspacePath, later);
    const current = { ...later, "levels/one.json": "{}" };

    const refused = await store
      .undo(game, { before, after })
      .catch((error: unknown) => error);
    // 不能回来的文件被命名，后来的文档也因此被命名，而那些阻碍它们的文件也随之被命名。
    expect((refused as CheckpointConflictError).conflicts).toEqual([
      "enemies",
      "enemies/boss.ts",
      "levels",
      "levels/two.json",
    ]);
    expect(await contents(game.workspacePath)).toEqual(current);

    // 继续冲突仍然消除了轮次增加的，此后没有人会改变。
    const kept = await store.undo(
      game,
      { before, after },
      { conflicts: "keep" },
    );
    expect(kept.changed).toEqual(["levels/one.json"]);
    expect(await contents(game.workspacePath)).toEqual(later);

    await store.restore(game, kept.previous);
    const overwritten = await store.undo(
      game,
      { before, after },
      {
        conflicts: {
          overwrite: [
            "enemies",
            "enemies/boss.ts",
            "levels",
            "levels/two.json",
          ],
        },
      },
    );
    expect(overwritten.changed).toEqual([
      "enemies",
      "enemies/boss.ts",
      "levels",
      "levels/one.json",
      "levels/two.json",
    ]);
    expect(await contents(game.workspacePath)).toEqual(files);
    await store.restore(game, overwritten.previous);
    expect(await contents(game.workspacePath)).toEqual(current);
  });

  it("names the later files in the way of an undo, and overwrites only when it was told of every conflict", async () => {
    const files = { "old.txt": "old", "src/game.ts": "one" };
    const game = await project(files);
    const store = new CheckpointStore();
    const before = await store.snapshot(game);
    await rm(path.join(game.workspacePath, "old.txt"));
    await write(game.workspacePath, { "src/game.ts": "two" });
    const after = await store.snapshot(game);
    // 之后一个目录会取出被删除文件的名称，里面有用户的文件。
    await write(game.workspacePath, { "old.txt/mine.txt": "mine" });
    const current = { "old.txt/mine.txt": "mine", "src/game.ts": "two" };
    const refusedWith = async (overwrite?: string[]) => {
      const refused = await store
        .undo(
          game,
          { before, after },
          overwrite ? { conflicts: { overwrite } } : {},
        )
        .catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(CheckpointConflictError);
      // 这里没有什么是妨碍好的：呼叫者可能会覆盖所有的东西。
      expect((refused as CheckpointConflictError).blocked).toEqual([]);
      return (refused as CheckpointConflictError).conflicts;
    };

    expect(await refusedWith()).toEqual(["old.txt", "old.txt/mine.txt"]);
    // 列表中没有文件在路由中不会让撤销删除该文件。
    expect(await refusedWith(["old.txt"])).toEqual([
      "old.txt",
      "old.txt/mine.txt",
    ]);
    expect(await contents(game.workspacePath)).toEqual(current);

    // 在另一轮的文档再次更改之前就已经列出的清单也没有被更改。
    await write(game.workspacePath, { "src/game.ts": "three" });
    expect(await refusedWith(["old.txt", "old.txt/mine.txt"])).toEqual([
      "old.txt",
      "old.txt/mine.txt",
      "src/game.ts",
    ]);
    expect(await contents(game.workspacePath)).toEqual({
      ...current,
      "src/game.ts": "three",
    });

    // 列表中一条没有冲突的路径并不重要。
    const overwritten = await store.undo(
      game,
      { before, after },
      {
        conflicts: {
          overwrite: [
            "README.md",
            "old.txt",
            "old.txt/mine.txt",
            "src/game.ts",
          ],
        },
      },
    );
    expect(overwritten).toMatchObject({
      changed: ["old.txt", "old.txt/mine.txt", "src/game.ts"],
      conflicts: ["old.txt", "old.txt/mine.txt", "src/game.ts"],
    });
    expect(await contents(game.workspacePath)).toEqual(files);
    await store.restore(game, overwritten.previous);
    expect(await contents(game.workspacePath)).toEqual({
      ...current,
      "src/game.ts": "three",
    });
  });

  it("tells with the first refusal which conflicts no choice can put back", async () => {
    const game = await project({
      "old.txt": "old",
      tools: "all tools in one file",
      "src/game.ts": "one",
    });
    const store = new CheckpointStore();
    const before = await store.snapshot(game);
    await rm(path.join(game.workspacePath, "old.txt"));
    await rm(path.join(game.workspacePath, "tools"));
    await write(game.workspacePath, { "src/game.ts": "two" });
    const after = await store.snapshot(game);
    // 之后的目录会取出已删除文件的名称。两者都持有用户的文件，并且一个还持有依赖性。
    const later = {
      "old.txt/mine.txt": "mine",
      "tools/mine.txt": "mine",
      "tools/node_modules/dep/index.js": "module.exports = 1;\n",
    };
    await write(game.workspacePath, later);
    const conflicts = [
      "old.txt",
      "old.txt/mine.txt",
      "tools",
      "tools/mine.txt",
    ];

    // 一个尚未选择的呼叫者一时得知 `tools` 不能回来，就不需要提供覆盖它。
    for (const refused of [
      store.undo(game, { before, after }),
      store.undo(
        game,
        { before, after },
        { conflicts: { overwrite: conflicts } },
      ),
    ]) {
      const error = await refused.catch((cause: unknown) => cause);
      expect(error).toBeInstanceOf(CheckpointConflictError);
      expect((error as CheckpointConflictError).conflicts).toEqual(conflicts);
      expect((error as CheckpointConflictError).blocked).toEqual(["tools"]);
    }
    expect(await contents(game.workspacePath)).toEqual({
      ...later,
      "src/game.ts": "two",
    });
  });

  it("takes nothing but a list of paths for leave to overwrite", async () => {
    const game = await project({ a: "one", b: "one" });
    const store = new CheckpointStore();
    const before = await store.snapshot(game);
    await write(game.workspacePath, { a: "two", b: "two" });
    const after = await store.snapshot(game);
    const current = { a: "three", b: "three" };
    await write(game.workspacePath, current);

    // 从代码中不包含类型，列表位置上可以出现任何东西。文本不是其字母列表。
    for (const conflicts of [
      { overwrite: "ab" },
      { overwrite: { a: true, b: true } },
      {},
      "overwrite",
      1,
      null,
    ]) {
      await expect(
        store.undo(game, { before, after }, { conflicts } as never),
      ).rejects.toBeInstanceOf(CheckpointConflictError);
      expect(await contents(game.workspacePath)).toEqual(current);
    }
    expect(
      await store.undo(game, { before: after, after }, {
        conflicts: null,
      } as never),
    ).toMatchObject({ changed: [], conflicts: [] });
    expect(
      await store.undo(
        game,
        { before, after },
        { conflicts: { overwrite: ["a", "b"] } },
      ),
    ).toMatchObject({ changed: ["a", "b"] });
  });

  it("leaves excluded files alone when it undoes", async () => {
    const game = await project({
      "src/game.ts": "one",
      "node_modules/phaser/index.js": "one",
      "dist/index.js": "one",
    });
    const store = new CheckpointStore();
    const before = await store.snapshot(game);
    await write(game.workspacePath, {
      "src/game.ts": "two",
      "node_modules/phaser/index.js": "two",
      "dist/index.js": "two",
    });
    const after = await store.snapshot(game);

    expect(await store.diff(game, before, after)).toEqual([
      { path: "src/game.ts", kind: "modified" },
    ]);
    await store.undo(game, { before, after });
    expect(await contents(game.workspacePath)).toEqual({
      "src/game.ts": "one",
      "node_modules/phaser/index.js": "two",
      "dist/index.js": "two",
    });
  });

  it("changes nothing when asked to undo snapshots it does not have", async () => {
    const game = await project({ "src/game.ts": "one" });
    const store = new CheckpointStore();
    const before = await store.snapshot(game);
    await write(game.workspacePath, { "src/game.ts": "two" });
    await expect(
      store.undo(game, { before, after: "0".repeat(40) }),
    ).rejects.toThrow();
    expect(await contents(game.workspacePath)).toEqual({
      "src/game.ts": "two",
    });
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "puts files back when an undo fails part way",
    async () => {
      const game = await project({ "a/one.ts": "one", "locked/two.ts": "two" });
      const store = new CheckpointStore();
      const before = await store.snapshot(game);
      const changed = {
        "a/one.ts": "changed one",
        "locked/two.ts": "changed two",
      };
      await write(game.workspacePath, changed);
      const after = await store.snapshot(game);
      await chmod(path.join(game.workspacePath, "locked"), 0o555);
      try {
        await expect(store.undo(game, { before, after })).rejects.toThrow();
      } finally {
        await chmod(path.join(game.workspacePath, "locked"), 0o755);
      }
      expect(await contents(game.workspacePath)).toEqual(changed);
    },
  );

  it("counts a file the turn added and that was changed later as being in the way", async () => {
    const game = await project({ levels: "all levels in one file" });
    const store = new CheckpointStore();
    const before = await store.snapshot(game);
    await rm(path.join(game.workspacePath, "levels"));
    await write(game.workspacePath, { "levels/one.json": "{}" });
    const after = await store.snapshot(game);
    const later = { "levels/one.json": '{ "edited": true }' };
    await write(game.workspacePath, later);

    const refused = await store
      .undo(game, { before, after })
      .catch((error: unknown) => error);
    expect((refused as CheckpointConflictError).conflicts).toEqual([
      "levels",
      "levels/one.json",
    ]);
    expect(
      await store.undo(game, { before, after }, { conflicts: "keep" }),
    ).toMatchObject({ changed: [] });
    expect(await contents(game.workspacePath)).toEqual(later);
  });

  it("removes every folder an undo emptied", async () => {
    const game = await project({ "index.html": "<main></main>" });
    const store = new CheckpointStore();
    const before = await store.snapshot(game);
    await write(game.workspacePath, { "src/levels/world/one.json": "{}" });
    const after = await store.snapshot(game);
    await store.undo(game, { before, after });
    expect(await readdir(game.workspacePath)).toEqual(["index.html"]);
  });

  it("never removes excluded files that are where a file must come back", async () => {
    const game = await project({
      tools: "a file",
      levels: "a file",
      "src/game.ts": "one",
    });
    const store = new CheckpointStore();
    const before = await store.snapshot(game);
    await rm(path.join(game.workspacePath, "tools"));
    await rm(path.join(game.workspacePath, "levels"));
    await write(game.workspacePath, { "src/game.ts": "two" });
    const after = await store.snapshot(game);
    // 之后，一个仅包含依赖关系的目录会有一个名称，而空目录则会有一个名称。
    const dependencies = {
      "tools/node_modules/dep/index.js": "module.exports = 1;\n",
    };
    await write(game.workspacePath, dependencies);
    await mkdir(path.join(game.workspacePath, "levels/world/one"), {
      recursive: true,
    });
    const current = { ...dependencies, "src/game.ts": "two" };

    for (const refused of [
      store.restore(game, before),
      store.undo(game, { before, after }),
      store.undo(
        game,
        { before, after },
        { conflicts: { overwrite: ["tools"] } },
      ),
    ]) {
      const error = await refused.catch((cause: unknown) => cause);
      expect(error).toBeInstanceOf(CheckpointConflictError);
      expect((error as CheckpointConflictError).conflicts).toEqual(["tools"]);
      expect(await contents(game.workspacePath)).toEqual(current);
    }

    // 空目录不值得保存：文件会回到他们的位置。
    expect(
      await store.undo(game, { before, after }, { conflicts: "keep" }),
    ).toMatchObject({
      changed: ["levels", "src/game.ts"],
      conflicts: ["tools"],
    });
    expect(await contents(game.workspacePath)).toEqual({
      ...dependencies,
      levels: "a file",
      "src/game.ts": "one",
    });
  });

  it.skipIf(!caseInsensitive)(
    "does not overwrite a file whose name differs only in case",
    async () => {
      const game = await project({
        "README.md": "old readme",
        "Game.ts": "game",
      });
      const store = new CheckpointStore();
      const before = await store.snapshot(game);
      // 转动会删除一个文件，并在小写中给另一个名字。
      await rm(path.join(game.workspacePath, "README.md"));
      await rm(path.join(game.workspacePath, "Game.ts"));
      await write(game.workspacePath, { "game.ts": "game" });
      const after = await store.snapshot(game);

      const renamed = await store.undo(game, { before, after });
      expect(renamed.conflicts).toEqual([]);
      expect((await readdir(game.workspacePath)).sort()).toEqual([
        "Game.ts",
        "README.md",
      ]);
      await store.restore(game, renamed.previous);

      // 之后，一个新的文件在另一个案件中会取出被删除的文件的名称，而重命名的文件会经过编辑。
      const later = { "Readme.md": "new readme", "game.ts": "edited later" };
      await write(game.workspacePath, later);
      const refused = await store
        .undo(game, { before, after })
        .catch((error: unknown) => error);
      expect((refused as CheckpointConflictError).conflicts).toEqual([
        "Game.ts",
        "README.md",
        "game.ts",
      ]);
      // `Game.ts` 一旦 `game.ts` 被覆盖，就会回来。没有任何东西可以删除 `Readme.md`，任何快照都无法在通缉名下保存。
      expect((refused as CheckpointConflictError).blocked).toEqual([
        "README.md",
      ]);
      expect(
        await store.undo(game, { before, after }, { conflicts: "keep" }),
      ).toMatchObject({ changed: [] });
      expect((await readdir(game.workspacePath)).sort()).toEqual([
        "Readme.md",
        "game.ts",
      ]);
      expect(await contents(game.workspacePath)).toEqual(later);
    },
  );

  it("skips a file that is gone by the time a snapshot reads it", async () => {
    const game = await project({
      "src/game.ts": "one",
      "vite.config.ts.timestamp.mjs": "temporary",
    });
    const temporary = path.join(
      game.workspacePath,
      "vite.config.ts.timestamp.mjs",
    );
    interception.before = async (operation, target) => {
      if (operation !== "lstat" || target !== temporary) return;
      interception.before = undefined;
      await rm(temporary);
    };
    const store = new CheckpointStore();
    const commit = await store.snapshot(game);
    expect(
      await store.read(game, commit, "vite.config.ts.timestamp.mjs"),
    ).toBeUndefined();
    expect(await store.read(game, commit, "src/game.ts")).toBeDefined();
  });

  it("refuses to replace a file that changed after the workspace was recorded", async () => {
    const game = await project({ "a.ts": "one", "b.ts": "one" });
    const file = (name: string) => path.join(game.workspacePath, name);
    const store = new CheckpointStore();
    const before = await store.snapshot(game);
    await write(game.workspacePath, { "a.ts": "two", "b.ts": "two" });
    const untouched = (await lstat(file("b.ts"))).ino;

    // 另一作者在恢复记录了工作区之后立即保存 a.ts。文件会保持其大小。在一个快照读取它的分支，因为它已经通过工作区。
    interception.afterRead = async (target) => {
      if (!target.endsWith(path.join("refs", "heads", "checkpoints"))) return;
      interception.afterRead = undefined;
      await writeFile(file("a.ts"), "TWO");
    };
    const refused = await store
      .restore(game, before)
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(CheckpointChangedError);
    expect((refused as CheckpointChangedError).path).toBe("a.ts");
    expect(await contents(game.workspacePath)).toEqual({
      "a.ts": "TWO",
      "b.ts": "two",
    });
    // 修复工作在改变事情之前就已经看到了。
    expect((await lstat(file("b.ts"))).ino).toBe(untouched);
    expect(await store.unfinished(game)).toBeUndefined();
  });

  it("refuses to go on when the workspace changes while it is being restored", async () => {
    const game = await project({
      "a.ts": "one",
      levels: "a file",
      "new.ts": "new",
    });
    const file = (name: string) => path.join(game.workspacePath, name);
    const store = new CheckpointStore();
    const before = await store.snapshot(game);
    // 要返回，恢复会删除两个文件，替换 a.ts，并创建 new.ts 和关卡，此时一个空目录所在。
    const current = { "a.ts": "two", "extra.ts": "extra", "more.ts": "more1" };
    const prepare = async () => {
      await rm(game.workspacePath, { recursive: true });
      await mkdir(file("levels/world"), { recursive: true });
      await write(game.workspacePath, current);
    };
    // 另一个写手在恢复删除其第一个文件时会步骤进去。
    const duringFirstRemoval = (act: (removed: string) => Promise<void>) => {
      interception.before = async (operation, target) => {
        if (
          operation !== "rm" ||
          (target !== file("extra.ts") && target !== file("more.ts"))
        )
          return;
        interception.before = undefined;
        await act(path.basename(target));
      };
    };
    const refusedFor = async () => {
      const refused = await store
        .restore(game, before)
        .catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(CheckpointChangedError);
      // 那时恢复的原状是回了过来没有任何东西说恢复是未完成的。
      expect(await store.unfinished(game)).toBeUndefined();
      return (refused as CheckpointChangedError).path;
    };

    await prepare();
    duringFirstRemoval(() => writeFile(file("a.ts"), "TWO"));
    expect(await refusedFor()).toBe("a.ts");
    expect(await contents(game.workspacePath)).toEqual({
      ...current,
      "a.ts": "TWO",
    });

    await prepare();
    let other = "";
    duringFirstRemoval(async (removed) => {
      other = removed === "extra.ts" ? "more.ts" : "extra.ts";
      await writeFile(file(other), "saved");
    });
    expect(await refusedFor()).toBe(other);
    expect(await contents(game.workspacePath)).toEqual({
      ...current,
      [other]: "saved",
    });

    await prepare();
    duringFirstRemoval(() => writeFile(file("new.ts"), "appeared meanwhile"));
    expect(await refusedFor()).toBe("new.ts");
    expect(await contents(game.workspacePath)).toEqual({
      ...current,
      "new.ts": "appeared meanwhile",
    });

    await prepare();
    duringFirstRemoval(() =>
      write(game.workspacePath, {
        "levels/world/node_modules/dep.js": "appeared meanwhile",
      }),
    );
    await expect(store.restore(game, before)).rejects.toThrow();
    expect(await contents(game.workspacePath)).toEqual({
      ...current,
      "levels/world/node_modules/dep.js": "appeared meanwhile",
    });

    await prepare();
    await store.restore(game, before);
    expect(await contents(game.workspacePath)).toEqual({
      "a.ts": "one",
      levels: "a file",
      "new.ts": "new",
    });
  });

  it("knows a file that was saved again by its content when its size and times do not tell", async () => {
    const game = await project({ "a.ts": "one" });
    const file = path.join(game.workspacePath, "a.ts");
    const store = new CheckpointStore();
    const before = await store.snapshot(game);
    await write(game.workspacePath, { "a.ts": "two" });

    // 文件在恢复记录后再次保存，并且看起来没有不同。一张快照读取了它的分支，其分支已经通过工作区。
    interception.afterRead = async (target) => {
      if (!target.endsWith(path.join("refs", "heads", "checkpoints"))) return;
      interception.afterRead = undefined;
      interception.frozen.set(file, await lstat(file));
      await writeFile(file, "TWO");
    };
    await expect(store.restore(game, before)).rejects.toBeInstanceOf(
      CheckpointChangedError,
    );
    expect(await contents(game.workspacePath)).toEqual({ "a.ts": "TWO" });
  });

  it("does not replace a file that had settled and was saved again with the same size", async () => {
    const game = await project({ "a.ts": "one", "b.ts": "one" });
    const file = (name: string) => path.join(game.workspacePath, name);
    const store = new CheckpointStore();
    const before = await store.snapshot(game);
    await write(game.workspacePath, { "a.ts": "two", "b.ts": "two" });
    const written = Math.max(
      ...(await Promise.all(
        ["a.ts", "b.ts"].map(async (name) => (await lstat(file(name))).ctimeMs),
      )),
    );
    // 档案上的三秒已经解决：它们仅凭大小和时间而知名，而不是内容。
    vi.useFakeTimers({ toFake: ["Date"], now: written + 3_000 });
    await new Promise((resolve) => setTimeout(resolve, 30));

    // 另一作者在恢复记录了工作区之后立即保存 a.ts。文件会保持其大小。在一个快照读取它的分支，因为它已经通过工作区。
    interception.afterRead = async (target) => {
      if (!target.endsWith(path.join("refs", "heads", "checkpoints"))) return;
      interception.afterRead = undefined;
      await writeFile(file("a.ts"), "TWO");
    };
    await expect(store.restore(game, before)).rejects.toBeInstanceOf(
      CheckpointChangedError,
    );
    expect(await contents(game.workspacePath)).toEqual({
      "a.ts": "TWO",
      "b.ts": "two",
    });
  });

  it("does not replace a file that is saved while its old content is being written out", async () => {
    const game = await project({ "a.ts": "one" });
    const store = new CheckpointStore();
    const before = await store.snapshot(game);
    await write(game.workspacePath, { "a.ts": "two" });

    // 旧内容已准备好在文件旁边；另一位作者在文件被替换之前就保存了它。
    interception.before = async (operation, target) => {
      if (
        operation !== "rename" ||
        target !== path.join(game.workspacePath, "a.ts")
      )
        return;
      throw new Error("the file was replaced without a last look at it");
    };
    let looks = 0;
    const lastLook = interception.before;
    interception.before = async (operation, target) => {
      if (
        operation === "lstat" &&
        target === path.join(game.workspacePath, "a.ts") &&
        (await readdir(game.workspacePath)).some((name) =>
          name.endsWith(".tmp"),
        )
      ) {
        looks += 1;
        if (looks === 1) await writeFile(target, "TWO");
      }
      await lastLook(operation, target);
    };
    await expect(store.restore(game, before)).rejects.toBeInstanceOf(
      CheckpointChangedError,
    );
    interception.before = undefined;
    expect(await contents(game.workspacePath)).toEqual({ "a.ts": "TWO" });
  });

  it("says so when it cannot put back what a failed restore changed", async () => {
    const game = await project({ "kept.ts": "one" });
    const store = new CheckpointStore();
    const before = await store.snapshot(game);
    const current = { "kept.ts": "two", "added.ts": "added" };
    await write(game.workspacePath, current);

    // 任何文件都无法再设置，无论是恢复还是收回其更改时都不能设置。
    interception.before = async (operation, target) => {
      if (operation === "rename" && target.startsWith(game.workspacePath))
        throw new Error("disk failure");
    };
    const failed = await store
      .restore(game, before)
      .catch((error: unknown) => error);
    interception.before = undefined;
    expect(failed).toBeInstanceOf(CheckpointIncompleteError);
    expect((failed as CheckpointIncompleteError).cause).toMatchObject({
      message: "disk failure",
    });
    expect(await contents(game.workspacePath)).toEqual({ "kept.ts": "two" });

    // 其名称的快照是恢复前的工作区，商店记得它，同样是在重启之后。
    const previous = (failed as CheckpointIncompleteError).previous;
    expect(await new CheckpointStore().unfinished(game)).toBe(previous);
    await store.restore(game, previous);
    expect(await contents(game.workspacePath)).toEqual(current);
    expect(await store.unfinished(game)).toBeUndefined();
  });

  it("remembers a restore that is under way, and clears away what one that was cut off left behind", async () => {
    const game = await project({ "src/game.ts": "one" });
    const store = new CheckpointStore();
    const before = await store.snapshot(game);
    await write(game.workspacePath, {
      "src/game.ts": "two",
      "src/added.ts": "added",
    });

    let during: string | undefined;
    interception.before = async (operation, target) => {
      if (
        operation !== "rm" ||
        target !== path.join(game.workspacePath, "src/added.ts")
      )
        return;
      interception.before = undefined;
      during = await store.unfinished(game);
    };
    const restored = await store.restore(game, before);
    expect(during).toBe(restored.previous);
    expect(await store.unfinished(game)).toBeUndefined();

    // 中间停止的进程会留下其临时文件；下一次快照会删除它们，并记录无。
    const left = {
      "src/.ohmygame-checkpoint-0f8b7c9e.tmp": "half of a file",
      ".ohmygame-checkpoint-1a2b3c4d.tmp": "half of a file",
    };
    await write(game.workspacePath, left);
    expect(await store.diff(game, before, await store.snapshot(game))).toEqual(
      [],
    );
    expect(await contents(game.workspacePath)).toEqual({
      "src/game.ts": "one",
    });
  });

  it("keeps the way back to the last whole state when a second operation fails as well", async () => {
    const game = await project({ "kept.ts": "one" });
    const store = new CheckpointStore();
    const before = await store.snapshot(game);
    const whole = { "kept.ts": "two", "added.ts": "added" };
    await write(game.workspacePath, whole);

    // 任何文件都无法再设置，无论是操作还是收回更改时都无法设置。
    interception.before = async (operation, target) => {
      if (operation === "rename" && target.startsWith(game.workspacePath))
        throw new Error("disk failure");
    };
    const first = await store
      .restore(game, before)
      .catch((error: unknown) => error);
    const previous = (first as CheckpointIncompleteError).previous;
    expect((first as CheckpointIncompleteError).found).toBe(previous);
    expect(await contents(game.workspacePath)).toEqual({ "kept.ts": "two" });

    // 修复这个也失败了，它还没有改变，所以没有什么可以收回的，而纸条仍然命名了要返回的州。
    await expect(store.restore(game, previous)).rejects.toMatchObject({
      previous,
      cause: expect.objectContaining({ message: "disk failure" }),
    });
    expect(await store.unfinished(game)).toBe(previous);

    // 无法收回它改变名称的操作而不是它开始的操作。
    await write(game.workspacePath, { "extra.ts": "extra" });
    const second = await store
      .restore(game, previous)
      .catch((error: unknown) => error);
    expect(second).toBeInstanceOf(CheckpointIncompleteError);
    expect((second as CheckpointIncompleteError).previous).toBe(previous);
    expect(await contents(game.workspacePath)).toEqual({ "kept.ts": "two" });
    // 两者之间所做的不是那种状态。它位于工作区，因为行动发现了它，它也命名它。
    const found = (second as CheckpointIncompleteError).found;
    expect(
      Buffer.from((await store.read(game, found, "extra.ts"))!).toString(
        "utf8",
      ),
    ).toBe("extra");
    expect(await store.read(game, previous, "extra.ts")).toBeUndefined();
    expect(await new CheckpointStore().unfinished(game)).toBe(previous);

    interception.before = undefined;
    await store.restore(game, previous);
    expect(await contents(game.workspacePath)).toEqual(whole);
    expect(await store.unfinished(game)).toBeUndefined();
  });

  it("leaves the note of an unfinished restore to stand when it undoes, and removes it after a restore", async () => {
    const game = await project({ "kept.ts": "one", "src/game.ts": "one" });
    const store = new CheckpointStore();
    const before = await store.snapshot(game);
    await write(game.workspacePath, { "kept.ts": "two", "added.ts": "added" });
    interception.before = async (operation, target) => {
      if (operation === "rename" && target.startsWith(game.workspacePath))
        throw new Error("disk failure");
    };
    const failed = await store
      .restore(game, before)
      .catch((error: unknown) => error);
    interception.before = undefined;
    const previous = (failed as CheckpointIncompleteError).previous;

    const first = await store.snapshot(game);
    await write(game.workspacePath, { "src/game.ts": "two" });
    const second = await store.snapshot(game);
    for (const range of [
      { before: first, after: first },
      { before: first, after: second },
    ]) {
      await expect(store.undo(game, range)).rejects.toMatchObject({ previous });
      expect(await store.unfinished(game)).toBe(previous);
    }
    await expect(store.restore(game, second)).rejects.toMatchObject({
      previous,
    });
    await store.restore(game, previous);
    const third = await store.snapshot(game);
    expect(await store.unfinished(game)).toBeUndefined();

    // 无法找到音符的撤销会写出自己的音符，完成后会删除它。
    await write(game.workspacePath, { "src/later.ts": "later" });
    let during: string | undefined;
    interception.before = async (operation, target) => {
      if (
        operation !== "rm" ||
        target !== path.join(game.workspacePath, "src/later.ts")
      )
        return;
      interception.before = undefined;
      during = await store.unfinished(game);
    };
    const undone = await store.undo(game, {
      before: third,
      after: await store.snapshot(game),
    });
    expect(during).toBe(undone.previous);
    expect(await store.unfinished(game)).toBeUndefined();
  });

  it("refuses to ignore a malformed or damaged recovery record", async () => {
    const game = await project({ "src/game.ts": "one" });
    const note = path.join(
      checkpointDirectory(game),
      "ohmygame-unfinished.json",
    );
    const store = new CheckpointStore();
    const before = await store.snapshot(game);
    // 文件内容的ID不是快照的ID，商店也不持有ID。
    const blob = createHash("sha1").update("blob 3\0one").digest("hex");
    for (const content of [
      "not json",
      "{}",
      '{"previous":7}',
      JSON.stringify({ previous: "../../config" }),
      JSON.stringify({ previous: "0".repeat(40) }),
      JSON.stringify({ previous: blob }),
    ]) {
      await writeFile(note, content);
      await expect(store.unfinished(game)).rejects.toThrow();
    }
    await writeFile(note, JSON.stringify({ previous: before }));
    expect(await store.unfinished(game)).toBe(before);

    // 缺失的注释允许下一个操作记录自己的恢复状态。
    await rm(note);
    await write(game.workspacePath, { "src/added.ts": "added" });
    const after = await store.snapshot(game);
    let during: string | undefined;
    interception.before = async (operation, target) => {
      if (
        operation !== "rm" ||
        target !== path.join(game.workspacePath, "src/added.ts")
      )
        return;
      interception.before = undefined;
      during = await store.unfinished(game);
    };
    const undone = await store.undo(game, { before, after });
    expect(during).toBe(undone.previous);
    expect(await store.unfinished(game)).toBeUndefined();
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "does not take a note it cannot read for none",
    async () => {
      const game = await project({ "kept.ts": "one" });
      const note = path.join(
        checkpointDirectory(game),
        "ohmygame-unfinished.json",
      );
      const store = new CheckpointStore();
      const before = await store.snapshot(game);
      await write(game.workspacePath, {
        "kept.ts": "two",
        "added.ts": "added",
      });
      interception.before = async (operation, target) => {
        if (operation === "rename" && target.startsWith(game.workspacePath))
          throw new Error("disk failure");
      };
      const failed = await store
        .restore(game, before)
        .catch((error: unknown) => error);
      interception.before = undefined;
      const previous = (failed as CheckpointIncompleteError).previous;

      // 纸条上可能写了最后一个州的名字。写自己的州会失去回路。
      await locked([note], async () => {
        await expect(store.restore(game, before)).rejects.toThrow("EACCES");
        await expect(
          store.undo(game, { before: previous, after: before }),
        ).rejects.toThrow("EACCES");
        // 检查部门也报告故障，因此 UI 号无法隐藏等待回收。
        await expect(store.unfinished(game)).rejects.toThrow("EACCES");
      });
      expect(await contents(game.workspacePath)).toEqual({ "kept.ts": "two" });
      expect(await store.unfinished(game)).toBe(previous);
    },
  );

  it("counts a file as changed from the moment it is in place, also when it cannot be looked at afterwards", async () => {
    const game = await project({ "a.ts": "one", "b.ts": "one" });
    const file = path.join(game.workspacePath, "a.ts");
    const store = new CheckpointStore();
    const before = await store.snapshot(game);
    const current = { "a.ts": "two", "b.ts": "two", "extra.ts": "extra" };
    await write(game.workspacePath, current);

    // 旧内容取代 a.ts，之后的文件的查看失败。
    let placed = false;
    interception.before = async (operation, target) => {
      if (target !== file) return;
      if (operation === "rename") placed = true;
      if (operation !== "lstat" || !placed) return;
      interception.before = undefined;
      throw Object.assign(new Error("input/output error"), { code: "EIO" });
    };
    const failed = await store
      .restore(game, before)
      .catch((error: unknown) => error);
    // 没有任何东西能告诉别人档案是写下来的所以它不会被收回恢复就这么说了。
    expect(failed).toBeInstanceOf(CheckpointIncompleteError);
    expect((failed as CheckpointIncompleteError).cause).toMatchObject({
      message: "input/output error",
    });
    expect(await contents(game.workspacePath)).toEqual({
      ...current,
      "a.ts": "one",
    });

    const previous = (failed as CheckpointIncompleteError).previous;
    expect(await store.unfinished(game)).toBe(previous);
    await store.restore(game, previous);
    expect(await contents(game.workspacePath)).toEqual(current);
  });

  it("does not write a damaged object into the workspace", async () => {
    const game = await project({ "src/game.ts": "one", "src/other.ts": "one" });
    const store = new CheckpointStore();
    const before = await store.snapshot(game);
    const current = { "src/game.ts": "two", "src/other.ts": "two" };
    await write(game.workspacePath, current);

    const oid = createHash("sha1").update("blob 3\0one").digest("hex");
    const object = path.join(
      checkpointDirectory(game),
      "objects",
      oid.slice(0, 2),
      oid.slice(2),
    );
    // 一次剪短，一次完整，但与它的名字以外的内容代表。
    for (const damaged of [
      (await readFile(object)).subarray(0, 6),
      deflateSync("blob 3\0two"),
    ]) {
      await writeFile(object, damaged);
      await expect(store.restore(game, before)).rejects.toThrow();
      expect(await contents(game.workspacePath)).toEqual(current);
      await expect(store.read(game, before, "src/game.ts")).rejects.toThrow();
    }
  });

  it("takes only checkpoint ids", async () => {
    const game = await project({ "src/game.ts": "one" });
    const store = new CheckpointStore();
    const commit = await store.snapshot(game);
    for (const id of [
      "",
      "HEAD",
      "../../config",
      commit.toUpperCase(),
      `${commit}/..`,
    ]) {
      await expect(store.diff(game, id, commit)).rejects.toThrow(
        "Not a checkpoint id",
      );
      await expect(store.restore(game, id)).rejects.toThrow(
        "Not a checkpoint id",
      );
    }
    // 文件内容的ID不是快照的ID。
    const blob = createHash("sha1").update("blob 3\0one").digest("hex");
    await expect(store.restore(game, blob)).rejects.toThrow("is not a commit");
    await expect(store.diff(game, commit, blob)).rejects.toThrow(
      "is not a commit",
    );
  });

  it("stores and restores files that are too large to hold in memory at once", async () => {
    const game = await project({ "src/game.ts": "one" });
    const asset = path.join(game.workspacePath, "assets/pack.bin");
    const original = Buffer.concat([
      randomBytes(3 * 1024 * 1024),
      Buffer.alloc(3 * 1024 * 1024, "a"),
    ]);
    await mkdir(path.dirname(asset));
    await writeFile(asset, original);
    const store = new CheckpointStore();
    const before = await store.snapshot(game);
    expect(
      Buffer.from((await store.read(game, before, "assets/pack.bin"))!).equals(
        original,
      ),
    ).toBe(true);

    await writeFile(asset, randomBytes(5 * 1024 * 1024));
    const after = await store.snapshot(game);
    expect(await store.diff(game, before, after)).toEqual([
      { path: "assets/pack.bin", kind: "modified" },
    ]);
    const undone = await store.undo(game, { before, after });
    expect((await readFile(asset)).equals(original)).toBe(true);

    // 损坏的大物体也不写入工作区。
    const replaced = await readFile(asset);
    const object = (content: Buffer) => {
      const oid = createHash("sha1")
        .update(`blob ${content.length}\0`)
        .update(content)
        .digest("hex");
      return path.join(
        checkpointDirectory(game),
        "objects",
        oid.slice(0, 2),
        oid.slice(2),
      );
    };
    await store.restore(game, undone.previous);
    const current = await readFile(asset);
    await copyFile(object(current), object(replaced));
    await expect(store.restore(game, before)).rejects.toThrow("damaged");
    expect((await readFile(asset)).equals(current)).toBe(true);
    expect(await readdir(path.dirname(asset))).toEqual(["pack.bin"]);
  });

  it.skipIf(process.platform === "win32")(
    "keeps the permissions of a file it replaces",
    async () => {
      const game = await project({
        ".env": "KEY=one",
        "run.sh": "#!/bin/sh\n",
        "plain.txt": "one",
      });
      const mode = async (file: string) =>
        (await lstat(path.join(game.workspacePath, file))).mode & 0o777;
      await chmod(path.join(game.workspacePath, ".env"), 0o600);
      await chmod(path.join(game.workspacePath, "run.sh"), 0o700);
      const store = new CheckpointStore();
      const before = await store.snapshot(game);
      await write(game.workspacePath, {
        ".env": "KEY=two",
        "run.sh": "#!/bin/sh\nexit 1\n",
        "plain.txt": "two",
      });
      await chmod(path.join(game.workspacePath, "run.sh"), 0o600);
      await chmod(path.join(game.workspacePath, "plain.txt"), 0o755);

      await store.restore(game, before);
      expect(await contents(game.workspacePath)).toEqual({
        ".env": "KEY=one",
        "run.sh": "#!/bin/sh\n",
        "plain.txt": "one",
      });
      expect([
        await mode(".env"),
        await mode("run.sh"),
        await mode("plain.txt"),
      ]).toEqual([0o600, 0o700, 0o644]);
    },
  );

  it.skipIf(process.platform === "win32")(
    "handles names that git and JavaScript objects treat specially",
    async () => {
      const files = Object.fromEntries(
        [
          "a/x",
          "a-b",
          "a.txt",
          "a0",
          "__proto__",
          "constructor",
          "src/__proto__",
          "assets\\hero.png",
          "git~1",
          ".git.",
          ".gitignore",
          "notes/.gitx/y",
          "new\nline.txt",
          "emoji-🎮.txt",
          "n".repeat(255),
        ].map((file) => [file, `content of ${file}`]),
      );
      const game = await project(files);
      const store = new CheckpointStore();
      const before = await store.snapshot(game);
      expect(await store.snapshot(game)).toBe(before);

      await write(
        game.workspacePath,
        Object.fromEntries(Object.keys(files).map((file) => [file, "changed"])),
      );
      const after = await store.snapshot(game);
      expect(
        (await store.diff(game, before, after)).map((change) => change.path),
      ).toEqual(
        Object.keys(files).sort((left, right) => (left < right ? -1 : 1)),
      );
      expect((await store.undo(game, { before, after })).changed).toHaveLength(
        Object.keys(files).length,
      );
      expect(await contents(game.workspacePath)).toEqual(files);
    },
  );

  it.skipIf(!hasGit || process.platform === "win32")(
    "writes a store that git accepts",
    async () => {
      const files = Object.fromEntries(
        Array.from({ length: 300 }, (_, index) => [
          `src/module-${index % 12}/part-${index % 5}/file-${index}.ts`,
          `export const value = ${index};\n`,
        ]),
      );
      const game = await project({
        ...files,
        "a/x": "x",
        "a-b": "b",
        "a.txt": "t",
        "tools/build.sh": "#!/bin/sh\n",
        "empty.txt": "",
      });
      await chmod(path.join(game.workspacePath, "tools/build.sh"), 0o755);
      await symlink("src/module-0", path.join(game.workspacePath, "entry"));
      await writeFile(
        path.join(game.workspacePath, "pack.bin"),
        randomBytes(5 * 1024 * 1024),
      );
      const store = new CheckpointStore();
      const first = await store.snapshot(game);
      await write(game.workspacePath, {
        "src/module-0/part-0/file-0.ts": "changed",
        "added.ts": "added",
      });
      const second = await store.snapshot(game);
      await store.restore(game, first);

      const git = (...parameters: string[]) =>
        execFileSync(
          "git",
          ["--git-dir", checkpointDirectory(game), ...parameters],
          { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
        );
      expect(git("fsck", "--strict", "--no-dangling")).toBe("");
      expect(git("rev-parse", "refs/heads/checkpoints").trim()).toBe(second);
      expect(git("rev-list", "--count", second).trim()).toBe("2");
      expect(
        git("diff", "--name-status", first, second).trim().split("\n"),
      ).toEqual(["A\tadded.ts", "M\tsrc/module-0/part-0/file-0.ts"]);
      expect(
        git("ls-tree", first, "entry", "tools/build.sh")
          .trim()
          .split("\n")
          .map((line) => line.split(" ")[0]),
      ).toEqual(["120000", "100755"]);
    },
  );

  it("records again an object that no longer holds what a file is about to lose", async () => {
    const game = await project({ "src/game.ts": "one" });
    const store = new CheckpointStore();
    const before = await store.snapshot(game);
    await write(game.workspacePath, { "src/game.ts": "two" });
    await store.snapshot(game);

    // 当前内容的对象损坏，因为一个电源切换可以离开它；只有文件本身仍然有该内容。
    const oid = createHash("sha1").update("blob 3\0two").digest("hex");
    const object = path.join(
      checkpointDirectory(game),
      "objects",
      oid.slice(0, 2),
      oid.slice(2),
    );
    for (const damaged of [Buffer.alloc(0), deflateSync("blob 3\0xxx")]) {
      await writeFile(object, damaged);
      const restored = await store.restore(game, before);
      expect(await contents(game.workspacePath)).toEqual({
        "src/game.ts": "one",
      });
      await store.restore(game, restored.previous);
      expect(await contents(game.workspacePath)).toEqual({
        "src/game.ts": "two",
      });
    }
  });

  it("reads a file again when it changes while it is read", async () => {
    const game = await project({ "src/game.ts": "one" });
    const file = path.join(game.workspacePath, "src/game.ts");
    let looks = 0;
    interception.before = async (operation, target) => {
      if (operation !== "lstat" || target !== file) return;
      looks += 1;
      // 第二观是内容被读后。
      if (looks === 2) await writeFile(file, "two");
    };
    const store = new CheckpointStore();
    const commit = await store.snapshot(game);
    interception.before = undefined;
    expect(
      Buffer.from((await store.read(game, commit, "src/game.ts"))!).toString(
        "utf8",
      ),
    ).toBe("two");
    expect(await store.snapshot(game)).toBe(commit);
  });

  it("fails a snapshot when a file cannot be read for a reason it does not know", async () => {
    const game = await project({ "src/game.ts": "one", "src/other.ts": "one" });
    interception.before = async (operation, target) => {
      if (
        operation === "lstat" &&
        target === path.join(game.workspacePath, "src/other.ts")
      )
        throw Object.assign(new Error("input/output error"), { code: "EIO" });
    };
    await expect(new CheckpointStore().snapshot(game)).rejects.toThrow(
      "input/output error",
    );
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "leaves out a file it may not read, and never replaces it",
    async () => {
      const game = await project({ "src/game.ts": "one", "secret.key": "key" });
      const secret = path.join(game.workspacePath, "secret.key");
      const store = new CheckpointStore();
      const before = await store.snapshot(game);
      await write(game.workspacePath, { "src/game.ts": "two" });
      await chmod(secret, 0o000);
      try {
        const after = await store.snapshot(game);
        // 抓图没有显示文件的结局，因此它没有显示为已删除。
        expect(await store.diff(game, before, after)).toEqual([
          { path: "src/game.ts", kind: "modified" },
        ]);
        // 先前的快照所持有的东西不能回到无法读取的文件的位置。
        const refused = await store
          .restore(game, before)
          .catch((error: unknown) => error);
        expect((refused as CheckpointConflictError).conflicts).toEqual([
          "secret.key",
        ]);
        expect((refused as CheckpointConflictError).blocked).toEqual([
          "secret.key",
        ]);
        // 档案也不在轮次部分。
        expect(
          await store.undo(game, { before, after }, { conflicts: "keep" }),
        ).toMatchObject({ changed: ["src/game.ts"], conflicts: [] });
      } finally {
        await chmod(secret, 0o600);
      }
      expect(await contents(game.workspacePath)).toEqual({
        "src/game.ts": "one",
        "secret.key": "key",
      });
    },
  );

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "never removes or replaces a file that a snapshot could not read",
    async () => {
      const game = await project({ "src/game.ts": "one", "secret.key": "key" });
      const store = new CheckpointStore();
      const before = await locked(
        [path.join(game.workspacePath, "secret.key")],
        () => store.snapshot(game),
      );
      expect(await unreadable(game, before)).toEqual(["secret.key"]);
      expect(await store.read(game, before, "secret.key")).toBeUndefined();

      // 文件可以再次被读取，所以下一个快照就握着它。它一直存在，没有人碰过它。
      await write(game.workspacePath, { "src/game.ts": "two" });
      const after = await store.snapshot(game);
      expect(await store.read(game, after, "secret.key")).toBeDefined();
      expect(await store.diff(game, before, after)).toEqual([
        { path: "src/game.ts", kind: "modified" },
      ]);
      expect(await store.diff(game, after, before)).toEqual([
        { path: "src/game.ts", kind: "modified" },
      ]);

      expect(await store.undo(game, { before, after })).toMatchObject({
        changed: ["src/game.ts"],
        conflicts: [],
      });
      expect(await contents(game.workspacePath)).toEqual({
        "src/game.ts": "one",
        "secret.key": "key",
      });
      // 恢复文件也不再被添加了无论它现在持有什么。
      await write(game.workspacePath, {
        "src/game.ts": "three",
        "secret.key": "another key",
      });
      expect((await store.restore(game, before)).changed).toEqual([
        "src/game.ts",
      ]);
      expect(await contents(game.workspacePath)).toEqual({
        "src/game.ts": "one",
        "secret.key": "another key",
      });
    },
  );

  it("leaves out a file that another program holds open, and says so in the snapshot", async () => {
    const game = await project({
      "src/game.ts": "one",
      "save.db": "data",
      "vite.config.ts.timestamp.mjs": "temporary",
    });
    const held = path.join(game.workspacePath, "save.db");
    const temporary = path.join(
      game.workspacePath,
      "vite.config.ts.timestamp.mjs",
    );
    const store = new CheckpointStore();
    interception.before = async (operation, target) => {
      // Windows 如何回答另一个程序单独打开的文件。
      if (operation === "lstat" && target === held)
        throw Object.assign(new Error("resource busy or locked"), {
          code: "EBUSY",
        });
      if (operation === "lstat" && target === temporary)
        await rm(temporary, { force: true });
    };
    const before = await store.snapshot(game);
    interception.before = undefined;
    // 失踪的文件不是无法读取的文件：快照对此没有说明。
    expect(await unreadable(game, before)).toEqual(["save.db"]);
    expect(await store.read(game, before, "save.db")).toBeUndefined();

    const after = await store.snapshot(game);
    expect(await unreadable(game, after)).toEqual([]);
    expect(await store.diff(game, before, after)).toEqual([]);
    expect(await store.restore(game, before)).toMatchObject({ changed: [] });
    expect(await contents(game.workspacePath)).toEqual({
      "src/game.ts": "one",
      "save.db": "data",
    });
  });

  it("leaves a path that a snapshot could not read alone under another spelling of its name", async () => {
    const game = await project({
      "src/game.ts": "one",
      "Secret.key": "key",
      "cafe\u0301.key": "key",
      "Saves/slot.db": "data",
    });
    const file = (name: string) => path.join(game.workspacePath, name);
    const store = new CheckpointStore();
    const held = ["Secret.key", "cafe\u0301.key", "Saves"].map(file);
    interception.before = async (operation, target) => {
      if (operation === "lstat" && held.includes(target))
        throw Object.assign(new Error("resource busy or locked"), {
          code: "EBUSY",
        });
    };
    const before = await store.snapshot(game);
    interception.before = undefined;
    expect(await unreadable(game, before)).toEqual([
      "Saves",
      "Secret.key",
      "cafe\u0301.key",
    ]);

    // 许多文件系统都取出不同的名字，或者用一个名字来拼写重音字母。三个名字中每个名字都用另一个拼写，没有人碰它们里面的东西。
    await rename(file("Secret.key"), file("secret.key"));
    await rename(file("Saves"), file("saves"));
    await rm(file("cafe\u0301.key"));
    await write(game.workspacePath, {
      "caf\u00e9.key": "key",
      "src/game.ts": "two",
    });
    const kept = {
      "secret.key": "key",
      "caf\u00e9.key": "key",
      "saves/slot.db": "data",
    };
    const after = await store.snapshot(game);
    expect(await store.diff(game, before, after)).toEqual([
      { path: "src/game.ts", kind: "modified" },
    ]);

    expect(await store.undo(game, { before, after })).toMatchObject({
      changed: ["src/game.ts"],
      conflicts: [],
    });
    expect(await contents(game.workspacePath)).toEqual({
      ...kept,
      "src/game.ts": "one",
    });
    await write(game.workspacePath, { "src/game.ts": "three" });
    expect((await store.restore(game, before)).changed).toEqual([
      "src/game.ts",
    ]);
    expect(await contents(game.workspacePath)).toEqual({
      ...kept,
      "src/game.ts": "one",
    });
  });

  it("does not refuse a restore for a file the snapshot holds beside another spelling of its name that it could not read", async () => {
    const game = await project({ "src/game.ts": "one", Makefile: "one" });
    const gitdir = checkpointDirectory(game);
    const store = new CheckpointStore();
    const commit = await store.snapshot(game);
    // 文件系统可以将此类名称分开，可以在 `Makefile` 旁边保存 `makefile`。此快照无法读取。
    const text = (await readObject(gitdir, commit, "commit")).toString("utf8");
    const target = await writeObject(
      gitdir,
      "commit",
      Buffer.from(
        `${text.slice(0, text.indexOf("\n\n") + 2)}checkpoint\n\nunreadable: ["makefile"]\n`,
      ),
    );
    await write(game.workspacePath, { "src/game.ts": "two", Makefile: "two" });

    // 任何一种拼写都只能留着，现在可以读到，所以其他的都无碍。
    expect(await store.restore(game, target)).toMatchObject({
      changed: ["src/game.ts"],
    });
    expect(await contents(game.workspacePath)).toEqual({
      "src/game.ts": "one",
      Makefile: "two",
    });
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "names what it may not read by the path where reading stopped, and a folder only once",
    async () => {
      const game = await project({
        "src/game.ts": "one",
        "secret.key": "key",
        "private/a.txt": "a",
        "private/deep/b.txt": "b",
        "listed/a.txt": "a",
        "listed/b.txt": "b",
      });
      const file = (name: string) => path.join(game.workspacePath, name);
      const store = new CheckpointStore();
      // 一个目录可以列出，而其中没有可以查看的目录。另一个则不能列出。
      await chmod(file("listed"), 0o444);
      const commit = await locked([file("secret.key"), file("private")], () =>
        store.snapshot(game),
      ).finally(() => chmod(file("listed"), 0o755));
      expect(await unreadable(game, commit)).toEqual([
        "listed/a.txt",
        "listed/b.txt",
        "private",
        "secret.key",
      ]);
      expect(await store.read(game, commit, "src/game.ts")).toBeDefined();
      expect(await store.read(game, commit, "private/a.txt")).toBeUndefined();
      // 这样的目录下面没有东西显示它一旦读取后会添加，返回时不会删除任何内容。
      expect(
        await store.diff(game, commit, await store.snapshot(game)),
      ).toEqual([]);
      expect(await store.restore(game, commit)).toMatchObject({ changed: [] });
      expect(Object.keys(await contents(game.workspacePath))).toHaveLength(6);
      // 不能列出的工作区不是空的：没有它的快照。
      await expect(
        locked([game.workspacePath], () => store.snapshot(game)),
      ).rejects.toThrow("EACCES");
    },
  );

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "names a file it may not read that is too large to hold in memory",
    async () => {
      const game = await project({ "src/game.ts": "one" });
      const asset = path.join(game.workspacePath, "pack.bin");
      await writeFile(asset, randomBytes(5 * 1024 * 1024));
      const store = new CheckpointStore();
      const commit = await locked([asset], () => store.snapshot(game));
      expect(await unreadable(game, commit)).toEqual(["pack.bin"]);
      expect(
        await store.diff(game, commit, await store.snapshot(game)),
      ).toEqual([]);
      expect(await store.restore(game, commit)).toMatchObject({ changed: [] });
      expect((await lstat(asset)).size).toBe(5 * 1024 * 1024);
    },
  );

  // 只有 macOS 给出了自己的象征性链接权限。
  it.skipIf(process.platform !== "darwin" || process.getuid?.() === 0)(
    "names a symbolic link it may not read",
    async () => {
      const game = await project({ "src/game.ts": "one" });
      const entry = path.join(game.workspacePath, "entry");
      await symlink("src/game.ts", entry);
      execFileSync("chmod", ["-h", "000", entry]);
      const store = new CheckpointStore();
      const commit = await store.snapshot(game);
      expect(await unreadable(game, commit)).toEqual(["entry"]);
      expect(await store.read(game, commit, "entry")).toBeUndefined();
      expect(await store.snapshot(game)).toBe(commit);
      expect(await store.restore(game, commit)).toMatchObject({ changed: [] });
      expect(
        await readlink(entry).catch(
          (error: NodeJS.ErrnoException) => error.code,
        ),
      ).toBe("EACCES");
    },
  );

  it("writes the paths it could not read into the commit, and a new commit when nothing but they changes", async () => {
    const game = await project({ "src/game.ts": "one" });
    const gitdir = checkpointDirectory(game);
    const store = new CheckpointStore();
    const message = async (commit: string) => {
      const text = (await readObject(gitdir, commit, "commit")).toString(
        "utf8",
      );
      return text.slice(text.indexOf("\n\n") + 2);
    };
    const first = await store.snapshot(game);
    expect(await message(first)).toBe("checkpoint\n");

    // 有两个文件无法读取。抓图和以前的一样，也是另一个文件。
    const held = ["save.db", "cache.db"].map((name) =>
      path.join(game.workspacePath, name),
    );
    await write(game.workspacePath, { "save.db": "data", "cache.db": "data" });
    interception.before = async (operation, target) => {
      if (operation === "lstat" && held.includes(target))
        throw Object.assign(new Error("resource busy or locked"), {
          code: "EBUSY",
        });
    };
    const second = await store.snapshot(game);
    expect(second).not.toBe(first);
    expect(await message(second)).toBe(
      'checkpoint\n\nunreadable: ["cache.db","save.db"]\n',
    );
    expect(await store.snapshot(game)).toBe(second);

    // 文件又消失了：同样的文件又走了，并且没有无法读取的文件。
    interception.before = undefined;
    await Promise.all(held.map((file) => rm(file)));
    const third = await store.snapshot(game);
    expect(third).not.toBe(second);
    expect(await message(third)).toBe("checkpoint\n");
    expect(await store.snapshot(game)).toBe(third);
  });

  it.skipIf(
    !hasGit || process.platform === "win32" || process.getuid?.() === 0,
  )(
    "writes a store that git accepts when a snapshot names paths it could not read",
    async () => {
      const game = await project({
        "src/game.ts": "one",
        "secret.key": "key",
        "new\nline.key": "key",
        "line\u2028separator.key": "key",
        "private/a.txt": "a",
      });
      const store = new CheckpointStore();
      await store.snapshot(game);
      const commit = await locked(
        [
          "secret.key",
          "new\nline.key",
          "line\u2028separator.key",
          "private",
        ].map((name) => path.join(game.workspacePath, name)),
        () => store.snapshot(game),
      );
      expect(await unreadable(game, commit)).toEqual([
        "line\u2028separator.key",
        "new\nline.key",
        "private",
        "secret.key",
      ]);

      const git = (...parameters: string[]) =>
        execFileSync(
          "git",
          ["--git-dir", checkpointDirectory(game), ...parameters],
          { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
        );
      expect(git("fsck", "--strict", "--no-dangling")).toBe("");
      expect(git("rev-list", "--count", commit).trim()).toBe("2");
      // 名称中的换行符不会断线。
      expect(
        git("cat-file", "commit", commit).endsWith(
          '\n\ncheckpoint\n\nunreadable: ["line\u2028separator.key","new\\nline.key","private","secret.key"]\n',
        ),
      ).toBe(true);
    },
  );

  it("fails when a commit does not say clearly which paths could not be read", async () => {
    const game = await project({ "src/game.ts": "one", "save.db": "data" });
    const gitdir = checkpointDirectory(game);
    const store = new CheckpointStore();
    const commit = await store.snapshot(game);
    const text = (await readObject(gitdir, commit, "commit")).toString("utf8");
    const withMessage = (message: string) =>
      writeObject(
        gitdir,
        "commit",
        Buffer.from(`${text.slice(0, text.indexOf("\n\n") + 2)}${message}`),
      );
    expect(
      await unreadable(
        game,
        await withMessage('checkpoint\n\nunreadable: ["save.db"]\n'),
      ),
    ).toEqual(["save.db"]);

    // 任何这些都能让恢复者删除一个文件。
    const unclear = [
      "unreadable: save.db",
      'unreadable: {"save.db":true}',
      'unreadable: ["save.db",1]',
      'unreadable: ["save.db"]\nand more',
      'Unreadable: ["save.db"]',
    ];
    // 商店也不像这样写列表。拼写稍稍关闭的路径将完全没有文件。
    const off = [
      "[]",
      ' ["save.db"]',
      '["save.db", "z"]',
      '["z","save.db"]',
      '["save.db","save.db"]',
      '[""]',
      '["save.db/"]',
      '["/save.db"]',
      '["./save.db"]',
      '["src/../save.db"]',
    ];
    for (const message of [
      ...[...unclear, ...off.map((list) => `unreadable: ${list}`)].map(
        (line) => `checkpoint\n\n${line}\n`,
      ),
      "something else\n",
    ]) {
      const other = await withMessage(message);
      await expect(store.diff(game, other, commit)).rejects.toThrow(
        "does not say what could not be read",
      );
      await expect(store.restore(game, other)).rejects.toThrow(
        "does not say what could not be read",
      );
      await expect(
        store.undo(game, { before: other, after: commit }),
      ).rejects.toThrow("does not say what could not be read");
    }
    expect(await contents(game.workspacePath)).toEqual({
      "src/game.ts": "one",
      "save.db": "data",
    });
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "does not count a file as part of a turn when the snapshot after it could not read the file",
    async () => {
      const game = await project({
        "src/game.ts": "one",
        "secret.key": "key",
        levels: "all levels in one file",
      });
      const file = (name: string) => path.join(game.workspacePath, name);
      const store = new CheckpointStore();
      const before = await store.snapshot(game);
      // 转动会编辑一个文件，将另一个文件变成目录。结束时无法读取两个文件。
      await write(game.workspacePath, { "src/game.ts": "two" });
      await rm(file("levels"));
      await write(game.workspacePath, { "levels/one.json": "{}" });
      const after = await locked(
        [file("secret.key"), file("levels/one.json")],
        () => store.snapshot(game),
      );
      expect(await unreadable(game, after)).toEqual([
        "levels/one.json",
        "secret.key",
      ]);
      expect(await store.diff(game, before, after)).toEqual([
        { path: "levels", kind: "removed" },
        { path: "src/game.ts", kind: "modified" },
      ]);
      // 之后，两者都可以再次阅读，其中之一同时被保存。
      await write(game.workspacePath, { "secret.key": "another key" });
      const current = {
        "src/game.ts": "two",
        "secret.key": "another key",
        "levels/one.json": "{}",
      };

      // `levels` 无法返回。没有任何信息显示文件处于它的位址是轮次，所以文件会保留，不管呼叫者列表是什么。
      for (const refused of [
        store.undo(game, { before, after }),
        store.undo(
          game,
          { before, after },
          {
            conflicts: {
              overwrite: ["levels", "levels/one.json", "secret.key"],
            },
          },
        ),
      ]) {
        const error = await refused.catch((cause: unknown) => cause);
        expect(error).toBeInstanceOf(CheckpointConflictError);
        expect((error as CheckpointConflictError).conflicts).toEqual([
          "levels",
        ]);
        expect((error as CheckpointConflictError).blocked).toEqual(["levels"]);
        expect(await contents(game.workspacePath)).toEqual(current);
      }
      expect(
        await store.undo(game, { before, after }, { conflicts: "keep" }),
      ).toMatchObject({ changed: ["src/game.ts"], conflicts: ["levels"] });
      expect(await contents(game.workspacePath)).toEqual({
        ...current,
        "src/game.ts": "one",
      });
    },
  );

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "refuses a restore when what the snapshot holds is in a place that cannot be read now",
    async () => {
      const files = {
        "src/game.ts": "one",
        "private/a.txt": "a",
        "private/deep/b.txt": "b",
      };
      const game = await project(files);
      const store = new CheckpointStore();
      const before = await store.snapshot(game);
      await write(game.workspacePath, { "src/game.ts": "two" });
      await locked([path.join(game.workspacePath, "private")], async () => {
        const refused = await store
          .restore(game, before)
          .catch((error: unknown) => error);
        expect(refused).toBeInstanceOf(CheckpointConflictError);
        expect((refused as CheckpointConflictError).conflicts).toEqual([
          "private/a.txt",
          "private/deep/b.txt",
        ]);
        expect((refused as CheckpointConflictError).blocked).toEqual([
          "private/a.txt",
          "private/deep/b.txt",
        ]);
      });
      // 没有任何东西被触动过，也没有说恢复是未完成的。
      expect(await contents(game.workspacePath)).toEqual({
        ...files,
        "src/game.ts": "two",
      });
      expect(await store.unfinished(game)).toBeUndefined();
      expect((await store.restore(game, before)).changed).toEqual([
        "src/game.ts",
      ]);
    },
  );

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "keeps a file of the turn that cannot be read now, and refuses to overwrite it",
    async () => {
      const game = await project({ "src/game.ts": "one", "edited.key": "one" });
      const store = new CheckpointStore();
      const before = await store.snapshot(game);
      const changed = {
        "src/game.ts": "two",
        "edited.key": "two",
        "added.key": "two",
      };
      await write(game.workspacePath, changed);
      const after = await store.snapshot(game);

      await locked(
        ["edited.key", "added.key"].map((name) =>
          path.join(game.workspacePath, name),
        ),
        async () => {
          for (const refused of [
            store.undo(game, { before, after }),
            store.undo(
              game,
              { before, after },
              { conflicts: { overwrite: ["added.key", "edited.key"] } },
            ),
          ]) {
            const error = await refused.catch((cause: unknown) => cause);
            expect(error).toBeInstanceOf(CheckpointConflictError);
            expect((error as CheckpointConflictError).conflicts).toEqual([
              "added.key",
              "edited.key",
            ]);
            expect((error as CheckpointConflictError).blocked).toEqual([
              "added.key",
              "edited.key",
            ]);
          }
          expect(
            await store.undo(game, { before, after }, { conflicts: "keep" }),
          ).toMatchObject({
            changed: ["src/game.ts"],
            conflicts: ["added.key", "edited.key"],
          });
        },
      );
      expect(await contents(game.workspacePath)).toEqual({
        ...changed,
        "src/game.ts": "one",
      });
    },
  );

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "does not put a file back where a folder holds something that cannot be read",
    async () => {
      const game = await project({
        levels: "all levels in one file",
        tools: "all tools in one file",
        "src/game.ts": "one",
      });
      const store = new CheckpointStore();
      const before = await store.snapshot(game);
      await rm(path.join(game.workspacePath, "levels"));
      await rm(path.join(game.workspacePath, "tools"));
      await write(game.workspacePath, { "src/game.ts": "two" });
      const after = await store.snapshot(game);
      // 目录会随即删除文件的名称。一个文件不能读取，另一个目录不能列表。
      const later = {
        "levels/secret.json": "{}",
        "tools/private/key.txt": "key",
      };
      await write(game.workspacePath, later);

      await locked(
        ["levels/secret.json", "tools/private"].map((name) =>
          path.join(game.workspacePath, name),
        ),
        async () => {
          for (const refused of [
            store.restore(game, before),
            store.undo(game, { before, after }),
            store.undo(
              game,
              { before, after },
              { conflicts: { overwrite: ["levels", "tools"] } },
            ),
          ]) {
            const error = await refused.catch((cause: unknown) => cause);
            expect(error).toBeInstanceOf(CheckpointConflictError);
            expect((error as CheckpointConflictError).conflicts).toEqual([
              "levels",
              "tools",
            ]);
            expect((error as CheckpointConflictError).blocked).toEqual([
              "levels",
              "tools",
            ]);
          }
          expect(
            await store.undo(game, { before, after }, { conflicts: "keep" }),
          ).toMatchObject({
            changed: ["src/game.ts"],
            conflicts: ["levels", "tools"],
          });
        },
      );
      expect(await contents(game.workspacePath)).toEqual({
        ...later,
        "src/game.ts": "one",
      });
    },
  );

  it.skipIf(
    !caseInsensitive ||
      process.platform === "win32" ||
      process.getuid?.() === 0,
  )(
    "does not put a file back where a folder whose name differs only in case cannot be read",
    async () => {
      const game = await project({
        Levels: "all levels in one file",
        Tools: "all tools in one file",
        "src/game.ts": "one",
      });
      const store = new CheckpointStore();
      const before = await store.snapshot(game);
      await rm(path.join(game.workspacePath, "Levels"));
      await rm(path.join(game.workspacePath, "Tools"));
      await write(game.workspacePath, { "src/game.ts": "two" });
      const after = await store.snapshot(game);
      // 目录会从小写中取出已删除文件的名称。一个目录持有一个可能无法列出的目录，另一个目录本身可能无法列出。
      const later = { "levels/private/key.txt": "key", "tools/key.txt": "key" };
      await write(game.workspacePath, later);

      await locked(
        ["levels/private", "tools"].map((name) =>
          path.join(game.workspacePath, name),
        ),
        async () => {
          for (const refused of [
            store.restore(game, before),
            store.undo(game, { before, after }),
            store.undo(
              game,
              { before, after },
              { conflicts: { overwrite: ["Levels", "Tools"] } },
            ),
          ]) {
            const error = await refused.catch((cause: unknown) => cause);
            expect(error).toBeInstanceOf(CheckpointConflictError);
            expect((error as CheckpointConflictError).conflicts).toEqual([
              "Levels",
              "Tools",
            ]);
            expect((error as CheckpointConflictError).blocked).toEqual([
              "Levels",
              "Tools",
            ]);
          }
          expect(
            await store.undo(game, { before, after }, { conflicts: "keep" }),
          ).toMatchObject({
            changed: ["src/game.ts"],
            conflicts: ["Levels", "Tools"],
          });
        },
      );
      expect(await contents(game.workspacePath)).toEqual({
        ...later,
        "src/game.ts": "one",
      });
    },
  );

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "names a file as blocked when the folder it must come back into cannot be entered",
    async () => {
      const game = await project({
        "src/game.ts": "one",
        "listed/removed.txt": "one",
        "listed/edited.txt": "one",
      });
      const file = (name: string) => path.join(game.workspacePath, name);
      const store = new CheckpointStore();
      const before = await store.snapshot(game);
      await rm(file("listed/removed.txt"));
      await write(game.workspacePath, {
        "src/game.ts": "two",
        "listed/edited.txt": "two",
      });
      const after = await store.snapshot(game);
      // 之后轮次的另一文件也被移除，目录仍然可以列出，但不再输入。
      await rm(file("listed/edited.txt"));
      const gone = ["listed/edited.txt", "listed/removed.txt"];

      await chmod(file("listed"), 0o444);
      try {
        for (const refused of [
          store.restore(game, before),
          store.undo(game, { before, after }),
          store.undo(
            game,
            { before, after },
            { conflicts: { overwrite: gone } },
          ),
        ]) {
          const error = await refused.catch((cause: unknown) => cause);
          expect(error).toBeInstanceOf(CheckpointConflictError);
          expect((error as CheckpointConflictError).conflicts).toEqual(gone);
          expect((error as CheckpointConflictError).blocked).toEqual(gone);
        }
        expect(
          await store.undo(game, { before, after }, { conflicts: "keep" }),
        ).toMatchObject({ changed: ["src/game.ts"], conflicts: gone });
      } finally {
        await chmod(file("listed"), 0o755);
      }
      expect(await contents(game.workspacePath)).toEqual({
        "src/game.ts": "one",
      });
    },
  );

  it("does not clear away a folder that the snapshot after a turn could not read, also when it is empty by now", async () => {
    const game = await project({
      tools: "all tools in one file",
      "src/game.ts": "one",
    });
    const file = (name: string) => path.join(game.workspacePath, name);
    const store = new CheckpointStore();
    const before = await store.snapshot(game);
    await rm(file("tools"));
    await write(game.workspacePath, {
      "tools/private/key.txt": "key",
      "src/game.ts": "two",
    });
    interception.before = async (operation, target) => {
      if (operation === "lstat" && target === file("tools/private"))
        throw Object.assign(new Error("resource busy or locked"), {
          code: "EBUSY",
        });
    };
    const after = await store.snapshot(game);
    interception.before = undefined;
    expect(await unreadable(game, after)).toEqual(["tools/private"]);
    // 空目录不值得保留，但没人知道轮到这个了。
    await rm(file("tools/private/key.txt"));

    const refused = await store
      .undo(game, { before, after })
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(CheckpointConflictError);
    expect((refused as CheckpointConflictError).blocked).toEqual(["tools"]);
    expect(
      await store.undo(game, { before, after }, { conflicts: "keep" }),
    ).toMatchObject({ changed: ["src/game.ts"], conflicts: ["tools"] });
    expect(await readdir(file("tools"))).toEqual(["private"]);
  });

  it("names a file that cannot be looked at again after it was read", async () => {
    const game = await project({ "src/game.ts": "one", "save.db": "data" });
    const file = path.join(game.workspacePath, "save.db");
    let looks = 0;
    interception.before = async (operation, target) => {
      if (operation !== "lstat" || target !== file) return;
      looks += 1;
      // 第二种表情是，说明文件是否在读完后仍被保留。
      if (looks === 2)
        throw Object.assign(new Error("resource busy or locked"), {
          code: "EBUSY",
        });
    };
    const store = new CheckpointStore();
    const commit = await store.snapshot(game);
    expect(await unreadable(game, commit)).toEqual(["save.db"]);
    expect(await store.read(game, commit, "save.db")).toBeUndefined();
  });

  it("names a file that does not hold still and cannot be copied either", async () => {
    const game = await project({ "src/game.ts": "one" });
    const file = path.join(game.workspacePath, "pack.bin");
    await writeFile(file, randomBytes(5 * 1024 * 1024));
    // 该文件看起来比它长一个字节，像正在写的一个字节，所以每个读数都短。
    const stats = await lstat(file);
    interception.frozen.set(
      file,
      Object.assign(stats, { size: stats.size + 1 }),
    );
    interception.before = async (operation, target) => {
      if (operation === "copyFile" && target === file)
        throw Object.assign(new Error("resource busy or locked"), {
          code: "EBUSY",
        });
    };
    const store = new CheckpointStore();
    const commit = await store.snapshot(game);
    expect(await unreadable(game, commit)).toEqual(["pack.bin"]);
    expect(await store.read(game, commit, "pack.bin")).toBeUndefined();
    expect(
      (await readdir(checkpointDirectory(game))).filter((name) =>
        name.startsWith("tmp_"),
      ),
    ).toEqual([]);
  });

  it.skipIf(process.platform === "win32")(
    "does not take an excluded file for one it removes when both are the same file",
    async () => {
      const game = await project({ levels: "a file" });
      const store = new CheckpointStore();
      const before = await store.snapshot(game);
      await rm(path.join(game.workspacePath, "levels"));
      await write(game.workspacePath, { "levels/one.json": "{}" });
      const after = await store.snapshot(game);
      await mkdir(path.join(game.workspacePath, "levels/node_modules"));
      await link(
        path.join(game.workspacePath, "levels/one.json"),
        path.join(game.workspacePath, "levels/node_modules/one.json"),
      );
      const current = {
        "levels/one.json": "{}",
        "levels/node_modules/one.json": "{}",
      };

      const refused = await store
        .undo(game, { before, after })
        .catch((error: unknown) => error);
      expect((refused as CheckpointConflictError).conflicts).toEqual([
        "levels",
      ]);
      expect(await contents(game.workspacePath)).toEqual(current);
    },
  );

  it.skipIf(process.platform === "win32")(
    "does not take a file that a snapshot could not read for one it removes when both are the same file",
    async () => {
      const game = await project({ levels: "a file" });
      const file = (name: string) => path.join(game.workspacePath, name);
      const store = new CheckpointStore();
      const before = await store.snapshot(game);
      await rm(file("levels"));
      await write(game.workspacePath, { "levels/one.json": "{}" });
      await link(file("levels/one.json"), file("levels/held.db"));
      interception.before = async (operation, target) => {
        if (operation === "lstat" && target === file("levels/held.db"))
          throw Object.assign(new Error("operation not permitted"), {
            code: "EPERM",
          });
      };
      const after = await store.snapshot(game);
      interception.before = undefined;
      expect(await unreadable(game, after)).toEqual(["levels/held.db"]);
      const current = { "levels/one.json": "{}", "levels/held.db": "{}" };

      const refused = await store
        .undo(game, { before, after })
        .catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(CheckpointConflictError);
      expect((refused as CheckpointConflictError).conflicts).toEqual([
        "levels",
      ]);
      expect(await contents(game.workspacePath)).toEqual(current);
      // 两个名字仍然是一个文件。
      expect((await lstat(file("levels/one.json"))).ino).toBe(
        (await lstat(file("levels/held.db"))).ino,
      );
      expect(
        await store.undo(game, { before, after }, { conflicts: "keep" }),
      ).toMatchObject({ changed: ["levels/one.json"], conflicts: ["levels"] });
      expect(await contents(game.workspacePath)).toEqual({
        "levels/held.db": "{}",
      });
    },
  );

  it.skipIf(process.platform === "win32")(
    "keeps a symbolic link whose target is not text",
    async () => {
      const game = await project({ "src/game.ts": "one" });
      const target = Buffer.from([0x62, 0x61, 0x64, 0xff, 0xfe, 0x2f, 0x78]);
      const entry = path.join(game.workspacePath, "entry");
      await symlink(target, entry);
      const store = new CheckpointStore();
      const before = await store.snapshot(game);
      await rm(entry);
      await store.restore(game, before);
      expect(
        (await readlink(entry, { encoding: "buffer" })).equals(target),
      ).toBe(true);
      expect(
        await store.diff(game, before, await store.snapshot(game)),
      ).toEqual([]);
    },
  );

  it("stores as much of a large file as it was told to, and nothing when the file is shorter", async () => {
    const game = await project({});
    const gitdir = checkpointDirectory(game);
    const file = path.join(game.workspacePath, "pack.bin");
    const content = randomBytes(5 * 1024 * 1024 + 1);
    await writeFile(file, content);
    // 其大小被取走后增加的文件被存储到这个大小，这让整个物体成为了一个整体。
    const size = 5 * 1024 * 1024;
    const oid = await writeFileBlob(gitdir, file, size);
    expect(oid).toBe(
      createHash("sha1")
        .update(`blob ${size}\0`)
        .update(content.subarray(0, size))
        .digest("hex"),
    );
    // 无法向对象发出标题承诺的文件。
    await expect(
      writeFileBlob(gitdir, file, content.length + 1),
    ).rejects.toBeInstanceOf(FileChangedError);
    expect(
      (await readdir(gitdir, { recursive: true })).filter((name) =>
        path.basename(name).startsWith("tmp_"),
      ),
    ).toEqual([]);
  });
});

describe("Reapply plans", () => {
  it("restores added, deleted, binary, permissions and file-folder changes from the pre-undo snapshot", async () => {
    const game = await project({
      removed: "old",
      shape: "file",
      "script.sh": "before",
    });
    const store = new CheckpointStore();
    const before = await store.snapshot(game);
    await rm(path.join(game.workspacePath, "removed"));
    await rm(path.join(game.workspacePath, "shape"));
    await write(game.workspacePath, {
      "shape/child": "child",
      "script.sh": "after",
    });
    await writeFile(
      path.join(game.workspacePath, "binary.bin"),
      Buffer.from([0, 255, 1]),
    );
    if (process.platform !== "win32")
      await chmod(path.join(game.workspacePath, "script.sh"), 0o755);
    const after = await store.snapshot(game);
    const undone = await store.undo(game, { before, after });
    const reapply = Object.fromEntries(
      undone.changed.map((file) => [file, undone.previous]),
    );
    await store.undo(game, { before, after }, { reapply });
    expect(await contents(game.workspacePath)).toMatchObject({
      "shape/child": "child",
      "script.sh": "after",
    });
    await expect(
      readFile(path.join(game.workspacePath, "removed")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(path.join(game.workspacePath, "binary.bin"))).toEqual(
      Buffer.from([0, 255, 1]),
    );
    if (process.platform !== "win32")
      expect(
        (await lstat(path.join(game.workspacePath, "script.sh"))).mode & 0o111,
      ).toBe(0o111);
    expect(await store.diff(game, after, await store.snapshot(game))).toEqual(
      [],
    );
  });

  it("rolls back the whole Reapply when writing a later snapshot group fails", async () => {
    const game = await project({ "a.txt": "before a", "b.txt": "before b" });
    const store = new CheckpointStore();
    const before = await store.snapshot(game);
    await write(game.workspacePath, { "a.txt": "after a", "b.txt": "after b" });
    const after = await store.snapshot(game);
    await write(game.workspacePath, { "b.txt": "later b" });
    const first = await store.undo(
      game,
      { before, after },
      { conflicts: "keep" },
    );
    const rest = await store.undo(
      game,
      { before, after },
      { conflicts: { overwrite: ["b.txt"] } },
    );
    let failed = false;
    interception.before = async (operation, target) => {
      if (
        !failed &&
        operation === "rename" &&
        target === path.join(game.workspacePath, "b.txt")
      ) {
        failed = true;
        throw new Error("disk failure during Reapply");
      }
    };
    await expect(
      store.undo(
        game,
        { before, after },
        { reapply: { "a.txt": first.previous, "b.txt": rest.previous } },
      ),
    ).rejects.toThrow("disk failure during Reapply");
    interception.before = undefined;
    expect(failed).toBe(true);
    expect(await contents(game.workspacePath)).toEqual({
      "a.txt": "before a",
      "b.txt": "before b",
    });
    expect(await store.unfinished(game)).toBeUndefined();
    await store.undo(
      game,
      { before, after },
      { reapply: { "a.txt": first.previous, "b.txt": rest.previous } },
    );
    expect(await contents(game.workspacePath)).toEqual({
      "a.txt": "after a",
      "b.txt": "later b",
    });
  });
});

describe("pruning", () => {
  const DAY = 24 * 60 * 60 * 1000;

  /** 商店里每个物品的标识。 */
  async function objects(game: {
    workspacePath: string;
    storagePath: string;
  }): Promise<string[]> {
    const root = path.join(checkpointDirectory(game), "objects");
    const ids: string[] = [];
    for (const folder of await readdir(root))
      for (const name of await readdir(path.join(root, folder)))
        if (/^[0-9a-f]{38}$/.test(name)) ids.push(folder + name);
    return ids.sort();
  }

  /** 让店里看到它所有的东西都写在一天多前。 */
  function later(): void {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 2 * DAY });
  }

  async function text(
    store: CheckpointStore,
    game: { workspacePath: string; storagePath: string },
    commit: string,
    file: string,
  ): Promise<string> {
    return Buffer.from((await store.read(game, commit, file))!).toString();
  }

  it("shares an in-flight prune and protects snapshots issued while it waits", async () => {
    const game = await project({ "level.bin": "one" });
    const store = new CheckpointStore();
    const first = await store.snapshot(game);
    later();
    let release!: (roots: string[]) => void;
    const ready = new Promise<string[]>((resolve) => {
      release = resolve;
    });
    const references = vi.fn(() => ready);
    const pruning = store.prune(game, references);
    await vi.waitFor(() => expect(references).toHaveBeenCalledOnce());
    const concurrent = store.prune(game, references);
    try {
      expect(await store.snapshot(game)).toBe(first);
      await write(game.workspacePath, { "level.bin": "two" });
      await store.snapshot(game);
    } finally {
      release([]);
    }
    expect(await Promise.all([pruning, concurrent])).toEqual([
      { removed: 0, bytes: 0 },
      { removed: 0, bytes: 0 },
    ]);
    expect(references).toHaveBeenCalledOnce();
    expect(await text(store, game, first, "level.bin")).toBe("one");
  });

  it("can retry a prune whose reference scan failed", async () => {
    const game = await project({ "level.bin": "one" });
    const store = new CheckpointStore();
    await store.snapshot(game);
    const references = vi
      .fn()
      .mockRejectedValueOnce(new Error("Read failed"))
      .mockResolvedValue([]);
    await expect(store.prune(game, references)).rejects.toThrow("Read failed");
    expect(await store.prune(game, references)).toEqual({
      removed: 0,
      bytes: 0,
    });
    expect(references).toHaveBeenCalledTimes(2);
  });

  it("removes what no named snapshot needs and keeps what one does", async () => {
    const game = await project({ "level.bin": "one", "game.ts": "same" });
    const store = new CheckpointStore();
    const first = await store.snapshot(game);
    await write(game.workspacePath, { "level.bin": "two" });
    const second = await store.snapshot(game);
    await write(game.workspacePath, { "level.bin": "three" });
    const newest = await store.snapshot(game);
    const held = await objects(game);

    later();
    const result = await store.prune(game, async () => [first]);
    // 第二张快照的承诺，它的树和它只持有的文件。
    expect(result?.removed).toBe(3);
    expect(result?.bytes).toBeGreaterThan(0);
    expect((await objects(game)).length).toBe(held.length - 3);
    expect(await text(store, game, first, "level.bin")).toBe("one");
    expect(await text(store, game, first, "game.ts")).toBe("same");
    // 最新快照被保留着虽然没有名字。
    expect(await text(store, game, newest, "level.bin")).toBe("three");
    await expect(store.read(game, second, "level.bin")).rejects.toThrow();

    await store.restore(game, first);
    expect(await contents(game.workspacePath)).toEqual({
      "level.bin": "one",
      "game.ts": "same",
    });
  });

  it("keeps everything written in the last day, with all it needs", async () => {
    const game = await project({ "level.bin": "one" });
    const store = new CheckpointStore();
    const first = await store.snapshot(game);
    await write(game.workspacePath, { "level.bin": "two" });
    await store.snapshot(game);
    const old = new Set(await objects(game));
    await write(game.workspacePath, { "level.bin": "one" });
    // 这个快照是最后写的，它的文件是旧的快照之一，没有名字。
    const recent = await store.snapshot(game);
    await write(game.workspacePath, { "level.bin": "three" });
    await store.snapshot(game);
    // 文件时间不能被设定回落，所以最后写的东西会被设定在前面：商店看它刚刚是写成的。
    const now = new Date(Date.now() + 2 * DAY);
    for (const oid of await objects(game))
      if (!old.has(oid))
        await utimes(
          path.join(
            checkpointDirectory(game),
            "objects",
            oid.slice(0, 2),
            oid.slice(2),
          ),
          now,
          now,
        );

    later();
    // 两种旧的交接方式，树和文件只保留了第二种。最近的快照和第一个留宿共享的旧树和文件，虽然没有名字。
    expect((await store.prune(game, async () => []))?.removed).toBe(4);
    await expect(store.read(game, first, "level.bin")).rejects.toThrow();
    expect(await text(store, game, recent, "level.bin")).toBe("one");
  });

  it("keeps a snapshot it hands out while it works, also one that nothing named before", async () => {
    const game = await project({ "level.bin": "one" });
    const store = new CheckpointStore();
    const first = await store.snapshot(game);
    later();
    let handed: string | undefined;
    const result = await store.prune(game, async () => {
      // 没有什么变化，所以这个手伸出旧的快照，下一个从它继续。
      handed = await store.snapshot(game);
      await write(game.workspacePath, { "level.bin": "two" });
      await store.snapshot(game);
      return [];
    });
    expect(handed).toBe(first);
    expect(result?.removed).toBe(0);
    expect(await text(store, game, first, "level.bin")).toBe("one");
  });

  it("removes nothing and notes nothing when the removal is not to happen", async () => {
    const game = await project({ "level.bin": "one" });
    const store = new CheckpointStore();
    await store.snapshot(game);
    await write(game.workspacePath, { "level.bin": "two" });
    await store.snapshot(game);
    await write(game.workspacePath, { "level.bin": "three" });
    await store.snapshot(game);
    const held = await objects(game);
    later();
    expect(
      await store.prune(game, async () => [], { proceed: () => false }),
    ).toBeUndefined();
    expect(await objects(game)).toEqual(held);
    expect(
      existsSync(path.join(checkpointDirectory(game), "ohmygame-pruned.json")),
    ).toBe(false);
    expect(
      (await store.prune(game, async () => [], { proceed: () => true }))
        ?.removed,
    ).toBeGreaterThan(0);
  });

  it("keeps the snapshot an unfinished restore goes back to", async () => {
    const game = await project({ "level.bin": "one" });
    const store = new CheckpointStore();
    const first = await store.snapshot(game);
    await write(game.workspacePath, { "level.bin": "two" });
    await store.snapshot(game);
    await writeFile(
      path.join(checkpointDirectory(game), "ohmygame-unfinished.json"),
      JSON.stringify({ previous: first }),
    );
    later();
    expect((await store.prune(game, async () => []))?.removed).toBe(0);
    expect(await text(store, game, first, "level.bin")).toBe("one");
  });

  it("passes over a named snapshot that is not there, and removes nothing when one cannot be read", async () => {
    const game = await project({ "level.bin": "one" });
    const store = new CheckpointStore();
    const first = await store.snapshot(game);
    await write(game.workspacePath, { "level.bin": "two" });
    const second = await store.snapshot(game);
    await write(game.workspacePath, { "level.bin": "three" });
    await store.snapshot(game);
    later();
    expect(
      (await store.prune(game, async () => ["0".repeat(40), first]))?.removed,
    ).toBe(3);

    const held = await objects(game);
    const tree = (await readCommit(checkpointDirectory(game), first)).tree;
    const file = path.join(
      checkpointDirectory(game),
      "objects",
      tree.slice(0, 2),
      tree.slice(2),
    );
    await chmod(file, 0o644);
    await writeFile(file, "damaged");
    await expect(
      store.prune(game, async () => [first, second]),
    ).rejects.toThrow();
    expect(await objects(game)).toEqual(held);
  });

  it("prunes at most once in an interval, and makes no store for a project without one", async () => {
    const game = await project({ "level.bin": "one" });
    const store = new CheckpointStore();
    expect(await store.prune(game, async () => [])).toEqual({
      removed: 0,
      bytes: 0,
    });
    expect(existsSync(checkpointDirectory(game))).toBe(false);

    await store.snapshot(game);
    expect(
      await store.prune(game, async () => [], { interval: DAY }),
    ).toBeDefined();
    expect(
      await store.prune(game, async () => [], { interval: DAY }),
    ).toBeUndefined();
    later();
    expect(
      await store.prune(game, async () => [], { interval: DAY }),
    ).toBeDefined();
  });

  it("clears, at the user's request, all that the snapshots to keep do not need", async () => {
    const game = await project({ "level.bin": "one" });
    const store = new CheckpointStore();
    const first = await store.snapshot(game);
    await write(game.workspacePath, { "level.bin": "two" });
    const second = await store.snapshot(game);
    const old = new Set(await objects(game));
    later();
    const before = Date.now() - DAY;
    try {
      await write(game.workspacePath, { "level.bin": "three" });
      const newest = await store.snapshot(game);
      // 文件时间不能被设定回落，所以最后写的东西会被设定在前面：商店看它刚刚是写成的。
      const now = new Date(Date.now() + 1_000);
      for (const oid of await objects(game))
        if (!old.has(oid))
          await utimes(
            path.join(
              checkpointDirectory(game),
              "objects",
              oid.slice(0, 2),
              oid.slice(2),
            ),
            now,
            now,
          );
      // 打电话者保存的完整：清时或晚时的快照。
      const kept = async () => [newest];

      // 除了整个店铺的大小之外，。
      const usage = await store.usage(game, kept);
      expect(usage.removed).toBeGreaterThan(0);
      expect(usage.bytes).toBeGreaterThan(0);
      expect(usage.held).toBeGreaterThan(usage.bytes);
      expect((await store.usage(game)).held).toBe(usage.held);
      expect(await store.cleared(game)).toBeUndefined();

      const result = await store.clear(game, kept, { before });
      expect(result).toEqual({ removed: usage.removed, bytes: usage.bytes });
      // 旧的快照，但名字却被命名：轮次已经无法逆转。
      await expect(store.read(game, first, "level.bin")).rejects.toThrow();
      await expect(store.read(game, second, "level.bin")).rejects.toThrow();
      expect(await text(store, game, newest, "level.bin")).toBe("three");
      expect(await store.cleared(game)).toBe(before);
      const after = await store.usage(game, kept);
      expect(after).toMatchObject({ removed: 0, bytes: 0 });
      expect(after.held).toBe(usage.held - usage.bytes);

      // 早期的清晰没有发现任何事物，也不占用记录的时间。
      expect(await store.clear(game, kept, { before: before - DAY / 24 })).toEqual({ removed: 0, bytes: 0 });
      expect(await store.cleared(game)).toBe(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not remove objects when an existing clear record is invalid", async () => {
    const game = await project({ "level.bin": "one" });
    const store = new CheckpointStore();
    await store.snapshot(game);
    later();
    const before = Date.now() - DAY;
    const beforeObjects = await objects(game);
    await writeFile(
      path.join(checkpointDirectory(game), "ohmygame-cleared.json"),
      "{broken",
    );
    await expect(
      store.clear(game, async () => [], { before }),
    ).rejects.toThrow("clear record is invalid or unsupported");
    expect(await objects(game)).toEqual(beforeObjects);
  });

  // 一个没有写权限的目录代表着另一个程序打开的文件，就像病毒扫描仪在 Windows 上所做的那样。
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "records a clear before removing, and leaves a file it cannot remove for a later pass",
    async () => {
      const game = await project({ "level.bin": "one" });
      const store = new CheckpointStore();
      const first = await store.snapshot(game);
      await write(game.workspacePath, { "level.bin": "two" });
      const newest = await store.snapshot(game);
      const all = await objects(game);
      later();
      const before = Date.now() - DAY;
      // 无法写入第一个快照承诺的目录，因此其文件无法删除。
      const held = path.join(checkpointDirectory(game), "objects", first.slice(0, 2));
      await chmod(held, 0o555);
      try {
        const result = await store.clear(game, async () => [newest], { before });
        expect(result!.removed).toBeGreaterThan(0);
        expect(await store.cleared(game)).toBe(before);
        expect(await objects(game)).toContain(first);
        expect(all.length).toBeGreaterThan(result!.removed);
        await chmod(held, 0o755);
        // 一旦可以移除，下一个清晰的取下它。
        expect((await store.clear(game, async () => [newest], { before }))!.removed).toBeGreaterThan(0);
        expect(await objects(game)).not.toContain(first);
      } finally {
        // 第二个清晰可能已经删除了目录及其最后一个文件。
        await chmod(held, 0o755).catch(() => {});
        vi.useRealTimers();
      }
    },
  );

  it("clears away what an object write that was cut off left behind long ago", async () => {
    const game = await project({ "level.bin": "one" });
    const store = new CheckpointStore();
    await store.snapshot(game);
    const folder = path.join(checkpointDirectory(game), "objects", "ab");
    await mkdir(folder, { recursive: true });
    const existing = await readdir(folder);
    await writeFile(path.join(folder, "tmp_obj_left"), "partial");
    await writeFile(path.join(folder, "README"), "not an object");
    later();
    await store.prune(game, async () => []);
    expect((await readdir(folder)).sort()).toEqual(
      [...existing, "README"].sort(),
    );
  });
});

describe("plugin writes", () => {
  const setup = async (busy = false) => {
    const game = {
      ...(await project({ "level.txt": "one" })),
      id: "plugin-writes",
    } as unknown as ProjectState;
    const store = new CheckpointStore();
    const writes = new ProjectWrites();
    const announced: string[][] = [];
    const plugins = new PluginWrites({
      writes,
      checkpoints: store,
      snapshot: (target) => store.snapshot(target),
      busy: () => busy,
      announce: (_project, _version, changed) => announced.push(changed),
    });
    return { game, store, writes, plugins, announced };
  };

  it("records a command's writes as one change that can be undone on its own", async () => {
    const { game, plugins, writes, announced } = await setup();
    let held = false;
    const { result, change } = await plugins.run(
      game,
      { plugin: "acme/tiles", action: "command:tidy", title: "Tidy up" },
      async () => {
        held = writes.isMutating(game.id);
        await writeFile(path.join(game.workspacePath, "level.txt"), "two");
        return "tidied";
      },
    );
    expect(held).toBe(true);
    expect(result).toBe("tidied");
    expect(change).toMatchObject({ plugin: "acme/tiles", changed: ["level.txt"] });
    expect(announced).toEqual([["level.txt"]]);
    expect(await readWorkspaceNotice(game)).toContain('"Tidy up" changed');

    // 没有什么变化：没有条目。
    expect((await plugins.run(game, { plugin: "acme/tiles", action: "command:look", title: "Look" }, async () => 1)).change).toBeUndefined();
    expect((await plugins.history(game)).map((entry) => entry.id)).toEqual([change!.id]);
    expect([...(await plugins.snapshots(game))]).toEqual([change!.before, change!.after]);

    // 其他文件后来更改，保存下来。
    await writeFile(path.join(game.workspacePath, "notes.txt"), "mine");
    expect(await plugins.undo(game, change!.id)).toMatchObject({ undone: true });
    expect(await readFile(path.join(game.workspacePath, "level.txt"), "utf8")).toBe("one");
    expect(await readFile(path.join(game.workspacePath, "notes.txt"), "utf8")).toBe("mine");
    await expect(plugins.undo(game, change!.id)).rejects.toThrow("already undone");
  });

  it("keeps a change made after a cleared time whole, though it began with an older snapshot", async () => {
    const { game, store, plugins } = await setup();
    const DAY = 24 * 60 * 60 * 1000;
    // 工作区是在变化前很久才被拍到的，首先是那个快照。
    const old = await store.snapshot(game);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 3 * DAY });
    try {
      const { change } = await plugins.run(
        game,
        { plugin: "acme/tiles", action: "command:tidy", title: "Tidy up" },
        () => writeFile(path.join(game.workspacePath, "level.txt"), "two"),
      );
      expect(change!.before).toBe(old);
      const cutoff = Date.now() - DAY;
      expect([...(await plugins.snapshots(game, cutoff))]).toEqual([old, change!.after]);
      await store.clear(game, () => plugins.snapshots(game, cutoff), { before: cutoff });
      expect(Buffer.from((await store.read(game, old, "level.txt"))!).toString()).toBe("one");
      expect((await plugins.history(game))[0]?.cleared).toBeUndefined();

      // 变化后一段时间就已经清空了，它说到这一点，而且不能再被撤销。
      vi.setSystemTime(Date.now() + 60 * 60 * 1000);
      const later = Date.now();
      expect([...(await plugins.snapshots(game, later))]).toEqual([]);
      await store.clear(game, () => plugins.snapshots(game, later), { before: later });
      expect((await plugins.history(game))[0]).toMatchObject({ id: change!.id, cleared: true });
      await expect(plugins.undo(game, change!.id)).rejects.toThrow("cleared");
      expect(await readFile(path.join(game.workspacePath, "level.txt"), "utf8")).toBe("two");
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses an undo over later edits and a command while the project is busy", async () => {
    const { game, plugins } = await setup();
    const { change } = await plugins.run(
      game,
      { plugin: "acme/tiles", action: "command:tidy", title: "Tidy up" },
      () => writeFile(path.join(game.workspacePath, "level.txt"), "two"),
    );
    await writeFile(path.join(game.workspacePath, "level.txt"), "three");
    await expect(plugins.undo(game, change!.id)).rejects.toBeInstanceOf(
      CheckpointConflictError,
    );
    expect(await readFile(path.join(game.workspacePath, "level.txt"), "utf8")).toBe("three");

    // 写到失败的命令仍然会留下无法改变的改变。
    await expect(
      plugins.run(game, { plugin: "acme/tiles", action: "command:break", title: "Break" }, async () => {
        await writeFile(path.join(game.workspacePath, "broken.txt"), "half");
        throw new Error("crashed");
      }),
    ).rejects.toThrow("crashed");
    const [failed] = await plugins.history(game);
    expect(failed).toMatchObject({ failed: "crashed", changed: ["broken.txt"] });
    await plugins.undo(game, failed!.id);
    await expect(readFile(path.join(game.workspacePath, "broken.txt"))).rejects.toThrow();

    const busy = await setup(true);
    await expect(
      busy.plugins.run(busy.game, { plugin: "acme/tiles", action: "command:tidy", title: "Tidy up" }, async () => {}),
    ).rejects.toThrow("Wait for the agent");
  });

  it("keeps a change it couldn't record, and records it once it can", async () => {
    const game = { ...(await project({ "level.txt": "one" })), id: "plugin-writes-late" } as unknown as ProjectState;
    const store = new CheckpointStore();
    const writes = new ProjectWrites();
    let failSnapshots = 0;
    const plugins = new PluginWrites({
      writes,
      checkpoints: store,
      snapshot: (target) => {
        if (failSnapshots > 0 && --failSnapshots === 0) return Promise.reject(new Error(`ENOSPC, write '${game.workspacePath}'`));
        return store.snapshot(target);
      },
      busy: () => false,
      announce: () => {},
    });
    const level = path.join(game.workspacePath, "level.txt");
    const tidy = { plugin: "acme/tiles", action: "command:tidy", title: "Tidy up" };

    // 第二快照失败：更改会保留，错误是这样说的，而没有指定路径。
    failSnapshots = 2;
    const failure = await plugins.run(game, tidy, () => writeFile(level, "two")).catch((error: unknown) => error as PluginChangeError);
    expect(failure).toBeInstanceOf(PluginChangeError);
    expect((failure as PluginChangeError).message).toContain("couldn't be recorded for Undo");
    expect((failure as PluginChangeError).message).not.toContain(game.workspacePath);
    expect(await readFile(level, "utf8")).toBe("two");

    // 其第一快照保存下来，虽然仍然无法记录，但列表中说到。
    const note = JSON.parse(await readFile(path.join(game.storagePath ?? path.join(game.workspacePath, ".data"), "plugin-changes.json"), "utf8")) as { pending: { before: string } };
    expect([...(await plugins.snapshots(game))]).toEqual([note.pending.before]);
    failSnapshots = 1;
    expect(await plugins.history(game)).toMatchObject([{ title: "Tidy up", unrecorded: true, changed: [] }]);

    // 其它插件也不会在任何变化之前开始写入。
    failSnapshots = 1;
    const ran = vi.fn();
    await expect(plugins.run(game, tidy, ran)).rejects.toThrow("earlier plugin change");
    expect(ran).not.toHaveBeenCalled();

    // 一旦它能够，打开列表记录它，标记迟，就可以被撤销。
    const [late, ...others] = await plugins.history(game);
    expect(others).toEqual([]);
    expect(late).toMatchObject({ title: "Tidy up", changed: ["level.txt"], late: true });
    expect(late!.unrecorded).toBeUndefined();
    expect(await readWorkspaceNotice(game)).toContain("recorded late");
    await plugins.undo(game, late!.id);
    expect(await readFile(level, "utf8")).toBe("one");

    // 失败的命令会保留自己的错误，原因会留在注释中。
    failSnapshots = 2;
    await expect(plugins.run(game, tidy, async () => {
      await writeFile(level, "half");
      throw new Error("crashed");
    })).rejects.toThrow("crashed");
    await plugins.settle(game);
    expect((await plugins.history(game))[0]).toMatchObject({ failed: "crashed", changed: ["level.txt"], late: true });

    // 写作改变什么，没有留下任何条目和注释。
    const count = (await plugins.history(game)).length;
    failSnapshots = 2;
    await plugins.run(game, tidy, async () => {}).catch(() => {});
    expect((await plugins.history(game)).length).toBe(count);

    // 停止部分的应用也留下了注释；另一笔应用记录它。当一个应用运行时，它没有被列出。
    let during: unknown[] = [];
    let stop!: () => void;
    const stopped = new Promise<void>((resolve) => { stop = resolve; });
    const again = new PluginWrites({ writes: new ProjectWrites(), checkpoints: store, snapshot: (target) => store.snapshot(target), busy: () => false, announce: () => {} });
    const running = plugins.run(game, tidy, async () => {
      await writeFile(level, "crash");
      during = await plugins.history(game);
      stop();
      await new Promise(() => {});
    });
    void running;
    await stopped;
    expect(during.length).toBe(count);
    const [recovered] = await again.history(game);
    expect(recovered).toMatchObject({ changed: ["level.txt"], late: true });
  });

  it("doesn't record a change twice when only the notice fails", async () => {
    const { game, plugins, announced } = await setup();
    // 里面有东西的目录，通知会写到哪里，不能写到上面。
    const notice = path.join(game.storagePath!, "workspace-restore-notice.txt");
    await mkdir(path.join(notice, "blocked"), { recursive: true });
    const level = path.join(game.workspacePath, "level.txt");
    await expect(plugins.run(game, { plugin: "acme/tiles", action: "command:break", title: "Break" }, async () => {
      await writeFile(level, "two");
      throw new Error("crashed");
    })).rejects.toThrow("crashed");
    await plugins.settle(game);
    const entries = await plugins.history(game);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ failed: "crashed", changed: ["level.txt"] });
    expect(entries[0]!.late).toBeUndefined();
    expect(announced).toEqual([["level.txt"]]);
    await rm(notice, { recursive: true });
    // 没有命令错误，更改报告为已作，而不是未记录。
    await mkdir(path.join(notice, "blocked"), { recursive: true });
    await expect(plugins.run(game, { plugin: "acme/tiles", action: "command:tidy", title: "Tidy" }, () => writeFile(level, "three"))).rejects.not.toBeInstanceOf(PluginChangeError);
    expect(await plugins.history(game)).toHaveLength(2);
  });

  it("announces a late change that would otherwise carry on through open editors", async () => {
    const game = { ...(await project({ "tuning.json": "{}" })), id: "plugin-writes-in-place" } as unknown as ProjectState;
    const store = new CheckpointStore();
    const writes = new ProjectWrites();
    const announced: string[][] = [];
    let fail = 0;
    const plugins = new PluginWrites({
      writes,
      checkpoints: store,
      snapshot: (target) => (fail > 0 && --fail === 0 ? Promise.reject(new Error("full")) : store.snapshot(target)),
      busy: () => false,
      announce: (_project, _version, changed) => announced.push(changed),
    });
    fail = 2;
    await plugins.run(game, { plugin: "ohmygame/tuning", action: "tuning:save", title: "Save", inPlace: true }, () => writeFile(path.join(game.workspacePath, "tuning.json"), '{"a":1}')).catch(() => {});
    await writeFile(path.join(game.workspacePath, "other.txt"), "theirs");
    const [late] = await plugins.history(game);
    expect(late).toMatchObject({ late: true, changed: ["other.txt", "tuning.json"] });
    expect(late!.inPlace).toBeUndefined();
    expect(announced).toEqual([["other.txt", "tuning.json"]]);
  });

  it("lets nothing else land in a change it can't record yet", async () => {
    const game = { ...(await project({ "level.txt": "one" })), id: "plugin-writes-held" } as unknown as ProjectState;
    const store = new CheckpointStore();
    let fail = 0;
    const plugins = new PluginWrites({
      writes: new ProjectWrites(),
      checkpoints: store,
      snapshot: (target) => (fail > 0 && --fail === 0 ? Promise.reject(new Error("full")) : store.snapshot(target)),
      busy: () => false,
      announce: () => {},
    });
    const level = path.join(game.workspacePath, "level.txt");
    const tidy = { plugin: "acme/tiles", action: "command:tidy", title: "Tidy up" };
    const { change } = await plugins.run(game, tidy, () => writeFile(level, "two"));
    fail = 2;
    await plugins.run(game, tidy, () => writeFile(level, "three")).catch(() => {});

    fail = 1;
    await expect(plugins.settle(game)).rejects.toThrow("earlier plugin change");
    fail = 1;
    await expect(plugins.undo(game, change!.id)).rejects.toThrow("earlier plugin change");
    expect(await readFile(level, "utf8")).toBe("three");

    // 不可读的历史，没有文字可言，也不停止转折或恢复。
    await writeFile(path.join(game.storagePath ?? path.join(game.workspacePath, ".data"), "plugin-changes.json"), "{");
    await expect(plugins.settle(game)).resolves.toBeUndefined();
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "keeps a change's note while a file it may hold can't be read",
    async () => {
      const game = { ...(await project({ "level.txt": "one" })), id: "plugin-writes-locked" } as unknown as ProjectState;
      const store = new CheckpointStore();
      let fail = 0;
      const plugins = new PluginWrites({
        writes: new ProjectWrites(),
        checkpoints: store,
        snapshot: (target) => (fail > 0 && --fail === 0 ? Promise.reject(new Error("full")) : store.snapshot(target)),
        busy: () => false,
        announce: () => {},
      });
      const level = path.join(game.workspacePath, "level.txt");
      fail = 2;
      await plugins.run(game, { plugin: "acme/tiles", action: "command:tidy", title: "Tidy up" }, () => writeFile(level, "two")).catch(() => {});

      await chmod(level, 0o000);
      await expect(plugins.settle(game)).rejects.toThrow("earlier plugin change");
      expect(await plugins.history(game)).toMatchObject([{ title: "Tidy up", unrecorded: true }]);

      await chmod(level, 0o644);
      const [late] = await plugins.history(game);
      expect(late).toMatchObject({ changed: ["level.txt"], late: true });
      await plugins.undo(game, late!.id);
      expect(await readFile(level, "utf8")).toBe("one");
    },
  );

  it("changes nothing when it can't note a change first", async () => {
    const { game, plugins } = await setup();
    const storage = game.storagePath ?? path.join(game.workspacePath, ".data");
    await mkdir(path.dirname(storage), { recursive: true });
    await rm(storage, { recursive: true, force: true });
    await writeFile(storage, "not a folder");
    const ran = vi.fn();
    await expect(plugins.run(game, { plugin: "acme/tiles", action: "command:tidy", title: "Tidy up" }, ran)).rejects.toThrow();
    expect(ran).not.toHaveBeenCalled();
  });
});
