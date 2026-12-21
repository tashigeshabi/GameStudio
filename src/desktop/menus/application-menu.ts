import type { MenuItemConstructorOptions, WebContents } from "electron";

type MenuRole = NonNullable<MenuItemConstructorOptions["role"]>;

/**
 * 放大后空格旁边的两种键形式，是否移动， Electron 的 Ctrl+Plus / Ctrl+- 角色加速器仅部分匹配：未移动的 Ctrl+Q 缩放无任何缩放，移动的 Ctrl+Q 仅 Crome 显示。Ctrl+0 保留在角色上，它已经匹配了。
 */
export function installZoomShortcuts(contents: WebContents): void {
  if (process.platform === "darwin") return;
  contents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown" || !input.control || input.meta || input.alt) return;
    const step = input.key === "=" || input.key === "+" ? 0.5 : input.key === "-" || input.key === "_" ? -0.5 : undefined;
    if (step === undefined || contents.isDestroyed()) return;
    event.preventDefault();
    contents.zoomLevel += step;
  });
}

export function isApplicationMenuLabels(value: unknown): value is Record<string, string> {
  return typeof value === "object" && value !== null &&
    Object.values(value).every((label) => typeof label === "string");
}

/**
 * Electron 默认应用菜单，并带有应用语言中的标签。角色会保留每个项目的动作和快捷键，并且没有给定标签的角色会保留 Electron 的英文菜单。
 */
export function applicationMenuTemplate(
  labels: Record<string, string>,
  platform: NodeJS.Platform,
): MenuItemConstructorOptions[] {
  const mac = platform === "darwin";
  const item = (role: MenuRole, key: string = role.toLowerCase()): MenuItemConstructorOptions =>
    ({ role, label: labels[key] });
  const separator: MenuItemConstructorOptions = { type: "separator" };
  return [
    ...(mac
      ? [{
          role: "appMenu",
          submenu: [
            item("about"),
            separator,
            item("services"),
            separator,
            item("hide"),
            item("hideOthers"),
            item("unhide"),
            separator,
            item("quit", "quitMac"),
          ],
        } satisfies MenuItemConstructorOptions]
      : []),
    {
      role: "fileMenu",
      label: labels.file,
      submenu: [mac ? item("close", "closeMac") : item("quit")],
    },
    {
      role: "editMenu",
      label: labels.edit,
      submenu: [
        item("undo"),
        item("redo"),
        separator,
        item("cut"),
        item("copy"),
        item("paste"),
        ...(mac
          ? [
              item("pasteAndMatchStyle"),
              item("delete"),
              item("selectAll"),
              separator,
              {
                label: labels.substitutions ?? "Substitutions",
                submenu: [
                  item("showSubstitutions"),
                  separator,
                  item("toggleSmartQuotes"),
                  item("toggleSmartDashes"),
                  item("toggleTextReplacement"),
                ],
              },
              {
                label: labels.speech ?? "Speech",
                submenu: [item("startSpeaking"), item("stopSpeaking")],
              },
            ]
          : [item("delete"), separator, item("selectAll")]),
      ],
    },
    {
      role: "viewMenu",
      label: labels.view,
      submenu: [
        item("reload"),
        item("forceReload"),
        item("toggleDevTools"),
        separator,
        item("resetZoom"),
        item("zoomIn"),
        item("zoomOut"),
        separator,
        item("togglefullscreen"),
      ],
    },
    {
      role: "windowMenu",
      label: labels.window,
      submenu: [
        item("minimize"),
        item("zoom"),
        ...(mac ? [separator, item("front")] : [item("close")]),
      ],
    },
  ];
}

/** 如何是右键点击应用窗口的。 */
export type WindowContextMenuParams = {
  linkURL: string;
  isEditable: boolean;
  selectionText: string;
  editFlags: { canCut: boolean; canCopy: boolean; canPaste: boolean; canSelectAll: boolean };
};

/**
 * 右键单击菜单打开时，页面没有显示自己的内容：文本的编辑动作，以及打开或复制网页或电子邮件链接。带有自己的菜单的页面区域会阻止事件发生， Electron 则会要求不显示。
 */
export function windowContextMenuTemplate(
  params: WindowContextMenuParams,
  labels: Record<string, string>,
  actions: { openLink: (url: string) => void; copy: (text: string) => void },
): MenuItemConstructorOptions[] {
  const items: MenuItemConstructorOptions[] = [];
  if (params.linkURL && isExternalLink(params.linkURL)) {
    items.push(
      { label: labels.openLink ?? "Open Link", click: () => actions.openLink(params.linkURL) },
      { label: labels.copyLink ?? "Copy Link", click: () => actions.copy(params.linkURL) },
    );
  }
  const edit: MenuItemConstructorOptions[] = params.isEditable
    ? [
        { role: "cut", label: labels.cut, enabled: params.editFlags.canCut },
        { role: "copy", label: labels.copy, enabled: params.editFlags.canCopy },
        { role: "paste", label: labels.paste, enabled: params.editFlags.canPaste },
        { type: "separator" },
        { role: "selectAll", label: labels.selectall, enabled: params.editFlags.canSelectAll },
      ]
    : params.selectionText.trim()
      ? [{ role: "copy", label: labels.copy }]
      : [];
  if (items.length && edit.length) items.push({ type: "separator" });
  return [...items, ...edit];
}

function isExternalLink(value: string): boolean {
  try {
    const protocol = new URL(value).protocol;
    return protocol === "http:" || protocol === "https:" || protocol === "mailto:";
  } catch {
    return false;
  }
}
