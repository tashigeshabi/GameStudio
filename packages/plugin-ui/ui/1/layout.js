// 布局：一个页面、其部分及其内容的安排。
import { OmgElement, css, define, filled, text } from "./base.js";

const HEADING = css(`
  .header { display: flex; align-items: flex-start; gap: var(--space-3); }
  .titles { flex: 1; min-width: 0; display: grid; gap: var(--space-1); }
  .heading { margin: 0; font-weight: var(--weight-semibold); line-height: 1.3; overflow-wrap: anywhere; }
  .description { margin: 0; color: var(--color-text-secondary); }
  .actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
`);

/** 隐藏一个标题，并且没有标题和空档。 */
function updateHeader(element) {
  const heading = element.getAttribute("heading");
  const description = element.getAttribute("description");
  text(element.part("heading"), heading);
  text(element.part("description"), description);
  const slots = [...element.shadowRoot.querySelectorAll(".header slot")];
  element.part("header").hidden = !heading && !description && !slots.some(filled);
}

/**
 * `<omg-page heading description wide>`：页面的栏，以圆形和最多720px宽，或面板在 `wide` 时的全宽。槽： `brand` (标题前的标志)， `actions`，以及页面的章节。
 * @attr {string} heading - 页面标题。
 * @attr {string} description - 标题下的一行。
 * @attr {boolean} wide - 填充面板的宽度，用于页的边栏或网格。
 * @slot brand - 标题前的标志。
 * @slot actions - 头边的按钮。
 * @slot - 页面的章节。
 * @part header - 品牌的行，标题和动作；空时隐藏。
 * @part heading - 题曰。
 * @part description - 标题下的线条。
 * @part body - 各节之列。
 */
class OmgPage extends OmgElement {
  static observedAttributes = ["heading", "description"];
  static styles = [
    HEADING,
    css(`
      :host { display: block; max-width: 720px; margin: 0 auto; }
      :host([wide]) { max-width: none; }
      .header { margin-bottom: var(--space-6); }
      .heading { font-size: var(--text-lg); }
      .body { display: flex; flex-direction: column; gap: var(--space-6); }
    `),
  ];
  static template = `
    <header class="header" part="header">
      <slot name="brand"></slot>
      <div class="titles"><h1 class="heading" part="heading"></h1><p class="description" part="description"></p></div>
      <div class="actions"><slot name="actions"></slot></div>
    </header>
    <div class="body" part="body"><slot></slot></div>`;

  constructor() {
    super();
    this.shadowRoot.addEventListener("slotchange", () => this.update());
  }

  update() {
    updateHeader(this);
  }
}

/**
 * `<omg-section heading description>`：标题组内容。槽： `actions` 旁边的标题，以及该部分的内容。
 * @attr {string} heading - 节之名，何以命名。
 * @attr {string} description - 标题下的一行。
 * @slot actions - 头边的按钮。
 * @slot - 部分内容。
 * @part section - 一节。
 * @part header - 标题和动作；空时隐藏。
 * @part heading - 题曰。
 * @part description - 标题下的线条。
 * @part body - 内容专栏。
 */
class OmgSection extends OmgElement {
  static observedAttributes = ["heading", "description"];
  static styles = [
    HEADING,
    css(`
      :host { display: block; }
      section { display: flex; flex-direction: column; gap: var(--space-3); }
      .heading { font-size: var(--text-md); }
      .body { display: flex; flex-direction: column; gap: var(--space-4); }
    `),
  ];
  static template = `
    <section part="section">
      <header class="header" part="header">
        <div class="titles"><h2 class="heading" part="heading"></h2><p class="description" part="description"></p></div>
        <div class="actions"><slot name="actions"></slot></div>
      </header>
      <div class="body" part="body"><slot></slot></div>
    </section>`;

  constructor() {
    super();
    this.shadowRoot.addEventListener("slotchange", () => this.update());
  }

  update() {
    updateHeader(this);
    const heading = this.part("heading");
    const section = this.part("section");
    if (heading.hidden) section.removeAttribute("aria-labelledby");
    else {
      heading.id = "heading";
      section.setAttribute("aria-labelledby", "heading");
    }
  }
}

const SPACES = ["1", "2", "3", "4", "6"];

