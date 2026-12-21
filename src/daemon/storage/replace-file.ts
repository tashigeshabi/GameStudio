import { rename } from "node:fs/promises";

/** Windows 给出的错误，而另一个控点则打开文件。 */
const BUSY = new Set(["EPERM", "EBUSY", "EACCES"]);

/**
 * 将一个已完成的临时文件移动到它的目的地。 Windows 拒绝移动，而另一个手柄要么打开文件，如病毒扫描仪读取新文件，要么读取最后一个保存文件的读取器，因此在错误保存之前，它会被再次尝试大约一秒钟。
 */
export async function replaceFile(
  temporary: string,
  destination: string,
  { platform = process.platform, move = rename }: { platform?: NodeJS.Platform; move?: typeof rename } = {},
): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await move(temporary, destination);
    } catch (cause) {
      if (platform !== "win32" || attempt === 5 || !BUSY.has((cause as NodeJS.ErrnoException).code ?? "")) throw cause;
      await new Promise((resolve) => setTimeout(resolve, 20 * 2 ** attempt));
    }
  }
}
