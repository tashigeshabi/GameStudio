// 导航：在面板视图之间移动。
import { OmgElement, css, define } from "./base.js";

/**
 * `<omg-tabs value aria-label>`：显示其中的一个 `omg-tab` 子，上面有其标题的行。箭头键、 主键和尾端在标签之间移动。一个页面会监听 `omg-tab-change`，因为 `change` 也会从标签内的控件中出现。
 * @attr {string} value - 打开标签的 `name`；第一个没有一个不禁用。
 * @attr {string} aria-label - 标签选择的，用于屏幕阅读器。
 * @prop {string} value - 开盘名。
 * @fires {{ value: string }} omg-tab-change - 这个人开了个标签。
 * @slot - `omg-tab` 儿童。
 * @part list - 标题一行。
 * @part tab - 一个方向的按钮。
 */
class OmgTabs extends OmgElement {
  static observedAttributes = ["value", "aria-label"];
  static styles = [
    css(`
      :host { display: block; min-width: 0; }
      .list { display: flex; flex-wrap: wrap; gap: 4px; }
      button {
        height: 30px; padding: 0 var(--space-3); border: 0; border-radius: var(--radius-pill);
        background: transparent; color: var(--color-text-secondary); font: inherit; font-size: var(--text-sm); white-space: nowrap; cursor: pointer;
        transition: background var(--duration-fast), color var(--duration-fast);
      }
      button:not(:disabled):hover { background: color-mix(in srgb, var(--color-hover) 60%, transparent); color: var(--color-text); }
      button:disabled { opacity: 0.4; cursor: default; }
      button[aria-selected="true"], button[aria-selected="true"]:not(:disabled):hover { background: var(--color-hover); color: var(--color-text); font-weight: var(--weight-medium); }
      .panels { padding-top: var(--space-4); }
    `),
  ];
  static template = `<div class="list" part="list" role="tablist"></div><div class="panels"><slot></slot></div>`;

  // 标签上添加或删除，或标题更改；而不是此组件设置在它们上。
  #observer = new MutationObserver((records) => {
    if (records.some((record) => (record.type === "childList" ? record.target === this : record.target.parentElement === this))) this.update();
  });

  constructor() {
    super();
    const list = this.part("list");
    list.addEventListener("click", (event) => {
      const button = /** @type {Element} */ (event.target).closest("button");
      if (button) this.#open(button);
    });
    list.addEventListener("keydown", (event) => {
      const enabled = [...list.querySelectorAll("button:not(:disabled)")];
      const at = enabled.indexOf(/** @type {Element} */ (event.target));
      if (at < 0) return;
      const next = { ArrowRight: enabled[(at + 1) % enabled.length], ArrowLeft: enabled.at(at - 1), Home: enabled[0], End: enabled.at(-1) }[event.key];
      if (!next) return;
      event.preventDefault();
      const name = /** @type {HTMLElement} */ (next).dataset.name;
      this.#open(/** @type {HTMLElement} */ (next));
      // 打开再次画行。
      this.#button(name)?.focus();
    });
  }

  get value() {
    return this.#current()?.getAttribute("name") ?? "";
  }

  set value(value) {
    this.setAttribute("value", String(value ?? ""));
  }

  connectedCallback() {
    this.#observer.observe(this, { childList: true, subtree: true, attributes: true, attributeFilter: ["name", "heading", "disabled"] });
    super.connectedCallback();
  }

  disconnectedCallback() {
    this.#observer.disconnect();
  }

  get #tabs() {
    return [...this.children].filter((child) => child.localName === "omg-tab");
  }

  /** 标签 `value` 名称，或第一个可以打开的名称。 */
  #current() {
    const tabs = this.#tabs;
    const value = this.getAttribute("value");
    return tabs.find((tab) => tab.getAttribute("name") === value && !tab.hasAttribute("disabled")) ?? tabs.find((tab) => !tab.hasAttribute("disabled"));
  }

  #button(name) {
    return [...this.part("list").children].find((button) => /** @type {HTMLElement} */ (button).dataset.name === name);
  }

  #open(button) {
    if (button.getAttribute("aria-selected") === "true") return;
    const value = button.dataset.name;
    this.setAttribute("value", value);
    this.dispatchEvent(new CustomEvent("omg-tab-change", { bubbles: true, detail: { value } }));
  }

  update() {
    const list = this.part("list");
    const label = this.getAttribute("aria-label");
    if (label) list.setAttribute("aria-label", label);
    else list.removeAttribute("aria-label");
    const current = this.#current();
    const focused = /** @type {HTMLElement | null} */ (this.shadowRoot.activeElement)?.dataset.name;
    list.replaceChildren(
      ...this.#tabs.map((tab) => {
        const button = document.createElement("button");
        const name = tab.getAttribute("name") ?? "";
        button.type = "button";
        button.dataset.name = name;
        button.setAttribute("part", "tab");
        button.setAttribute("role", "tab");
        button.setAttribute("aria-selected", String(tab === current));
        button.tabIndex = tab === current ? 0 : -1;
        button.disabled = tab.hasAttribute("disabled");
        button.textContent = tab.getAttribute("heading") ?? "";
        return button;
      }),
    );
    // 焦点标签可能已经失效或已禁用；焦点留在行中。
    if (focused !== undefined) {
      const button = /** @type {HTMLButtonElement | undefined} */ (this.#button(focused));
      (button && !button.disabled ? button : list.querySelector('[aria-selected="true"]'))?.focus();
    }
    for (const tab of this.#tabs) tab.hidden = tab !== current;
  }
}

/**
 * `<omg-tab name heading disabled>`：一个 `omg-tabs` 的视图。
 * @attr {string} name - `omg-tabs` 上的 `value` 称它是什么；在其标签中独一无二。
 * @attr {string} heading - 其标题的文本，以及屏幕阅读器的名称。
 * @attr {boolean} disabled - 不可开。
 * @slot - 风景。
 */
class OmgTab extends OmgElement {
  static observedAttributes = ["heading"];
  static styles = [
    css(`
      :host { display: flex; flex-direction: column; gap: var(--space-6); min-width: 0; }
      :host(:focus-visible) { outline: 2px solid var(--color-focus); outline-offset: 2px; }
    `),
  ];
  static template = `<slot></slot>`;

  update() {
    this.setAttribute("role", "tabpanel");
    this.tabIndex = 0;
    const heading = this.getAttribute("heading");
    if (heading) this.setAttribute("aria-label", heading);
    else this.removeAttribute("aria-label");
  }
}

define("omg-tabs", OmgTabs);
define("omg-tab", OmgTab);