/**
 * `<omg-stack direction="row|column" gap="1|2|3|4|6" align justify wrap>`：将其子孙排成一行或一列，按应用的步法进行间隔。
 * @attr {"column" | "row"} direction - 默认列。
 * @attr {"0" | "1" | "2" | "3" | "4" | "6"} gap - 空格符；4 列，2 行默认。
 * @attr {"start" | "center" | "end" | "stretch" | "baseline"} align - 孩子们如何排队过它。
 * @attr {"start" | "center" | "end" | "between"} justify - 孩子们是如何沿着它传播的。
 * @attr {boolean} wrap - 让我们来一排包装。
 * @slot - 孩子们。
 */
class OmgStack extends OmgElement {
  static styles = [
    css(`
      :host { display: flex; flex-direction: column; gap: var(--space-4); min-width: 0; }
      :host([direction="row"]) { flex-direction: row; align-items: center; gap: var(--space-2); }
      :host([wrap]) { flex-wrap: wrap; }
      ${SPACES.map((step) => `:host([gap="${step}"]) { gap: var(--space-${step}); }`).join("\n")}
      :host([gap="0"]) { gap: 0; }
      ${["start", "center", "end", "stretch", "baseline"].map((value) => `:host([align="${value}"]) { align-items: ${value === "start" || value === "end" ? `flex-${value}` : value}; }`).join("\n")}
      ${["start", "center", "end"].map((value) => `:host([justify="${value}"]) { justify-content: ${value === "center" ? value : `flex-${value}`}; }`).join("\n")}
      :host([justify="between"]) { justify-content: space-between; }
    `),
  ];
  static template = `<slot></slot>`;
}

/**
 * `<omg-empty heading description>`：一个页面在还没有信息时显示什么。槽： `icon`，动作作为内容。
 * @attr {string} heading - 少了点什么。
 * @attr {string} description - 如何是道。师曰。
 * @slot icon - 标题上方的图标。
 * @slot - 行动。
 * @part icon - 图标位置；空时隐藏。
 * @part heading - 标题。
 * @part description - 说明。
 * @part actions - 动作行；空时隐藏。
 */
class OmgEmpty extends OmgElement {
  static observedAttributes = ["heading", "description"];
  static styles = [
    css(`
      :host { display: flex; flex-direction: column; align-items: center; gap: var(--space-2); padding: var(--space-6) var(--space-4); text-align: center; color: var(--color-text-secondary); }
      .icon { color: var(--color-text-tertiary); }
      .heading { margin: 0; font-size: var(--text-md); font-weight: var(--weight-medium); color: var(--color-text); }
      .description { margin: 0; max-width: 48ch; }
      .actions { display: flex; flex-wrap: wrap; justify-content: center; gap: var(--space-2); margin-top: var(--space-2); }
    `),
  ];
  static template = `
    <div class="icon" part="icon"><slot name="icon"></slot></div>
    <p class="heading" part="heading"></p>
    <p class="description" part="description"></p>
    <div class="actions" part="actions"><slot></slot></div>`;

  constructor() {
    super();
    this.shadowRoot.addEventListener("slotchange", () => this.update());
  }

  update() {
    text(this.part("heading"), this.getAttribute("heading"));
    text(this.part("description"), this.getAttribute("description"));
    const [icon, actions] = this.shadowRoot.querySelectorAll("slot");
    this.part("icon").hidden = !filled(icon);
    this.part("actions").hidden = !filled(actions);
  }
}

