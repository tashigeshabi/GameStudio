import { colorMatrixValues, isPreviewColorFilter } from "@/shared/preview/preview-filter.js";
import { webGamePlayerUrl } from "@/shared/preview/web-game-player.js";

const SVG = "http://www.w3.org/2000/svg";
/** 游戏的过滤器，在帧上绘制，这样它就覆盖了游戏的每个负载。 */
const filterStyle = document.head.appendChild(document.createElement("style"));

// 没有预装，编辑器代码或守护进程证书输入此 WebContents。保留编辑器的顶级站点也会保存已有的 iframe 保存。
let frame = document.querySelector("iframe")!;
Object.assign(window, {
  loadGame: (value: string) => new Promise<void>((resolve, reject) => {
    const url = webGamePlayerUrl(value, value);
    const timeout = setTimeout(() => reject(new Error("Game page did not load.")), 15_000);
    // 替换框架使得刷新甚至用碎片在 URL 重新加载。窗口传输从不调用 loadGame，所以它们保留了这个精确的文档。
    const next = frame.cloneNode(false) as HTMLIFrameElement;
    next.onload = () => { clearTimeout(timeout); resolve(); };
    next.src = url;
    frame.replaceWith(next);
    frame = next;
  }),
  setFilter: (filter: unknown) => {
    document.getElementById("ohmygame-filter")?.closest("svg")?.remove();
    filterStyle.textContent = "";
    if (!isPreviewColorFilter(filter)) return;
    const svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("style", "position:absolute;width:0;height:0");
    const definition = svg.appendChild(document.createElementNS(SVG, "filter"));
    definition.id = "ohmygame-filter";
    definition.setAttribute("color-interpolation-filters", filter.colorSpace);
    const matrix = definition.appendChild(document.createElementNS(SVG, "feColorMatrix"));
    matrix.setAttribute("type", "matrix");
    matrix.setAttribute("values", colorMatrixValues(filter));
    document.body.append(svg);
    filterStyle.textContent = "iframe{filter:url(#ohmygame-filter)}";
  },
});
