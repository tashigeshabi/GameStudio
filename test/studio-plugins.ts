import { cp, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

// 预设插件，在它们之前，Game Studio和Web Game Studio就放在它们旁边：测试的插件实例，这些插件只添加技能，自己应用。

let folder: Promise<string> | undefined;

/** 捆绑插件的目录：已准备好的插件和两个 Studio 固定件。每测试文件一次制作。 */
export function bundledWithStudios(): Promise<string> {
  return folder ??= (async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "ohmygame-studio-plugins-"));
    await cp(path.resolve(import.meta.dirname, "../.runtime/preinstalled-plugin-sources"), directory, { recursive: true });
    for (const name of ["game-studio", "web-game-studio"])
      await cp(path.join(import.meta.dirname, "fixtures", "studio-plugins", name), path.join(directory, name), { recursive: true });
    return directory;
  })();
}
