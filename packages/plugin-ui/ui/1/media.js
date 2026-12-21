// 媒体：一张图片，还有一张砖块，上面有它的名字。
import "./overlays.js";
import { connect } from "../../plugin-ui.js";
import { OmgElement, css, define, text } from "./base.js";

// 从一开始就听应用的端口，听其拍摄项目文件的照片。
const connection = connect();

/** `blob:` 地址是项目文件的每个图片，一旦绘制或失败，就会发布。 */
const addresses = new WeakMap();

function release(image) {
  const address = addresses.get(image);
  if (address === undefined) return;
  addresses.delete(image);
  URL.revokeObjectURL(address);
}

/** `ratio` 属性中的 `w/h` 或数字，作为 CSS `aspect-ratio`，当它是正的。 */
function aspect(value) {
  const match = /^\s*(\d+(?:\.\d+)?|\.\d+)\s*(?:\/\s*(\d+(?:\.\d+)?|\.\d+)\s*)?$/.exec(value ?? "");
  if (!match) return undefined;
  const width = Number(match[1]);
  const height = match[2] === undefined ? 1 : Number(match[2]);
  return width > 0 && height > 0 ? `${width} / ${height}` : undefined;
}

// 无法装弹的图片：一个通过它被斜拉的帧。
const BROKEN = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="m3.5 16 4.5-4.5 3 3"/><path d="m4 4 16 16"/></svg>`;

const IMAGE = css(`
  :host { display: block; min-width: 0; max-width: 100%; }
  .frame {
    position: relative; display: grid; place-items: center; overflow: hidden;
    border-radius: var(--omg-image-radius, var(--radius-lg)); background: var(--color-surface-raised);
  }
  /* Without a shape of its own, as tall as the element when something sizes it, as a list's thumbnail does. */
  .frame:not(.sized) { height: 100%; }
  :host([checker]) .frame {
    background:
      repeating-conic-gradient(var(--color-surface-raised) 0 25%, var(--color-surface) 0 50%) 0 0 / 16px 16px;
  }
  img { display: block; max-width: 100%; max-height: 100%; height: auto; transition: opacity var(--duration-fast); }
  /* Out of the flow, so the frame's shape alone sets its height. */
  .frame.sized img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; }
  :host([fit="cover"]) .frame.sized img { object-fit: cover; }
  :host([pixelated]) img { image-rendering: pixelated; }
  /* Not yet drawn, or not drawable: kept in the page for its alt text, but not seen. */
  .frame:not(.loaded) img { opacity: 0; }
  .frame:not(.sized):not(.loaded) { min-height: 64px; }
  .frame:not(.sized):not(.loaded) img { position: absolute; }
  .broken { position: absolute; inset: 0; display: grid; place-items: center; color: var(--color-text-tertiary); }
