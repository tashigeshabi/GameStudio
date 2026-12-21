import { shell } from "electron";

/**
 * 打开一个链接，在一个新窗口中打开一个页面。页面没有报告失败，因此没有链接浏览器的系统（Windows “ 没有应用关联”） 会被记录，而不是左侧未处理。
 */
export async function openInBrowser(url: string): Promise<void> {
  try {
    await shell.openExternal(url);
  } catch (error) {
    console.warn(
      `Could not open ${url} in the browser: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