/** 属性中的数，当它是正数时。 */
function positive(element, name) {
  const value = Number(element.getAttribute(name));
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

/**
 * `<omg-grid min columns gap>`：将孩子放在相等的柱子上，每根宽 `min` 像素时，只要足够多，或者准确的 `columns`。
 * @attr {number} min - 列最窄处，以像素计；默认为240。
 * @attr {number} columns - 固定的栏数，以适当数目代替。
 * @attr {"0" | "1" | "2" | "3" | "4" | "6"} gap - 空间符；默认3。
 * @slot - 孩子们。
 * @part grid - 电网。
 */
class OmgGrid extends OmgElement {
  static observedAttributes = ["min", "columns"];
  static styles = [
    css(`
      :host { display: block; min-width: 0; }
      .grid { display: grid; gap: var(--space-4); grid-template-columns: var(--_columns); }
      :host([gap="0"]) .grid { gap: 0; }
      ${SPACES.map((step) => `:host([gap="${step}"]) .grid { gap: var(--space-${step}); }`).join("\n")}
    `),
  ];
  static template = `<div class="grid" part="grid"><slot></slot></div>`;

  update() {
    const columns = positive(this, "columns");
    this.part("grid").style.setProperty(
      "--_columns",
      columns ? `repeat(${Math.floor(columns) || 1}, minmax(0, 1fr))` : `repeat(auto-fill, minmax(min(${positive(this, "min") ?? 240}px, 100%), 1fr))`,
    );
  }
}

/**
 * `<omg-split side side-width>`：主内容旁的侧边栏，当两者没有空间时，则一个上方的栏。
 * @attr {"start" | "end"} side - 边栏的哪一边；默认起始。
 * @attr {number} side-width - 侧边栏的宽度以像素表示；默认为240。
 * @slot sidebar - 侧栏。
 * @slot - 主要内容。
 * @part split - 两地合一。
 * @part sidebar - 侧栏之所。
 * @part main - 主要内容位置。
 */
class OmgSplit extends OmgElement {
  static observedAttributes = ["side-width"];
  static styles = [
    css(`
      :host { display: block; min-width: 0; }
      /* They wrap once the content would have less than half the width, whatever the sidebar's. */
      .split { display: flex; flex-wrap: wrap; gap: var(--space-4); }
      .sidebar { flex: 1 1 var(--_side); min-width: 0; max-width: 100%; }
      .main { flex: 999 1 0; min-width: 50%; }
      :host([side="end"]) .sidebar { order: 1; }
    `),
  ];
  static template = `
    <div class="split" part="split">
      <div class="sidebar" part="sidebar"><slot name="sidebar"></slot></div>
      <div class="main" part="main"><slot></slot></div>
    </div>`;

  update() {
    this.part("split").style.setProperty("--_side", `${positive(this, "side-width") ?? 240}px`);
  }
}

// 一个插槽在节点来去时会听到，但当一个文本节点的词变时则不会听到。
class OmgTextWatcher extends OmgElement {
  #observer = new MutationObserver(() => this.update());

  connectedCallback() {
    this.#observer.observe(this, { characterData: true, subtree: true });
    super.connectedCallback();
  }

  disconnectedCallback() {
    this.#observer.disconnect();
  }
}

/**
 * `<omg-card heading description>`：一个高架表面，将它的内容组合在一起。
 * @attr {string} heading - 牌头题。
 * @attr {string} description - 标题下的一行。
 * @slot actions - 头边的按钮。
 * @slot - 内容。
 * @part header - 标题和动作的行；空时隐藏。
 * @part heading - 题曰。
 * @part description - 标题下的线条。
 * @part body - 内容。
 */
class OmgCard extends OmgTextWatcher {
  static observedAttributes = ["heading", "description"];
  static styles = [
    HEADING,
    css(`
      :host { display: flex; flex-direction: column; gap: var(--space-3); min-width: 0; padding: var(--space-4); border-radius: var(--radius-lg); background: var(--color-surface-raised); }
      .heading { font-size: var(--text-md); }
      .body { display: flex; flex-direction: column; gap: var(--space-4); }
    `),
  ];
  static template = `
    <header class="header" part="header">
      <div class="titles"><h3 class="heading" part="heading"></h3><p class="description" part="description"></p></div>
      <div class="actions"><slot name="actions"></slot></div>
    </header>
    <div class="body" part="body"><slot></slot></div>`;

  constructor() {
    super();
    this.shadowRoot.addEventListener("slotchange", () => this.update());
  }

  update() {
    updateHeader(this);
    this.part("body").hidden = !filled(this.shadowRoot.querySelector("slot:not([name])"));
  }
}

/**
 * `<omg-list>`：排 `omg-list-item`，两侧之间设有发线。
 * @slot - `omg-list-item` 儿童。
 */
class OmgList extends OmgElement {
  static styles = [css(`:host { display: flex; flex-direction: column; min-width: 0; }`)];
  static template = `<slot></slot>`;

  update() {
    this.setAttribute("role", "list");
  }
}

/**
 * `<omg-list-item heading description>`：一行：图标，标题和下面的行，然后在它的结尾处显示值和按钮。
 * @attr {string} heading - 列冠名号。
 * @attr {string} description - 标题下的一行。
 * @slot leading - 标题前的图标或图片； `omg-image` 绘制为 40px 缩略图。
 * @slot - 行之值，在其终。
 * @slot actions - 扣子在它的末尾，在数值之后。
 * @part leading - 领先位置；空时隐藏。
 * @part heading - 题曰。
 * @part description - 标题下的线条。
 * @part value - 值所在；空时隐藏。
 * @part actions - 按钮的位置；空时隐藏。
 */
class OmgListItem extends OmgTextWatcher {
  static observedAttributes = ["heading", "description"];
  static styles = [
    css(`
      :host { display: flex; align-items: center; flex-wrap: wrap; gap: var(--space-2) var(--space-3); min-width: 0; padding: var(--space-3) 0; }
      :host(:not(:last-child)) { box-shadow: inset 0 -1px 0 var(--color-border); }
      .leading { flex: none; display: flex; }
      /* An omg-image before the title is a thumbnail, whatever its picture's size; what doesn't fit is cut off. */
      ::slotted(omg-image[slot="leading"]) {
        width: 40px; height: 40px; flex: none; overflow: hidden; border-radius: var(--radius-md); --omg-image-radius: var(--radius-md);
      }
      .titles { flex: 1 1 160px; min-width: 0; display: grid; gap: 2px; overflow-wrap: anywhere; }
      .heading { margin: 0; font-weight: var(--weight-medium); }
      .description { margin: 0; color: var(--color-text-secondary); font-size: var(--text-sm); }
      .value { min-width: 0; color: var(--color-text-secondary); overflow-wrap: anywhere; }
      .actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
    `),
  ];
  static template = `
    <div class="leading" part="leading"><slot name="leading"></slot></div>
    <div class="titles"><p class="heading" part="heading"></p><p class="description" part="description"></p></div>
    <div class="value" part="value"><slot></slot></div>
    <div class="actions" part="actions"><slot name="actions"></slot></div>`;

  constructor() {
    super();
    this.shadowRoot.addEventListener("slotchange", () => this.update());
  }

  update() {
    this.setAttribute("role", "listitem");
    text(this.part("heading"), this.getAttribute("heading"));
    text(this.part("description"), this.getAttribute("description"));
    this.part("leading").hidden = !filled(this.shadowRoot.querySelector('slot[name="leading"]'));
    this.part("value").hidden = !filled(this.shadowRoot.querySelector("slot:not([name])"));
    this.part("actions").hidden = !filled(this.shadowRoot.querySelector('slot[name="actions"]'));
  }
}

/**
 * `<omg-divider label>`：各组间一条发线，上面有可选的标签。
 * @attr {string} label - 文字上线。
 * @part label - 标签；空时隐藏。
 */
class OmgDivider extends OmgElement {
  static observedAttributes = ["label"];
  static styles = [
    css(`
      :host { display: flex; align-items: center; gap: var(--space-3); color: var(--color-text-tertiary); font-size: var(--text-sm); }
      :host::before, :host::after { content: ""; flex: 1; height: 1px; background: var(--color-border); }
      .label:not([hidden]) { white-space: nowrap; }
      :host(:not([label]))::after { display: none; }
    `),
  ];
  static template = `<span class="label" part="label"></span>`;

  update() {
    this.setAttribute("role", "separator");
    text(this.part("label"), this.getAttribute("label"));
  }
}

/**
 * `<omg-path path>`：仅读路径，带有一个已下划线目录和显著文件名。缩略线将起始点切换，使文件名保持可见。完整路径仍然可以选择，并且可以通过本地标题可用。
 * @attr {string} path - 文件或目录路径，显示为文本；从未打开或解析。
 * @part path - 整个路径，在需要的时候在开始时被剪辑。
 * @part directory - 目录前缀。
 * @part name - 文件名或最后目录名称。
 */
class OmgPath extends OmgElement {
  static observedAttributes = ["path"];
  static styles = [css(`
    :host { display: block; min-width: 0; max-width: 100%; }
    .path { display: block; direction: rtl; text-align: left; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .parts { direction: ltr; unicode-bidi: isolate; }
    .directory { color: var(--color-text-tertiary); }
  `)];
  static template = `<span class="path" part="path"><span class="parts"><span class="directory" part="directory"></span><span part="name"></span></span></span>`;
  update() {
    const path = this.getAttribute("path") || "";
    const end = path.replace(/[\\/]+$/, "").length;
    const split = Math.max(path.lastIndexOf("/", end - 1), path.lastIndexOf("\\", end - 1)) + 1;
    this.part("path").title = path;
    text(this.part("directory"), path.slice(0, split));
    text(this.part("name"), path.slice(split));
  }
}

define("omg-page", OmgPage);
define("omg-section", OmgSection);
define("omg-stack", OmgStack);
define("omg-empty", OmgEmpty);
define("omg-grid", OmgGrid);
define("omg-split", OmgSplit);
define("omg-card", OmgCard);
define("omg-list", OmgList);
define("omg-list-item", OmgListItem);
define("omg-divider", OmgDivider);
define("omg-path", OmgPath);
