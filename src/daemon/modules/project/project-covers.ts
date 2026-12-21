import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, copyFile, lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ProjectCoverMode, ProjectCoverState } from "../../../shared/contracts/contracts.js";
import { AUTOMATIC_COVER_FILE } from "../../../shared/project/project-layout.js";

/** 项目接受、上传或导入的封面最大。 */
export const MAX_PROJECT_COVER_BYTES = 5 * 1024 * 1024;

// 一个项目的 `.ohmygame/` 目录中的名称。自动封面被捕获到这个计算机上，并再次被捕获到其它地方，所以它留在 `local/` 中。
const CUSTOM_COVER = "cover.webp";
const AUTOMATIC_COVER = path.join(...AUTOMATIC_COVER_FILE.split("/").slice(1));
const FROZEN_COVER = "cover-frozen.webp";
const COVER_STATE = "cover-state.json";
const LOGO = "logo.webp";

/** 最大标志项目接受。 */
export const MAX_PROJECT_LOGO_BYTES = 1024 * 1024;

/**
 * 封面操作共享一个队列，因此一个延迟的自动抓取无法覆盖自定义封面。每个都取了项目的 `.ohmygame/` 目录。
 */
export class ProjectCovers {
  readonly #operations = new Map<string, Promise<unknown>>();

  state(directory: string): Promise<ProjectCoverState> {
    return this.#serial(directory, async () => ({ mode: await coverMode(directory) }));
  }

  read(directory: string): Promise<Buffer | undefined> {
    return this.#serial(directory, async () => {
      if (await coverMode(directory) === "auto") return readOptional(path.join(directory, AUTOMATIC_COVER));
      return (await readOptional(path.join(directory, CUSTOM_COVER))) ?? readOptional(path.join(directory, FROZEN_COVER));
    });
  }

  set(directory: string, contents: Uint8Array, source: ProjectCoverMode): Promise<void> {
    return this.#serial(directory, async () => {
      if (source === "auto" && await coverMode(directory) === "custom") return;
      await replaceFile(directory, source === "custom" ? CUSTOM_COVER : AUTOMATIC_COVER, contents);
      if (source === "custom") {
        await replaceFile(directory, COVER_STATE, Buffer.from(`${JSON.stringify({ mode: source })}\n`));
        await removeFile(directory, FROZEN_COVER);
      }
    });
  }

  setMode(directory: string, mode: ProjectCoverMode): Promise<void> {
    return this.#serial(directory, async () => {
      if (await coverMode(directory) === mode) return;
      if (mode === "auto") {
        await removeFile(directory, FROZEN_COVER);
      } else if (!await hasCustomCover(directory)) {
        const current = await readOptional(path.join(directory, AUTOMATIC_COVER));
        if (current) await replaceFile(directory, FROZEN_COVER, current);
      }
      await replaceFile(directory, COVER_STATE, Buffer.from(`${JSON.stringify({ mode })}\n`));
    });
  }

  readLogo(directory: string): Promise<Buffer | undefined> {
    return this.#serial(directory, () => readOptional(path.join(directory, LOGO)));
  }

  setLogo(directory: string, contents: Uint8Array | undefined): Promise<void> {
    return this.#serial(directory, async () => {
      if (contents) await replaceFile(directory, LOGO, contents);
      else await removeFile(directory, LOGO);
    });
  }

  /**
   * 将保存在项目自身存储的旧 OhMyGame 封面和标志移动到 `directory`，而不替换任何已经保存的封面和标志。
   */
  // compat：自β.5.5起，从β.7和2026-12-06。封面和标志保存在 project.json 旁边。
  migrate(storage: string, directory: string): Promise<void> {
    return this.#serial(directory, async () => {
      for (const file of [CUSTOM_COVER, AUTOMATIC_COVER, FROZEN_COVER, COVER_STATE, LOGO]) {
        const source = path.join(storage, path.basename(file));
        if (!(await exists(source))) continue;
        await ensureFolders(directory, file);
        // 副本，因为工作区可以放在另一个驱动器上，而不是存储器。目录中已经保存了一份，那么旧的副本也是。
        try {
          await copyFile(source, path.join(directory, file), constants.COPYFILE_EXCL);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
          throw error;
        }
        await rm(source, { force: true });
      }
    });
  }

  async #serial<T>(directory: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.#operations.get(directory) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(operation);
    this.#operations.set(directory, next);
    try {
      return await next;
    } finally {
      if (this.#operations.get(directory) === next) this.#operations.delete(directory);
    }
  }
}

async function coverMode(directory: string): Promise<ProjectCoverMode> {
  const state = await readOptional(path.join(directory, COVER_STATE));
  if (state) {
    try {
      const mode = JSON.parse(state.toString())?.mode;
      if (mode === "auto" || mode === "custom") return mode;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  return await hasCustomCover(directory) ? "custom" : "auto";
}

function hasCustomCover(directory: string): Promise<boolean> {
  return exists(path.join(directory, CUSTOM_COVER));
}

async function exists(file: string): Promise<boolean> {
  try {
    await access(file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return false;
  }
}

async function readOptional(file: string): Promise<Buffer | undefined> {
  try {
    return await readFile(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return undefined;
  }
}

/** 让 `file` 的目录进入 `directory` 下方，拒绝任何符号链接或不是目录。 */
async function ensureFolders(directory: string, file: string): Promise<void> {
  for (const folder of new Set([directory, path.dirname(path.join(directory, file))])) {
    await mkdir(folder).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
    const stats = await lstat(folder);
    if (stats.isSymbolicLink() || !stats.isDirectory()) throw new Error(`Unsafe project cover path: ${folder}`);
  }
}

async function removeFile(directory: string, file: string): Promise<void> {
  await ensureFolders(directory, file);
  await rm(path.join(directory, file), { force: true });
}

async function replaceFile(directory: string, file: string, contents: Uint8Array): Promise<void> {
  await ensureFolders(directory, file);
  const destination = path.join(directory, file);
  const temporary = `${destination}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, contents, { flag: "wx" });
    await rename(temporary, destination);
  } finally {
    await rm(temporary, { force: true });
  }
}