`);

/**
 * `<omg-image src file alt ratio fit pixelated checker>`：一张图片，在升起的表面直到加载，在无法加载时还带有标记。用 `ratio`，它可以填充这个形状的框；没有，它被画成自己的尺寸，最多可以和它的位置一样宽。
 * @attr {string} src - 图片地址：插件包中的文件，或 `data:` 或 `blob:` URL。
 * @attr {string} file - 项目中的图片，以路径代替 `src`；插件需要 `project.files` 能力。重新设置以显示文件的当前状态。
 * @attr {string} alt - 所显示的，对于看不到它的人；留空去装饰。
 * @attr {string} ratio - 帧的形状，如 `16/9` 或 `1`；默认情况下，图片是自己的。
 * @attr {"contain" | "cover"} fit - 图片如何填充另一个形状的框：完整，或者裁剪以填充。默认情况下，完整。
 * @attr {boolean} pixelated - 缩放像素艺术而不使其平滑。
 * @attr {boolean} checker - 在其后面绘制一个跳棋，以显示其透明之处。
 * @readonly {boolean} complete - 图片已加载完毕或没有待加载的图片。
 * @readonly {number} naturalWidth - 图片原始宽度（像素），加载前为 0。
 * @readonly {number} naturalHeight - 图片原始高度（像素），加载前为 0。
 * @fires load - 照片上膛了。
 * @fires error - 照片无法装填。
 * @part frame - 绘制图像的表面。
 * @part image - 图片。
 * @part broken - 无法加载时显示的标记。
 * @cssprop --omg-image-radius - 帧角；默认情况下，该应用的大半径。
 */
class OmgImage extends OmgElement {
  static observedAttributes = ["src", "file", "alt", "ratio"];
  static styles = [IMAGE];
  static template = `
    <div class="frame" part="frame">
      <img part="image" alt="" loading="lazy" draggable="false">
      <span class="broken" part="broken" hidden>${BROKEN}</span>
    </div>`;

  #status = "empty";
  /** `src` 或 `file` 属性被设定，也设定到相同的值，这又加载它。 */
  #reload = true;
  /**
   * 它的 connectedCallback 已经运行。在页面中升级了 Markup，每一个属性先报告，已经连接，然后绘图将读取一个文件。
   */
  #inPage = false;

  constructor() {
    super();
    this.#listen(this.#image());
  }

  attributeChangedCallback(name, previous, value) {
    // 虽然有文件，但 `src` 不是图片，所以设定它不会改变任何东西。
    const source = name === "file" || (name === "src" && !this.getAttribute("file"));
    if (source) this.#reload = true;
    super.attributeChangedCallback(name, previous, value);
    // 出页，旧图一时而去，故其迟载或误载不计；新载者于页中一次。
    if (source && !this.#inPage) this.#replace();
  }

  connectedCallback() {
    this.#inPage = true;
    super.connectedCallback();
  }

  disconnectedCallback() {
    this.#inPage = false;
    // 仍在加载的文件可能永远不会完成页面，并且会保留其地址。如果返回，它会再次加载。
    if (this.#status !== "loading" || !this.getAttribute("file")) return;
    this.#reload = true;
    this.#replace();
  }

  get complete() {
    return this.#status === "load" || this.#status === "error";
  }

  get naturalWidth() {
    return this.#status === "load" ? this.#image().naturalWidth : 0;
  }

  get naturalHeight() {
    return this.#status === "load" ? this.#image().naturalHeight : 0;
  }

  #image() {
    return /** @type {HTMLImageElement} */ (this.part("image"));
  }

  update() {
    if (!this.#inPage) return;
    const image = this.#image();
    const frame = this.part("frame");
    const ratio = aspect(this.getAttribute("ratio"));
    frame.classList.toggle("sized", Boolean(ratio));
    frame.style.aspectRatio = ratio ?? "";
    image.alt = this.getAttribute("alt") ?? "";
    if (!this.#reload) return;
    this.#reload = false;
    const file = this.getAttribute("file") ?? "";
    const src = this.getAttribute("src") ?? "";
    const next = this.#replace();
    if (!file && !src) return;
    this.#show("loading");
    if (!file) {
      next.src = src;
      return;
    }
    void connection
      // 现在替换的图片，因为同时设置几个属性，是没有读的。
      .then((host) => (next === this.#image() ? host.files.url(file) : undefined))
      .then(
        (address) => {
          if (address === undefined) return;
          addresses.set(next, address);
          // 读取文件时已替换：不需要其地址。
          if (next !== this.#image()) release(next);
          else next.src = address;
        },
        () => {
          if (next === this.#image() && this.#status === "loading") this.#settle("error");
        },
      );
  }

  /** 每个地址都得到自己的照片，所以旧地址的晚负载或错误被分开告知。 */
  #replace() {
    const image = this.#image();
    const next = /** @type {HTMLImageElement} */ (image.cloneNode(false));
    next.removeAttribute("src");
    this.#listen(next);
    image.replaceWith(next);
    release(image);
    this.#show("empty");
    return next;
  }

  #listen(image) {
    for (const type of ["load", "error"])
      image.addEventListener(type, () => {
        // 画的或没有，图片不再需要其文件地址。
        release(image);
        if (image === this.#image() && this.#status === "loading") this.#settle(type);
      });
  }

  #settle(type) {
    this.#show(type);
    this.dispatchEvent(new Event(type));
  }

  #show(status) {
    this.#status = status;
    this.part("frame").classList.toggle("loaded", status === "load");
    this.part("broken").hidden = status !== "error";
  }
}

/**
 * `<omg-tile heading description badge src file ratio selected disabled>`：一张图片，上面有它的名字和一条线，例如网格中的素材。它是一个按钮：点击它就是选中它的人， `selected` 标记选中的人。
 * @attr {string} heading - 其名，一线之。
 * @attr {string} description - 名下一行，如其大小或种类。
 * @attr {string} badge - 几字过照角，如续篇。
 * @attr {string} src - 照片，还有 `omg-image`。
 * @attr {string} file - 照片显示在 `omg-image` 项目上。
 * @attr {string} alt - 图片显示的，当名称不表示；默认为空。
 * @attr {string} ratio - 图片的形状，如 `omg-image`； `4/3` 默认。
 * @attr {"contain" | "cover"} fit - 至于 `omg-image`；默认情况下被裁剪以填充。
 * @attr {boolean} pixelated - 至于 `omg-image`，则"。
 * @attr {boolean} checker - 至于 `omg-image`，则"。
 * @attr {boolean} selected - 选的那一个。
 * @attr {boolean} disabled - 不可拣取。
 * @prop {boolean} disabled - `disabled` 属性。
 * @prop {boolean} selected - `selected` 属性。
 * @slot media - 画成图片的替代，如视频或画布。
 * @part tile - 按钮。
 * @part preview - 图片的框。
 * @part image - `omg-image`，当没有 `media` 时。
 * @part badge - 徽章；空时隐藏。
 * @part heading - 这个名字。
 * @part description - 名称下的行；空时隐藏。
 */
class OmgTile extends OmgElement {
  static observedAttributes = ["heading", "description", "badge", "src", "file", "alt", "ratio", "fit", "pixelated", "checker", "selected", "disabled"];
  static delegatesFocus = true;
  static styles = [
    css(`
      :host { display: block; min-width: 0; }
      button {
        display: flex; flex-direction: column; gap: var(--space-2); width: 100%; min-width: 0;
        padding: 0; border: 0; border-radius: var(--radius-lg); background: none;
        color: var(--color-text); font: inherit; text-align: left; cursor: pointer;
      }
      button:disabled { opacity: 0.4; cursor: default; }
      .preview {
        position: relative; display: block; overflow: hidden; border-radius: var(--radius-lg);
        background: var(--color-surface-raised);
        transition: box-shadow var(--duration-fast), filter var(--duration-fast);
      }
      button:not(:disabled):hover .preview { filter: brightness(1.06); }
      :host([selected]) .preview { box-shadow: 0 0 0 2px var(--color-ink); }
      /* The picture fills the preview, whose shape the tile sets. */
      omg-image { position: absolute; inset: 0; --omg-image-radius: 0; }
      omg-image::part(frame) { width: 100%; height: 100%; }
      ::slotted(*) { position: absolute; inset: 0; display: block; width: 100%; height: 100%; object-fit: cover; }
      .badge {
        position: absolute; top: var(--space-2); right: var(--space-2); max-width: calc(100% - 2 * var(--space-2));
        overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
        height: 18px; padding: 0 6px; border-radius: var(--radius-pill); line-height: 18px;
        background: color-mix(in srgb, var(--color-app) 78%, transparent); color: var(--color-text);
        font-family: var(--font-mono); font-size: var(--text-xs);
      }
      .text { display: flex; flex-direction: column; gap: 2px; min-width: 0; padding: 0 2px; }
      .heading, .description { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .heading { font-size: var(--text-md); font-weight: var(--weight-medium); }
      .description { color: var(--color-text-tertiary); font-size: var(--text-sm); }
    `),
  ];
  static template = `
    <button type="button" part="tile">
      <span class="preview" part="preview">
        <slot name="media"><omg-image part="image" fit="cover"></omg-image></slot>
        <span class="badge" part="badge" hidden></span>
      </span>
      <span class="text">
        <span class="heading" part="heading"></span>
        <span class="description" part="description"></span>
      </span>
    </button>`;

  /** 图片自上次绘制以来的属性设置，也与上次绘制时相同。 */
  #reload = new Set();
  /** 其 connectedCallback 运行；参见 `omg-image`。 */
  #inPage = false;

  constructor() {
    super();
    // 禁用的瓦片报告没有点击，甚至一个脚本也没有发送它。
    this.addEventListener(
      "click",
      (event) => {
        if (this.disabled) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
      },
      { capture: true },
    );
  }

  attributeChangedCallback(name, previous, value) {
    if (name === "src" || name === "file") this.#reload.add(name);
    super.attributeChangedCallback(name, previous, value);
  }

  connectedCallback() {
    this.#inPage = true;
    super.connectedCallback();
  }

  disconnectedCallback() {
    this.#inPage = false;
  }

  get disabled() {
    return this.hasAttribute("disabled");
  }

  set disabled(value) {
    this.toggleAttribute("disabled", Boolean(value));
  }

  get selected() {
    return this.hasAttribute("selected");
  }

  set selected(value) {
    this.toggleAttribute("selected", Boolean(value));
  }

  update() {
    if (!this.#inPage) return;
    const button = /** @type {HTMLButtonElement} */ (this.part("tile"));
    button.disabled = this.disabled;
    if (this.selected) button.setAttribute("aria-current", "true");
    else button.removeAttribute("aria-current");
    const heading = this.getAttribute("heading");
    text(this.part("heading"), heading);
    // 名字可能缩短；其整个节目在徘徊。
    if (heading) this.part("heading").title = heading;
    else this.part("heading").removeAttribute("title");
    text(this.part("description"), this.getAttribute("description"));
    text(this.part("badge"), this.getAttribute("badge"));
    this.part("preview").style.aspectRatio = aspect(this.getAttribute("ratio")) ?? "4 / 3";
    const image = this.part("image");
    // 只有使用中的源，所以一个同时同时读取其文件的瓦片，只有在修改时才再次设定，或者再次设定，这又会重新加载它。
    const [source, unused] = this.getAttribute("file") ? ["file", "src"] : ["src", "file"];
    image.removeAttribute(unused);
    const value = this.getAttribute(source);
    if (this.#reload.has(source) || image.getAttribute(source) !== value) {
      if (value === null) image.removeAttribute(source);
      else image.setAttribute(source, value);
    }
    this.#reload.clear();
    for (const name of ["alt", "pixelated", "checker"]) {
      const value = this.getAttribute(name);
      if (value === null) image.removeAttribute(name);
      else image.setAttribute(name, value);
    }
    image.setAttribute("fit", this.getAttribute("fit") === "contain" ? "contain" : "cover");
    // 框架图片填充其框架，它填充预览，无论瓷砖给它什么形状。
    image.setAttribute("ratio", "1");
  }
}

define("omg-image", OmgImage);
define("omg-tile", OmgTile);

/**
 * `<omg-image-preview src file alt>`：一个图像按钮，在模式中打开整个图片。Reuses omg-image 加载和omg-dialog focus/closing. 它从不修改选择或上传文件。
 * @attr {string} src - 和OMG-影像相同的来源。
 * @attr {string} file - 项目图像；需要 project.files 并优先于 src。
 * @attr {string} alt - 图像描述和默认预览标题。
 * @attr {string} label - 触发器的可访问名称；默认为alt或预览图像。
 * @attr {string} close-label - 关闭按钮名称；默认关闭。
 * @attr {string} ratio - 缩略图宽比；默认图像为自有。
 * @attr {"contain" | "cover"} fit - 缩略图符合；默认情况下包含。模式总是显示整个图像。
 * @attr {boolean} pixelated - 在两种视图中保留像素艺术边缘。
 * @attr {boolean} checker - 显示两种视图的透明度。
 * @attr {boolean} open - 显示预览模式。
 * @prop {boolean} open - 预览可见度。
 * @fires {{ reason: "escape" | "backdrop" | "button" }} omg-close - 可取消的近距离请求，由 omg- dialog 转发。
 * @part trigger - 图像按钮。
 * @part thumbnail - 页面中的omg-image。
 * @part dialog - omg-dialog 持有完整的图像。
 * @part image - 完整的 omg- image，只在打开时加载。
 */
class OmgImagePreview extends OmgElement {
  static observedAttributes = ["src", "file", "alt", "label", "close-label", "ratio", "fit", "pixelated", "checker", "open"];
  static styles = [css(`
    :host { display: block; min-width: 0; max-width: 100%; }
    button { display: block; width: 100%; padding: 0; border: 0; border-radius: var(--radius-lg); background: transparent; cursor: zoom-in; }
    button:disabled { cursor: default; }
    button:hover:not(:disabled) { opacity: .9; }
    omg-dialog::part(panel) { max-width: 960px; }
    omg-image[part="image"]::part(image) { width: 100%; height: auto; max-height: calc(100vh - 144px); object-fit: contain; }
  `)];
  static template = `<button part="trigger" type="button" aria-haspopup="dialog"><omg-image part="thumbnail"></omg-image></button><omg-dialog part="dialog"><omg-image part="image"></omg-image></omg-dialog>`;
  #reload = true;
  constructor() {
    super();
    this.part("trigger").addEventListener("click", () => { this.open = true; });
    this.part("dialog").addEventListener("omg-close", (event) => {
      // 让外部的听众在反射之前取消共享对话框的关闭。
      queueMicrotask(() => { if (!event.defaultPrevented) this.open = false; });
    });
  }
  get open() { return this.hasAttribute("open"); }
  set open(value) { this.toggleAttribute("open", Boolean(value)); }
  attributeChangedCallback(name, previous, value) {
    if (name === "file" || (name === "src" && !this.getAttribute("file"))) this.#reload = true;
    super.attributeChangedCallback(name, previous, value);
  }
  update() {
    const thumbnail = this.part("thumbnail");
    const image = this.part("image");
    const dialog = this.part("dialog");
    const sync = (target, name, value, force = false) => {
      if (!force && target.getAttribute(name) === value) return;
      if (value === null) target.removeAttribute(name);
      else target.setAttribute(name, value);
    };
    for (const name of ["alt", "ratio", "fit", "pixelated", "checker", "file", "src"]) {
      const source = name === "file" || name === "src";
      const value = this.getAttribute(name);
      sync(thumbnail, name, value, this.#reload && source);
      if (name !== "ratio" && name !== "fit")
        sync(image, name, source && !this.open ? null : value, this.open && this.#reload && source);
    }
    this.#reload = false;
    const label = this.getAttribute("alt") || this.getAttribute("label") || "Preview image";
    this.part("trigger").setAttribute("aria-label", this.getAttribute("label") || label);
    this.part("trigger").disabled = !(this.getAttribute("src") || this.getAttribute("file"));
    sync(dialog, "heading", label);
    sync(dialog, "close-label", this.getAttribute("close-label"));
    dialog.open = this.open;
  }
}

define("omg-image-preview", OmgImagePreview);
