// 每个 OhMyGame 页面组件共享。组件从应用的符号中绘制自己的 Shadow DOM，桥在页面上的：root 和 obsive 树上。一个插件只通过属性、 CSS 自定义属性和 `::part()` 来定制它们。
//
// `--omg-accent` 是插件的品牌颜色，默认情况下应用的口音，以及其上传的文本 `--omg-on-accent`。组件只用于繁忙的旋转器，正在打开的控件，以及链接；按钮保持墨水状态。

/** 组件的每个实例共享样式表。 */
export function css(text) {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(text);
  return sheet;
}

const BASE = css(`
  :host { box-sizing: border-box; }
  :host([hidden]) { display: none !important; }
  *, *::before, *::after { box-sizing: inherit; }
  [hidden] { display: none !important; }
  /* A paragraph placed in a component is spaced by the component, not by its margins. */
  ::slotted(p) { margin: 0; }
  :focus-visible { outline: 2px solid var(--color-focus); outline-offset: 2px; }
  @keyframes omg-spin { to { transform: rotate(360deg); } }
  .spinner {
    width: 12px; height: 12px; flex: none; border-radius: var(--radius-pill);
    border: 2px solid currentColor; border-right-color: transparent;
    animation: omg-spin 0.8s linear infinite;
  }
  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after { transition-duration: 1ms !important; animation-duration: 1ms !important; }
  }
`);

const warned = new Set();

/** 一次告诉插件的作者，在页面控制台中。 */
function warnOnce(message) {
  if (warned.has(message)) return;
  warned.add(message);
  console.warn(`[OhMyGame] ${message}`);
}

/** 组件：其模板为静态 HTML，属性作为文本填充。 */
export class OmgElement extends HTMLElement {
  /** @type {CSSStyleSheet[]} */
  static styles = [];
  static template = "";
  static delegatesFocus = false;
  /** 当组件贬值时，将使用什么；匹配其 `@deprecated` 标记。 */
  static deprecated = undefined;
  /** 使用什么来代替每个已贬值的属性；匹配其 `@deprecated attr` 标记。每个标记必须被观察，当一个脚本稍后设置时警告。 */
  static deprecatedAttributes = {};

  constructor() {
    super();
    const type = /** @type {typeof OmgElement} */ (this.constructor);
    const root = this.attachShadow({ mode: "open", delegatesFocus: type.delegatesFocus });
    root.adoptedStyleSheets = [BASE, ...type.styles];
    root.innerHTML = type.template;
  }

  /** 此组件的阴影树元素与给定的部分。 */
  part(name) {
    return this.shadowRoot.querySelector(`[part~="${name}"]`);
  }

  connectedCallback() {
    const type = /** @type {typeof OmgElement} */ (this.constructor);
    if (type.deprecated) warnOnce(`<${this.localName}> is deprecated: ${type.deprecated}`);
    for (const name of Object.keys(type.deprecatedAttributes)) if (this.hasAttribute(name)) this.#warnAttribute(name);
    this.update();
  }

  attributeChangedCallback(name, _previous, value) {
    if (value !== null && Object.hasOwn(/** @type {typeof OmgElement} */ (this.constructor).deprecatedAttributes, name)) this.#warnAttribute(name);
    if (this.isConnected) this.update();
  }

  #warnAttribute(name) {
    const reason = /** @type {typeof OmgElement} */ (this.constructor).deprecatedAttributes[name];
    warnOnce(`<${this.localName}>'s ${name} is deprecated: ${reason}`);
  }

  /** 从属性中绘制组件。 */
  update() {}
}

/** 设置元素的文本，当没有时隐藏它。 */
export function text(element, value) {
  element.textContent = value ?? "";
  element.hidden = !value;
}

/** 是否指定了一个槽的元素或非空白文本。 */
export function filled(slot) {
  return slot
    .assignedNodes({ flatten: true })
    .some((node) => node.nodeType === Node.ELEMENT_NODE || node.textContent.trim());
}

/** 定义一个组件一次，所以一个页面可以加载两个组件。 */
export function define(name, component) {
  if (!customElements.get(name)) customElements.define(name, component);
}

// 注意各部件的开阔阴影根。
export function activeElement(root = document) {
  let active = root.activeElement;
  while (active?.shadowRoot?.activeElement)
    active = active.shadowRoot.activeElement;
  return active;
}

export function containsFocus(host) {
  let node = activeElement(host.ownerDocument);
  while (node) {
    if (node === host) return true;
    node = node.parentNode || node.host;
  }
  return false;
}
